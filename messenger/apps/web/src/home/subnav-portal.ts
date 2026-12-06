// 포털 공통 2차 메뉴. /portal/subnav.css·js 가 있으면 쓰고, 없거나 실패하면 메신저 탭이 그대로다.
// 시안용 전체 페이지 리셋(가로 1280px)이 섞여 있으면 적용하지 않는다.

const SUB_CSS = '/portal/subnav.css';
const SUB_JS = '/portal/subnav.js';

function domUp(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function usable(text: string, kind: 'css' | 'js'): boolean {
  const t = text.trim();
  if (!t || t.startsWith('{') || t.startsWith('<')) return false;
  if (kind === 'css' && /html\s*,\s*body\s*\{[^}]*width\s*:\s*1280px/.test(t)) return false;
  return true;
}

async function read(url: string, kind: 'css' | 'js'): Promise<string | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return null;
    const text = await res.text();
    return usable(text, kind) ? text : null;
  } catch {
    return null;
  }
}

/** 공통 스타일·스크립트가 있으면 붙인다. 없어도 호출한 쪽 탭은 동작한다. */
export async function loadPortalSubnav(alive: () => boolean = () => true): Promise<void> {
  const css = await read(SUB_CSS, 'css');
  if (!alive() || !domUp()) return;
  if (css && !document.head.querySelector('style[data-subnav="css"]')) {
    const style = document.createElement('style');
    style.dataset.subnav = 'css';
    style.textContent = css;
    document.head.appendChild(style);
  }
  const js = await read(SUB_JS, 'js');
  if (!js || !alive() || !domUp()) return;
  if (document.body.querySelector('script[data-subnav="js"]')) return;
  try {
    const script = document.createElement('script');
    script.dataset.subnav = 'js';
    script.text = js;
    document.body.appendChild(script);
  } catch {
    /* 메신저 탭을 유지한다 */
  }
}
