// 공통 첫 화면(메신저·할 일·연차). 보고서·기공 통계 주소는 원장 세션만.
// 지정 좌석(reports_role)의 원장이 아닌 화면만 수술일정(/reports/surgery)을 준다.
// 재고 앱은 아직 없으므로 바로가기를 만들지 않는다.
// 신원은 세션의 role 과 기기의 reports_role 만 본다. 요청 헤더(X-Dental-Role 등)는 여기 인자로 들어오지 않는다.

export type PortalRole = 'owner' | 'desk' | 'staff';

export interface PortalLink {
  href: '/messenger/' | '/calendar' | '/reports/' | '/reports/lab-stats' | '/reports/surgery';
  title: string;
}

export interface PortalHome {
  messenger: PortalLink;
  tasks: PortalLink;
  leave: PortalLink;
  /** 원장만. 직원·데스크는 null — 주소를 응답에 넣지 않는다. */
  reports: PortalLink | null;
  /** 원장만. 직원·데스크는 null — 주소를 응답에 넣지 않는다. */
  lab: PortalLink | null;
  /** 지정 좌석이고 원장이 아닐 때만. 원장 첫 화면에는 넣지 않는다. */
  surgery: PortalLink | null;
  /** 재고는 배포되지 않았다. 항상 null. */
  inventory: null;
}

export function portalHome(role: PortalRole, surgerySeat = false): PortalHome {
  return {
    messenger: { href: '/messenger/', title: '메신저' },
    tasks: { href: '/messenger/', title: '할 일' },
    leave: { href: '/calendar', title: role === 'staff' ? '연차' : '연차 관리' },
    reports: role === 'owner' ? { href: '/reports/', title: '보고서' } : null,
    lab: role === 'owner' ? { href: '/reports/lab-stats', title: '기공 통계' } : null,
    surgery: role !== 'owner' && surgerySeat ? { href: '/reports/surgery', title: '수술일정' } : null,
    inventory: null,
  };
}
