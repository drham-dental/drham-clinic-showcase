// 확정 메뉴와 함께 넣는 계약: 승인 대기 건수, 직종, 퇴사자 기록. 가짜 이름만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nextWeekdays, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let staffCookie: string;
let deskCookie: string;
let deviceCookie: string;

beforeAll(async () => {
  h = await setup();
  const ownerDevice = await h.device('owner');
  deviceCookie = ownerDevice.cookie;
  ownerCookie = await h.loginOwner(ownerDevice.cookie);
  const staff = await h.addStaff('가짜대기직원');
  staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, staff.staffId);
  await h.addStaff('가짜확정데스크', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
  const day = nextWeekdays(seoulToday(), 1)[0];
  expect((await h.call('POST', '/api/leave/requests', { cookie: staffCookie, body: { date: day, unit: 'full' } })).status).toBe(200);
});
afterAll(async () => {
  await h?.close();
});

describe('GET /portal/api/leave/pending-count', () => {
  it('원장만 {"count":N}. 비로그인 401, 원장 아님 403, no-store, 숫자 외 키 없음', async () => {
    const owner = await h.call('GET', '/portal/api/leave/pending-count', { cookie: ownerCookie });
    expect(owner.status).toBe(200);
    expect(owner.headers['cache-control']).toBe('no-store');
    expect(Object.keys(owner.body)).toEqual(['count']);
    expect(owner.body.count).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(owner.body)).toBe(`{"count":${owner.body.count}}`);

    const anon = await h.call('GET', '/portal/api/leave/pending-count', { cookie: deviceCookie });
    expect(anon.status).toBe(401);
    expect(anon.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(anon.body)).not.toMatch(/count":[0-9]/);

    const staff = await h.call('GET', '/portal/api/leave/pending-count', { cookie: staffCookie });
    expect(staff.status).toBe(403);
    expect(staff.headers['cache-control']).toBe('no-store');
    const desk = await h.call('GET', '/portal/api/leave/pending-count', { cookie: deskCookie });
    expect(desk.status).toBe(403);
  });
});

describe('직종·퇴사자', () => {
  it('직종은 새 목록만 받고, 퇴사자는 목록에서 빠지며 기록은 남는다', async () => {
    const bad = await h.call('POST', '/api/staff', {
      cookie: ownerCookie,
      body: { name: '가짜데스크직종', jobTitle: '데스크', hireDate: '2026-01-06', term: { employmentType: 'regular', dailyMinutes: [480, 480, 480, 480, 480, 0, 0] } },
    });
    expect(bad.status).toBe(400);

    const made = await h.call('POST', '/api/staff', {
      cookie: ownerCookie,
      body: { name: '가짜직종직원', jobTitle: '치과기공사', hireDate: '2024-03-04', term: { employmentType: 'regular', dailyMinutes: [480, 480, 480, 480, 480, 0, 0] } },
    });
    expect(made.status).toBe(200);
    const id = made.body.staff.id as string;
    expect((await h.call('PATCH', `/api/staff/${id}`, { cookie: ownerCookie, body: { jobTitle: '실장' } })).status).toBe(400);
    expect((await h.call('PATCH', `/api/staff/${id}`, { cookie: ownerCookie, body: { jobTitle: '없음' } })).status).toBe(200);

    const day = nextWeekdays(seoulToday(), 1)[0];
    expect((await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: id, date: day, unit: 'half_am' } })).status).toBe(200);
    expect((await h.call('PUT', `/api/staff/${id}/lan-consent`, { cookie: ownerCookie, body: { consentedOn: '2024-03-04' } })).status).toBe(200);
    expect((await h.call('PUT', `/api/staff/${id}/lan-device`, { cookie: ownerCookie, body: { mac: '02:1a:2b:3c:4d:5e' } })).status).toBe(400);
    expect((await h.call('PUT', `/api/staff/${id}/lan-device`, { cookie: ownerCookie, body: { mac: '00:1a:2b:3c:4d:5e' } })).status).toBe(200);
    const last = seoulToday();
    const retired = await h.call('POST', `/api/staff/${id}/retire`, { cookie: ownerCookie, body: { lastWorkDate: last } });
    expect(retired.status).toBe(200);

    const active = await h.call('GET', '/api/staff', { cookie: ownerCookie });
    expect(active.body.staff.some((s: { name: string }) => s.name === '가짜직종직원')).toBe(false);
    const leaveList = await h.call('GET', '/api/staff?leave=1', { cookie: ownerCookie });
    expect(leaveList.body.staff.some((s: { name: string }) => s.name === '가짜직종직원')).toBe(false);

    const record = await h.call('GET', `/api/staff/${id}/alumni`, { cookie: ownerCookie });
    expect(record.status).toBe(200);
    expect(record.body.staff).toMatchObject({ name: '가짜직종직원', jobTitle: '없음', hireDate: '2024-03-04', lastWorkDate: last });
    expect(record.body.leave.some((r: { leaveDate: string; unit: string }) => r.leaveDate === day && r.unit === 'half_am')).toBe(true);
    expect(record.body.settlement.paymentDueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await h.call('GET', `/api/staff/${id}/alumni`, { cookie: staffCookie })).status).toBe(403);

    const mac = await h.call('GET', `/api/staff/${id}/lan`, { cookie: ownerCookie });
    expect(mac.status).toBe(200);
    expect(mac.body.mac).toBeNull();
  });
});
