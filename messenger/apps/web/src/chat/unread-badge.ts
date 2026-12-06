// 포털 메뉴의 메신저 배지. nav.js 가 window 의 'clinic:unread'(detail.count)를 받아 숫자를 바꾼다.
export const UNREAD_EVENT = 'clinic:unread';

export function unreadSum(items: readonly { unread: number }[]): number {
  return items.reduce((n, c) => n + (Number.isInteger(c.unread) && c.unread > 0 ? c.unread : 0), 0);
}

export function publishUnread(count: number): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(UNREAD_EVENT, { detail: { count } }));
}
