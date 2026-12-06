// 공통 메뉴. 세션 쿠키와 기기 쿠키만 본다. 역할 헤더·쿼리 토큰은 읽지 않는다.
// 로그인하지 않았고 지정 좌석도 자리 기기도 아니면 항목을 주지 않는다.
// 자리 기기(station·desk·owner)는 로그인 없어도 세션 메뉴를 받는다. 기공이 보이고 수술일정은 없다.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { dbContext, logAccess, requireAuth, type AppDeps } from '../auth.ts';
import { inTx, type Trx } from '../db/index.ts';
import { badRequest } from '../errors.ts';
import { NAV_CSS, NAV_JS } from '../nav/client.ts';
import { SUBNAV_CSS, SUBNAV_JS } from '../nav/subnav.ts';
import {
  buildMenu,
  buildSettingsSeat,
  clampConfig,
  deviceKind,
  mapLandingId,
  mapStoredItems,
  navCorsOrigin,
  parseStoredItems,
  type ReportsRole,
  type StoredNav,
} from '../nav/menu.ts';
import { NAV_ITEMS, type NavItemDef } from '../nav/registry.ts';
import { loggedOutSummary, ownerSummary } from '../nav/summary.ts';
import { isOwnerOfficeDevice, SETTINGS_ROWS } from '../nav/settings.ts';
import { PLACE_PURPOSES } from '../services/devices.ts';
import { todayOf } from './common.ts';
import { parse, uuid, z } from '../validate.ts';

const CACHE_ASSET = 'public, max-age=300';
const saveBody = z.object({
  items: z.array(z.object({ id: z.string().trim().min(1).max(80), visible: z.boolean() })).max(80),
  landingId: z.string().trim().min(1).max(80),
});

function reportsRoleOf(value: string | null | undefined): ReportsRole | null {
  return value === 'lab' || value === 'desk' || value === 'staff' ? value : null;
}

/** 대기실 TV는 기공을 보여 주지 않는다. 출퇴근 태블릿은 원장 세션만 기공을 본다. */
function registryFor(purpose: string | undefined, role: string | null): readonly NavItemDef[] | undefined {
  if (purpose === 'display') return NAV_ITEMS.filter((item) => item.id !== 'lab');
  if (purpose === 'kiosk' && role !== 'owner') return NAV_ITEMS.filter((item) => item.id !== 'lab');
  return undefined;
}

function originOf(req: FastifyRequest): string | null {
  const host = req.headers.host;
  if (!host || host.length > 255 || /[\s/\\]/.test(host)) return null;
  const proto = req.protocol === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

function applyCors(req: FastifyRequest, reply: FastifyReply, messengerOrigin: string | null): void {
  const allow = navCorsOrigin(typeof req.headers.origin === 'string' ? req.headers.origin : undefined, messengerOrigin, req.headers.host);
  if (!allow) return;
  reply.header('access-control-allow-origin', allow);
  reply.header('access-control-allow-credentials', 'true');
  reply.header('vary', 'Origin');
}

async function viewerLabel(
  trx: Trx,
  auth: { role: string; staffId: string | null; loginId: string | null } | null,
  device: { name: string } | null,
  reportsRole: ReportsRole | null,
): Promise<{ name: string; logout: boolean } | null> {
  if (auth?.role === 'owner') return { name: '원장님', logout: true };
  if (auth?.staffId) {
    const row = await trx.selectFrom('core.staff').select('name').where('id', '=', auth.staffId).executeTakeFirst();
    return { name: row?.name ?? '직원', logout: true };
  }
  if (auth) return { name: auth.loginId ?? '직원', logout: true };
  if (device && reportsRole) return { name: device.name, logout: false };
  return null;
}

async function readNav(trx: Trx, deviceId: string | null): Promise<StoredNav | null> {
  const q = trx.selectFrom('core.nav_config').select(['items', 'landing_id']);
  const row = deviceId
    ? await q.where('device_id', '=', deviceId).executeTakeFirst()
    : await q.where('device_id', 'is', null).executeTakeFirst();
  if (!row) return null;
  return { items: mapStoredItems(parseStoredItems(row.items)), landingId: mapLandingId(row.landing_id) };
}

export function registerNavRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, config } = deps;
  const showHidden = config.navShowHidden;

  const asset = (body: string, type: string) => async (req: FastifyRequest, reply: FastifyReply) => {
    applyCors(req, reply, config.messengerOrigin);
    return reply.type(type).header('cache-control', CACHE_ASSET).send(body);
  };
  app.get('/portal/nav.js', asset(NAV_JS, 'text/javascript; charset=utf-8'));
  app.get('/portal/nav.css', asset(NAV_CSS, 'text/css; charset=utf-8'));
  // 메신저·덴트웹이 같은 주소로 읽는다. 쿼리(?v=)는 캐시 구분용이고 본문은 같다.
  app.get('/portal/subnav.js', asset(SUBNAV_JS, 'text/javascript; charset=utf-8'));
  app.get('/portal/subnav.css', asset(SUBNAV_CSS, 'text/css; charset=utf-8'));
  const preflight = async (req: FastifyRequest, reply: FastifyReply) => {
    applyCors(req, reply, config.messengerOrigin);
    return reply.code(204).header('access-control-allow-methods', 'GET, OPTIONS').send();
  };
  app.options('/portal/nav.js', preflight);
  app.options('/portal/nav.css', preflight);
  app.options('/portal/subnav.js', preflight);
  app.options('/portal/subnav.css', preflight);
  app.options('/portal/nav/menu', preflight);
  app.options('/portal/nav/summary', preflight);

  /**
   * 메신저 원장 요약.
   * 원장: { count, loginRequired:false, expired:false, hint:null, href:null, attention[] }
   *   count = 연차 승인 대기(GET /portal/api/leave/pending-count 와 같은 수). 예전 클라이언트는 이 칸만 읽어도 된다.
   *   attention[] = { code, level, message, href }
   *     code: pin_locked(설정) | missing_clock_in(근무시간) | backup(대시보드)
   * 로그인 없음·만료: 200 { loginRequired:true, expired, hint, href:'/admin/login', attention:[] }
   *   만료여도 401로 줄을 지우지 않는다. 건수·이름은 넣지 않는다.
   *   메신저 0.2.20의 '포털 다시 로그인'은 이 주소가 아니라 승인 대기 건수의 401을 본다. 그 경로는 401을 유지한다.
   * 원장 아님: 403. 환자 정보는 어느 경우에도 없다.
   */
  app.get('/portal/nav/summary', async (req, reply) => {
    applyCors(req, reply, config.messengerOrigin);
    reply.header('cache-control', 'private, no-store');
    if (req.sessionExpired || !req.auth) return loggedOutSummary(req.sessionExpired === true);
    if (req.auth.role !== 'owner' || !req.auth.setupComplete) return reply.code(403).send({ loginRequired: false, attention: [] });
    return inTx(db, dbContext(req), (trx) => ownerSummary(trx, todayOf(deps).toString(), deps.clock()));
  });

  app.get('/portal/nav/menu', async (req, reply) => {
    applyCors(req, reply, config.messengerOrigin);
    reply.header('cache-control', 'private, no-store');
    const role = req.auth?.role ?? null;
    const reportsRole = reportsRoleOf(req.device?.reportsRole);
    const placeDevice = !role && !reportsRole && !!req.device && (PLACE_PURPOSES as readonly string[]).includes(req.device.purpose);
    if (!role && !reportsRole && !placeDevice) return reply.code(401).send({ items: [] });
    const owner = role === 'owner';
    // 원장 PC(purpose owner·원장실)도 원장 메뉴 줄을 읽는다. 경영·설정·원장 보고서가 보이는지는
    // 저장된 줄이 아니라 지금 세션이 원장인지로만 정한다. 로그아웃하면 그 줄에 켜져 있어도 빠진다.
    const office = !!req.device && isOwnerOfficeDevice(req.device);
    const deviceId = owner || office ? null : (req.device?.id ?? null);
    const stored = await inTx(db, dbContext(req), (trx) => readNav(trx, deviceId));
    const menu = buildMenu(
      { role, reportsRole, placeDevice },
      stored,
      { showHidden, hasStoredRow: stored !== null, origin: originOf(req), registry: registryFor(req.device?.purpose, role) },
    );
    if (!menu) return reply.code(401).send({ items: [] });
    const viewer = await inTx(db, dbContext(req), (trx) => viewerLabel(trx, req.auth, req.device, reportsRole));
    return viewer ? { ...menu, viewer } : menu;
  });

  app.get('/api/nav/config', async (req) => {
    requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => {
      const devices = (await trx
        .selectFrom('core.device')
        .select(['id', 'name', 'purpose', 'location', 'reports_role'])
        .where('revoked_at', 'is', null)
        .orderBy('name')
        .execute()).filter((device) => !isOwnerOfficeDevice(device));
      const rows = await trx.selectFrom('core.nav_config').select(['device_id', 'items', 'landing_id']).execute();
      const storedOf = (deviceId: string | null): StoredNav | null => {
        const row = rows.find((item) => item.device_id === deviceId);
        return row ? { items: mapStoredItems(parseStoredItems(row.items)), landingId: mapLandingId(row.landing_id) } : null;
      };
      return {
        showHidden,
        seats: [
          buildSettingsSeat({ key: 'default', name: '원장', kind: 'owner', reportsRole: null }, storedOf(null), showHidden),
          ...devices.map((device) => {
            const reportsRole = reportsRoleOf(device.reports_role);
            return buildSettingsSeat(
              { key: device.id, name: device.name, kind: deviceKind(false, reportsRole), reportsRole },
              storedOf(device.id),
              showHidden,
            );
          }),
        ],
      };
    });
  });

  app.put('/api/nav/config/:key', async (req) => {
    const auth = requireAuth(req, ['owner']);
    const { key } = parse(z.object({ key: z.string().min(1).max(80) }), req.params);
    const body = parse(saveBody, req.body);
    let isDefault = key === 'default';
    if (!isDefault && !uuid.safeParse(key).success) throw badRequest('좌석을 찾을 수 없습니다.');
    return inTx(db, dbContext(req), async (trx) => {
      let reportsRole: ReportsRole | null = null;
      let deviceId: string | null = null;
      if (!isDefault) {
        const device = await trx
          .selectFrom('core.device')
          .select(['id', 'name', 'purpose', 'location', 'reports_role'])
          .where('id', '=', key)
          .where('revoked_at', 'is', null)
          .executeTakeFirst();
        if (!device) throw badRequest('좌석을 찾을 수 없습니다.');
        if (isOwnerOfficeDevice(device)) {
          isDefault = true;
        } else {
          deviceId = device.id;
          reportsRole = reportsRoleOf(device.reports_role);
        }
      }
      const previous = await readNav(trx, deviceId);
      const kind = deviceKind(isDefault, reportsRole);
      const known = new Set(NAV_ITEMS.map((item) => item.id));
      const saved = clampConfig(
        body,
        kind,
        reportsRole,
        showHidden,
        (previous?.items ?? []).filter((item) => !known.has(item.id)),
      );
      const itemsJson = JSON.stringify(saved.items);
      const existingQuery = trx.selectFrom('core.nav_config').select('id');
      const existing = deviceId
        ? await existingQuery.where('device_id', '=', deviceId).executeTakeFirst()
        : await existingQuery.where('device_id', 'is', null).executeTakeFirst();
      if (existing) {
        await trx
          .updateTable('core.nav_config')
          .set({
            items: sql`${itemsJson}::jsonb`,
            landing_id: saved.landingId,
            updated_at: deps.clock(),
            updated_by: auth.accountId,
          })
          .where('id', '=', existing.id)
          .execute();
      } else {
        await trx
          .insertInto('core.nav_config')
          .values({
            device_id: deviceId,
            items: sql`${itemsJson}::jsonb`,
            landing_id: saved.landingId,
            updated_at: deps.clock(),
            updated_by: auth.accountId,
          })
          .execute();
      }
      await logAccess(trx, 'setting_changed', deviceId ? `nav:${deviceId}` : 'nav:default', {
        landingId: saved.landingId,
        items: saved.items,
      });
      return buildSettingsSeat(
        { key: isDefault ? 'default' : key, name: isDefault ? '원장' : key, kind, reportsRole },
        { items: saved.items, landingId: saved.landingId },
        showHidden,
      );
    });
  });

  app.get('/api/nav/settings', async (req) => {
    requireAuth(req, ['owner']);
    return { rows: SETTINGS_ROWS };
  });
}
