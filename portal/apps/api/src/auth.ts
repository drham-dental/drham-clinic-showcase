// 기기 확인·세션·로그인 검증 (ToDo 4.2·4.4, Concept §3·§8.3, 부록 B3).
//
// 모든 /api 요청: ① 업무망 IP(설정 시) ② 등록된 기기 쿠키 ③ (있으면) 세션 쿠키 순서로 확인한다.
// 등록되지 않은 기기는 "등록되지 않은 기기" 응답만 받는다(P1). 세션은 서버에 저장하고, 기기 종류별 무조작 시간을
// 서버에서도 강제한다(P6 — 설정 auto_logout_seconds, 원장이 설정 화면에서 조절). 기본값(2026-10-24 원장 결정, 0019):
// 원장실·데스크 0(자동 로그아웃 없음), 진료실·체어 PC 개인 로그인 60초, 출퇴근 태블릿 60초.
// 최대 수명: 원장 계정이 원장실 기기(owner)에서 로그인한 세션만 로그아웃·세션 취소까지(OWNER_DEVICE_SESSION_DAYS, 2026-10-31·11-26 원장 결정),
// 그 밖의 모든 세션(다른 기기의 원장 로그인 포함)은 12시간(SESSION_MAX_HOURS).
// 비밀번호·PIN·OTP가 바뀌면 그 요청의 세션만 남기고 같은 계정의 다른 세션은 DB가 끝낸다(0050). 원장 설정에 "다른 모든 기기에서 로그아웃".
//
// 접속 주소(req.ip): 운영은 Caddy 한 곳(config.trustedProxies, compose 의 고정 주소)이 보낸 X-Forwarded-For 만 믿는다.
// 그 밖의 곳이 보낸 X-Forwarded-For 는 무시한다 — 업무망 확인·시도 제한·접속 기록이 위조 헤더로 바뀌지 않게(리뷰 수정 1차 PR-1).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { randomToken, tokenDigest, verifySecret } from '@dental/security';
import type { AppConfig } from './config.ts';
import type { LiveBus } from './live.ts';
import { inTx, type Db, type DbContext, type DbRole, type Trx } from './db/index.ts';
import { ApiError, forbidden } from './errors.ts';
import { clearCookie, DEVICE_COOKIE, ipAllowed, readCookie, SESSION_COOKIE, setCookie } from './http.ts';

export type Role = 'owner' | 'desk' | 'staff';
/** kiosk=출퇴근 태블릿, desk=데스크 PC, owner=원장 PC, station=진료실·체어 공용 PC(ToDo 4.13), display=대기실 TV(표시 전용, 2026-10-22) */
export type DevicePurpose = 'kiosk' | 'desk' | 'owner' | 'station' | 'display';

/** 수술일정과 기공장부를 여는 좌석. 계정 역할이 아니다. 체어는 NULL(기공장부만, 역할 staff 로). */
export type DeviceReportsRole = 'lab' | 'desk' | 'staff';

export function deviceReportsRole(value: string | null | undefined): DeviceReportsRole | null {
  return value === 'lab' || value === 'desk' || value === 'staff' ? value : null;
}

export interface DeviceInfo {
  id: string;
  name: string;
  purpose: DevicePurpose;
  /** station 기기의 자리(예: '체어 5') */
  location: string | null;
  /** NULL이면 수술일정을 열지 않는다. 자리 기기면 기공장부는 연다. 화면·/api/auth/me 에 나간다. 토큰은 넣지 않는다. */
  reportsRole: DeviceReportsRole | null;
}

export interface AuthInfo {
  sessionId: string;
  accountId: string;
  role: Role;
  staffId: string | null;
  loginId: string | null;
  /** 원장: 첫 설치 3단계를 마쳤는지(ToDo 4.3). 데스크: 원장이 정해 준 첫 비밀번호를 바꿨는지 */
  setupComplete: boolean;
  /** 직원: 원장이 정해 준 첫 PIN(또는 초기화한 PIN) 그대로 — 본인 PIN으로 바꾸기 전까지 PIN 변경만 쓸 수 있다(2026-10-28 원장님) */
  pinChangeRequired: boolean;
}

/** 첫 PIN 상태의 직원 세션이 쓸 수 있는 /api 경로. 나머지는 409 pin_change_required.
 *  /api/kiosk·/api/device는 세션이 아니라 기기·PIN·QR로 동작하므로(출퇴근) 막지 않는다. */
export const PIN_CHANGE_OPEN = ['/api/account/pin', '/api/auth/me', '/api/auth/logout', '/api/auth/staff', '/api/auth/login'];
const PIN_CHANGE_OPEN_PREFIX = ['/api/kiosk/', '/api/device/'];

export function pinChangeError(): ApiError {
  return new ApiError(409, 'pin_change_required', '처음 받은 PIN을 먼저 본인 PIN으로 바꿔 주세요.');
}

declare module 'fastify' {
  interface FastifyRequest {
    device: DeviceInfo | null;
    auth: AuthInfo | null;
    /** 세션이 만료돼 쿠키를 지운 뒤. /portal/nav/summary 만 401 대신 다시 로그인 힌트를 준다 */
    sessionExpired: boolean;
  }
}

export interface AppDeps {
  db: Db;
  config: AppConfig;
  clock: () => Date;
  /** 대기 순번·출퇴근이 바뀔 때 화면으로 넘기는 알림. 없으면 그 경로는 조용히 연결만 된다. */
  live?: LiveBus;
}

export const LOCK_AFTER_FAILURES = 5;
export const OWNER_LOCK_MINUTES = 15;
const SESSION_MAX_HOURS = 12;
const DEVICE_COOKIE_DAYS = 3650;
/** 원장실 기기(owner)에서 원장 로그인: 로그아웃·세션 취소 전까지 유지(2026-10-31 원장 결정) */
export const OWNER_DEVICE_SESSION_DAYS = 3650;

const ROLE_DB: Record<Role, DbRole> = { owner: 'r_owner', desk: 'r_desk', staff: 'r_staff' };

/** 이 요청 사용자의 DB 문맥(역할·계정·직원·기기) */
export function dbContext(req: FastifyRequest): DbContext {
  return {
    role: req.auth ? ROLE_DB[req.auth.role] : null,
    accountId: req.auth?.accountId ?? null,
    staffId: req.auth?.staffId ?? null,
    deviceId: req.device?.id ?? null,
    sessionId: req.auth?.sessionId ?? null,
  };
}

/** 로그인한 사용자만. roles를 주면 그 역할만. 원장은 첫 설치를 마쳐야 함(allowSetup이면 예외) */
export function requireAuth(req: FastifyRequest, roles?: Role[], opts: { allowSetup?: boolean } = {}): AuthInfo {
  const a = req.auth;
  if (!a) throw new ApiError(401, 'login_required', '로그인이 필요합니다.');
  if (roles && !roles.includes(a.role)) throw forbidden();
  if (!a.setupComplete && !opts.allowSetup) {
    throw a.role === 'owner'
      ? new ApiError(403, 'setup_required', '처음 오셨네요. 보안 설정 3단계(비밀번호 변경·OTP 등록·복구 코드)를 먼저 마쳐 주세요.')
      : new ApiError(403, 'password_change_required', '처음 받은 비밀번호를 먼저 바꿔 주세요.');
  }
  return a;
}

export function requireDevice(req: FastifyRequest, purposes?: DevicePurpose[]): DeviceInfo {
  const d = req.device;
  if (!d) throw new ApiError(403, 'unregistered_device', '등록되지 않은 기기입니다. 원장님께 기기 등록을 요청하세요.');
  if (purposes && !purposes.includes(d.purpose)) throw forbidden('이 기기에서는 쓸 수 없는 기능입니다.');
  return d;
}

export async function logAccess(trx: Trx, event: string, target: string | null = null, detail: Record<string, unknown> = {}): Promise<void> {
  await sql`SELECT ops.log_access(${event}, ${target}, ${JSON.stringify(detail)}::jsonb)`.execute(trx);
}

function sameOrigin(origin: string, host: string | undefined): boolean {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * 무조작 자동 로그아웃(초). 0 = 없음. 판단은 DB 함수 core.idle_seconds_for 한 곳(메신저 세션 확인 session_introspect 와 같은 규칙, 0052).
 * - 개인 직원 로그인(role staff): 출퇴근 태블릿 말고 **모든 자리**에서 '개인 로그인' 시간(설정 station 칸, 0이면 60초) — 정리안 D.
 * - 원장·데스크 공용 계정: 그 자리(기기 용도) 설정값(기본 원장실·데스크 0).
 * 화면 타이머(App.tsx)는 /api/auth/me 의 idleSeconds 로 같은 값을 쓴다.
 */
export async function idleSeconds(trx: Trx, purpose: DevicePurpose, role: Role | null): Promise<number> {
  const r = await sql<{ secs: number }>`SELECT core.idle_seconds_for(${purpose}, ${role ?? ''}) AS secs`.execute(trx);
  return Number(r.rows[0]?.secs ?? 0);
}

/** 대기실 TV가 쓸 수 있는 경로(방법, 경로). 로그아웃은 미리보기에서 기기를 바꿀 때 화면이 부르므로 허용(세션이 없어 아무 일도 안 함) */
const DISPLAY_ALLOWED: [string, string][] = [
  ['GET', '/api/auth/me'],
  ['GET', '/api/display/queue'],
  ['GET', '/api/display/events'],
  ['POST', '/api/auth/logout'],
];

/** 요청마다 기기·세션을 확인하는 훅을 단다. 예외 경로: /health, 기기 등록 */
export function registerAuthHooks(app: FastifyInstance, deps: AppDeps): void {
  const { db, config, clock } = deps;
  app.decorateRequest('device', null);
  app.decorateRequest('auth', null);
  app.decorateRequest('sessionExpired', false);

  app.addHook('onRequest', async (req, reply) => {
    const pathOnly = req.url.split('?')[0] ?? '';
    const portalMenu = req.method === 'GET' && (pathOnly === '/portal/nav/menu' || pathOnly === '/portal/nav/summary' || pathOnly === '/portal/api/leave/pending-count');
    if (!req.url.startsWith('/api/') && !portalMenu) return;
    if (!ipAllowed(req.ip, config.lanCidrs)) {
      throw new ApiError(403, 'outside_lan', '병원 업무망에서만 접속할 수 있습니다.');
    }
    // 다른 사이트에서 보낸 쓰기 요청 거부(쿠키는 SameSite=Strict라 보통 붙지 않지만 한 번 더 막는다)
    const origin = req.headers.origin;
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin && !sameOrigin(origin, req.headers.host)) {
      throw new ApiError(403, 'cross_origin', '다른 사이트에서 보낸 요청은 받지 않습니다.');
    }
    if (req.url.startsWith('/api/device/enroll')) return;
    // 미리보기 전용(운영에는 경로 자체가 없음): 이 브라우저를 미리보기 기기로 등록하는 안내
    if (config.mode === 'preview' && (req.url.startsWith('/api/preview/enroll') || req.url.startsWith('/api/preview/info'))) return;

    const deviceToken = readCookie(req, DEVICE_COOKIE);
    const device = deviceToken
      ? await db
          .selectFrom('core.device')
          .select(['id', 'name', 'purpose', 'location', 'reports_role'])
          .where('token_hash', '=', tokenDigest(config.secrets.DEVICE_TOKEN_KEY, deviceToken))
          .where('revoked_at', 'is', null)
          .executeTakeFirst()
      : undefined;
    if (!device) {
      await inTx(db, { role: null }, (trx) => logAccess(trx, 'unregistered_device', req.url.split('?')[0]!, { ip: req.ip }));
      // 보고서 문은 단언을 만들지 않고 원장 로그인으로 보낸다. 기기 쿠키가 없어도 보고서 내용은 없다.
      if (req.url.split('?')[0] === '/api/reports/gate') return;
      throw new ApiError(403, 'unregistered_device', '등록되지 않은 기기입니다. 원장님께 기기 등록을 요청하세요.');
    }
    req.device = {
      id: device.id,
      name: device.name,
      purpose: device.purpose as DevicePurpose,
      location: device.location,
      reportsRole: deviceReportsRole(device.reports_role),
    };
    // 대기실 TV(display): 표시 전용 — 로그인·입력 없음. 허용된 몇 경로 말고는 모두 거부(새 경로가 생겨도 기본은 막힘)
    if (device.purpose === 'display') {
      const path = req.url.split('?')[0]!;
      const menu = path === '/portal/nav/menu';
      if (!menu && !DISPLAY_ALLOWED.some(([m, p]) => m === req.method && path === p)) {
        throw new ApiError(403, 'display_read_only', '대기실 TV는 표시 전용 기기라 로그인이나 입력을 할 수 없습니다.');
      }
      if (!menu) return;
    }

    const sessionToken = readCookie(req, SESSION_COOKIE);
    if (!sessionToken) return;
    const now = clock();
    const found = await inTx(db, { role: null }, async (trx) => {
      const s = await trx
        .selectFrom('core.session as s')
        .innerJoin('core.account as a', 'a.id', 's.account_id')
        .select([
          's.id', 's.device_id', 's.last_seen_at', 's.expires_at', 's.revoked_at',
          'a.id as account_id', 'a.role', 'a.staff_id', 'a.login_id', 'a.disabled_at', 'a.locked_at', 'a.locked_until', 'a.setup_completed_at', 'a.must_change_password', 'a.pin_is_initial',
        ])
        .where('s.token_hash', '=', tokenDigest(config.secrets.SESSION_SECRET, sessionToken))
        .executeTakeFirst();
      if (!s || s.revoked_at || s.device_id !== device.id) return null;
      const idle = await idleSeconds(trx, req.device!.purpose, s.role as Role);
      const staffActive = s.staff_id
        ? await trx.selectFrom('core.staff_names').select('status').where('id', '=', s.staff_id).executeTakeFirst()
        : { status: 'active' };
      const idleOver = idle > 0 && now.getTime() - new Date(s.last_seen_at).getTime() > idle * 1000;
      const expired = idleOver || now > new Date(s.expires_at);
      const blocked = s.disabled_at || s.locked_at || (s.locked_until && new Date(s.locked_until) > now) || staffActive?.status !== 'active';
      if (expired || blocked) {
        await trx.updateTable('core.session').set({ revoked_at: now }).where('id', '=', s.id).execute();
        return { expired: true as const };
      }
      await trx.updateTable('core.session').set({ last_seen_at: now }).where('id', '=', s.id).execute();
      return { expired: false as const, s };
    });
    if (!found) return;
    if (found.expired) {
      clearCookie(reply, SESSION_COOKIE);
      // 요약 줄은 401로 사라지지 않게 힌트만 받는다. 승인 대기 건수는 예전처럼 401(메신저 0.2.20이 그걸로 '포털 다시 로그인'을 연다).
      if (pathOnly === '/portal/nav/summary') {
        req.sessionExpired = true;
        return;
      }
      throw new ApiError(401, 'session_expired', '오래 사용하지 않아 자동으로 로그아웃되었습니다. 다시 로그인해 주세요.');
    }
    const s = found.s;
    req.auth = {
      sessionId: s.id,
      accountId: s.account_id,
      role: s.role as Role,
      staffId: s.staff_id,
      loginId: s.login_id,
      setupComplete: s.role === 'owner' ? s.setup_completed_at !== null : s.role === 'desk' ? !s.must_change_password : true,
      pinChangeRequired: s.role === 'staff' && s.pin_is_initial,
    };
    if (req.auth.pinChangeRequired) {
      const path = req.url.split('?')[0]!;
      // 지정 좌석의 수술일정, 자리 기기의 기공장부는 첫 PIN이 아니라 기기에서 연다.
      const place = req.device?.purpose === 'station' || req.device?.purpose === 'desk' || req.device?.purpose === 'owner';
      const deviceGate = path === '/api/reports/gate' && !!req.device && (!!req.device.reportsRole || place);
      const navMenu = path === '/portal/nav/menu' || path === '/portal/nav/summary' || path === '/portal/api/leave/pending-count';
      if (!deviceGate && !navMenu && !PIN_CHANGE_OPEN.includes(path) && !PIN_CHANGE_OPEN_PREFIX.some((x) => path.startsWith(x))) throw pinChangeError();
    }
  });
}

/** 새 세션을 만들고 쿠키를 붙인다 */
export async function startSession(trx: Trx, deps: AppDeps, reply: FastifyReply, accountId: string, deviceId: string): Promise<void> {
  const token = randomToken();
  const now = deps.clock();
  const [acc, dev] = await Promise.all([
    trx.selectFrom('core.account').select('role').where('id', '=', accountId).executeTakeFirst(),
    trx.selectFrom('core.device').select('purpose').where('id', '=', deviceId).executeTakeFirst(),
  ]);
  const persistent = acc?.role === 'owner' && dev?.purpose === 'owner';
  const lifetimeSec = persistent ? OWNER_DEVICE_SESSION_DAYS * 86400 : SESSION_MAX_HOURS * 3600;
  await trx
    .insertInto('core.session')
    .values({
      token_hash: tokenDigest(deps.config.secrets.SESSION_SECRET, token),
      account_id: accountId,
      device_id: deviceId,
      created_at: now,
      last_seen_at: now,
      expires_at: new Date(now.getTime() + lifetimeSec * 1000),
    })
    .execute();
  setCookie(reply, SESSION_COOKIE, token, lifetimeSec);
}

export function setDeviceCookie(reply: FastifyReply, token: string): void {
  setCookie(reply, DEVICE_COOKIE, token, DEVICE_COOKIE_DAYS * 86400);
}

export interface StaffAccount {
  accountId: string;
  staffId: string;
  name: string;
  pinIsInitial: boolean;
}

/**
 * 직원 PIN 확인(로그인·키오스크 PIN 출퇴근·휴게 미사용 요청 공통).
 * 5회 연속 실패하면 잠그고 원장만 푼다(P5). 퇴사 등으로 비활성인 계정은 거부(P15).
 */
export async function verifyStaffPin(deps: AppDeps, deviceId: string, staffId: string, pin: string): Promise<StaffAccount> {
  // 실패 횟수·잠금은 반드시 저장(커밋)한 뒤에 오류를 낸다. 트랜잭션 안에서 던지면 횟수가 되돌아간다.
  const outcome = await inTx(deps.db, { role: null, deviceId }, async (trx): Promise<StaffAccount | ApiError> => {
    const acc = await trx
      .selectFrom('core.account as a')
      .innerJoin('core.staff_names as s', 's.id', 'a.staff_id')
      .select(['a.id', 'a.staff_id', 'a.pin_hash', 'a.failed_attempts', 'a.locked_at', 'a.pin_is_initial', 's.name', 's.status'])
      .where('a.role', '=', 'staff')
      .where('a.staff_id', '=', staffId)
      .where('a.disabled_at', 'is', null)
      .forUpdate('a')
      .executeTakeFirst();
    if (!acc || acc.status !== 'active') {
      await logAccess(trx, 'login_failed', `staff:${staffId}`, { reason: 'inactive_or_unknown' });
      return new ApiError(401, 'login_failed', '사용할 수 없는 계정입니다. 원장님께 문의하세요.');
    }
    if (acc.locked_at) {
      return new ApiError(423, 'locked', 'PIN을 5번 잘못 입력해 잠겼습니다. 원장님께 잠금 해제를 요청하세요.');
    }
    await sql`SELECT set_config('app.account_id', ${acc.id}, true)`.execute(trx);
    if (!(await verifySecret(acc.pin_hash, pin))) {
      const failed = acc.failed_attempts + 1;
      const lock = failed >= LOCK_AFTER_FAILURES;
      await trx
        .updateTable('core.account')
        .set({ failed_attempts: failed, locked_at: lock ? deps.clock() : null })
        .where('id', '=', acc.id)
        .execute();
      await logAccess(trx, lock ? 'account_locked' : 'login_failed', `account:${acc.id}`, { attempts: failed });
      if (lock) return new ApiError(423, 'locked', 'PIN을 5번 잘못 입력해 잠겼습니다. 원장님께 잠금 해제를 요청하세요.');
      return new ApiError(401, 'login_failed', `PIN이 맞지 않습니다 · ${failed}/${LOCK_AFTER_FAILURES}회 (5회 틀리면 잠깁니다)`, {
        attempts: failed,
      });
    }
    if (acc.failed_attempts > 0) await trx.updateTable('core.account').set({ failed_attempts: 0 }).where('id', '=', acc.id).execute();
    return { accountId: acc.id, staffId: acc.staff_id!, name: acc.name ?? '', pinIsInitial: acc.pin_is_initial };
  });
  if (outcome instanceof ApiError) throw outcome;
  return outcome;
}

/** 한 기기에서 PIN 을 틀려도 되는 횟수(10분). 직원별 5회 잠금과 별개 — 여러 직원을 번갈아 고르며 맞혀 보는 것을 막는다 */
export const DEVICE_PIN_FAILS = 10;
export const DEVICE_PIN_WINDOW_MS = 10 * 60_000;

/** verifyStaffPin + 기기별 틀린 횟수 제한. 한도를 넘은 기기는 맞는 PIN 이어도 10분 동안 429 too_many_attempts */
export async function verifyStaffPinOnDevice(
  deps: AppDeps,
  limiter: { check(key: string): void; fail(key: string): void },
  deviceId: string,
  staffId: string,
  pin: string,
): Promise<StaffAccount> {
  limiter.check(deviceId);
  try {
    return await verifyStaffPin(deps, deviceId, staffId, pin);
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'login_failed' || e.code === 'locked')) limiter.fail(deviceId);
    throw e;
  }
}

export function roleDb(role: Role): DbRole {
  return ROLE_DB[role];
}
