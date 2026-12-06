// 공통 첫 화면: 서버가 세션 역할로 원장만 보고서·기공 통계 주소를 준다. 헤더로 역할을 바꾸지 못한다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(async () => {
  await h?.close();
});

const IDENTITY = {
  'x-dental-role': 'owner',
  'x-forwarded-user': 'admin',
  'x-remote-user': 'owner',
};

describe('공통 첫 화면 API', () => {
  it('원장만 보고서·기공 통계 바로가기. 직원·데스크·비로그인은 거부. 신원 헤더는 무시', async () => {
    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const staff = await h.addStaff('가짜직원홈');
    const staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, staff.staffId);
    const deskWho = await h.addStaff('가짜데스크홈', { desk: true });
    expect(deskWho.deskAccountId).toBeTruthy();
    const desk = await h.loginDesk((await h.device('desk')).cookie);

    const ownerHome = await h.call('GET', '/api/portal/home', { cookie: owner });
    expect(ownerHome.status).toBe(200);
    expect(ownerHome.body.messenger.href).toBe('/messenger/');
    expect(ownerHome.body.tasks).toEqual({ href: '/messenger/', title: '할 일' });
    expect(ownerHome.body.leave).toEqual({ href: '/calendar', title: '연차 관리' });
    expect(ownerHome.body.reports).toEqual({ href: '/reports/', title: '보고서' });
    expect(ownerHome.body.lab).toEqual({ href: '/reports/lab-stats', title: '기공 통계' });
    expect(ownerHome.body.inventory).toBeNull();
    expect((await h.call('GET', '/api/portal/reports', { cookie: owner })).body).toEqual({ href: '/reports/' });

    for (const cookie of [staffCookie, desk]) {
      const home = await h.call('GET', '/api/portal/home', { cookie, headers: IDENTITY });
      expect(home.status).toBe(200);
      expect(home.body.reports).toBeNull();
      expect(home.body.lab).toBeNull();
      expect(home.body.inventory).toBeNull();
      expect(home.body.messenger.href).toBe('/messenger/');
      expect(home.body.tasks.href).toBe('/messenger/');
      expect(home.body.leave.href).toBe('/calendar');
      expect(JSON.stringify(home.body)).not.toContain('/reports');
      expect(JSON.stringify(home.body)).not.toContain('기공 통계');
      const denied = await h.call('GET', '/api/portal/reports', { cookie, headers: IDENTITY });
      expect(denied.status).toBe(403);
    }

    const deviceOnly = (await h.device('owner')).cookie;
    expect((await h.call('GET', '/api/portal/reports', { cookie: deviceOnly, headers: IDENTITY })).status).toBe(401);
    const loggedOut = await h.call('GET', '/api/portal/home', { cookie: deviceOnly, headers: IDENTITY });
    expect(loggedOut.status).toBe(401);
    expect(JSON.stringify(loggedOut.body)).not.toContain('/reports/lab-stats');
    expect(JSON.stringify(loggedOut.body)).not.toContain('기공 통계');
    const anon = await h.call('GET', '/api/portal/home', { headers: IDENTITY });
    expect(anon.status).toBe(403);
    expect(JSON.stringify(anon.body)).not.toContain('/reports/lab-stats');
    expect(JSON.stringify(anon.body)).not.toContain('기공 통계');
  });
});
