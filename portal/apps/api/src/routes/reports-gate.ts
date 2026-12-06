// /reports 문. Caddy forward_auth가 보고서 요청마다 여기를 부른다.
// 원장 세션은 예전과 같다(계정 id + 세션 id, role owner). 기공장부도 여기 든다.
// 지정 좌석(reports_role)은 원장 세션이 없을 때 수술일정과 기공장부 허용 주소만 연다.
// 그 단언의 sub는 기기 id, sid는 기기 자격으로 정한 고정 uuid, role은 좌석 값이다.
// 직원 세션이 있어도 그 좌석의 역할·sub·sid는 바꾸지 않는다.
// 직원·데스크 로그인(좌석 역할 없음)과 로그인 없는 자리 기기(station·desk·owner)는
// 기공장부만 연다. 체어는 role staff 를 그 주소에만 받는다. 비원장 POST 는 /reports/api/lab-ledger/check, /note, /fixture(와 그 아래)다. 내보내기·수술일정·경영은 없다.
// 오늘 예약은 GET /reports/api/today-appointments 한 주소만. 데스크·직원·체어(staff)가 연다. 기공 좌석은 열지 않는다. 다른 메서드는 원장만.
// 대기실 TV·출퇴근 태블릿은 기공장부와 오늘 예약을 열지 않는다. 그 밖은 원장만.
// 세션이 없는 일반 기기는 원장 로그인으로 보내고, 허용 밖 주소는 403.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireAuth, type AppDeps, type DevicePurpose } from '../auth.ts';
import { ApiError, forbidden } from '../errors.ts';
import {
  deviceReportsSid,
  issueReportsAssertion,
  labLedgerReportsAllowed,
  reportsTarget,
  surgeryReportsAllowed,
  todayAppointmentsReportsAllowed,
  type ReportsAssertionRole,
} from '../reports-assertion.ts';
import { PLACE_PURPOSES } from '../services/devices.ts';

const SCREEN_PURPOSES: readonly DevicePurpose[] = ['display', 'kiosk'];

export function registerReportsGateRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.all('/api/reports/gate', async (req, reply) => {
    const target = readTarget(req);
    if (req.auth?.role === 'owner') {
      const auth = requireAuth(req, ['owner']);
      if (!target) throw new ApiError(400, 'bad_reports_target', '보고서 주소가 올바르지 않습니다.');
      return sendAssertion(reply, deps, {
        sub: auth.accountId,
        sid: auth.sessionId,
        role: 'owner',
        method: target.method,
        path: target.path,
      });
    }
    const device = req.device;
    const seat = device?.reportsRole ?? null;
    const screen = !!device && SCREEN_PURPOSES.includes(device.purpose);
    // 출퇴근 태블릿에 좌석 역할이 있으면 수술일정은 예전과 같다. 기공장부는 태블릿·TV에 주지 않는다.
    if (seat && device && target && device.purpose !== 'display' && surgeryReportsAllowed(target.method, target.path)) {
      return sendAssertion(reply, deps, {
        sub: device.id,
        sid: await deviceAuthSid(deps, device.id),
        role: seat,
        method: target.method,
        path: target.path,
      });
    }
    if (device && target && !screen && labLedgerReportsAllowed(target.method, target.path)) {
      if (seat) {
        return sendAssertion(reply, deps, {
          sub: device.id,
          sid: await deviceAuthSid(deps, device.id),
          role: seat,
          method: target.method,
          path: target.path,
        });
      }
      if (req.auth?.role === 'staff' || req.auth?.role === 'desk') {
        const auth = requireAuth(req, ['staff', 'desk']);
        const role: ReportsAssertionRole = auth.role === 'desk' ? 'desk' : 'staff';
        return sendAssertion(reply, deps, {
          sub: auth.accountId,
          sid: auth.sessionId,
          role,
          method: target.method,
          path: target.path,
        });
      }
      if (!req.auth && (PLACE_PURPOSES as readonly DevicePurpose[]).includes(device.purpose)) {
        return sendAssertion(reply, deps, {
          sub: device.id,
          sid: await deviceAuthSid(deps, device.id),
          role: 'staff',
          method: target.method,
          path: target.path,
        });
      }
    }
    // 오늘 예약은 기공장부와 같은 자리 규칙(체어 = staff)이되, 기공 좌석과 태블릿·TV는 빼고 GET 한 주소만.
    if (device && target && !screen && seat !== 'lab' && todayAppointmentsReportsAllowed(target.method, target.path)) {
      if (seat === 'desk' || seat === 'staff') {
        return sendAssertion(reply, deps, {
          sub: device.id,
          sid: await deviceAuthSid(deps, device.id),
          role: seat,
          method: target.method,
          path: target.path,
        });
      }
      if (req.auth?.role === 'staff' || req.auth?.role === 'desk') {
        const auth = requireAuth(req, ['staff', 'desk']);
        const role: ReportsAssertionRole = auth.role === 'desk' ? 'desk' : 'staff';
        return sendAssertion(reply, deps, {
          sub: auth.accountId,
          sid: auth.sessionId,
          role,
          method: target.method,
          path: target.path,
        });
      }
      if (!req.auth && (PLACE_PURPOSES as readonly DevicePurpose[]).includes(device.purpose)) {
        return sendAssertion(reply, deps, {
          sub: device.id,
          sid: await deviceAuthSid(deps, device.id),
          role: 'staff',
          method: target.method,
          path: target.path,
        });
      }
    }
    if (!req.auth) {
      if (seat) throw forbidden();
      return reply.code(302).header('Location', loginLocation(target?.path)).header('Cache-Control', 'no-store').send();
    }
    requireAuth(req, ['owner']);
    throw forbidden();
  });
}

function sendAssertion(
  reply: FastifyReply,
  deps: AppDeps,
  claims: { sub: string; sid: string; role: ReportsAssertionRole; method: string; path: string },
) {
  const token = issueReportsAssertion(reportsKey(deps), { ...claims, now: nowSec(deps) });
  return reply.code(204).header('X-Dental-Reports-Assertion', token).header('Cache-Control', 'no-store').send();
}

function reportsKey(deps: AppDeps): string {
  const key = deps.config.reportsAssertionKey;
  if (!key) throw new ApiError(503, 'reports_unavailable', '보고서를 지금 열 수 없습니다.');
  return key;
}

function nowSec(deps: AppDeps): number {
  return Math.floor(deps.clock().getTime() / 1000);
}

/** 활성 기기의 토큰 해시로 sid를 만든다. 해시는 응답·로그에 넣지 않는다. */
async function deviceAuthSid(deps: AppDeps, deviceId: string): Promise<string> {
  const row = await deps.db
    .selectFrom('core.device')
    .select('token_hash')
    .where('id', '=', deviceId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  if (!row) throw forbidden();
  return deviceReportsSid(deviceId, row.token_hash);
}

function headerText(req: FastifyRequest, name: string): string | null {
  const value = req.headers[name];
  if (typeof value !== 'string') return null;
  if (value.length > 4096 || value.includes('\n') || value.includes('\r')) return null;
  return value;
}

function readTarget(req: FastifyRequest): { method: string; path: string } | null {
  const method = headerText(req, 'x-dental-reports-method');
  const path = headerText(req, 'x-dental-reports-path');
  if (!method || !path) return null;
  return reportsTarget(method, path);
}

function loginLocation(path: string | undefined): string {
  const next = path && reportsTarget('GET', path) ? path : '/reports/';
  return `/admin/login?next=${encodeURIComponent(next)}`;
}
