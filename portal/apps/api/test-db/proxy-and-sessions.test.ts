// 리뷰 수정 1차 PR-1: 접속 주소 위조(X-Forwarded-For)·자격 증명 변경 시 다른 세션 끝내기·OTP 재확인 잠금·"다른 모든 기기에서 로그아웃".
// 가짜 데이터만(김하나·이두리).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { base32Decode, hashSecret, stepOf, totpAt } from '@dental/security';
import { cookieFrom, DESK, OWNER, PIN, setup, type Harness } from './harness.ts';

const CADDY = '172.30.3.2';
const LAN = '192.0.2.0/24';

let h: Harness;
beforeAll(async () => {
  // 운영과 같은 모양: 업무망 대역 하나, Caddy 고정 주소 하나만 믿음
  h = await setup({ lanCidrs: [LAN], trustedProxies: [CADDY] });
});
afterAll(async () => {
  await h?.close();
});

const otpNow = () => totpAt(h.totpSecret, stepOf(h.clock().getTime()));
async function freshOtp(): Promise<string> {
  // 같은 30초 칸의 OTP는 한 번만 받으므로, 시험마다 마지막 사용 칸을 지운다
  await h.m.query('UPDATE core.account SET totp_last_step = NULL WHERE id = $1', [h.ownerId]);
  return otpNow();
}
/** 업무망 기기에서 Caddy 를 거쳐 온 요청(Caddy 는 받은 X-Forwarded-For 를 버리고 실제 주소만 적는다) */
const viaCaddy = (clientIp: string, extra: Record<string, string> = {}) => ({ remoteAddress: CADDY, headers: { 'x-forwarded-for': clientIp, ...extra } });

describe('접속 주소: 위조한 X-Forwarded-For 는 믿지 않는다', () => {
  it('업무망 밖 기기가 X-Forwarded-For: 127.0.0.1 을 보내도 실제 주소로 업무망 확인 → outside_lan', async () => {
    const direct = await h.call('GET', '/api/auth/me', { remoteAddress: '10.1.2.3', headers: { 'x-forwarded-for': '127.0.0.1' } });
    expect(direct.status).toBe(403);
    expect(direct.body.code).toBe('outside_lan');
    // Caddy 를 거쳐도 Caddy 가 적은 실제 주소(10.1.2.3)로 판단. 왼쪽에 끼워 넣은 127.0.0.1 은 무시
    for (const xff of ['10.1.2.3', '127.0.0.1, 10.1.2.3', '192.0.2.9, 10.1.2.3']) {
      const r = await h.call('GET', '/api/auth/me', viaCaddy(xff));
      expect(r.status, xff).toBe(403);
      expect(r.body.code).toBe('outside_lan');
    }
  });

  it('Caddy 가 아닌 컨테이너(예: 메신저 172.30.0.5)가 보낸 X-Forwarded-For 는 믿지 않는다', async () => {
    const r = await h.call('GET', '/api/auth/me', { remoteAddress: '172.30.0.5', headers: { 'x-forwarded-for': '192.0.2.70' } });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('outside_lan');
  });

  it('업무망 기기가 X-Forwarded-For: 127.0.0.1 을 보내도 접속 기록에는 실제 주소', async () => {
    const before = await h.m.query(`SELECT coalesce(max(id), 0) AS id FROM ops.access_log`);
    // 업무망 PC가 직접(앞단 없이) 위조 헤더를 붙임
    expect((await h.call('GET', '/api/auth/me', { remoteAddress: '192.0.2.50', headers: { 'x-forwarded-for': '127.0.0.1' } })).status).toBe(403);
    // Caddy 경유: Caddy 가 적은 주소만
    expect((await h.call('GET', '/api/auth/me', viaCaddy('127.0.0.1, 192.0.2.51'))).status).toBe(403);
    const rows = await h.m.query(
      `SELECT detail->>'ip' AS ip FROM ops.access_log WHERE id > $1 AND event = 'unregistered_device' ORDER BY id`,
      [before.rows[0].id],
    );
    expect(rows.rows.map((r) => r.ip)).toEqual(['192.0.2.50', '192.0.2.51']);
  });

  it('기기 등록 시도 제한(10분 10번)은 X-Forwarded-For 를 바꿔 가며 보내도 실제 주소로 센다', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const r = await h.call('POST', '/api/device/enroll', {
        remoteAddress: '192.0.2.61',
        headers: { 'x-forwarded-for': `127.0.0.${i + 1}` },
        body: { code: `WRONGCODE${i}`, name: '가짜 기기' },
      });
      codes.push(r.status);
    }
    expect(codes.slice(0, 10).every((c) => c === 400)).toBe(true);
    expect(codes[10]).toBe(429);
    // Caddy 경유로 맨 왼쪽만 바꿔도 마찬가지
    const viaCodes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const r = await h.call('POST', '/api/device/enroll', { ...viaCaddy(`10.0.0.${i + 1}, 192.0.2.62`), body: { code: `WRONGCODE${i}`, name: '가짜 기기' } });
      viaCodes.push(r.status);
    }
    expect(viaCodes[10]).toBe(429);
    // 다른 업무망 기기는 따로 센다
    expect((await h.call('POST', '/api/device/enroll', { ...viaCaddy('192.0.2.63'), body: { code: 'WRONGCODEX', name: '가짜 기기' } })).status).toBe(400);
  });

  it('로그인 시도 제한(10분 30번)도 실제 주소로 센다', async () => {
    const desk = await h.device('desk');
    let last = 0;
    for (let i = 0; i < 31; i++) {
      const r = await h.call('POST', '/api/auth/login', {
        cookie: desk.cookie,
        remoteAddress: '192.0.2.64',
        headers: { 'x-forwarded-for': `127.0.0.${i + 1}` },
        body: { loginId: `nobody${i}`, password: 'x' },
      });
      last = r.status;
      if (i < 30) expect(r.status).toBe(401);
    }
    expect(last).toBe(429);
  });
});

/** 이 파일의 나머지 요청은 업무망 기기가 Caddy 를 거쳐 온 것으로 */
function lan(ip = '192.0.2.20') {
  return viaCaddy(ip);
}
async function loginOwnerOn(deviceCookie: string): Promise<string> {
  await h.m.query('UPDATE core.account SET failed_attempts = 0, locked_until = NULL WHERE id = $1', [h.ownerId]);
  const otp = await freshOtp();
  const r = await h.call('POST', '/api/auth/login', { ...lan(), cookie: deviceCookie, body: { ...OWNER, otp } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return `${deviceCookie}; ${cookieFrom(r, 'dco_session')}`;
}
const me = (cookie: string) => h.call('GET', '/api/auth/me', { ...lan(), cookie });
const meStatus = async (cookie: string) => {
  const r = await me(cookie);
  return r.status === 200 && r.body.account ? 200 : r.status === 200 ? 'no-account' : r.status;
};

describe('비밀번호·OTP·PIN 을 바꾸면 그 계정의 다른 세션은 끝난다', () => {
  it('원장 비밀번호 변경 → 다른 기기의 원장 세션 401, 바꾼 기기는 그대로', async () => {
    const a = await h.device('owner');
    const b = await h.device('desk');
    const ca = await loginOwnerOn(a.cookie);
    const cb = await loginOwnerOn(b.cookie);
    expect(await meStatus(cb)).toBe(200);
    const next = 'Brand-new-owner-2026q';
    const r = await h.call('POST', '/api/account/password', { ...lan(), cookie: ca, body: { currentPassword: OWNER.password, newPassword: next } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await meStatus(ca)).toBe(200);
    const rb = await me(cb);
    expect(rb.body.account).toBeNull(); // 쿠키는 있지만 세션이 끝나 계정 없음
    expect((await h.call('GET', '/api/staff', { ...lan(), cookie: cb })).status).toBe(401);
    // 되돌림(다음 시험용). DB 로 바꿔도 트리거가 원장 세션을 모두 끝낸다(app.session_id 없음)
    await h.m.query('UPDATE core.account SET password_hash = $1 WHERE id = $2', [await hashSecret(OWNER.password), h.ownerId]);
    expect((await me(ca)).body.account).toBeNull();
  });

  it('데스크 비밀번호 변경 → 다른 데스크 PC의 같은 계정 세션 401', async () => {
    await h.addStaff('김하나', { desk: true });
    const d1 = await h.device('desk');
    const d2 = await h.device('desk');
    const loginDesk = async (cookie: string) => {
      const r = await h.call('POST', '/api/auth/login', { ...lan(), cookie, body: DESK });
      expect(r.status).toBe(200);
      return `${cookie}; ${cookieFrom(r, 'dco_session')}`;
    };
    const c1 = await loginDesk(d1.cookie);
    const c2 = await loginDesk(d2.cookie);
    const r = await h.call('POST', '/api/account/password', { ...lan(), cookie: c1, body: { currentPassword: DESK.password, newPassword: 'Desk-new-pass-2026z' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await meStatus(c1)).toBe(200);
    expect((await me(c2)).body.account).toBeNull();
  });

  it('직원 PIN 변경 → 다른 기기의 본인 세션 401. 원장이 PIN 을 초기화하면 그 직원 세션 모두 401', async () => {
    const { staffId } = await h.addStaff('이두리');
    const s1 = await h.device('station');
    const s2 = await h.device('station');
    const loginStaff = async (cookie: string, pin = PIN) => {
      const r = await h.call('POST', '/api/auth/staff', { ...lan(), cookie, body: { staffId, pin } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return `${cookie}; ${cookieFrom(r, 'dco_session')}`;
    };
    const c1 = await loginStaff(s1.cookie);
    const c2 = await loginStaff(s2.cookie);
    const r = await h.call('POST', '/api/account/pin', { ...lan(), cookie: c1, body: { currentPin: PIN, newPin: '8264', newPinConfirm: '8264' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await meStatus(c1)).toBe(200);
    expect((await me(c2)).body.account).toBeNull();

    const c3 = await loginStaff(s2.cookie, '8264');
    const owner = await h.device('owner');
    const oc = await loginOwnerOn(owner.cookie);
    expect((await h.call('POST', `/api/staff/${staffId}/pin-reset`, { ...lan(), cookie: oc, body: {} })).status).toBe(200);
    expect((await me(c1)).body.account).toBeNull();
    expect((await me(c3)).body.account).toBeNull();
    expect(await meStatus(oc)).toBe(200);
  });

  it('원장 OTP 다시 등록 → 다른 기기의 원장 세션 401', async () => {
    const a = await h.device('owner');
    const b = await h.device('desk');
    const ca = await loginOwnerOn(a.cookie);
    const cb = await loginOwnerOn(b.cookie);
    const start = await h.call('POST', '/api/account/otp/start', { ...lan(), cookie: ca, body: { otp: await freshOtp() } });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const secret = base32Decode(start.body.secret);
    const confirm = await h.call('POST', '/api/account/otp/confirm', { ...lan(), cookie: ca, body: { code: totpAt(secret, stepOf(h.clock().getTime())) } });
    expect(confirm.status, JSON.stringify(confirm.body)).toBe(200);
    expect(await meStatus(ca)).toBe(200);
    expect((await me(cb)).body.account).toBeNull();
    // 다음 시험을 위해 원래 OTP 비밀로 되돌림
    const { sealTotp } = await import('../src/services/secrets.ts');
    await h.m.query('UPDATE core.account SET totp_secret = $1, totp_last_step = NULL WHERE id = $2', [sealTotp(h.config, h.totpSecret), h.ownerId]);
  });
});

describe('원장 OTP 다시 등록·복구 코드 재발급: 5번 틀리면 15분 잠금', () => {
  it('OTP 재등록 시작에서 4번째까지 400, 5번째·6번째는 잠금(423). 맞는 OTP 도 잠금 중엔 거부, 로그인은 막지 않음, 15분 뒤 다시 됨', async () => {
    const a = await h.device('owner');
    const ca = await loginOwnerOn(a.cookie);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await h.call('POST', '/api/account/otp/start', { ...lan(), cookie: ca, body: { otp: '000000' } });
      statuses.push(r.status);
      if (i < 4) expect(r.body.code).toBe('wrong_otp');
      else expect(r.body.code).toBe('locked');
    }
    expect(statuses).toEqual([400, 400, 400, 400, 423, 423]);
    // 잠금 중에는 맞는 OTP·복구 코드 재발급도 거부
    expect((await h.call('POST', '/api/account/otp/start', { ...lan(), cookie: ca, body: { otp: await freshOtp() } })).status).toBe(423);
    expect((await h.call('POST', '/api/account/recovery-codes', { ...lan(), cookie: ca, body: { otp: await freshOtp() } })).status).toBe(423);
    // 세션은 그대로이고 로그인도 된다(로그인 잠금과 별개)
    expect(await meStatus(ca)).toBe(200);
    const b = await h.device('owner');
    await loginOwnerOn(b.cookie);
    const log = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'account_locked' AND detail->>'scope' = 'otp_reauth'`);
    expect(log.rows[0].n).toBe(1);
    h.advance(16 * 60_000);
    try {
      const after = await h.call('POST', '/api/account/otp/start', { ...lan(), cookie: ca, body: { otp: await freshOtp() } });
      expect(after.status, JSON.stringify(after.body)).toBe(200);
      const row = await h.m.query('SELECT otp_reauth_failures AS n, otp_reauth_locked_until AS u FROM core.account WHERE id = $1', [h.ownerId]);
      expect(row.rows[0]).toEqual({ n: 0, u: null });
    } finally {
      h.resetClock();
    }
  });

  it('복구 코드 재발급도 같은 횟수로 센다(재등록 3번 + 재발급 2번 = 잠금)', async () => {
    const a = await h.device('owner');
    const ca = await loginOwnerOn(a.cookie);
    for (let i = 0; i < 3; i++) expect((await h.call('POST', '/api/account/otp/start', { ...lan(), cookie: ca, body: { otp: '111111' } })).status).toBe(400);
    expect((await h.call('POST', '/api/account/recovery-codes', { ...lan(), cookie: ca, body: { otp: '111111' } })).status).toBe(400);
    expect((await h.call('POST', '/api/account/recovery-codes', { ...lan(), cookie: ca, body: { otp: '111111' } })).status).toBe(423);
    await h.m.query('UPDATE core.account SET otp_reauth_failures = 0, otp_reauth_locked_until = NULL WHERE id = $1', [h.ownerId]);
  });
});

describe('원장 설정: 다른 모든 기기에서 로그아웃', () => {
  it('지금 기기만 남기고 원장의 다른 세션을 모두 끝낸다. 접속 기록. 직원·데스크는 쓸 수 없음', async () => {
    const a = await h.device('owner');
    const b = await h.device('owner');
    const c = await h.device('desk');
    const ca = await loginOwnerOn(a.cookie);
    const cb = await loginOwnerOn(b.cookie);
    const cc = await loginOwnerOn(c.cookie);
    const list = await h.call('GET', '/api/account/sessions', { ...lan(), cookie: ca });
    expect(list.status).toBe(200);
    expect(list.body.sessions.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(list.body.sessions.length).toBeGreaterThanOrEqual(3);
    const r = await h.call('POST', '/api/account/sessions/revoke-others', { ...lan(), cookie: ca, body: {} });
    expect(r.status).toBe(200);
    expect(r.body.revoked).toBeGreaterThanOrEqual(2);
    expect(await meStatus(ca)).toBe(200);
    expect((await me(cb)).body.account).toBeNull();
    expect((await me(cc)).body.account).toBeNull();
    expect((await h.call('GET', '/api/staff', { ...lan(), cookie: cb })).status).toBe(401);
    const after = await h.call('GET', '/api/account/sessions', { ...lan(), cookie: ca });
    expect(after.body.sessions).toHaveLength(1);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'sessions_revoked' ORDER BY id DESC LIMIT 1`);
    expect(log.rows[0].detail.revoked).toBe(r.body.revoked);

    const { staffId } = await h.addStaff('박세나');
    const st = await h.device('station');
    const sr = await h.call('POST', '/api/auth/staff', { ...lan(), cookie: st.cookie, body: { staffId, pin: PIN } });
    const sc = `${st.cookie}; ${cookieFrom(sr, 'dco_session')}`;
    expect((await h.call('POST', '/api/account/sessions/revoke-others', { ...lan(), cookie: sc, body: {} })).status).toBe(403);
    expect((await h.call('GET', '/api/account/sessions', { ...lan(), cookie: sc })).status).toBe(403);
  });

  it('원장 로그인 유지 기간: 원장실 기기는 로그아웃까지, 데스크 기기의 원장 로그인은 12시간', async () => {
    const office = await h.device('owner');
    const desk = await h.device('desk');
    const co = await loginOwnerOn(office.cookie);
    const cd = await loginOwnerOn(desk.cookie);
    h.advance(12 * 3600_000 + 60_000);
    try {
      expect(await meStatus(co)).toBe(200);
      expect((await h.call('GET', '/api/staff', { ...lan(), cookie: cd })).status).toBe(401);
    } finally {
      h.resetClock();
    }
  });
});
