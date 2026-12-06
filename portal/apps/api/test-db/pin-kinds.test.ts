// 리뷰 수정 1차 PR-4: PIN 4자리 기본 + 선택 6자리·영문+숫자. 종류 저장, 로그인·키오스크 자판용 종류, 기기별 시도 제한. 가짜 직원만.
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

const change = (cookie: string, currentPin: string, newPin: string) =>
  h.call('POST', '/api/account/pin', { cookie, body: { currentPin, newPin, newPinConfirm: newPin } });
const kindOf = async (staffId: string) =>
  (await h.m.query(`SELECT pin_kind FROM core.account WHERE staff_id = $1 AND role = 'staff'`, [staffId])).rows[0].pin_kind as string;

describe('PIN 종류별 변경·로그인', () => {
  it('4자리·6자리·영문 섞기로 각각 바꾸고 그 PIN으로 로그인(PIN 출퇴근 포함). 종류가 저장되고 board·me 에 보인다', async () => {
    const s = await h.addStaff('김하나');
    expect(await kindOf(s.staffId)).toBe('digit4'); // 기존 계정은 기본 digit4
    const station = await h.device('station');
    const kiosk = await h.device('kiosk');
    let cur = PIN;
    for (const [next, kind] of [['730159', 'digit6'], ['Hana2026', 'alnum'], ['8264', 'digit4'], ['kim7301ab', 'alnum']] as const) {
      const cookie = await h.loginStaff(station.cookie, s.staffId, cur);
      const r = await change(cookie, cur, next);
      expect(r.status, `${next} ${JSON.stringify(r.body)}`).toBe(200);
      expect(r.body.pinKind).toBe(kind);
      expect(await kindOf(s.staffId)).toBe(kind);
      // 새 PIN 으로 로그인·me 에 종류
      const again = await h.loginStaff(station.cookie, s.staffId, next);
      expect((await h.call('GET', '/api/auth/me', { cookie: again })).body.account.pinKind).toBe(kind);
      // 출퇴근 태블릿·로그인 이름 목록에 종류(PIN·해시는 없음)
      for (const url of ['/api/kiosk/board', '/api/kiosk/board?for=leave']) {
        const b = await h.call('GET', url, { cookie: kiosk.cookie });
        const row = b.body.staff.find((x: { staffId: string }) => x.staffId === s.staffId);
        expect(row.pinKind, url).toBe(kind);
        expect(JSON.stringify(row)).not.toMatch(/argon2|pin_hash/);
      }
      // 옛 PIN 은 안 됨
      expect((await h.call('POST', '/api/auth/staff', { cookie: station.cookie, body: { staffId: s.staffId, pin: cur } })).status).toBe(401);
      await h.m.query(`UPDATE core.account SET failed_attempts = 0 WHERE staff_id = $1`, [s.staffId]);
      cur = next;
    }
    // 영문 PIN 으로 출퇴근 태블릿 PIN 출퇴근도 된다
    const punch = await h.call('POST', '/api/kiosk/pin-punch', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: cur } });
    expect(punch.status, JSON.stringify(punch.body)).toBe(200);
  });

  it('5자리·영문만·13자·기호·쉬운 PIN 은 400(형식/쉬움), 종류는 그대로', async () => {
    const s = await h.addStaff('이두리');
    const station = await h.device('station');
    const cookie = await h.loginStaff(station.cookie, s.staffId);
    for (const bad of ['73015', 'abcdefgh', 'kim7301kim730', 'kim-7301', '7301592']) {
      const r = await change(cookie, PIN, bad);
      expect(r.status, bad).toBe(400);
      expect(r.body.details.problem, bad).toBe('format');
    }
    for (const weak of ['123456', '111111', '121212', 'abc123', 'qwer1234', 'password1']) {
      const r = await change(cookie, PIN, weak);
      expect(r.status, weak).toBe(400);
      expect(r.body.details.problem, weak).toBe('weak');
    }
    expect(await kindOf(s.staffId)).toBe('digit4');
  });

  it('원장 PIN 초기화는 숫자 4자리(digit4)로 되돌린다', async () => {
    const s = await h.addStaff('박세나');
    const station = await h.device('station');
    const cookie = await h.loginStaff(station.cookie, s.staffId);
    expect((await change(cookie, PIN, 'Sena2026x')).status).toBe(200);
    expect(await kindOf(s.staffId)).toBe('alnum');
    const r = await h.call('POST', `/api/staff/${s.staffId}/pin-reset`, { cookie: ownerCookie });
    expect(r.status).toBe(200);
    expect(r.body.initialPin).toMatch(/^\d{4}$/);
    expect(await kindOf(s.staffId)).toBe('digit4');
  });

  it('DB 함수는 종류가 틀리면 거부한다', async () => {
    const s = await h.addStaff('최다온');
    const c = await h.db.connect('app_login');
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE r_staff');
      await c.query(`SELECT set_config('app.account_id', $1, true)`, [s.accountId]);
      await expect(c.query(`SELECT core.change_own_pin('$argon2id$x', 'digit5')`)).rejects.toThrow(/PIN 종류/);
      await c.query('ROLLBACK');
    } finally {
      await c.end();
    }
  });
});

describe('기기별 PIN 시도 제한(출퇴근 태블릿·직원 로그인)', () => {
  it('한 기기에서 여러 직원을 번갈아 10번 틀리면 그 기기는 10분 동안 429(맞는 PIN 도), 다른 기기는 그대로', async () => {
    const staff = await Promise.all(['가짜제한가', '가짜제한나', '가짜제한다'].map((n) => h.addStaff(n)));
    const kiosk = await h.device('kiosk');
    const other = await h.device('kiosk');
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      // 직원마다 4번까지만 틀려 계정 잠금(5회)에는 걸리지 않게 번갈아 고름
      const s = staff[i % 3]!;
      const r = await h.call('POST', '/api/kiosk/pin-punch', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: '0918' } });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 10).every((x) => x === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    const right = await h.call('POST', '/api/kiosk/pin-punch', { cookie: kiosk.cookie, body: { staffId: staff[0]!.staffId, pin: PIN } });
    expect(right.status).toBe(429);
    expect(right.body.code).toBe('too_many_attempts');
    // 휴게 미사용 요청도 같은 기기 한도
    expect((await h.call('POST', '/api/kiosk/rest-waiver', { cookie: kiosk.cookie, body: { staffId: staff[0]!.staffId, pin: PIN } })).status).toBe(429);
    // 다른 기기는 영향 없음
    await h.m.query(`UPDATE core.account SET failed_attempts = 0 WHERE staff_id = ANY($1::uuid[])`, [staff.map((s) => s.staffId)]);
    expect((await h.call('POST', '/api/kiosk/pin-punch', { cookie: other.cookie, body: { staffId: staff[1]!.staffId, pin: PIN } })).status).toBe(200);
    // 10분 지나면 다시
    h.advance(11 * 60_000);
    try {
      expect((await h.call('POST', '/api/kiosk/pin-punch', { cookie: kiosk.cookie, body: { staffId: staff[2]!.staffId, pin: PIN } })).status).toBe(200);
    } finally {
      h.resetClock();
    }
  });

  it('직원 PIN 로그인도 기기별로 같은 한도', async () => {
    const staff = await Promise.all(['가짜제한라', '가짜제한마', '가짜제한바'].map((n) => h.addStaff(n)));
    const station = await h.device('station');
    for (let i = 0; i < 10; i++) {
      const r = await h.call('POST', '/api/auth/staff', { cookie: station.cookie, body: { staffId: staff[i % 3]!.staffId, pin: '0918' } });
      expect(r.status).toBe(401);
    }
    expect((await h.call('POST', '/api/auth/staff', { cookie: station.cookie, body: { staffId: staff[0]!.staffId, pin: PIN } })).status).toBe(429);
  });
});
