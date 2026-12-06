// 근태 2·3차 메뉴. 그리는 일은 /portal/subnav.js 가 한다. 여기에는 역할·주소만 있다.

export interface SubnavBadge {
  count: number;
  mute?: boolean;
}

export interface SubnavEntry {
  id?: string;
  label: string;
  href?: string;
  active?: boolean;
  badge?: SubnavBadge;
  primary?: boolean;
  count?: number;
}

export interface SubnavConfig {
  l2?: SubnavEntry[];
  actions?: SubnavEntry[];
  l3?: SubnavEntry[];
  l4?: SubnavEntry[];
}

const CHROME = new Set([
  '/calendar',
  '/calendar/manage',
  '/me',
  '/me/request',
  '/me/done',
  '/desk',
  '/compensatory',
  '/why',
  '/owner/staff',
  '/owner/hours',
  '/owner/attendance-review',
  '/attendance-days',
  '/hourly-work',
  '/lan-attendance',
]);

/** 근태 줄이 붙는 주소. 설정(/settings)은 톱니 화면이라 여기 넣지 않는다. */
export function showsAttendanceChrome(path: string): boolean {
  if (CHROME.has(path)) return true;
  return path.startsWith('/owner/staff/') || path.startsWith('/why/');
}

function onPath(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * 근태 2차 메뉴(리뷰 수정 1차 PR-2, 2026-11-26).
 * - 직원·데스크: 연차달력 · 연차상세(본인) · (중간관리자만) 중간관리자. 데스크는 직원 명부도.
 * - 원장: 그대로(연차달력 · 연차목록 · 출퇴근 · 근무시간 · 직원 명부).
 * '중간관리자'는 서버가 정한 me.account.leaveManager(개인 직원 로그인 + 플래그, 어느 기기든 — 2026-12-01)일 때만.
 */
export function attendanceMenu(input: {
  role: 'owner' | 'desk' | 'staff';
  path: string;
  search: string;
  /** 서버 판단: 중간관리자 메뉴를 보여 줄지 */
  manager: boolean;
  pendingCount: number | null;
  activeCount: number | null;
  staffStatus: 'active' | 'retired' | null;
  selfId?: string | null;
}): SubnavConfig {
  const { role, path, search } = input;
  const show = new URLSearchParams(search).get('show');
  const onCalendar = path === '/calendar';
  const calendarList = onCalendar && show === 'list';
  const calendar = onCalendar && !calendarList;
  const ownWhy = role !== 'owner' && (path === '/why' || (!!input.selfId && path === `/why/${input.selfId}`));
  const punch = onPath(path, '/owner/attendance-review') || onPath(path, '/lan-attendance');
  const hours = onPath(path, '/owner/hours') || onPath(path, '/hourly-work') || onPath(path, '/attendance-days');
  const roster = onPath(path, '/owner/staff');
  const l2: SubnavEntry[] =
    role === 'owner'
      ? [
          { id: 'calendar', label: '연차달력', href: '/calendar', active: calendar },
          { id: 'list', label: '연차목록', href: '/calendar?show=list', active: calendarList },
        ]
      : [
          { id: 'calendar', label: '연차달력', href: '/calendar', active: onCalendar },
          { id: 'list', label: '연차상세', href: '/why', active: ownWhy },
        ];
  if (role === 'owner' && input.pendingCount !== null && input.pendingCount >= 1) {
    l2[0]!.badge = { count: input.pendingCount };
  }
  if (role === 'owner') {
    l2.push(
      { id: 'punch', label: '출퇴근', href: '/owner/attendance-review', active: punch },
      { id: 'hours', label: '근무시간', href: '/owner/hours', active: hours },
      { id: 'roster', label: '직원 명부', href: '/owner/staff', active: roster },
    );
  } else {
    if (role === 'staff' && input.manager) l2.push({ id: 'manage', label: '중간관리자', href: '/calendar/manage', active: path === '/calendar/manage' });
    if (role === 'desk') l2.push({ id: 'roster', label: '직원 명부', href: '/owner/staff', active: roster });
  }
  const config: SubnavConfig = { l2 };
  if (role === 'owner' && roster) {
    const retired = new URLSearchParams(search).get('view') === 'retired' || input.staffStatus === 'retired';
    const active: SubnavEntry = { id: 'active', label: '재직자', href: '/owner/staff', active: !retired };
    if (input.activeCount !== null) active.badge = { count: input.activeCount, mute: true };
    config.l3 = [active, { id: 'former', label: '퇴사자', href: '/owner/staff?view=retired', active: retired }];
  }
  return config;
}
