import { describe, expect, it } from 'vitest';
import { portalLanding } from '../src/screens/Home';
import { launcherTiles, surgeryShortcut, type PortalHome } from '../src/screens/portal-home-view';

const owner: PortalHome = {
  messenger: { href: '/messenger/', title: '메신저' },
  tasks: { href: '/messenger/', title: '할 일' },
  leave: { href: '/calendar', title: '연차 관리' },
  reports: { href: '/reports/', title: '보고서' },
  lab: { href: '/reports/lab-stats', title: '기공 통계' },
  inventory: { href: '/inventory/', title: '재고' },
};

describe('공통 첫 화면', () => {
  it('메신저·할 일·연차를 두고 재고는 숨긴다', () => {
    const tiles = launcherTiles({ ...owner, reports: null, lab: null });
    expect(tiles.map((t) => t.id)).toEqual(['messenger', 'tasks', 'leave']);
    expect(tiles.find((t) => t.id === 'messenger')?.large).toBe(true);
    expect(tiles.find((t) => t.id === 'tasks')?.href).toBe('/messenger/');
    expect(tiles.find((t) => t.id === 'leave')?.href).toBe('/calendar');
    expect(tiles.some((t) => t.href.includes('inventory'))).toBe(false);
  });

  it('보고서 큰 버튼은 서버가 /reports/ 를 줬을 때만', () => {
    const tiles = launcherTiles(owner);
    const reports = tiles.find((t) => t.id === 'reports');
    expect(reports).toMatchObject({ href: '/reports/', large: true, desc: '원장 전용' });
    expect(launcherTiles({ ...owner, reports: null }).some((t) => t.id === 'reports')).toBe(false);
    expect(launcherTiles({ ...owner, reports: { href: '/reports', title: '보고서' } }).some((t) => t.id === 'reports')).toBe(false);
  });

  it('기공 통계는 보고서 다음이고, 임의 주소는 버린다', () => {
    const tiles = launcherTiles(owner);
    expect(tiles.map((t) => t.id)).toEqual(['messenger', 'tasks', 'leave', 'reports', 'lab']);
    expect(tiles.find((t) => t.id === 'lab')).toMatchObject({
      title: '기공 통계',
      href: '/reports/lab-stats',
      large: true,
      desc: '원장 전용',
    });
    expect(launcherTiles({ ...owner, lab: null }).some((t) => t.id === 'lab')).toBe(false);
    expect(launcherTiles({ ...owner, lab: { href: 'https://evil.example/lab', title: '기공 통계' } }).some((t) => t.id === 'lab')).toBe(false);
    expect(launcherTiles({ ...owner, reports: { href: '/reports/lab-stats', title: '보고서' } }).some((t) => t.id === 'reports')).toBe(false);
  });

  it('수술일정은 /reports/surgery 만, 원장 바로가기는 그대로', () => {
    const tiles = launcherTiles({ ...owner, reports: null, lab: null, surgery: { href: '/reports/surgery', title: '수술일정' } });
    expect(tiles.find((t) => t.id === 'surgery')).toMatchObject({ href: '/reports/surgery', title: '수술일정', large: true });
    expect(tiles.some((t) => t.id === 'reports' || t.id === 'lab')).toBe(false);
    expect(launcherTiles({ ...owner, surgery: { href: '/reports/', title: '수술일정' } }).some((t) => t.id === 'surgery')).toBe(false);
    expect(launcherTiles(owner).some((t) => t.id === 'surgery')).toBe(false);
    expect(surgeryShortcut({ reportsRole: 'lab' }, null)).toBe('/reports/surgery');
    expect(surgeryShortcut({ reportsRole: 'desk' }, 'staff')).toBe('/reports/surgery');
    expect(surgeryShortcut({ reportsRole: 'staff' }, 'desk')).toBe('/reports/surgery');
    expect(surgeryShortcut({ reportsRole: 'lab' }, 'owner')).toBeNull();
    expect(surgeryShortcut({ reportsRole: null }, 'staff')).toBeNull();
    expect(surgeryShortcut(null, null)).toBeNull();
  });

  it('?portal=1 은 공통 첫 화면, 로그인 경로는 그대로', () => {
    expect(portalLanding('/?portal=1', 'owner', true)).toBe('/home');
    expect(portalLanding('/?portal=1', 'desk', true)).toBe('/home');
    expect(portalLanding('/?portal=1', 'staff', true)).toBe('/home');
    expect(portalLanding('/', 'owner', true)).toBe('/owner');
    expect(portalLanding('/', 'desk', true)).toBe('/desk');
    expect(portalLanding('/', 'staff', true)).toBe('/me');
    expect(portalLanding('/?portal=1', 'owner', false)).toBe('/admin/setup');
    expect(portalLanding('/?portal=1', 'desk', false)).toBe('/account/password');
    expect(portalLanding('/login', 'staff', true)).toBe('/me');
  });
});
