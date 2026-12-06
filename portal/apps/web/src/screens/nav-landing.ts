// 로그인 뒤 첫 이동. 메뉴 JSON의 landing.apply 가 켜져 있을 때만 그 주소로 간다.

export interface NavLanding {
  href: string;
  apply: boolean;
}

/** 같은 출처의 경로만. 절대 주소는 origin 이 같을 때 경로로 바꾼다 */
export function landingPath(href: string, origin = ''): string | null {
  if (href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\')) return href;
  try {
    const url = new URL(href);
    if (origin && url.origin !== origin) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

export function accountEntryHref(opts: {
  role: 'owner' | 'desk' | 'staff';
  setupComplete: boolean;
  entry: string;
  landing: NavLanding | null;
  origin?: string;
  /** ?portal=1 이거나 메신저에서 돌아온 경우. 랜딩(메신저)으로 다시 보내지 않는다 */
  stay?: boolean;
}): string {
  if (!opts.setupComplete) return opts.role === 'owner' ? '/admin/setup' : '/account/password';
  const q = opts.entry.includes('?') ? opts.entry.slice(opts.entry.indexOf('?')) : '';
  if (opts.stay || new URLSearchParams(q).get('portal') === '1') return '/home';
  const path = opts.landing?.apply ? landingPath(opts.landing.href, opts.origin ?? '') : null;
  if (path) return path;
  if (opts.role === 'owner') return '/owner';
  return opts.role === 'desk' ? '/desk' : '/me';
}

/** 메신저·보고서는 이 앱의 화면이 아니다. 주소 이동으로 연다 */
export function leavesSpa(path: string): boolean {
  return path.startsWith('/messenger') || path.startsWith('/reports');
}
