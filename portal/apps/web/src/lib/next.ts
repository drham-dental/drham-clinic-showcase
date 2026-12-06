// 다른 화면(메신저 등)이 보낸 ?next= 돌아갈 주소. 같은 사이트 안의 상대 경로만 받는다(외부 주소로 보내기 막음).

/** '/'로 시작하는 같은 사이트 경로만. '//'·'\'·스킴·제어 문자·PIN/로그인 화면 자신은 거절 → fallback */
export function safeNext(next: string | null | undefined, fallback = '/'): string {
  if (!next || next.length > 512) return fallback;
  if (!next.startsWith('/') || next.startsWith('//')) return fallback;
  if (next.includes('\\') || [...next].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return fallback;
  if (/^\/(account\/pin|login)(?:[/?#]|$)/.test(next)) return fallback;
  try {
    // 같은 출처로 풀리는지 한 번 더 확인
    const u = new URL(next, 'https://same.invalid');
    if (u.origin !== 'https://same.invalid') return fallback;
  } catch {
    return fallback;
  }
  return next;
}

const KEY = 'dental.leaveNext';

/** 로그인할 때 받은 next를 연차 신청이 끝날 때까지 이 탭에만 보관 */
export function rememberLeaveNext(next: string | null): void {
  try {
    if (next) sessionStorage.setItem(KEY, next);
    else sessionStorage.removeItem(KEY);
  } catch { /* 저장소 없음: 무시 */ }
}

/** 한 번 꺼내 쓰고 지움 */
export function takeLeaveNext(): string | null {
  try {
    const v = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return v && safeNext(v, '') ? v : null;
  } catch {
    return null;
  }
}

/** 로그인 전 화면에서 /login으로 보낼 때 staff·next만 그대로 넘김 */
export function loginCarry(search: string): string | null {
  const p = new URLSearchParams(search);
  const out = new URLSearchParams();
  const staff = p.get('staff');
  const next = p.get('next');
  if (staff) out.set('staff', staff);
  if (next) out.set('next', next);
  const s = out.toString();
  return s ? `/login?${s}` : null;
}

const LOGIN_KEY = 'dental.loginNext';

/** 계정 없이 근태 주소에 들어오면 로그인 뒤 열 주소. 메신저가 이미 next를 붙였으면 null(그 쿼리를 유지) */
export function attendanceLoginIntent(pathname: string, search: string): string | null {
  if (loginCarry(search)) return null;
  if (pathname === '/me/request') return '/calendar';
  if (pathname === '/calendar') {
    const show = new URLSearchParams(search).get('show');
    if (show === 'list' || show === 'pending') return `/calendar?show=${show}`;
    return '/calendar';
  }
  return null;
}

/**
 * 직원이 쓰는 근태 주소(로그인 전에 오면 바로 직원 로그인 화면으로).
 * 2026-12-01 19:53 원장님: "직원이 근태메뉴 누르면 로그인/수술일정/관리자 로그인 이런거 뜨던데 메뉴정리 필요 / 근태 누르면 직원 로그인만 보이면 되".
 * 원장·데스크 전용 주소(/owner/*, /hourly-work, /settings* 등)는 넣지 않는다 — 그쪽은 공통 첫 화면(관리자 로그인 입구)으로.
 */
export const STAFF_ATTENDANCE_PATH = /^\/(?:calendar(?:\/manage)?|me(?:\/(?:request|done))?|why(?:\/[^/]+)?|compensatory|desk)\/?$/;

/**
 * 로그인 화면이 없는 보호 주소의 이동. intent는 이 탭에만 잠깐 보관한다.
 * - 메신저가 붙인 ?staff·?next 는 그대로 로그인 화면으로(loginCarry).
 * - 직원 근태 주소는 공통 첫 화면을 거치지 않고 바로 /login?next=<돌아갈 근태 주소>(기본 /calendar).
 * - 대기실 TV(display)와 그 밖의 주소는 예전처럼 공통 첫 화면 '/'(TV 는 거기서 /display 로).
 */
export function guardBounce(pathname: string, search: string, purpose?: string | null): { to: string; intent: string | null } {
  const carried = loginCarry(search);
  if (carried) return { to: carried, intent: null };
  const intent = attendanceLoginIntent(pathname, search);
  if (purpose !== 'display' && STAFF_ATTENDANCE_PATH.test(pathname)) {
    return { to: `/login?next=${encodeURIComponent(intent ?? '/calendar')}`, intent: null };
  }
  return { to: '/', intent };
}

/** 신청이 끝난 뒤 돌아갈 주소. 로그인 목적지가 근태 화면이면 신청 끝에 다시 그 화면으로 보내지 않는다 */
export function leaveReturnHref(next: string | null | undefined): string | null {
  const dest = safeNext(next, '');
  if (!dest) return null;
  const path = dest.split(/[?#]/)[0] ?? '';
  if (path === '/me/request' || path === '/calendar' || path === '/desk') return null;
  return dest;
}

/** 로그인 버튼이 쓸 주소. next는 같은 사이트 경로만 */
export function withLoginNext(path: '/login' | '/admin/login', next: string | null): string {
  const dest = safeNext(next, '');
  return dest ? `${path}?next=${encodeURIComponent(dest)}` : path;
}

/** 근태로 오려다 로그인 화면으로 밀릴 때, 로그인 뒤에 열 주소를 이 탭에만 보관 */
export function rememberLoginNext(next: string | null): void {
  try {
    const dest = next ? safeNext(next, '') : '';
    if (dest) sessionStorage.setItem(LOGIN_KEY, dest);
    else sessionStorage.removeItem(LOGIN_KEY);
  } catch { /* 저장소 없음: 무시 */ }
}

/** 한 번 꺼내 쓰고 지움 */
export function takeLoginNext(): string | null {
  try {
    const v = sessionStorage.getItem(LOGIN_KEY);
    sessionStorage.removeItem(LOGIN_KEY);
    return v && safeNext(v, '') ? v : null;
  } catch {
    return null;
  }
}

/** 로그인 직후 열 주소. 외부 주소는 fallback */
export function loginLanding(next: string | null | undefined, fallback = '/'): string {
  return safeNext(next, '') || fallback;
}

/** 주소 전체를 바꾼다. 메뉴줄은 문서를 열 때 한 번만 그려서, 화면 안 이동으로는 로그인 뒤 이름이 안 붙는다 */
export function followSafePath(next: string | null | undefined, fallback = '/'): void {
  window.location.replace(loginLanding(next, fallback));
}
