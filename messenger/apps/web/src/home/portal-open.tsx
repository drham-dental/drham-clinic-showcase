// 메신저 창은 알림용으로 남긴다. 포털 화면은 window.open(href, 'clinic-portal') 로 연다.
// 매니페스트 scope 는 / 라서 clinic-portal 창도 앱 창(주소 표시줄 없음)으로 열린다.
// #dental-nav 의 <a> 가로채기는 포털이 버튼을 쓰기 전 메뉴와의 호환이다. <button> 은 건드리지 않는다.
import type { ReactNode } from 'react';

export const PORTAL_WINDOW = 'clinic-portal';
/** office apps/web/src/App.tsx 의 원장·데스크 로그인 화면 */
export const PORTAL_RELOGIN_URL = '/admin/login';
/** 로그인 뒤 돌아올 기본 경로. 메신저 첫 화면. */
export const MESSENGER_HOME_PATH = '/messenger/';

/**
 * 로그인 next. 같은 출처의 상대 경로만 받는다.
 * // · 스킴 · 역슬래시 · 제어 문자는 /messenger/ 로 돌린다.
 */
export function safePortalNext(path: string | null | undefined): string {
  if (typeof path !== 'string') return MESSENGER_HOME_PATH;
  const p = path.trim();
  if (!p.startsWith('/') || p.startsWith('//') || p.includes('\\') || p.includes('://') || /[\u0000-\u001f\u007f]/.test(p) || /^\/[^/?#]*:/.test(p)) {
    return MESSENGER_HOME_PATH;
  }
  return p;
}

/** /admin/login?next=<인코딩한 상대 경로>. 비어 있으면 /messenger/. */
export function portalLoginUrl(next?: string | null): string {
  return `${PORTAL_RELOGIN_URL}?next=${encodeURIComponent(safePortalNext(next))}`;
}

const MESSENGER_SELF = new Set(['_self', '_top', '_parent', 'clinic-messenger']);

/** 메신저 화면 주소. 이 링크는 메신저 창에 그대로 둔다. */
export function inMessengerScope(href: string, origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost'): boolean {
  try {
    const u = new URL(href, origin);
    if (u.origin !== origin) return false;
    return u.pathname === '/messenger' || u.pathname.startsWith('/messenger/');
  } catch {
    return false;
  }
}

/** target 이 없거나 메신저 창 자체를 바꾸는 값이면 true. clinic-portal·_blank 등은 false. */
export function replacesMessengerWindow(target: string | null): boolean {
  if (!target || !target.trim()) return true;
  return MESSENGER_SELF.has(target.trim().toLowerCase());
}

export function openPortal(href: string): void {
  window.open(href, PORTAL_WINDOW);
}

type ClickLike = { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; target: EventTarget | null; preventDefault: () => void; stopPropagation: () => void };

/** #dental-nav 안의 <a> 만. 버튼·수정키·중클릭·scope 안·이미 다른 창 target 은 그대로. */
export function handlePortalNavClick(ev: ClickLike): void {
  if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;
  const node = ev.target;
  if (!(node instanceof Element)) return;
  if (node.closest('button')) return;
  const a = node.closest('a');
  if (!a || !a.closest('#dental-nav')) return;
  const raw = a.getAttribute('href');
  if (!raw || raw.startsWith('#') || raw.toLowerCase().startsWith('javascript:')) return;
  if (a.hasAttribute('download')) return;
  if (inMessengerScope(a.href || raw)) return;
  if (!replacesMessengerWindow(a.getAttribute('target'))) return;
  ev.preventDefault();
  ev.stopPropagation();
  openPortal(a.href || raw);
}

export function installPortalNavGuard(): () => void {
  const fn = (ev: MouseEvent) => handlePortalNavClick(ev);
  document.addEventListener('click', fn, true);
  return () => document.removeEventListener('click', fn, true);
}

export function PortalOpenButton({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <button type="button" className={className} onClick={() => openPortal(href)}>
      {children}
    </button>
  );
}
