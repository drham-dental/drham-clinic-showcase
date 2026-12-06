// 기기 관리(원장 전용, ToDo 4.4·4.13): 등록된 기기 목록, 새 기기 등록 코드 만들기(공용 PC는 위치 포함), 이름·위치 바꾸기, 등록 해제.
import type { FastifyInstance } from 'fastify';
import { dbContext, logAccess, requireAuth, type AppDeps, type DevicePurpose } from '../auth.ts';
import { inTx } from '../db/index.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { createEnrollmentCode, LOCATION_REQUIRED, LOCATION_REQUIRED_MESSAGE, PLACE_PURPOSES, placeLocationTaken } from '../services/devices.ts';
import { parse, uuid, z } from '../validate.ts';

const location = z.string().trim().min(1).max(40);
function chairList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}
const locationTaken = () =>
  conflict('location_taken', '이미 다른 기기가 쓰는 자리(위치)입니다. 다른 이름을 적거나, 그 기기를 먼저 해제하세요.');

export function registerDeviceRoutes(app: FastifyInstance, deps: AppDeps): void {
  const { db, config, clock } = deps;

  app.get('/api/devices', async (req) => {
    requireAuth(req, ['owner']);
    return inTx(db, dbContext(req), async (trx) => ({
      current: req.device!.id,
      devices: await trx
        .selectFrom('core.device')
        .select(['id', 'name', 'purpose', 'location', 'reports_role', 'registered_at', 'revoked_at'])
        .orderBy('registered_at')
        .execute(),
      // 메신저가 체어 PC로 알아보는 자리 이름(todo_setting chairs, 0032 뷰). 자리 이름이 이 중 하나와 똑같아야 함
      chairs: chairList((await trx.selectFrom('messenger.v_chair_names').select('chairs').executeTakeFirst())?.chairs),
    }));
  });

  /** 새 기기 등록 코드(일회용, 24시간). 코드 원문은 이 응답에서 한 번만 보인다 */
  app.post('/api/devices/enrollment-codes', async (req) => {
    requireAuth(req, ['owner']);
    const body = parse(z.object({ purpose: z.enum(['kiosk', 'desk', 'owner', 'station', 'display']), location: location.optional() }), req.body);
    if (LOCATION_REQUIRED.includes(body.purpose) && !body.location) throw badRequest(LOCATION_REQUIRED_MESSAGE);
    return inTx(db, dbContext(req), async (trx) => {
      // 자리(station·desk·owner) 위치는 하나씩(0020) — 코드를 주기 전에 미리 알려 준다(등록·위치 바꾸기는 DB 고유 인덱스가 막음)
      if (body.location && PLACE_PURPOSES.includes(body.purpose) && (await placeLocationTaken(trx, body.location))) throw locationTaken();
      return createEnrollmentCode(trx, config, body.purpose, clock(), undefined, body.location ?? null);
    });
  });

  /** 이름·위치 바꾸기(공용 PC를 다른 체어로 옮겼을 때 등) */
  app.patch('/api/devices/:id', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(40).optional(),
        location: location.nullable().optional(),
        reportsRole: z.enum(['lab', 'desk', 'staff']).nullable().optional(),
      }),
      req.body,
    );
    return inTx(db, dbContext(req), async (trx) => {
      const before = await trx.selectFrom('core.device').select(['name', 'location', 'purpose', 'reports_role']).where('id', '=', id).executeTakeFirst();
      if (!before) throw notFound('기기');
      if (body.location === null && LOCATION_REQUIRED.includes(before.purpose as DevicePurpose)) throw badRequest(LOCATION_REQUIRED_MESSAGE);
      const r = await trx
        .updateTable('core.device')
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.location !== undefined ? { location: body.location } : {}),
          ...(body.reportsRole !== undefined ? { reports_role: body.reportsRole } : {}),
        })
        .where('id', '=', id)
        .returning(['id', 'name', 'purpose', 'location', 'reports_role'])
        .executeTakeFirst();
      if (!r) throw notFound('기기');
      // 바꾼 내용은 접속 기록에(이름·자리·수술일정 각각, 실제로 바뀐 것만)
      if (r.name !== before.name) await logAccess(trx, 'setting_changed', `device:${id}`, { what: 'device.name', from: before.name, to: r.name });
      if (r.location !== before.location) await logAccess(trx, 'setting_changed', `device:${id}`, { what: 'device.location', from: before.location, to: r.location });
      if (r.reports_role !== before.reports_role) {
        await logAccess(trx, 'setting_changed', `device:${id}`, { what: 'device.reports_role', from: before.reports_role, to: r.reports_role });
      }
      return { device: r };
    });
  });

  app.post('/api/devices/:id/revoke', async (req) => {
    requireAuth(req, ['owner']);
    const { id } = parse(z.object({ id: uuid }), req.params);
    if (id === req.device!.id) throw conflict('current_device', '지금 쓰고 있는 기기는 해제할 수 없습니다. 다른 원장 기기에서 해제하세요.');
    await inTx(db, dbContext(req), async (trx) => {
      const now = clock();
      const r = await trx.updateTable('core.device').set({ revoked_at: now }).where('id', '=', id).where('revoked_at', 'is', null).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) throw notFound('사용 중인 기기');
      await trx.updateTable('core.session').set({ revoked_at: now }).where('device_id', '=', id).where('revoked_at', 'is', null).execute();
      await logAccess(trx, 'device_revoked', `device:${id}`);
    });
    return { ok: true };
  });
}
