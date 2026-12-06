// 기기 확인·세션·로그인 검증 (ToDo 4.2·4.4, Concept §3·§8.3, 부록 B3).
//
// 모든 /api 요청: ① 업무망 IP(설정 시) ② 등록된 기기 쿠키 ③ (있으면) 세션 쿠키 순서로 확인한다.
// 등록되지 않은 기기는 "등록되지 않은 기기" 응답만 받는다(P1). 세션은 서버에 저장하고, 기기 종류별 무조작 시간을
// 서버에서도 강제한다(P6: 공용 60초, 데스크 5분, 원장 10분 — 설정 auto_logout_seconds).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { randomToken, tokenDigest, verifySecret } from '@dental/security';
import type { AppConfig } from './config.ts';
import { inTx, type Db, type DbContext, type DbRole, type Trx } from './db/index.ts';
import { ApiError, forbidden } from './errors.ts';
import { clearCookie, DEVICE_COOKIE, ipAllowed, readCookie, SESSION_COOKIE, setCookie } from './http.ts';

export type Role = 'owner' | 'desk' | 'staff';
/** kiosk=출퇴근 태블릿, desk=데스크 PC, owner=원장 PC, station=진료실·체어 공용 PC(ToDo 4.13), display=대기실 TV(표시 전용, 2026-10-22) */
export type DevicePurpose = 'kiosk' | 'desk' | 'owner' | 'station' | 'display';

export interface DeviceInfo {
  id: string;
  name: string;
  purpose: DevicePurpose;
  /** station 기기의 자리(예: '체어 5') */
  location: string | null;
}

export interface AuthInfo {
  sessionId: string;
  accountId: string;
  role: Role;
  staffId: string | null;
  loginId: string | null;
  /** 원장: 첫 설치 3단계를 마쳤는지(ToDo 4.3). 데스크: 원장이 정해 준 첫 비밀번호를 바꿨는지 */
  setupComplete: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    device: DeviceInfo | null;
    auth: AuthInfo | null;
  }
}

export interface AppDeps {
  db: Db;
  config: AppConfig;
  clock: () => Date;
}

export const LOCK_AFTER_FAILURES = 5;
export const OWNER_LOCK_MINUTES = 15;
const SESSION_MAX_HOURS = 12;
const DEVICE_COOKIE_DAYS = 3650;
const DEFAULT_IDLE = { kiosk: 60, desk: 300, owner: 600, station: 60, display: 60 } as const;

const ROLE_DB: Record<Role, DbRole> = { owner: 'r_owner', desk: 'r_desk', staff: 'r_staff' };

/** 이 요청 사용자의 DB 문맥(역할·계정·직원·기기) */
export function dbContext(req: FastifyRequest): DbContext {
  return {
    role: req.auth ? ROLE_DB[req.auth.role] : null,
    accountId: req.auth?.accountId ?? null,
    staffId: req.auth?.staffId ?? null,
    deviceId: req.device?.id ?? null,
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

async function idleSeconds(trx: Trx, purpose: DevicePurpose): Promise<number> {
  const row = await trx.selectFrom('core.setting').select('value').where('key', '=', 'auto_logout_seconds').executeTakeFirst();
  const v = row?.value as Record<string, number> | undefined;
  // 공용 PC(station)는 설정이 없으면 공용 태블릿과 같은 시간
  return Number(v?.[purpose] ?? (purpose === 'station' ? v?.kiosk : undefined) ?? DEFAULT_IDLE[purpose]);
}

/** 대기실 TV가 쓸 수 있는 경로(방법, 경로). 로그아웃은 미리보기에서 기기를 바꿀 때 화면이 부르므로 허용(세션이 없어 아무 일도 안 함) */
const DISPLAY_ALLOWED: [string, string][] = [
  ['GET', '/api/auth/me'],
  ['GET', '/api/display/queue'],
  ['POST', '/api/auth/logout'],
];

/** 요청마다 기기·세션을 확인하는 훅을 단다. 예외 경로: /health, 기기 등록 */
export function registerAuthHooks(app: FastifyInstance, deps: AppDeps): void {
  const { db, config, clock } = deps;
  app.decorateRequest('device', null);
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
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
          .select(['id', 'name', 'purpose', 'location'])
          .where('token_hash', '=', tokenDigest(config.secrets.DEVICE_TOKEN_KEY, deviceToken))
          .where('revoked_at', 'is', null)
          .executeTakeFirst()
      : undefined;
    if (!device) {
      await inTx(db, { role: null }, (trx) => logAccess(trx, 'unregistered_device', req.url.split('?')[0]!, { ip: req.ip }));
      throw new ApiError(403, 'unregistered_device', '등록되지 않은 기기입니다. 원장님께 기기 등록을 요청하세요.');
    }
    req.device = { id: device.id, name: device.name, purpose: device.purpose as DevicePurpose, location: device.location };
    // 대기실 TV(display): 표시 전용 — 로그인·입력 없음. 허용된 몇 경로 말고는 모두 거부(새 경로가 생겨도 기본은 막힘)
    if (device.purpose === 'display') {
      const path = req.url.split('?')[0]!;
      if (!DISPLAY_ALLOWED.some(([m, p]) => m === req.method && path === p)) {
        throw new ApiError(403, 'display_read_only', '대기실 TV는 표시 전용 기기라 로그인이나 입력을 할 수 없습니다.');
      }
      return;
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
          'a.id as account_id', 'a.role', 'a.staff_id', 'a.login_id', 'a.disabled_at', 'a.locked_at', 'a.locked_until', 'a.setup_completed_at', 'a.must_change_password',
        ])
        .where('s.token_hash', '=', tokenDigest(config.secrets.SESSION_SECRET, sessionToken))
        .executeTakeFirst();
      if (!s || s.revoked_at || s.device_id !== device.id) return null;
      const idle = await idleSeconds(trx, req.device!.purpose);
      const staffActive = s.staff_id
        ? await trx.selectFrom('core.staff_names').select('status').where('id', '=', s.staff_id).executeTakeFirst()
        : { status: 'active' };
      const expired = now.getTime() - new Date(s.last_seen_at).getTime() > idle * 1000 || now > new Date(s.expires_at);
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
    };
  });
}

/** 새 세션을 만들고 쿠키를 붙인다 */
export async function startSession(trx: Trx, deps: AppDeps, reply: FastifyReply, accountId: string, deviceId: string): Promise<void> {
  const token = randomToken();
  const now = deps.clock();
  await trx
    .insertInto('core.session')
    .values({
      token_hash: tokenDigest(deps.config.secrets.SESSION_SECRET, token),
      account_id: accountId,
      device_id: deviceId,
      created_at: now,
      last_seen_at: now,
      expires_at: new Date(now.getTime() + SESSION_MAX_HOURS * 3600_000),
    })
    .execute();
  setCookie(reply, SESSION_COOKIE, token, SESSION_MAX_HOURS * 3600);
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

export function roleDb(role: Role): DbRole {
  return ROLE_DB[role];
}
