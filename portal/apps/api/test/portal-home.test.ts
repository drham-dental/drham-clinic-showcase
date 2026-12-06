import { describe, expect, it } from 'vitest';
import { portalHome } from '../src/portal-home.ts';

describe('공통 첫 화면', () => {
  it('메신저·할 일·연차를 주고 재고 바로가기는 없다', () => {
    for (const role of ['owner', 'desk', 'staff'] as const) {
      const home = portalHome(role);
      expect(home.messenger).toEqual({ href: '/messenger/', title: '메신저' });
      expect(home.tasks).toEqual({ href: '/messenger/', title: '할 일' });
      expect(home.leave.href).toBe('/calendar');
      expect(home.inventory).toBeNull();
    }
    expect(portalHome('owner').leave.title).toBe('연차 관리');
    expect(portalHome('desk').leave.title).toBe('연차 관리');
    expect(portalHome('staff').leave.title).toBe('연차');
  });

  it('보고서 주소는 원장만', () => {
    expect(portalHome('owner').reports).toEqual({ href: '/reports/', title: '보고서' });
    expect(portalHome('desk').reports).toBeNull();
    expect(portalHome('staff').reports).toBeNull();
  });

  it('기공 통계 주소는 원장만', () => {
    expect(portalHome('owner').lab).toEqual({ href: '/reports/lab-stats', title: '기공 통계' });
    expect(portalHome('desk').lab).toBeNull();
    expect(portalHome('staff').lab).toBeNull();
    expect(portalHome('owner').surgery).toBeNull();
    expect(portalHome('desk').surgery).toBeNull();
    expect(portalHome('staff').surgery).toBeNull();
    for (const role of ['desk', 'staff'] as const) {
      expect(JSON.stringify(portalHome(role))).not.toContain('/reports/lab-stats');
      expect(JSON.stringify(portalHome(role))).not.toContain('기공 통계');
    }
  });

  it('지정 좌석의 수술일정은 원장이 아닌 화면만 /reports/surgery', () => {
    expect(portalHome('desk', true).surgery).toEqual({ href: '/reports/surgery', title: '수술일정' });
    expect(portalHome('staff', true).surgery).toEqual({ href: '/reports/surgery', title: '수술일정' });
    expect(portalHome('owner', true).surgery).toBeNull();
    expect(portalHome('owner', true).reports).toEqual({ href: '/reports/', title: '보고서' });
    for (const role of ['desk', 'staff'] as const) {
      const home = portalHome(role, true);
      expect(home.reports).toBeNull();
      expect(home.lab).toBeNull();
      expect(JSON.stringify(home)).not.toContain('/reports/lab-stats');
      expect(JSON.stringify(home)).not.toContain('"/reports/"');
    }
  });
});
