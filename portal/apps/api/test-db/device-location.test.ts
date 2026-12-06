// 2026-11-02 원장님 승인 "기기 자리 이름 바꾸기 버튼 만들고 등록 코드에 자리 이름 꼭 넣게": 
// 데스크·체어 PC 등록 코드는 자리 이름 필수, 이름·자리 바꾸면 접속 기록, 목록엔 토큰 없음·체어 이름 목록 포함. 가짜 데이터만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(async () => {
  await h?.close();
});

describe('기기 자리 이름', () => {
  it('등록 코드: station·desk는 자리 이름 필수(400 한국어), owner·kiosk·display는 없어도 됨', async () => {
    const owner = await h.device('owner');
    const cookie = await h.loginOwner(owner.cookie);
    const code = (body: object) => h.call('POST', '/api/devices/enrollment-codes', { cookie, body });
    for (const purpose of ['station', 'desk']) {
      for (const body of [{ purpose }, { purpose, location: '   ' }]) {
        const r = await code(body);
        expect(r.status, JSON.stringify(body)).toBe(400);
      }
      expect((await code({ purpose })).body.message).toContain('자리 이름을 넣어 주세요.');
    }
    expect((await code({ purpose: 'desk', location: '데스크(가짜 A)' })).status).toBe(200);
    for (const purpose of ['owner', 'kiosk', 'display']) expect((await code({ purpose })).status, purpose).toBe(200);
  });

  it('목록: 토큰 없이, 메신저 체어 이름(chairs)과 함께', async () => {
    const owner = await h.device('owner');
    const cookie = await h.loginOwner(owner.cookie);
    await h.device('station', '가짜 체어 PC', '가짜체어 L1');
    const r = await h.call('GET', '/api/devices', { cookie });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/token/i);
    expect(r.body.chairs).toEqual(expect.arrayContaining(['1번', '수술실']));
    for (const d of r.body.devices) expect(Object.keys(d).sort()).toEqual(['id', 'location', 'name', 'purpose', 'registered_at', 'reports_role', 'revoked_at']);
    // 원장만
    const desk = await h.device('desk', undefined, '데스크(가짜 L)');
    expect((await h.call('GET', '/api/devices', { cookie: desk.cookie })).status).toBeGreaterThanOrEqual(401);
  });

  it('이름·자리 바꾸기: 바뀐 것마다 접속 기록(setting_changed), 데스크·체어 PC 자리 비우기는 400', async () => {
    const owner = await h.device('owner');
    const cookie = await h.loginOwner(owner.cookie);
    const pc = await h.device('station', '가짜 PC 원래', '가짜체어 P1');
    const logs = async () =>
      (await h.m.query(`SELECT target, detail FROM ops.access_log WHERE event = 'setting_changed' AND target = $1 ORDER BY id`, [`device:${pc.id}`])).rows;
    const r = await h.call('PATCH', `/api/devices/${pc.id}`, { cookie, body: { name: '가짜 PC 새 이름', location: '가짜체어 P2' } });
    expect(r.status).toBe(200);
    expect(await logs()).toEqual([
      { target: `device:${pc.id}`, detail: { what: 'device.name', from: '가짜 PC 원래', to: '가짜 PC 새 이름' } },
      { target: `device:${pc.id}`, detail: { what: 'device.location', from: '가짜체어 P1', to: '가짜체어 P2' } },
    ]);
    // 같은 값으로 저장 → 기록 안 늘어남
    expect((await h.call('PATCH', `/api/devices/${pc.id}`, { cookie, body: { location: '가짜체어 P2' } })).status).toBe(200);
    expect(await logs()).toHaveLength(2);
    const clear = await h.call('PATCH', `/api/devices/${pc.id}`, { cookie, body: { location: null } });
    expect(clear.status).toBe(400);
    expect(clear.body.message).toContain('자리 이름을 넣어 주세요.');
  });

  it('수술일정 보기를 바꾸면 접속 기록에 남고, 없는 값은 거부한다', async () => {
    const owner = await h.device('owner');
    const cookie = await h.loginOwner(owner.cookie);
    const pc = await h.device('station', '가짜 수술 설정', '가짜체어 수술설정');
    const logs = async () =>
      (await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'setting_changed' AND target = $1 ORDER BY id`, [`device:${pc.id}`])).rows.map(
        (r: { detail: unknown }) => r.detail,
      );
    const set = await h.call('PATCH', `/api/devices/${pc.id}`, { cookie, body: { reportsRole: 'staff' } });
    expect(set.status).toBe(200);
    expect(set.body.device.reports_role).toBe('staff');
    expect(await logs()).toEqual([{ what: 'device.reports_role', from: null, to: 'staff' }]);
    expect((await h.call('PATCH', `/api/devices/${pc.id}`, { cookie, body: { reportsRole: 'staff' } })).status).toBe(200);
    expect(await logs()).toHaveLength(1);
    const off = await h.call('PATCH', `/api/devices/${pc.id}`, { cookie, body: { reportsRole: null } });
    expect(off.status).toBe(200);
    expect(off.body.device.reports_role).toBeNull();
    expect(await logs()).toEqual([
      { what: 'device.reports_role', from: null, to: 'staff' },
      { what: 'device.reports_role', from: 'staff', to: null },
    ]);
    expect((await h.call('PATCH', `/api/devices/${pc.id}`, { cookie, body: { reportsRole: 'owner' } })).status).toBe(400);
    const staff = await h.addStaff('가짜기기설정');
    const staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, staff.staffId);
    expect((await h.call('PATCH', `/api/devices/${pc.id}`, { cookie: staffCookie, body: { reportsRole: 'lab' } })).status).toBe(403);
  });
});
