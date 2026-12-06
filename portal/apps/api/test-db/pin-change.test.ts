// 첫 PIN 강제 변경(2026-10-28 원장님): 첫 PIN 세션은 PIN 변경만, 나머지 409 pin_change_required. 가짜 직원·가짜 PIN만 사용.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PIN, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
});
afterAll(async () => {
  await h?.close();
});

const markInitial = (staffId: string) => h.m.query(`UPDATE core.account SET pin_is_initial = true WHERE staff_id = $1 AND role = 'staff'`, [staffId]);
const change = (cookie: string, currentPin: string, newPin: string, newPinConfirm = newPin) =>
  h.call('POST', '/api/account/pin', { cookie, body: { currentPin, newPin, newPinConfirm } });

describe('첫 로그인 PIN 변경', () => {
  it('첫 PIN으로 로그인하면 pinIsInitial=true, PIN 변경 말고는 409', async () => {
    const s = await h.addStaff('가짜첫핀A');
    await markInitial(s.staffId);
    const station = await h.device('station', undefined, '체어 1');
    const login = await h.call('POST', '/api/auth/staff', { cookie: station.cookie, body: { staffId: s.staffId, pin: PIN } });
    expect(login.status).toBe(200);
    expect(login.body.pinIsInitial).toBe(true);
    const cookie = await h.loginStaff(station.cookie, s.staffId);
    for (const path of ['/api/leave/me', `/api/leave/staff/${s.staffId}`, '/api/kiosk/board']) {
      const r = await h.call('GET', path, { cookie });
      if (path.startsWith('/api/kiosk/')) expect(r.status).not.toBe(409);
      else expect(r.status, path).toBe(409);
      if (r.status === 409) expect(r.body.code).toBe('pin_change_required');
    }
    const me = await h.call('GET', '/api/auth/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.body.account.pinIsInitial).toBe(true);
  });

  it('약한 PIN·다른 확인·지금과 같은 PIN은 400, 바꾸면 pin_is_initial=false·접속 기록·다른 API 열림', async () => {
    const s = await h.addStaff('가짜첫핀B');
    await markInitial(s.staffId);
    const kiosk = await h.device('kiosk');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    for (const weak of ['0000', '1111', '1234', '4321', '0123', '9876', '1004', '2580', '1212'])
      expect((await change(cookie, PIN, weak)).status, weak).toBe(400);
    expect((await change(cookie, PIN, PIN)).status).toBe(400);
    expect((await change(cookie, PIN, '7301', '7302')).status).toBe(400);
    expect((await change(cookie, '9990', '7301')).status).toBe(401);
    expect((await change(cookie, PIN, '7301')).status).toBe(200);
    const acc = await h.m.query(`SELECT pin_is_initial, failed_attempts FROM core.account WHERE staff_id = $1 AND role = 'staff'`, [s.staffId]);
    expect(acc.rows[0]).toMatchObject({ pin_is_initial: false, failed_attempts: 0 });
    const log = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'pin_changed' AND target = $1`, [`account:${s.accountId}`]);
    expect(log.rows[0].n).toBe(1);
    expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.pinIsInitial).toBe(false);
    expect((await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie })).status).not.toBe(409);
    await h.loginStaff(kiosk.cookie, s.staffId, '7301');
  });

  it('원장 PIN 초기화는 다시 첫 PIN 상태로 만들어 규칙이 또 적용된다', async () => {
    const s = await h.addStaff('가짜첫핀C');
    const r = await h.call('POST', `/api/staff/${s.staffId}/pin-reset`, { cookie: ownerCookie });
    expect(r.status).toBe(200);
    const kiosk = await h.device('kiosk');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId, r.body.initialPin);
    expect((await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie })).status).toBe(409);
    expect((await change(cookie, r.body.initialPin, '5829')).status).toBe(200);
    expect((await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie })).status).not.toBe(409);
  });
});
