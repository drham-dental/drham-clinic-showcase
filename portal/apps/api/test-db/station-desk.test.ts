// 2026-10-24 원장 결정(ADR 006 §7·§9): 진료실·체어 PC(station)는 개인 화면에 항상 개인 PIN 로그인,
// 무조작 자동 로그아웃 기본 없음·원장 설정(22:10·22:20·22:21, 최대 12시간), 메신저 자리(station·desk·owner) 위치는 겹치지 않음.
// auth.test.ts와 로그인 횟수 제한(IP당 10분 30회)을 나눠 쓰지 않도록 따로 둔 파일.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(async () => {
  await h?.close();
});

describe('4.13: 자리(위치)와 진료실·체어 PC 개인 화면', () => {
  it('쓰는 중인 자리(station·desk·owner) 위치는 겹칠 수 없다(대소문자·띄어쓰기 무시, 0020): 코드·등록·위치 바꾸기 모두 409 location_taken, 해제하면 다시 쓸 수 있음', async () => {
    const owner = await h.device('owner');
    const ownerCookie = await h.loginOwner(owner.cookie);
    const code = (location: string) => h.call('POST', '/api/devices/enrollment-codes', { cookie: ownerCookie, body: { purpose: 'station', location } });
    const a = await h.device('station', undefined, '체어 11(가짜)');
    for (const same of ['체어 11(가짜)', '체어11(가짜)', '  체어  11(가짜) ']) {
      const r = await code(same);
      expect(r.status, same).toBe(409);
      expect(r.body.code).toBe('location_taken');
    }
    // 코드를 먼저 받아 두었는데 그 사이 다른 PC가 그 위치로 등록된 경우 → 등록 시 409, 코드는 그대로 남음
    const c = await code('체어 12(가짜)');
    expect(c.status).toBe(200);
    const b = await h.device('station', undefined, '체어 12(가짜)');
    const enroll = await h.call('POST', '/api/device/enroll', { body: { code: c.body.code, name: '체어 12 두 번째' } });
    expect(enroll.status).toBe(409);
    expect(enroll.body.code).toBe('location_taken');
    // 위치 바꾸기로 겹치게 할 수 없음
    const p = await h.call('PATCH', `/api/devices/${b.id}`, { cookie: ownerCookie, body: { location: '체어 11(가짜)' } });
    expect(p.status).toBe(409);
    expect(p.body.code).toBe('location_taken');
    // 데스크·원장실 기기도 자리: station과 같은 이름 불가(0020, 22:14 결정)
    const dk = await h.call('POST', '/api/devices/enrollment-codes', { cookie: ownerCookie, body: { purpose: 'desk', location: '체어 11(가짜)' } });
    expect(dk.status).toBe(409);
    expect((await h.call('POST', '/api/devices/enrollment-codes', { cookie: ownerCookie, body: { purpose: 'owner', location: '원장실(가짜 테스트)' } })).status).toBe(200);
    // 자리가 아닌 종류(display)는 같은 위치를 써도 됨
    expect((await h.call('POST', '/api/devices/enrollment-codes', { cookie: ownerCookie, body: { purpose: 'display', location: '체어 11(가짜)' } })).status).toBe(200);
    // 해제하면 그 위치를 다시 쓸 수 있음
    await h.m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [a.id]);
    expect((await code('체어 11(가짜)')).status).toBe(200);
    expect((await h.call('PATCH', `/api/devices/${b.id}`, { cookie: ownerCookie, body: { location: '체어 11(가짜)' } })).status).toBe(200);
  });

  it('개인 화면(내 연차·연차 신청·출퇴근)은 체어 PC에서도 항상 개인 PIN 로그인 필요, 로그아웃·만료 뒤엔 공용 상태(계정 없음)', async () => {
    const pc = await h.device('station');
    const me = await h.call('GET', '/api/auth/me', { cookie: pc.cookie });
    expect(me.status).toBe(200);
    expect(me.body.account ?? null).toBeNull();
    expect(me.body.device).toMatchObject({ purpose: 'station' });
    for (const path of ['/api/leave/me', '/api/attendance/week', '/api/leave/requests']) {
      const r = await h.call('GET', path, { cookie: pc.cookie });
      expect(r.status, path).toBe(401);
    }
    expect((await h.call('POST', '/api/leave/requests', { cookie: pc.cookie, body: {} })).status).toBe(401);
    const s = await h.addStaff('가짜체어개인');
    const cookie = await h.loginStaff(pc.cookie, s.staffId);
    expect((await h.call('GET', '/api/leave/me', { cookie })).status).toBe(200);
    expect((await h.call('POST', '/api/auth/logout', { cookie, body: {} })).status).toBe(200);
    expect((await h.call('GET', '/api/leave/me', { cookie })).status).toBe(401);
    const after = await h.call('GET', '/api/auth/me', { cookie: pc.cookie });
    expect(after.body.account ?? null).toBeNull();
    expect(after.body.device).toMatchObject({ purpose: 'station' });
  });
});

describe('P6: 무조작 자동 로그아웃 — 기본 없음(원장실·데스크), 공용 PC 개인 로그인 60초, 원장이 설정에서 조절(2026-10-24 22:20·22:21)', () => {
  const setIdle = (v: Record<string, number>) => h.m.query(`UPDATE core.setting SET value = $1 WHERE key = 'auto_logout_seconds'`, [JSON.stringify(v)]);
  const DEFAULTS = { kiosk: 60, desk: 0, owner: 0, station: 60 };

  it('데스크 PC는 기본 무조작 자동 로그아웃 없음, 로그인 12시간이 지나면 끝(데스크는 개인 세션)', async () => {
    const has = await h.m.query(`SELECT 1 FROM core.account WHERE login_id = 'desk1'`);
    if (!has.rowCount) await h.addStaff('가짜데스크', { desk: true });
    const desk = await h.device('desk');
    const cookie = await h.loginDesk(desk.cookie);
    try {
      expect((await h.call('GET', '/api/auth/me', { cookie })).body.account).toMatchObject({ role: 'desk', idleSeconds: 0 });
      h.advance(5 * 60_000 + 1000); // 예전 5분 규칙이면 여기서 끝났다
      expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(200);
      h.advance(8 * 3600_000); // 8시간 넘게 손대지 않아도 그대로
      expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(200);
      h.advance(4 * 3600_000); // 로그인 + 12시간 지남
      const r = await h.call('GET', '/api/staff', { cookie });
      expect(r.status).toBe(401);
    } finally {
      h.resetClock();
    }
  });

  it('원장이 설정에서 바꾸면 서버·화면(me.idleSeconds)이 바로 따른다: 개인 로그인 3분 → 3분, 0으로 해도 개인 로그인은 60초(모든 자리, PR-2), 데스크 2분', async () => {
    const s = await h.addStaff('가짜설정직원');
    const station = await h.device('station', undefined, '가짜 체어 설정');
    try {
      let cookie = await h.loginStaff(station.cookie, s.staffId);
      expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.idleSeconds).toBe(60);
      await setIdle({ ...DEFAULTS, station: 180, desk: 120 });
      expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.idleSeconds).toBe(180);
      await setIdle({ ...DEFAULTS, station: 0, desk: 120 });
      // 개인 직원 로그인은 모든 자리에서 무조작 자동 로그아웃(정리안 D) — 0 이어도 60초
      expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.idleSeconds).toBe(60);
      h.advance(61_000);
      expect((await h.call('GET', '/api/leave/me', { cookie })).status).toBe(401);
      h.resetClock();
      // 데스크 PC 에서 개인 직원 PIN 로그인도 같은 개인 로그인 시간(데스크 공용 계정 2분과 별개)
      const deskPc = await h.device('desk');
      cookie = await h.loginStaff(deskPc.cookie, s.staffId);
      expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.idleSeconds).toBe(60);
      h.advance(61_000);
      expect((await h.call('GET', '/api/leave/me', { cookie })).status).toBe(401);
      h.resetClock();
      const desk = await h.device('desk');
      cookie = await h.loginDesk(desk.cookie);
      expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.idleSeconds).toBe(120);
      h.advance(121_000);
      expect((await h.call('GET', '/api/staff', { cookie })).status).toBe(401);
    } finally {
      h.resetClock();
      await setIdle(DEFAULTS);
    }
  });

  it('설정 저장: 원장만, 0~43200초(owner·desk·station 모두 필요, 모르는 칸 거부), 바꾼 내용은 접속 기록에', async () => {
    const owner = await h.device('owner');
    const cookie = await h.loginOwner(owner.cookie);
    const put = (value: unknown, c = cookie) => h.call('PUT', '/api/settings/auto_logout_seconds', { cookie: c, body: { value } });
    try {
      for (const bad of [
        { ...DEFAULTS, desk: 43201 },
        { ...DEFAULTS, owner: -1 },
        { ...DEFAULTS, station: 1.5 },
        { kiosk: 60, desk: 0, owner: 0 },
        { ...DEFAULTS, phone: 0 },
        { ...DEFAULTS, kiosk: 0 }, // 출퇴근 태블릿은 이번 범위 밖 — 옛 범위(15~600초) 그대로
      ]) {
        expect((await put(bad)).status).toBe(400);
      }
      expect((await put({ ...DEFAULTS, owner: 43200, desk: 300, station: 0 })).status).toBe(200);
      const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'setting_changed' AND target = 'setting:auto_logout_seconds' ORDER BY id DESC LIMIT 1`);
      expect(log.rows[0].detail).toEqual({ before: DEFAULTS, after: { ...DEFAULTS, owner: 43200, desk: 300, station: 0 } });
      expect((await put(DEFAULTS)).status).toBe(200);
      // 데스크 계정은 바꿀 수 없음
      const has = await h.m.query(`SELECT 1 FROM core.account WHERE login_id = 'desk1'`);
      if (!has.rowCount) await h.addStaff('가짜데스크', { desk: true });
      const deskCookie = await h.loginDesk((await h.device('desk')).cookie);
      expect((await put({ ...DEFAULTS, desk: 600 }, deskCookie)).status).toBe(403);
      const now = await h.m.query(`SELECT value FROM core.setting WHERE key = 'auto_logout_seconds'`);
      expect(now.rows[0].value).toEqual(DEFAULTS);
    } finally {
      await setIdle(DEFAULTS);
    }
  });
});
