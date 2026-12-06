// 로그인·기기·첫 설치·로그 가림 (ToDo 4.1~4.4): P1, O4, P5, P6, P15, O3 + 원장 15분 잠금·데스크 첫 비밀번호.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSecret, INITIAL_ADMIN_PASSWORD, stepOf, totpAt, base32Decode } from '@dental/security';
import { cookieFrom, DESK, OWNER, PIN, setup, type Harness } from './harness.ts';
import { createEnrollmentCode } from '../src/services/devices.ts';
import { inTx } from '../src/db/index.ts';
import { Writable } from 'node:stream';
import { buildServer } from '../src/server.ts';
import { requireAuth } from '../src/auth.ts';

const logs2: string[] = [];

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(async () => {
  await h?.close();
});

describe('P1: 등록되지 않은 기기', () => {
  it('기기 쿠키가 없거나 틀리면 모든 API가 "등록되지 않은 기기"만 응답하고 접속 기록에 남는다', async () => {
    const s = await h.addStaff('가짜미등록');
    for (const cookie of [undefined, 'dco_device=wrong-token']) {
      const r = await h.call('POST', '/api/auth/staff', { cookie, body: { staffId: s.staffId, pin: PIN } });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('unregistered_device');
      expect((await h.call('GET', '/api/staff', { cookie })).body.code).toBe('unregistered_device');
    }
    const log = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'unregistered_device'`);
    expect(log.rows[0].n).toBeGreaterThanOrEqual(4);
  });

  it('해제한 기기도 바로 막힌다', async () => {
    const owner = await h.device('owner');
    const kiosk = await h.device('kiosk');
    const ownerCookie = await h.loginOwner(owner.cookie);
    expect((await h.call('GET', '/api/kiosk/board', { cookie: kiosk.cookie })).status).toBe(200);
    expect((await h.call('POST', `/api/devices/${kiosk.id}/revoke`, { cookie: ownerCookie, body: {} })).status).toBe(200);
    expect((await h.call('GET', '/api/kiosk/board', { cookie: kiosk.cookie })).body.code).toBe('unregistered_device');
  });

  it('다른 사이트에서 보낸 쓰기 요청은 거부', async () => {
    const kiosk = await h.device('kiosk');
    const r = await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token: 'x'.repeat(20) }, headers: { origin: 'https://evil.example' } });
    expect(r.body.code).toBe('cross_origin');
  });
});

describe('O4: 기기 등록 코드(설치 코드)', () => {
  it('처음 입력한 브라우저만 등록되고, 같은 코드 재사용은 거부된다', async () => {
    const { code } = await inTx(h.appDb, { role: 'r_owner' }, (trx) => createEnrollmentCode(trx, h.config, 'owner', new Date()));
    const first = await h.call('POST', '/api/device/enroll', { body: { code: code.toLowerCase(), name: '원장 기기 1호' } });
    expect(first.status).toBe(200);
    expect(first.body.device.purpose).toBe('owner');
    const deviceCookie = cookieFrom(first, 'dco_device')!;
    expect(String(first.headers['set-cookie'])).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    // 등록된 기기로 원장 로그인 가능
    await h.loginOwner(deviceCookie);
    const again = await h.call('POST', '/api/device/enroll', { body: { code, name: '두 번째' } });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('code_used');
    const wrong = await h.call('POST', '/api/device/enroll', { body: { code: 'AAAA-BBBB', name: 'x' } });
    expect(wrong.body.code).toBe('invalid_code');
  });

  it('유효 시간이 지난 코드는 거부', async () => {
    const { code } = await inTx(h.appDb, { role: 'r_owner' }, (trx) => createEnrollmentCode(trx, h.config, 'kiosk', new Date(Date.now() - 48 * 3600_000)));
    expect((await h.call('POST', '/api/device/enroll', { body: { code, name: '태블릿' } })).body.code).toBe('code_expired');
  });

  it('원장 설정 화면에서 만든 코드로 데스크 PC 등록', async () => {
    const owner = await h.device('owner');
    const cookie = await h.loginOwner(owner.cookie);
    const c = await h.call('POST', '/api/devices/enrollment-codes', { cookie, body: { purpose: 'desk', location: '데스크(가짜 2)' } });
    expect(c.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const r = await h.call('POST', '/api/device/enroll', { body: { code: c.body.code, name: '데스크 PC 2' } });
    expect(r.body.device.purpose).toBe('desk');
  });
});

describe('4.13: 진료실·체어 공용 PC(station)', () => {
  it('위치를 넣은 등록 코드로만 등록되고, 직원 로그인 세션에 위치가 남으며, 원장·데스크 로그인과 출퇴근 스캔은 거부', async () => {
    const owner = await h.device('owner');
    const ownerCookie = await h.loginOwner(owner.cookie);
    expect((await h.call('POST', '/api/devices/enrollment-codes', { cookie: ownerCookie, body: { purpose: 'station' } })).status).toBe(400);
    const c = await h.call('POST', '/api/devices/enrollment-codes', { cookie: ownerCookie, body: { purpose: 'station', location: '체어 5' } });
    const e = await h.call('POST', '/api/device/enroll', { body: { code: c.body.code, name: '체어 5 PC' } });
    expect(e.body.device).toMatchObject({ purpose: 'station', location: '체어 5' });
    const station = cookieFrom(e, 'dco_device')!;
    expect((await h.call('GET', '/api/kiosk/board', { cookie: station })).status).toBe(200);
    expect((await h.call('POST', '/api/auth/login', { cookie: station, body: OWNER })).status).toBe(403);
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: station, body: { token: 'x'.repeat(32) } })).status).toBe(403);
    const s = await h.addStaff('가짜체어');
    const cookie = await h.loginStaff(station, s.staffId);
    const sess = await h.m.query(`SELECT s.location FROM core.session s JOIN core.account a ON a.id = s.account_id WHERE a.staff_id = $1 ORDER BY s.created_at DESC LIMIT 1`, [s.staffId]);
    expect(sess.rows[0].location).toBe('체어 5');
    // 공용 PC 자동 로그아웃 60초(공용 태블릿과 같음)
    h.advance(61_000);
    expect((await h.call('GET', '/api/leave/me', { cookie })).body.code).toBe('session_expired');
    h.resetClock();
    // 원장: 위치 바꾸기(다른 체어로 옮김), 목록에 위치 표시
    const ownerCookie2 = await h.loginOwner(owner.cookie);
    const p = await h.call('PATCH', `/api/devices/${e.body.device.id}`, { cookie: ownerCookie2, body: { location: '체어 6' } });
    expect(p.body.device.location).toBe('체어 6');
    const list = (await h.call('GET', '/api/devices', { cookie: ownerCookie2 })).body.devices;
    expect(list.find((d: { id: string }) => d.id === e.body.device.id).location).toBe('체어 6');
  });

});

describe('P5: PIN 5회 오류 → 잠금, 원장만 해제', () => {
  it('5번째 오류에 잠기고, 맞는 PIN도 거부, 원장이 풀면 다시 로그인', async () => {
    const s = await h.addStaff('가짜잠금');
    const kiosk = await h.device('kiosk');
    for (let i = 1; i <= 4; i++) {
      const r = await h.call('POST', '/api/auth/staff', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: '8061' } });
      expect(r.status).toBe(401);
      expect(r.body.message).toContain(`${i}/5회`);
    }
    const fifth = await h.call('POST', '/api/auth/staff', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: '8061' } });
    expect(fifth.status).toBe(423);
    const right = await h.call('POST', '/api/auth/staff', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: PIN } });
    expect(right.status).toBe(423);
    // 키오스크 타일에도 잠김 표시
    const board = await h.call('GET', '/api/kiosk/board', { cookie: kiosk.cookie });
    expect(board.body.staff.find((x: { staffId: string }) => x.staffId === s.staffId).pinLocked).toBe(true);
    // 데스크는 풀 수 없다
    const deskStaff = await h.addStaff('가짜데스크', { desk: true });
    const desk = await h.device('desk');
    const deskCookie = await h.loginDesk(desk.cookie);
    expect((await h.call('POST', `/api/staff/${s.staffId}/unlock`, { cookie: deskCookie, body: {} })).status).toBe(403);
    void deskStaff;
    const owner = await h.device('owner');
    const ownerCookie = await h.loginOwner(owner.cookie);
    expect((await h.call('POST', `/api/staff/${s.staffId}/unlock`, { cookie: ownerCookie, body: {} })).body.unlocked).toBe(1);
    await h.loginStaff(kiosk.cookie, s.staffId);
    const ev = await h.m.query(`SELECT event FROM ops.access_log WHERE event IN ('account_locked', 'account_unlocked') ORDER BY id`);
    expect(ev.rows.map((r) => r.event)).toEqual(expect.arrayContaining(['account_locked', 'account_unlocked']));
  });

  it('PIN 로그·에러 기록에 PIN 숫자가 남지 않는다(4.1)', async () => {
    // PIN은 앞뒤가 숫자가 아닌 '따로 떨어진 4자리'로만 찾는다. 응답 시간(예: 0.399321000080616) 같은 긴 숫자 속에
    // 우연히 같은 숫자가 들어 있는 것은 누출이 아니다(CI에서 실제로 한 번 겹침).
    const leaked = (pin: string) => new RegExp(`(^|[^0-9])${pin}([^0-9]|$)`).test(h.logs.join('\n'));
    expect(leaked(PIN)).toBe(false);
    expect(leaked('8061')).toBe(false);
    // 검사 방식 자체 확인: 따로 떨어진 PIN은 찾고, 긴 숫자 속 일부는 무시
    expect(new RegExp('(^|[^0-9])8061([^0-9]|$)').test('{"pin":"8061"}')).toBe(true);
    expect(new RegExp('(^|[^0-9])8061([^0-9]|$)').test('"responseTime":0.399321000080616')).toBe(false);
  });
});

describe('P6: 기기 종류별 무조작 자동 로그아웃(서버)', () => {
  it('공용 태블릿 60초가 지나면 세션이 끝난다. 원장실 PC는 기본 없음, 원장이 10분으로 정하면 10분', async () => {
    const s = await h.addStaff('가짜무조작');
    const kiosk = await h.device('kiosk');
    let cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    h.advance(50_000);
    const mid = await h.call('GET', '/api/leave/me', { cookie });
    expect(mid.status).toBe(200); // 50초: 아직(마지막 사용 시각 갱신)
    h.advance(61_000);
    const expired = await h.call('GET', '/api/leave/me', { cookie });
    expect(expired.status).toBe(401);
    expect(expired.body.code).toBe('session_expired');
    h.resetClock();
    // 끝난 세션은 다시 살아나지 않는다
    expect((await h.call('GET', '/api/leave/me', { cookie })).status).toBe(401);

    const owner = await h.device('owner');
    cookie = await h.loginOwner(owner.cookie);
    h.advance(3 * 3600_000); // 기본 0 = 자동 로그아웃 없음(2026-10-24 22:20 원장 결정)
    expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(200);
    h.resetClock();
    await h.m.query(`UPDATE core.setting SET value = '{"kiosk": 60, "desk": 0, "owner": 600, "station": 60}' WHERE key = 'auto_logout_seconds'`);
    try {
      cookie = await h.loginOwner(owner.cookie);
      h.advance(9 * 60_000);
      expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(200);
      h.advance(10 * 60_000 + 1000);
      expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(401);
    } finally {
      h.resetClock();
      await h.m.query(`UPDATE core.setting SET value = '{"kiosk": 60, "desk": 0, "owner": 0, "station": 60}' WHERE key = 'auto_logout_seconds'`);
    }
  });

  it('설정을 바꾸면(예: 공용 30초) 서버가 바로 따른다', async () => {
    await h.m.query(`UPDATE core.setting SET value = '{"kiosk": 30, "desk": 0, "owner": 0, "station": 60}' WHERE key = 'auto_logout_seconds'`);
    const s = await h.addStaff('가짜30초');
    const kiosk = await h.device('kiosk');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    h.advance(31_000);
    expect((await h.call('GET', '/api/leave/me', { cookie })).status).toBe(401);
    h.resetClock();
    await h.m.query(`UPDATE core.setting SET value = '{"kiosk": 60, "desk": 0, "owner": 0, "station": 60}' WHERE key = 'auto_logout_seconds'`);
  });
});

describe('P15: 퇴사한 직원', () => {
  it('퇴사 처리하면 PIN 로그인·PIN 출퇴근이 바로 불가, 쓰던 세션도 끝난다', async () => {
    const s = await h.addStaff('가짜퇴사');
    const kiosk = await h.device('kiosk');
    const staffCookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const owner = await h.device('owner');
    const ownerCookie = await h.loginOwner(owner.cookie);
    const r = await h.call('POST', `/api/staff/${s.staffId}/retire`, { cookie: ownerCookie, body: { lastWorkDate: '2026-09-30', reason: '개인 사정(가짜)' } });
    expect(r.status).toBe(200);
    expect(r.body.accountsDisabled).toBe(1);
    const login = await h.call('POST', '/api/auth/staff', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: PIN } });
    expect(login.status).toBe(401);
    expect((await h.call('POST', '/api/kiosk/pin-punch', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: PIN } })).status).toBe(401);
    expect((await h.call('GET', '/api/leave/me', { cookie: staffCookie })).status).toBe(401);
  });
});

describe('원장·데스크 로그인 규칙', () => {
  it('원장: OTP 없으면 안내, 틀린 OTP 5번이면 15분 잠금(ADR 002 C18)', async () => {
    const owner = await h.device('owner');
    await h.m.query('UPDATE core.account SET failed_attempts = 0, locked_until = NULL, totp_last_step = NULL WHERE id = $1', [h.ownerId]);
    const noOtp = await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: OWNER });
    expect(noOtp.body.code).toBe('otp_required');
    for (let i = 0; i < 4; i++) {
      expect((await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { ...OWNER, otp: '000000' } })).status).toBe(401);
    }
    const locked = await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { ...OWNER, otp: '000000' } });
    expect(locked.status).toBe(423);
    const right = await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { ...OWNER, otp: totpAt(h.totpSecret, stepOf(Date.now())) } });
    expect(right.status).toBe(423);
    expect(right.body.message).toMatch(/분 뒤/);
    h.advance(16 * 60_000);
    const after = await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { ...OWNER, otp: totpAt(h.totpSecret, stepOf(Date.now() + 16 * 60_000)) } });
    expect(after.status).toBe(200);
    h.resetClock();
  });

  it('같은 OTP는 두 번 쓸 수 없다', async () => {
    const owner = await h.device('owner');
    await h.m.query('UPDATE core.account SET totp_last_step = NULL WHERE id = $1', [h.ownerId]);
    const otp = totpAt(h.totpSecret, stepOf(Date.now()));
    expect((await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { ...OWNER, otp } })).status).toBe(200);
    expect((await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { ...OWNER, otp } })).status).toBe(401);
  });

  it('키오스크(공용 태블릿)에서는 원장·데스크 로그인 불가', async () => {
    const kiosk = await h.device('kiosk');
    expect((await h.call('POST', '/api/auth/login', { cookie: kiosk.cookie, body: OWNER })).status).toBe(403);
  });

  it('데스크: 원장이 정해 준 첫 비밀번호는 바꾸기 전까지 다른 기능 거부', async () => {
    const owner = await h.device('owner');
    const ownerCookie = await h.loginOwner(owner.cookie);
    const s = await h.addStaff('가짜새데스크');
    const created = await h.call('POST', `/api/staff/${s.staffId}/desk-account`, { cookie: ownerCookie, body: { loginId: 'desk2', password: 'First-pass-2026' } });
    expect(created.status).toBe(200);
    const desk = await h.device('desk');
    const cookie = await h.loginDesk(desk.cookie, { loginId: 'desk2', password: 'First-pass-2026' });
    expect((await h.call('GET', '/api/staff', { cookie })).body.code).toBe('password_change_required');
    const weak = await h.call('POST', '/api/account/password', { cookie, body: { currentPassword: 'First-pass-2026', newPassword: '12345' } });
    expect(weak.status).toBe(400);
    const ok = await h.call('POST', '/api/account/password', { cookie, body: { currentPassword: 'First-pass-2026', newPassword: 'Second-pass-2026' } });
    expect(ok.status).toBe(200);
    expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(200);
    void DESK;
  });

  it('직원: 본인 PIN 변경(쉬운 PIN 거부), 바꾼 뒤 새 PIN으로만 로그인', async () => {
    const s = await h.addStaff('가짜핀변경');
    const kiosk = await h.device('kiosk');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    expect((await h.call('POST', '/api/account/pin', { cookie, body: { currentPin: PIN, newPin: '1234', newPinConfirm: '1234' } })).status).toBe(400);
    expect((await h.call('POST', '/api/account/pin', { cookie, body: { currentPin: PIN, newPin: '7301', newPinConfirm: '7301' } })).status).toBe(200);
    expect((await h.call('POST', '/api/auth/staff', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: PIN } })).status).toBe(401);
    await h.loginStaff(kiosk.cookie, s.staffId, '7301');
  });
});

describe('O3: 첫 설치 관리자 흐름(admin/12345)', () => {
  it('3단계를 마치기 전에는 다른 기능 거부, 마친 뒤 12345로는 로그인 불가', async () => {
    // 이 테스트 동안만 원장을 '설치 직후' 상태로 바꾼다(원장은 한 명만 가능)
    await h.m.query('UPDATE core.account SET disabled_at = now() WHERE id = $1', [h.ownerId]);
    const admin = await h.m.query(
      `INSERT INTO core.account (role, login_id, password_hash, must_change_password) VALUES ('owner', 'admin', $1, true) RETURNING id`,
      [await hashSecret(INITIAL_ADMIN_PASSWORD)],
    );
    const owner = await h.device('owner');
    const login = await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { loginId: 'admin', password: INITIAL_ADMIN_PASSWORD } });
    expect(login.status).toBe(200);
    expect(login.body.setupComplete).toBe(false);
    const cookie = `${owner.cookie}; ${cookieFrom(login, 'dco_session')}`;

    // 건너뛰기 시도: 직원 목록·설정·운영 모두 거부
    for (const url of ['/api/staff', '/api/settings', '/api/ops/status', '/api/leave/inbox']) {
      const r = await h.call('GET', url, { cookie });
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('setup_required');
    }
    // 순서도 강제: 비밀번호 전에 OTP 불가
    expect((await h.call('POST', '/api/setup/otp/start', { cookie, body: {} })).body.code).toBe('password_first');
    // 1단계: 약한 비밀번호 거부
    const weak = await h.call('POST', '/api/setup/password', { cookie, body: { currentPassword: '12345', newPassword: 'admin12345678' } });
    expect(weak.status).toBe(400);
    expect((await h.call('POST', '/api/setup/password', { cookie, body: { currentPassword: '12345', newPassword: 'Strong-owner-2026' } })).status).toBe(200);
    // 2단계: OTP(틀린 코드 거부 → 맞는 코드)
    const start = await h.call('POST', '/api/setup/otp/start', { cookie, body: {} });
    expect(start.body.uri).toMatch(/^otpauth:\/\/totp\//);
    expect((await h.call('POST', '/api/setup/otp/confirm', { cookie, body: { code: '000000' } })).status).toBe(400);
    const secret = base32Decode(start.body.secret);
    expect((await h.call('POST', '/api/setup/otp/confirm', { cookie, body: { code: totpAt(secret, stepOf(Date.now())) } })).status).toBe(200);
    // 3단계 전 완료 시도 거부
    expect((await h.call('POST', '/api/setup/complete', { cookie, body: { printedConfirmed: true } })).body.code).toBe('steps_first');
    const codes = await h.call('POST', '/api/setup/recovery-codes', { cookie, body: {} });
    expect(codes.body.codes).toHaveLength(10);
    expect((await h.call('POST', '/api/setup/complete', { cookie, body: { printedConfirmed: true } })).status).toBe(200);
    expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(200);

    // 12345로는 더 이상 로그인 불가
    const old = await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { loginId: 'admin', password: INITIAL_ADMIN_PASSWORD } });
    expect(old.status).toBe(401);
    // 새 비밀번호 + 비상 복구 코드로 로그인(OTP 휴대폰 분실 대비), 같은 복구 코드는 한 번만
    const rc = codes.body.codes[0];
    expect((await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { loginId: 'admin', password: 'Strong-owner-2026', recoveryCode: rc } })).status).toBe(200);
    expect((await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { loginId: 'admin', password: 'Strong-owner-2026', recoveryCode: rc } })).status).toBe(401);

    // 원래 원장으로 되돌림
    await h.m.query('UPDATE core.account SET disabled_at = now() WHERE id = $1', [admin.rows[0].id]);
    await h.m.query('UPDATE core.account SET disabled_at = NULL, failed_attempts = 0 WHERE id = $1', [h.ownerId]);
  });
});

describe('4.1: 예상하지 못한 오류는 개인정보 없이 ops.error_log에', () => {
  it('직원 식별자는 해시로만, 메시지의 숫자·날짜·이메일은 가리고, 응답에는 일반 안내만', async () => {
    // 같은 DB에 서버를 하나 더 띄우고, 일부러 개인정보가 섞인 오류를 내는 시험용 경로를 붙인다
    const app2 = buildServer(h.config, { db: h.appDb, logStream: new Writable({ write: (c, _e, cb) => { logs2.push(String(c)); cb(); } }) });
    app2.get('/api/test-boom', async (req) => {
      requireAuth(req);
      throw new Error(`PIN ${PIN} 생년월일 1990-05-05 메일 fake@example.com 처리 실패`);
    });
    await app2.ready();
    const s = await h.addStaff('가짜에러');
    const kiosk = await h.device('kiosk');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const r = await app2.inject({ method: 'GET', url: '/api/test-boom', headers: { cookie } });
    await app2.close();
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ code: 'server_error', message: expect.stringContaining('잠시 뒤') });
    const e = await h.m.query(`SELECT level, code, message, staff_hash, context FROM ops.error_log ORDER BY id DESC LIMIT 1`);
    const row = e.rows[0];
    expect(row.code).toBe('GET /api/test-boom');
    expect(row.staff_hash).toMatch(/^[0-9a-f]{16}$/);
    const text = JSON.stringify(row) + logs2.join('');
    for (const secret of [PIN, '1990-05-05', 'fake@example.com', s.staffId, '가짜에러']) expect(text).not.toContain(secret);
    expect(row.message).toContain('[숫자]');
  });

  it('근로조건이 없는 직원처럼 자료에 문제가 있으면 500 대신 알아볼 수 있는 안내(409)와 경고 기록', async () => {
    const s = await h.addStaff('가짜조건없음');
    await h.m.query('DELETE FROM core.work_term WHERE staff_id = $1', [s.staffId]);
    const owner = await h.device('owner');
    const cookie = await h.loginOwner(owner.cookie);
    const r = await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'data_problem', message: expect.stringContaining('근로조건') });
    const e = await h.m.query(`SELECT level FROM ops.error_log ORDER BY id DESC LIMIT 1`);
    expect(e.rows[0].level).toBe('warn');
  });
});

describe('원장실 PC(owner) 원장 로그인 유지', () => {
  it('원장실 PC의 원장 세션은 12시간이 지나도 유지되고(쿠키도 10년), 로그아웃하면 끝난다. 데스크 PC는 12시간에 끝난다', async () => {
    const owner = await h.device('owner');
    const desk = await h.device('desk');
    await h.m.query('UPDATE core.account SET totp_last_step = NULL, failed_attempts = 0, locked_until = NULL WHERE id = $1', [h.ownerId]);
    const login = await h.call('POST', '/api/auth/login', { cookie: owner.cookie, body: { ...OWNER, otp: totpAt(h.totpSecret, stepOf(h.clock().getTime())) } });
    expect(login.status).toBe(200);
    const raw = login.headers['set-cookie'];
    const sessionCookie = (Array.isArray(raw) ? raw : [String(raw)]).map(String).find((c) => c.startsWith('dco_session='))!;
    expect(sessionCookie).toContain(`Max-Age=${3650 * 86400}`);
    const ownerCookie = `${owner.cookie}; ${cookieFrom(login, 'dco_session')}`;
    const deskCookie = await h.loginDesk(desk.cookie);
    try {
      h.advance(13 * 3600_000);
      expect((await h.call('GET', '/api/auth/me', { cookie: deskCookie })).status).toBe(401);
      expect((await h.call('GET', '/api/auth/me', { cookie: ownerCookie })).status).toBe(200);
      h.advance(400 * 86400_000);
      expect((await h.call('GET', '/api/auth/me', { cookie: ownerCookie })).status).toBe(200);
      expect((await h.call('POST', '/api/auth/logout', { cookie: ownerCookie, body: {} })).status).toBe(200);
      expect((await h.call('GET', '/api/auth/me', { cookie: ownerCookie })).body.account).toBeNull();
    } finally {
      h.resetClock();
    }
  });
});
