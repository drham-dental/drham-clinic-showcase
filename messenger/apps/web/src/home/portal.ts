// 포털(통합 전산) 쪽 주소. 메신저는 로그인·PIN 화면을 만들지 않고 포털로 넘긴다.
/**
 * 포털 출처(scheme://host[:port]). 빌드 때 VITE_PORTAL_ORIGIN 으로 넣는다(예: https://<portal-host>).
 * 비워 두면 같은 출처 — 운영에서는 메신저가 포털과 같은 Caddy 아래(/messenger/)에 있으므로 이것이 기본이다.
 */
export function portalOrigin(raw: unknown = import.meta.env.VITE_PORTAL_ORIGIN): string {
  return typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
}
/** 포털 PIN 바꾸기 화면 (첫 PIN 그대로이거나 409 pin_change_required 일 때) */
export const PORTAL_PIN_URL = `${portalOrigin()}/account/pin`;
/** 수술일정 뷰어. 같은 출처의 절대 경로. 권한·내용은 /reports/surgery 쪽. */
export const SURGERY_URL = '/reports/surgery';
/** 오늘 수술 건수. 포털(덴트웹)이 {"count": N} 을 준다. 없으면 그 칸만 숨김. */
export const SURGERY_TODAY_COUNT_URL = '/reports/api/surgery/today';
/**
 * 연차 승인 대기 건수. 포털이 원장 세션에만 {"count": N} 을 준다.
 * 401 은 원장 자리에서 '포털 다시 로그인'. 403·실패·숫자가 아니면 그 칸만 숨긴다.
 */
export const LEAVE_PENDING_COUNT_URL = '/portal/api/leave/pending-count';

export function pinChangeUrl(current: string): string {
  return `${PORTAL_PIN_URL}?next=${encodeURIComponent(current)}`;
}

/** 시험에서 바꿔 끼울 수 있게 한 곳에서만 주소를 옮긴다 */
export const nav = { go: (url: string) => window.location.assign(url) };

export function goPinChange() {
  nav.go(pinChangeUrl(window.location.href));
}
