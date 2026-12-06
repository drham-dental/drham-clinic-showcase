// 기기 등록·로그인·첫 설치·내 계정 (ToDo 4.2·4.3·4.4).
//
// - 기기 등록: 일회용 코드(설치 코드 포함)를 처음 입력한 브라우저만 등록되고, 같은 코드는 다시 못 쓴다(O4).
// - 직원: 이름(직원 id) + PIN(기본 숫자 4자리, 선택 숫자 6자리·영문+숫자 6~12자, pin-rules.ts). 5번 틀리면 잠기고 원장만 푼다(P5).
//   한 기기에서 10분에 10번 틀리면 그 기기 PIN 입력을 10분 막는다(PR-4). 퇴사자는 로그인 불가(P15).
// - 데스크: 아이디 + 비밀번호. 5번 틀리면 잠기고 원장만 푼다. 원장이 정해 준 첫 비밀번호는 바꿔야 쓸 수 있다.
// - 원장: 아이디 + 비밀번호 + OTP(또는 비상 복구 코드). 5번 틀리면 15분 잠금(ADR 002 C18).
//   첫 로그인(admin/12345)은 비밀번호 변경 → OTP 등록 → 복구 코드 확인을 마쳐야 다른 기능이 열린다(O3).
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import {
  generateTotpSecret,
  base32Encode,
  hashSecret,
  pinKindOf,
  pinProblem,
  pinProblemMessage,
  otpauthUri,
  passwordProblems,
  randomToken,
  tokenDigest,
  verifySecret,
  verifyTotp,
  INITIAL_ADMIN_PASSWORD,
} from '@dental/security';
import {
  dbContext,
  idleSeconds,
  LOCK_AFTER_FAILURES,
  logAccess,
  OWNER_LOCK_MINUTES,
  requireAuth,
  requireDevice,
  setDeviceCookie,
  startSession,
  DEVICE_PIN_FAILS,
  DEVICE_PIN_WINDOW_MS,
  verifyStaffPin,
  verifyStaffPinOnDevice,
  type AppDeps,
} from '../auth.ts';
import { inTx, type Trx } from '../db/index.ts';
import { isLeaveManager } from '../leave-roles.ts';
import { ApiError, badRequest, conflict } from '../errors.ts';
import { clearCookie, readCookie, SESSION_COOKIE } from '../http.ts';
import { enrollmentDigest } from '../services/devices.ts';
import { checkOtp, issueRecoveryCodes, sealTotp, useRecoveryCode } from '../services/secrets.ts';
import { parse, pin, uuid, z } from '../validate.ts';
import { FailureLimiter, RateLimiter } from './common.ts';

const OTP_PENDING_MINUTES = 10;

/** 등록한 경로와, 미리보기 도우미가 쓰는 'OTP 등록 중' 목록을 돌려준다 */
export function registerAuthRoutes(app: FastifyInstance, deps: AppDeps): Map<string, { secret: Buffer; expiresAt: number }> {
  const { db, config, clock } = deps;
  const enrollLimit = new RateLimiter(10, 10 * 60_000, clock);
  const loginLimit = new RateLimiter(30, 10 * 60_000, clock);
  /** 직원 PIN 로그인: 기기별 틀린 횟수(출퇴근 태블릿과 같은 한도) */
  const pinFails = new FailureLimiter(DEVICE_PIN_FAILS, DEVICE_PIN_WINDOW_MS, clock);
  /** OTP 등록 중인 비밀(확인 코드가 맞을 때까지 서버 메모리에만, 10분) */
  const pendingOtp = new Map<string, { secret: Buffer; expiresAt: number }>();

  // ── 기기 등록 ────────────────────────────────────────────────
  app.post('/api/device/enroll', async (req, reply) => {
    const body = parse(z.object({ code: z.string().trim().min(8).max(20), name: z.string().trim().min(1).max(40) }), req.body);
    enrollLimit.hit(req.ip);
    const token = randomToken();
    const now = clock();
    const outcome = await inTx(db, { role: null }, async (trx) => {
      const e = await trx
        .selectFrom('core.device_enrollment')
        .select(['id', 'purpose', 'location', 'used_at', 'expires_at'])
        .where('code_hash', '=', enrollmentDigest(config, body.code))
        .forUpdate()
        .executeTakeFirst();
      if (!e) {
        await logAccess(trx, 'unregistered_device', '/api/device/enroll', { ip: req.ip, reason: 'wrong_code' });
        return new ApiError(400, 'invalid_code', '등록 코드가 맞지 않습니다. 다시 확인해 주세요.');
      }
      if (e.used_at) {
        await logAccess(trx, 'unregistered_device', '/api/device/enroll', { ip: req.ip, reason: 'code_reused' });
        return new ApiError(409, 'code_used', '이미 사용한 등록 코드입니다. 원장님께 새 코드를 요청하세요.');
      }
      if (new Date(e.expires_at) <= now) return new ApiError(410, 'code_expired', '등록 코드의 유효 시간이 지났습니다. 원장님께 새 코드를 요청하세요.');
      const dev = await trx
        .insertInto('core.device')
        .values({ name: body.name, purpose: e.purpose, location: e.location, token_hash: tokenDigest(config.secrets.DEVICE_TOKEN_KEY, token) })
        .returning(['id', 'name', 'purpose', 'location'])
        .executeTakeFirstOrThrow();
      await trx.updateTable('core.device_enrollment').set({ used_at: now, device_id: dev.id }).where('id', '=', e.id).execute();
      await sql`SELECT set_config('app.device_id', ${dev.id}, true)`.execute(trx);
      await logAccess(trx, 'device_registered', `device:${dev.id}`, { purpose: dev.purpose });
      return dev;
    });
    if (outcome instanceof ApiError) throw outcome;
    setDeviceCookie(reply, token);
    return { device: outcome };
  });

  // ── 로그인 ──────────────────────────────────────────────────
  app.post('/api/auth/staff', async (req, reply) => {
    const device = requireDevice(req);
    const body = parse(z.object({ staffId: uuid, pin }), req.body);
    loginLimit.hit(req.ip);
    const acc = await verifyStaffPinOnDevice(deps, pinFails, device.id, body.staffId, body.pin);
    await inTx(db, { role: null, accountId: acc.accountId, deviceId: device.id }, async (trx) => {
      await startSession(trx, deps, reply, acc.accountId, device.id);
      await logAccess(trx, 'login', `account:${acc.accountId}`, { role: 'staff' });
    });
    return { role: 'staff', staffId: acc.staffId, name: acc.name, pinIsInitial: acc.pinIsInitial };
  });

  app.post('/api/auth/login', async (req, reply) => {
    const device = requireDevice(req, ['desk', 'owner']);
    const body = parse(
      z.object({
        loginId: z.string().trim().min(1).max(64),
        password: z.string().min(1).max(256),
        otp: z.string().regex(/^\d{6}$/).optional(),
        recoveryCode: z.string().max(32).optional(),
      }),
      req.body,
    );
    loginLimit.hit(req.ip);
    const now = clock();
    const outcome = await inTx(db, { role: null, deviceId: device.id }, async (trx) => {
      const acc = await trx
        .selectFrom('core.account')
        .select(['id', 'role', 'staff_id', 'password_hash', 'failed_attempts', 'locked_at', 'locked_until', 'setup_completed_at',
          'must_change_password', 'totp_secret', 'totp_last_step'])
        .where('login_id', '=', body.loginId)
        .where('role', 'in', ['owner', 'desk'])
        .where('disabled_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (!acc) {
        await logAccess(trx, 'login_failed', null, { reason: 'unknown_login' });
        return new ApiError(401, 'login_failed', '아이디 또는 비밀번호가 맞지 않습니다.');
      }
      await sql`SELECT set_config('app.account_id', ${acc.id}, true)`.execute(trx);
      if (acc.locked_at) {
        return new ApiError(423, 'locked', '로그인을 5번 잘못해 잠겼습니다. 원장님께 잠금 해제를 요청하세요.');
      }
      if (acc.locked_until && new Date(acc.locked_until) > now) {
        const min = Math.ceil((new Date(acc.locked_until).getTime() - now.getTime()) / 60_000);
        return new ApiError(423, 'locked', `로그인을 5번 잘못해 잠겼습니다. ${min}분 뒤 다시 시도하세요.`, { minutes: min });
      }
      let ok = await verifySecret(acc.password_hash, body.password);
      if (ok && acc.role === 'owner' && acc.setup_completed_at) {
        // 설치를 마친 원장은 OTP(또는 비상 복구 코드)까지 맞아야 한다
        if (!body.otp && !body.recoveryCode) {
          return new ApiError(401, 'otp_required', '휴대폰 인증 앱의 6자리 OTP를 입력하세요.');
        }
        ok = body.otp ? await checkOtp(trx, config, acc, body.otp, now) : await useRecoveryCode(trx, acc.id, body.recoveryCode!, now);
      }
      if (!ok) {
        const failed = acc.failed_attempts + 1;
        const lock = failed >= LOCK_AFTER_FAILURES;
        if (acc.role === 'owner') {
          await trx
            .updateTable('core.account')
            .set(lock ? { failed_attempts: 0, locked_until: new Date(now.getTime() + OWNER_LOCK_MINUTES * 60_000) } : { failed_attempts: failed })
            .where('id', '=', acc.id)
            .execute();
        } else {
          await trx.updateTable('core.account').set({ failed_attempts: failed, locked_at: lock ? now : null }).where('id', '=', acc.id).execute();
        }
        await logAccess(trx, lock ? 'account_locked' : 'login_failed', `account:${acc.id}`, { attempts: failed });
        if (lock) {
          return new ApiError(423, 'locked', acc.role === 'owner'
            ? `로그인을 5번 잘못해 ${OWNER_LOCK_MINUTES}분 동안 잠겼습니다.`
            : '로그인을 5번 잘못해 잠겼습니다. 원장님께 잠금 해제를 요청하세요.');
        }
        return new ApiError(401, 'login_failed', `아이디·비밀번호${acc.role === 'owner' && acc.setup_completed_at ? '·OTP' : ''}가 맞지 않습니다 · ${failed}/${LOCK_AFTER_FAILURES}회`, { attempts: failed });
      }
      await trx.updateTable('core.account').set({ failed_attempts: 0, locked_until: null }).where('id', '=', acc.id).execute();
      await startSession(trx, deps, reply, acc.id, device.id);
      await logAccess(trx, 'login', `account:${acc.id}`, { role: acc.role, ...(body.recoveryCode && !body.otp ? { recovery_code_used: true } : {}) });
      const setupComplete = acc.role === 'owner' ? acc.setup_completed_at !== null : !acc.must_change_password;
      return { role: acc.role, setupComplete };
    });
    if (outcome instanceof ApiError) throw outcome;
    return outcome;
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    const a = req.auth;
    if (a && token) {
      await inTx(db, { role: null, accountId: a.accountId, deviceId: req.device?.id ?? null }, async (trx) => {
        await trx.updateTable('core.session').set({ revoked_at: clock() }).where('id', '=', a.sessionId).execute();
        await logAccess(trx, 'logout', `account:${a.accountId}`);
      });
    }
    clearCookie(reply, SESSION_COOKIE);
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const device = requireDevice(req);
    const a = req.auth;
    if (!a) return { device, account: null };
    const extra = await inTx(db, { role: null }, async (trx) => {
      const acc = await trx
        .selectFrom('core.account')
        .select(['must_change_password', 'totp_secret', 'setup_completed_at', 'pin_is_initial', 'pin_kind'])
        .where('id', '=', a.accountId)
        .executeTakeFirstOrThrow();
      const name = a.staffId ? (await trx.selectFrom('core.staff_names').select('name').where('id', '=', a.staffId).executeTakeFirst())?.name : null;
      const codes = await trx.selectFrom('core.recovery_code').select(sql<number>`count(*)::int`.as('n')).where('account_id', '=', a.accountId).where('used_at', 'is', null).executeTakeFirstOrThrow();
      return { acc, name: name ?? null, unusedRecoveryCodes: codes.n, idle: await idleSeconds(trx, device.purpose, a.role) };
    });
    // 중간관리자 메뉴: 개인 직원 로그인 + 플래그 + 허용 자리(leave-roles.ts 한 곳). DB 문맥(직원 역할)으로 본인 플래그를 읽는다
    const leaveManager = a.role === 'staff' ? await inTx(db, dbContext(req), (trx) => isLeaveManager(trx, a)) : false;
    return {
      device,
      account: {
        role: a.role,
        staffId: a.staffId,
        name: extra.name,
        loginId: a.loginId,
        setupComplete: a.setupComplete,
        pinIsInitial: a.role === 'staff' ? extra.acc.pin_is_initial : undefined,
        /** 직원 PIN 종류(PIN 바꾸기 화면의 '지금 PIN' 자판) */
        pinKind: a.role === 'staff' ? extra.acc.pin_kind : undefined,
        /** 이 기기·이 계정의 무조작 자동 로그아웃(초, 0 = 없음) — 화면 타이머가 서버와 같은 값을 따름 */
        idleSeconds: extra.idle,
        /** 중간관리자 메뉴를 보여 줄지(개인 로그인 + 플래그, 어느 기기든 — 2026-12-01) */
        leaveManager,
        setup: a.role === 'owner'
          ? {
              passwordChanged: !extra.acc.must_change_password,
              otpRegistered: extra.acc.totp_secret !== null,
              unusedRecoveryCodes: extra.unusedRecoveryCodes,
              complete: extra.acc.setup_completed_at !== null,
            }
          : undefined,
      },
    };
  });

  // ── 원장 첫 설치 3단계 (ToDo 4.3) ─────────────────────────────
  app.post('/api/setup/password', async (req) => {
    const a = requireAuth(req, ['owner'], { allowSetup: true });
    const body = parse(z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256) }), req.body);
    return inTx(db, dbContext(req), async (trx) => {
      const acc = await trx.selectFrom('core.account').select(['password_hash', 'login_id', 'setup_completed_at']).where('id', '=', a.accountId).executeTakeFirstOrThrow();
      if (acc.setup_completed_at) throw conflict('setup_done', '이미 첫 설치를 마쳤습니다. 설정 화면의 비밀번호 변경을 쓰세요.');
      await changeOwnerPassword(trx, a.accountId, acc, body.currentPassword, body.newPassword);
      return { ok: true };
    });
  });

  async function changeOwnerPassword(
    trx: Trx,
    accountId: string,
    acc: { password_hash: string | null; login_id: string | null },
    current: string,
    next: string,
  ): Promise<void> {
    if (!(await verifySecret(acc.password_hash, current))) throw new ApiError(400, 'wrong_password', '지금 비밀번호가 맞지 않습니다.');
    const clinic = await trx.selectFrom('core.setting').select('value').where('key', '=', 'clinic_name').executeTakeFirst();
    const problems = passwordProblems(next, { loginId: acc.login_id ?? undefined, clinicName: String(clinic?.value ?? ''), previous: current });
    if (next === INITIAL_ADMIN_PASSWORD && !problems.length) problems.push('초기 비밀번호는 쓸 수 없습니다.');
    if (problems.length) throw badRequest(`새 비밀번호를 바꿔 주세요: ${problems.join(' ')}`, { problems });
    await trx
      .updateTable('core.account')
      .set({ password_hash: await hashSecret(next), must_change_password: false, password_changed_at: clock() })
      .where('id', '=', accountId)
      .execute();
  }

  function startOtp(accountId: string, loginId: string | null) {
    const secret = generateTotpSecret();
    pendingOtp.set(accountId, { secret, expiresAt: clock().getTime() + OTP_PENDING_MINUTES * 60_000 });
    return { secret: base32Encode(secret), uri: otpauthUri(secret, loginId ?? 'owner', '치과 내부망') };
  }

  async function confirmOtp(trx: Trx, accountId: string, code: string): Promise<void> {
    const p = pendingOtp.get(accountId);
    if (!p || p.expiresAt < clock().getTime()) throw conflict('otp_not_started', 'OTP 등록을 처음부터 다시 시작하세요(10분이 지났습니다).');
    const step = verifyTotp(p.secret, code, clock().getTime());
    if (step === null) throw new ApiError(400, 'wrong_otp', 'OTP 6자리가 맞지 않습니다. 휴대폰 시계가 맞는지 확인하고 다시 입력하세요.');
    await trx.updateTable('core.account').set({ totp_secret: sealTotp(config, p.secret), totp_last_step: step }).where('id', '=', accountId).execute();
    pendingOtp.delete(accountId);
  }

  app.post('/api/setup/otp/start', async (req) => {
    const a = requireAuth(req, ['owner'], { allowSetup: true });
    const acc = await inTx(db, dbContext(req), (trx) =>
      trx.selectFrom('core.account').select(['must_change_password', 'setup_completed_at']).where('id', '=', a.accountId).executeTakeFirstOrThrow(),
    );
    if (acc.setup_completed_at) throw conflict('setup_done', '이미 첫 설치를 마쳤습니다. 설정 화면의 OTP 다시 등록을 쓰세요.');
    if (acc.must_change_password) throw conflict('password_first', '먼저 1단계 비밀번호 변경을 마쳐 주세요.');
    return startOtp(a.accountId, a.loginId);
  });

  app.post('/api/setup/otp/confirm', async (req) => {
    const a = requireAuth(req, ['owner'], { allowSetup: true });
    const body = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body);
    return inTx(db, dbContext(req), async (trx) => {
      const acc = await trx.selectFrom('core.account').select(['setup_completed_at']).where('id', '=', a.accountId).executeTakeFirstOrThrow();
      if (acc.setup_completed_at) throw conflict('setup_done', '이미 첫 설치를 마쳤습니다.');
      await confirmOtp(trx, a.accountId, body.code);
      return { ok: true };
    });
  });

  app.post('/api/setup/recovery-codes', async (req) => {
    const a = requireAuth(req, ['owner'], { allowSetup: true });
    return inTx(db, dbContext(req), async (trx) => {
      const acc = await trx.selectFrom('core.account').select(['must_change_password', 'totp_secret', 'setup_completed_at']).where('id', '=', a.accountId).executeTakeFirstOrThrow();
      if (acc.setup_completed_at) throw conflict('setup_done', '이미 첫 설치를 마쳤습니다. 설정 화면의 복구 코드 재발급을 쓰세요.');
      if (acc.must_change_password || !acc.totp_secret) throw conflict('steps_first', '1단계 비밀번호 변경과 2단계 OTP 등록을 먼저 마쳐 주세요.');
      return { codes: await issueRecoveryCodes(trx, a.accountId, clock()), note: '지금 한 번만 보입니다. 인쇄해서 오프라인 보관 장소에 보관하세요.' };
    });
  });

  app.post('/api/setup/complete', async (req) => {
    const a = requireAuth(req, ['owner'], { allowSetup: true });
    parse(z.object({ printedConfirmed: z.literal(true) }), req.body);
    return inTx(db, dbContext(req), async (trx) => {
      const acc = await trx.selectFrom('core.account').select(['must_change_password', 'totp_secret', 'setup_completed_at']).where('id', '=', a.accountId).executeTakeFirstOrThrow();
      const codes = await trx.selectFrom('core.recovery_code').select(sql<number>`count(*)::int`.as('n')).where('account_id', '=', a.accountId).where('used_at', 'is', null).executeTakeFirstOrThrow();
      if (acc.must_change_password || !acc.totp_secret || codes.n === 0) {
        throw conflict('steps_first', '비밀번호 변경·OTP 등록·복구 코드 확인 3단계를 모두 마쳐야 합니다.');
      }
      if (!acc.setup_completed_at) await trx.updateTable('core.account').set({ setup_completed_at: clock() }).where('id', '=', a.accountId).execute();
      return { ok: true };
    });
  });

  // ── 내 계정 ─────────────────────────────────────────────────
  app.post('/api/account/password', async (req) => {
    const a = requireAuth(req, ['owner', 'desk'], { allowSetup: true });
    const body = parse(z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256) }), req.body);
    if (a.role === 'owner' && !a.setupComplete) throw conflict('use_setup', '첫 설치 화면에서 비밀번호를 바꿔 주세요.');
    if (a.role === 'owner') {
      await inTx(db, dbContext(req), async (trx) => {
        const acc = await trx.selectFrom('core.account').select(['password_hash', 'login_id']).where('id', '=', a.accountId).executeTakeFirstOrThrow();
        await changeOwnerPassword(trx, a.accountId, acc, body.currentPassword, body.newPassword);
      });
      return { ok: true };
    }
    // 데스크: 계정 표를 고칠 권한이 없어, 본인 행만 바꾸는 DB 함수를 쓴다
    const acc = await inTx(db, { role: null }, (trx) =>
      trx.selectFrom('core.account').select(['password_hash', 'login_id']).where('id', '=', a.accountId).executeTakeFirstOrThrow(),
    );
    if (!(await verifySecret(acc.password_hash, body.currentPassword))) throw new ApiError(400, 'wrong_password', '지금 비밀번호가 맞지 않습니다.');
    const problems = passwordProblems(body.newPassword, { loginId: acc.login_id ?? undefined, previous: body.currentPassword });
    if (problems.length) throw badRequest(`새 비밀번호를 바꿔 주세요: ${problems.join(' ')}`, { problems });
    const hash = await hashSecret(body.newPassword);
    await inTx(db, dbContext(req), (trx) => sql`SELECT core.change_own_password(${hash})`.execute(trx));
    return { ok: true };
  });

  /**
   * 직원 본인 PIN 변경: 지금 PIN + 새 PIN 두 번. 첫 PIN(pin_is_initial) 세션은 이것만 쓸 수 있다(409 pin_change_required).
   * 새 PIN 은 숫자 4자리(기본)·숫자 6자리·영문+숫자 6~12자 중 하나(pin-rules.ts). 종류도 함께 저장해 다음 로그인 자판을 정한다.
   */
  app.post('/api/account/pin', async (req) => {
    const a = requireAuth(req, ['staff']);
    const body = parse(z.object({ currentPin: pin, newPin: z.string().max(64), newPinConfirm: z.string().max(64) }), req.body);
    if (body.newPin !== body.newPinConfirm) throw badRequest('새 PIN 두 번이 서로 다릅니다. 다시 입력해 주세요.', { problem: 'mismatch' });
    const kind = pinKindOf(body.newPin);
    const problem = pinProblem(body.newPin, body.currentPin);
    if (problem || !kind) throw badRequest(pinProblemMessage(problem ?? 'format', kind), { problem: problem ?? 'format' });
    await verifyStaffPin(deps, req.device!.id, a.staffId!, body.currentPin);
    await inTx(db, dbContext(req), async (trx) => {
      await sql`SELECT core.change_own_pin(${await hashSecret(body.newPin)}, ${kind})`.execute(trx);
      await logAccess(trx, 'pin_changed', `account:${a.accountId}`, { was_initial: a.pinChangeRequired, kind });
    });
    return { ok: true, pinKind: kind };
  });

  /**
   * 이미 로그인한 원장이 OTP(또는 비상 복구 코드)를 다시 확인한다 — OTP 다시 등록 시작·확인, 복구 코드 재발급.
   * 로그인 잠금과 따로 센다(otp_reauth_*, 0050). 5번 연속 틀리면 15분 동안 이 기능만 423 locked.
   * 실패 횟수는 커밋한 뒤에 오류를 낸다(트랜잭션 안에서 던지면 횟수가 되돌아간다). check가 ApiError를 던지면 횟수는 세지 않는다.
   */
  async function ownerReauth<T>(
    req: Parameters<typeof dbContext>[0],
    accountId: string,
    check: (trx: Trx, acc: { id: string; totp_secret: Buffer | null; totp_last_step: string | null }) => Promise<boolean>,
    onOk: (trx: Trx) => Promise<T>,
    wrong: () => ApiError,
  ): Promise<T> {
    const now = clock();
    const outcome = await inTx(db, dbContext(req), async (trx): Promise<{ ok: T } | ApiError> => {
      const acc = await trx
        .selectFrom('core.account')
        .select(['id', 'totp_secret', 'totp_last_step', 'otp_reauth_failures', 'otp_reauth_locked_until'])
        .where('id', '=', accountId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      if (acc.otp_reauth_locked_until && new Date(acc.otp_reauth_locked_until) > now) {
        const min = Math.ceil((new Date(acc.otp_reauth_locked_until).getTime() - now.getTime()) / 60_000);
        return new ApiError(423, 'locked', `OTP를 5번 잘못 입력해 잠겼습니다. ${min}분 뒤 다시 시도하세요.`, { minutes: min });
      }
      if (!(await check(trx, acc))) {
        const failed = acc.otp_reauth_failures + 1;
        const lock = failed >= LOCK_AFTER_FAILURES;
        await trx
          .updateTable('core.account')
          .set(lock ? { otp_reauth_failures: 0, otp_reauth_locked_until: new Date(now.getTime() + OWNER_LOCK_MINUTES * 60_000) } : { otp_reauth_failures: failed })
          .where('id', '=', accountId)
          .execute();
        await logAccess(trx, lock ? 'account_locked' : 'login_failed', `account:${accountId}`, { scope: 'otp_reauth', attempts: failed });
        if (lock) return new ApiError(423, 'locked', `OTP를 5번 잘못 입력해 ${OWNER_LOCK_MINUTES}분 동안 잠겼습니다.`, { minutes: OWNER_LOCK_MINUTES });
        const w = wrong();
        return new ApiError(w.status, w.code, `${w.message} · ${failed}/${LOCK_AFTER_FAILURES}회 (5회 틀리면 ${OWNER_LOCK_MINUTES}분 잠깁니다)`, { attempts: failed });
      }
      if (acc.otp_reauth_failures > 0 || acc.otp_reauth_locked_until) {
        await trx.updateTable('core.account').set({ otp_reauth_failures: 0, otp_reauth_locked_until: null }).where('id', '=', accountId).execute();
      }
      return { ok: await onOk(trx) };
    });
    if (outcome instanceof ApiError) throw outcome;
    return outcome.ok;
  }

  /** 원장 OTP 다시 등록: 지금 OTP 또는 비상 복구 코드가 있어야 시작할 수 있다 */
  app.post('/api/account/otp/start', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ otp: z.string().regex(/^\d{6}$/).optional(), recoveryCode: z.string().max(32).optional() }), req.body);
    if (!body.otp && !body.recoveryCode) throw badRequest('지금 OTP 6자리 또는 비상 복구 코드를 입력하세요.');
    await ownerReauth(
      req,
      a.accountId,
      (trx, acc) => (body.otp ? checkOtp(trx, config, acc, body.otp, clock()) : useRecoveryCode(trx, a.accountId, body.recoveryCode!, clock())),
      async () => undefined,
      () => new ApiError(400, 'wrong_otp', '지금 OTP 또는 비상 복구 코드가 맞지 않습니다.'),
    );
    return startOtp(a.accountId, a.loginId);
  });

  /** 새 OTP 확인. 맞으면 새 비밀로 바뀌고, 이 기기 말고 원장의 다른 세션은 모두 끝난다(0050 트리거) */
  app.post('/api/account/otp/confirm', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body);
    const p = pendingOtp.get(a.accountId);
    if (!p || p.expiresAt < clock().getTime()) throw conflict('otp_not_started', 'OTP 등록을 처음부터 다시 시작하세요(10분이 지났습니다).');
    await ownerReauth(
      req,
      a.accountId,
      async () => verifyTotp(p.secret, body.code, clock().getTime()) !== null,
      (trx) => confirmOtp(trx, a.accountId, body.code),
      () => new ApiError(400, 'wrong_otp', 'OTP 6자리가 맞지 않습니다. 휴대폰 시계가 맞는지 확인하고 다시 입력하세요.'),
    );
    return { ok: true };
  });

  app.post('/api/account/recovery-codes', async (req) => {
    const a = requireAuth(req, ['owner']);
    const body = parse(z.object({ otp: z.string().regex(/^\d{6}$/) }), req.body);
    const codes = await ownerReauth(
      req,
      a.accountId,
      (trx, acc) => checkOtp(trx, config, acc, body.otp, clock()),
      (trx) => issueRecoveryCodes(trx, a.accountId, clock()),
      () => new ApiError(400, 'wrong_otp', 'OTP가 맞지 않습니다.'),
    );
    return { codes, note: '이전 복구 코드는 모두 무효가 되었습니다. 새 코드를 인쇄해 오프라인 보관 장소에 보관하세요.' };
  });

  /** 다른 기기의 내 세션 수(원장 설정 화면 표시용) */
  app.get('/api/account/sessions', async (req) => {
    const a = requireAuth(req, ['owner']);
    return inTx(db, { role: null }, async (trx) => {
      const rows = await trx
        .selectFrom('core.session as s')
        .innerJoin('core.device as d', 'd.id', 's.device_id')
        .select(['s.id', 's.created_at', 's.last_seen_at', 'd.name as device_name', 'd.purpose'])
        .where('s.account_id', '=', a.accountId)
        .where('s.revoked_at', 'is', null)
        .where('s.expires_at', '>', clock())
        .orderBy('s.last_seen_at', 'desc')
        .execute();
      return {
        sessions: rows.map((r) => ({
          current: r.id === a.sessionId,
          deviceName: r.device_name,
          purpose: r.purpose,
          createdAt: new Date(r.created_at).toISOString(),
          lastSeenAt: new Date(r.last_seen_at).toISOString(),
        })),
      };
    });
  });

  /** 원장 설정 "다른 모든 기기에서 로그아웃": 지금 이 기기의 세션만 남기고 원장 계정의 세션을 모두 끝낸다 */
  app.post('/api/account/sessions/revoke-others', async (req) => {
    const a = requireAuth(req, ['owner']);
    const now = clock();
    const revoked = await inTx(db, { role: null, accountId: a.accountId, deviceId: req.device?.id ?? null }, async (trx) => {
      const r = await trx
        .updateTable('core.session')
        .set({ revoked_at: now })
        .where('account_id', '=', a.accountId)
        .where('revoked_at', 'is', null)
        .where('id', '<>', a.sessionId)
        .executeTakeFirst();
      const n = Number(r.numUpdatedRows);
      await logAccess(trx, 'sessions_revoked', `account:${a.accountId}`, { revoked: n, kept_session: 'current' });
      return n;
    });
    return { ok: true, revoked };
  });
  return pendingOtp;
}
