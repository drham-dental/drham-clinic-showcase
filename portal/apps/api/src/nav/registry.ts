// 포털 메뉴의 유일한 목록. 항목을 더하려면 이 배열에 한 줄만 넣는다.
// nav.js, GET /portal/nav/menu, 설정 화면, 권한 제한은 모두 이 목록을 읽는다.
// 좌석 설정에 없는 새 id 는 원장이 아니면 숨긴 채 맨 뒤에 붙는다.
// 옛 id(home, leave, reports)는 menu.ts 가 새 id 로 바꾼다. /owner·/home 라우트는 메뉴에서만 빠진다.

export type NavLandingKind = 'owner' | 'seat' | 'session';

export interface NavItemDef {
  id: string;
  label: string;
  /** 원장이 아닌 세션·좌석의 주소. 같은 출처의 루트 상대 경로 */
  href: string;
  /** 원장 세션일 때의 주소. 없으면 href */
  ownerHref?: string;
  ownerOnly: boolean;
  /** 준비 중. NAV_SHOW_HIDDEN=1 이 아니면 메뉴에 나가지 않는다 */
  hidden: boolean;
  /** 있으면 그 이름의 탭으로 연다. 메신저는 clinic-messenger */
  openInNamedTab?: string;
  /** 원장이 아닌 쪽은 기기 reports_role 이 있을 때만 허용 */
  requiresReportsRole?: boolean;
  /** 로그인 없는 지정 좌석(reports_role)이 볼 수 있다 */
  deviceSeat?: boolean;
  /** 그 종류 좌석의 기본 첫 화면 */
  defaultLandingFor?: NavLandingKind[];
  /** 오른쪽 톱니. 가운데 글자 메뉴에 넣지 않는다 */
  gear?: boolean;
  /**
   * 사람이 로그인했을 때만 보인다. 로그인하지 않은 자리 기기(진료실·데스크·원장실 PC의 공용 상태)에는 그리지 않는다
   * (리뷰 1-15, PR-2: 누가 쓰는지 모르는 자리에 개인 연차 화면 입구를 기본으로 두지 않음)
   */
  loginRequired?: boolean;
  /** 현재 항목 밑줄. 가장 긴 접두가 이긴다. nav.js 는 이 값을 그대로 쓴다 */
  activePrefixes: string[];
}

export const NAV_ITEMS: NavItemDef[] = [
  {
    id: 'messenger',
    label: '메신저',
    href: '/messenger',
    ownerOnly: false,
    hidden: false,
    openInNamedTab: 'clinic-messenger',
    deviceSeat: true,
    defaultLandingFor: ['owner', 'seat', 'session'],
    activePrefixes: ['/messenger'],
  },
  {
    id: 'patients',
    label: '환자',
    href: '/patients',
    ownerOnly: false,
    hidden: true,
    activePrefixes: ['/patients'],
  },
  {
    id: 'surgery',
    label: '수술일정',
    href: '/reports/surgery',
    ownerOnly: false,
    hidden: false,
    requiresReportsRole: true,
    deviceSeat: true,
    activePrefixes: ['/reports/surgery'],
  },
  {
    id: 'lab',
    label: '기공',
    href: '/reports/lab-ledger',
    ownerOnly: false,
    hidden: false,
    // 경영의 /reports 보다 긴 접두가 이긴다. 건수·비용은 경영(/reports/lab-stats)에 남긴다.
    deviceSeat: true,
    activePrefixes: ['/reports/lab-ledger'],
  },
  {
    id: 'inventory',
    label: '재고',
    href: '/inventory/',
    ownerOnly: false,
    hidden: true,
    activePrefixes: ['/inventory'],
  },
  {
    id: 'attendance',
    label: '근태',
    // 근태로 들어오면 역할과 관계없이 연차 달력.
    href: '/calendar',
    ownerHref: '/calendar',
    ownerOnly: false,
    hidden: false,
    loginRequired: true,
    activePrefixes: [
      '/calendar',
      '/me',
      '/desk',
      '/compensatory',
      '/why',
      '/owner/staff',
      '/owner/hours',
      '/owner/attendance-review',
      '/attendance-days',
      '/hourly-work',
      '/lan-attendance',
    ],
  },
  {
    id: 'manual',
    label: '매뉴얼',
    href: '/manual',
    ownerOnly: false,
    hidden: true,
    activePrefixes: ['/manual'],
  },
  {
    id: 'management',
    label: '경영',
    href: '/reports/',
    ownerOnly: true,
    hidden: false,
    activePrefixes: ['/reports'],
  },
  {
    id: 'settings',
    label: '설정',
    href: '/settings',
    ownerOnly: true,
    hidden: false,
    gear: true,
    activePrefixes: ['/settings', '/owner/settings', '/owner/leave-settings', '/owner/devices'],
  },
];
