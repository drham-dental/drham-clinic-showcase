// 서버 응답을 화면 타일로 바꾼다. 재고는 어떤 값이 와도 빼 버린다.
// 보고서 주소는 /reports/ 만, 기공 통계 주소는 /reports/lab-stats 만, 수술일정은 /reports/surgery 만 받는다.

export interface PortalLink {
  href: string;
  title: string;
}

export interface PortalHome {
  messenger: PortalLink;
  tasks: PortalLink;
  leave: PortalLink;
  reports: PortalLink | null;
  lab: PortalLink | null;
  surgery?: PortalLink | null;
  inventory?: PortalLink | null;
}

export interface LauncherTile {
  id: 'messenger' | 'tasks' | 'leave' | 'reports' | 'lab' | 'surgery';
  title: string;
  href: '/messenger/' | '/calendar' | '/reports/' | '/reports/lab-stats' | '/reports/surgery';
  desc: string;
  large: boolean;
}

const ALLOWED = {
  messenger: '/messenger/',
  tasks: '/messenger/',
  leave: '/calendar',
  reports: '/reports/',
  lab: '/reports/lab-stats',
  surgery: '/reports/surgery',
} as const;

/** 로그인 전 첫 화면. 지정 좌석만 수술일정으로 바로 간다. 원장 세션은 포털 첫 화면을 그대로 둔다. */
export function surgeryShortcut(
  device: { reportsRole?: string | null } | null | undefined,
  accountRole: string | null | undefined,
): '/reports/surgery' | null {
  if (accountRole === 'owner') return null;
  if (device?.reportsRole === 'lab' || device?.reportsRole === 'desk' || device?.reportsRole === 'staff') return '/reports/surgery';
  return null;
}

/** 허용된 주소만. 재고 칸은 없다. */
export function launcherTiles(home: PortalHome): LauncherTile[] {
  const out: LauncherTile[] = [];
  if (home.messenger?.href === ALLOWED.messenger) {
    out.push({ id: 'messenger', title: home.messenger.title || '메신저', href: ALLOWED.messenger, desc: '대화와 호출', large: true });
  }
  if (home.tasks?.href === ALLOWED.tasks) {
    out.push({ id: 'tasks', title: home.tasks.title || '할 일', href: ALLOWED.tasks, desc: '오늘 할 일', large: true });
  }
  if (home.leave?.href === ALLOWED.leave) {
    out.push({ id: 'leave', title: home.leave.title || '연차', href: ALLOWED.leave, desc: '연차 달력', large: false });
  }
  if (home.reports?.href === ALLOWED.reports) {
    out.push({ id: 'reports', title: home.reports.title || '보고서', href: ALLOWED.reports, desc: '원장 전용', large: true });
  }
  if (home.lab?.href === ALLOWED.lab) {
    out.push({ id: 'lab', title: home.lab.title || '기공 통계', href: ALLOWED.lab, desc: '원장 전용', large: true });
  }
  if (home.surgery?.href === ALLOWED.surgery) {
    out.push({ id: 'surgery', title: home.surgery.title || '수술일정', href: ALLOWED.surgery, desc: '', large: true });
  }
  return out;
}
