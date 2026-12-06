// 포털 공통 메뉴. 목록·권한은 포털 GET /portal/nav.js 가 그린다. 메신저는 자리만 연다.
// 포털에 파일이 없으면(404) 자리를 접고, 콘솔에 에러를 남기지 않는다.

const NAV_JS = '/portal/nav.js';
const NAV_CSS = '/portal/nav.css';

function tell(ok: boolean) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('portal-nav', { detail: { ok } }));
}

function hide(slot: HTMLElement) {
  slot.hidden = true;
  slot.replaceChildren();
  tell(false);
}

/** 스크립트·스타일로 쓸 수 있는 본문인가. JSON·HTML 오류 페이지는 실행하지 않는다. */
function usable(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && !t.startsWith('{') && !t.startsWith('<');
}

async function read(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return null;
    const text = await res.text();
    return usable(text) ? text : null;
  } catch {
    return null;
  }
}

function domUp(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

/** #dental-nav 에 포털 메뉴를 붙인다. 실패하면 그 칸을 숨긴다. */
export async function loadPortalNav(slot: HTMLElement, alive: () => boolean = () => true): Promise<void> {
  const css = await read(NAV_CSS);
  if (!alive() || !domUp()) return;
  if (css) {
    const style = document.createElement('style');
    style.dataset.portalNav = 'css';
    style.textContent = css;
    document.head.appendChild(style);
  }
  const js = await read(NAV_JS);
  if (!alive() || !domUp()) return;
  if (!js) {
    hide(slot);
    return;
  }
  try {
    const script = document.createElement('script');
    script.dataset.portalNav = 'js';
    script.text = js;
    document.body.appendChild(script);
    tell(true);
  } catch {
    if (alive() && domUp()) hide(slot);
  }
}
