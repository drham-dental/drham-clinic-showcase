// 브라우저에 주는 메뉴 스크립트·스타일. 항목 이름·주소는 없다. GET /portal/nav/menu 가 준 것만 그린다.
// 클래스·id 는 dnav- 만 쓴다. 태그 선택자·.badge·header 는 쓰지 않는다(기공 대시보드 전역 스타일과 겹치지 않게).
// 페이지 전역 스타일이 스며들지 않게 루트에서 all:revert 로 되돌린 뒤 메뉴 속성만 다시 준다.
// SVG 자손(톱니 path 의 d)은 revert 하면 도형이 없어지므로 뺀다. :where 로 특이도를 .dnav * 와 같게 둔다.

export const NAV_CSS = `.dnav-slot:empty{display:none}
.dnav,.dnav :where(:not(svg *)){all:revert;box-sizing:border-box}
.dnav{display:flex;flex-wrap:wrap;align-items:center;min-height:64px;height:auto;margin:0;padding:0 24px;gap:2px;background:#1e2a4a;color:#c9d0e2;position:sticky;top:0;z-index:40;width:100%;border:0;text-align:left;font-family:'Pretendard Variable',Pretendard,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;font-size:15px;font-weight:600;line-height:1;letter-spacing:0;text-decoration:none}
.dnav-logo{flex:0 0 auto;margin:0 20px 0 0;padding:0;border:0;background:transparent;color:#fff;font-family:inherit;font-size:18px;font-weight:700;line-height:64px;letter-spacing:-.3px;text-decoration:none}
.dnav-links{display:flex;flex-wrap:wrap;align-items:stretch;min-height:64px;height:auto;min-width:0;flex:1 1 auto;margin:0;padding:0;gap:0;background:transparent;border:0}
.dnav-link{display:flex;align-items:center;position:relative;height:64px;margin:0;padding:0 14px;gap:6px;border:0;background:transparent;color:#c9d0e2;font-family:inherit;font-size:15px;font-weight:600;line-height:1;letter-spacing:0;text-decoration:none;white-space:nowrap;cursor:pointer}
.dnav-link[aria-current="page"]{color:#fff;font-weight:700}
.dnav-link[aria-current="page"]::after{content:"";position:absolute;left:12px;right:12px;bottom:0;height:3px;background:#d9822b;border-radius:2px 2px 0 0}
.dnav-count{display:inline-block;margin:0;padding:1px 6px;border:0;border-radius:10px;background:#d9822b;color:#fff;font-family:inherit;font-size:11px;font-weight:700;line-height:1.3;letter-spacing:0;text-decoration:none}
.dnav-off{display:inline-block;margin:0;padding:2px 8px;border:0;border-radius:999px;background:#d9822b;color:#1e2a4a;font-family:inherit;font-size:11px;font-weight:700;line-height:1.3;letter-spacing:0}
.dnav-right{display:flex;align-items:center;position:relative;height:64px;margin:0 0 0 auto;padding:0;gap:14px;background:transparent;border:0;flex:0 0 auto}
.dnav-who{margin:0;padding:0;height:64px;border:0;background:transparent;color:#c9d0e2;font-family:inherit;font-size:14px;font-weight:600;line-height:64px;letter-spacing:0;cursor:pointer;text-decoration:none}
.dnav-gear{display:flex;align-items:center;position:relative;height:64px;margin:0;padding:0 2px;border:0;background:transparent;color:#c9d0e2;text-decoration:none;line-height:1}
.dnav-gear[aria-current="page"]{color:#fff}
.dnav-gear[aria-current="page"]::after{content:"";position:absolute;left:0;right:0;bottom:0;height:3px;background:#d9822b;border-radius:2px 2px 0 0}
.dnav-gear-icon{display:block;width:20px;height:20px;margin:0;padding:0;border:0;background:transparent;fill:currentColor}
.dnav-pop{position:absolute;top:56px;right:0;z-index:41;min-width:120px;margin:0;padding:8px;border:1px solid #e4e7ef;border-radius:12px;background:#fff;color:#1e2a4a;box-shadow:0 8px 24px rgba(30,42,74,.12)}
.dnav-logout{display:block;width:100%;margin:0;padding:12px 14px;border:1px solid #dde1ea;border-radius:10px;background:#fff;color:#1e2a4a;font-family:inherit;font-size:14px;font-weight:700;line-height:1;letter-spacing:0;text-align:center;cursor:pointer}
`;

const GEAR_SVG = '<svg class="dnav-gear-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.49.49 0 0 0 .12-.64l-1.92-3.32a.49.49 0 0 0-.6-.22l-2.39.96c-.5-.4-1.04-.73-1.63-.94l-.36-2.54A.49.49 0 0 0 13.9 2h-3.8a.49.49 0 0 0-.49.42l-.36 2.54c-.59.21-1.13.54-1.63.94l-2.39-.96a.49.49 0 0 0-.6.22L3.71 8.48c-.14.23-.1.52.12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.49.49 0 0 0-.12.64l1.92 3.32c.13.22.4.3.6.22l2.39-.96c.5.4 1.04.73 1.63.94l.36 2.54c.05.24.25.42.49.42h3.8c.24 0 .44-.18.49-.42l.36-2.54c.59-.21 1.13-.54 1.63-.94l2.39.96c.22.08.47 0 .6-.22l1.92-3.32a.49.49 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"/></svg>';

export const NAV_JS = `(function () {
  try {
    if (window.top !== window) return;
  } catch (e) {
    return;
  }
  var script = document.currentScript;
  var origin = (script && script.src) ? new URL(script.src).origin : location.origin;
  var KEY = 'clinic-nav-messenger-tab';
  var GEAR = ${JSON.stringify(GEAR_SVG)};
  var messengerLink = null;

  function abs(href) {
    try { return new URL(href, origin).href; } catch (e) { return href; }
  }
  function el(className) {
    var n = document.createElement('div');
    n.className = className;
    return n;
  }
  function activeId(pathname, items) {
    var best = null, bestLen = -1, i, j, prefixes, p, hit;
    for (i = 0; i < items.length; i++) {
      prefixes = items[i].activePrefixes || [];
      for (j = 0; j < prefixes.length; j++) {
        p = prefixes[j];
        hit = p === '/' ? pathname === '/' : (pathname === p || (pathname.indexOf(p) === 0 && pathname.charAt(p.length) === '/'));
        if (hit && p.length > bestLen) { best = items[i].id; bestLen = p.length; }
      }
    }
    return best;
  }
  function ensureCss() {
    var link = document.getElementById('dnav-css');
    if (!link) {
      link = document.createElement('link');
      link.id = 'dnav-css';
      link.rel = 'stylesheet';
      link.href = origin + '/portal/nav.css';
      if (link.addEventListener) {
        link.__dnavFit = true;
        link.addEventListener('load', fit);
      }
      (document.head || document.documentElement).appendChild(link);
    } else if (link.addEventListener && !link.__dnavFit) {
      link.__dnavFit = true;
      link.addEventListener('load', fit);
    }
  }
  // 스타일이 오기 전 높이는 1000px가 넘는다. 그 값을 붙이면 헤더가 화면 밖으로 밀려 클릭이 흔들린다.
  function fit() {
    var slot = document.getElementById('dental-nav');
    var bar = slot ? slot.querySelector('.dnav') : null;
    var h = bar ? bar.offsetHeight : 0;
    if (!h || h > 240) return;
    document.documentElement.style.setProperty('--dental-nav-offset', h + 'px');
  }
  function armFit() {
    fit();
    if (window.requestAnimationFrame) window.requestAnimationFrame(fit);
    if (window.addEventListener && !window.__dnavResize) {
      window.__dnavResize = true;
      window.addEventListener('resize', fit);
    }
  }
  function offNode(a) {
    var i, child;
    if (!a) return null;
    if (a.querySelector) {
      child = a.querySelector('.dnav-off');
      if (child) return child;
    }
    for (i = 0; i < (a.children ? a.children.length : 0); i++) {
      if (a.children[i].className === 'dnav-off') return a.children[i];
    }
    return null;
  }
  function badge(on) {
    var a = messengerLink;
    if (!a) return;
    var b = offNode(a);
    if (on) {
      if (!b) {
        b = el('dnav-off');
        b.textContent = '메신저 꺼짐';
        a.appendChild(b);
      }
    } else if (b && b.remove) {
      b.remove();
    }
  }
  function openTab(href, name) {
    var w = window.open(href, name);
    if (w) {
      try { sessionStorage.setItem(KEY, '1'); } catch (e) {}
      badge(false);
      try { window.focus(); } catch (e) {}
      return true;
    }
    badge(true);
    return false;
  }
  function showCount(n) {
    if (!messengerLink) return;
    var b = messengerLink.querySelector ? messengerLink.querySelector('.dnav-count') : null;
    if (!(typeof n === 'number' && n >= 1 && n % 1 === 0)) {
      if (b && b.remove) b.remove();
      return;
    }
    if (!b) {
      b = el('dnav-count');
      messengerLink.appendChild(b);
    }
    b.textContent = n > 99 ? '99+' : String(n);
  }
  function unread() {
    fetch(origin + '/messenger/api/unread-count', { credentials: 'include', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) { showCount(data && data.count); })
      .catch(function () {});
  }
  function onMessengerPage() {
    var path = location.pathname || '';
    return path === '/messenger' || path.indexOf('/messenger/') === 0;
  }
  function bindUnread() {
    if (!window.addEventListener || window.__dnavUnread) return;
    window.__dnavUnread = true;
    window.addEventListener('clinic:unread', function (ev) {
      var detail = ev && ev.detail;
      showCount(detail && detail.count);
    });
  }
  function logout() {
    fetch(origin + '/api/auth/logout', { method: 'POST', credentials: 'include', cache: 'no-store' })
      .finally(function () { location.assign('/'); });
  }
  function draw(data) {
    var items = (data && data.items) || [];
    var slot = document.getElementById('dental-nav');
    if (!items.length) {
      if (slot) slot.replaceChildren();
      document.documentElement.style.setProperty('--dental-nav-offset', '0px');
      return;
    }
    ensureCss();
    if (slot) slot.className = 'dnav-slot';
    var bar = el('dnav');
    bar.setAttribute('aria-label', '메뉴');
    var logo = el('dnav-logo');
    logo.textContent = '닥터함치과';
    bar.appendChild(logo);
    var links = el('dnav-links');
    var right = el('dnav-right');
    var gears = [];
    var current = activeId(location.pathname, items);
    var named = null;
    messengerLink = null;
    items.forEach(function (item) {
      var a = document.createElement('a');
      a.className = item.gear ? 'dnav-gear' : 'dnav-link';
      a.href = abs(item.href);
      a.dataset.nav = item.id;
      if (item.id === current) a.setAttribute('aria-current', 'page');
      if (item.gear) {
        a.setAttribute('aria-label', item.label);
        if (a.insertAdjacentHTML) a.insertAdjacentHTML('beforeend', GEAR);
      } else {
        a.textContent = item.label;
      }
      if (item.target) {
        a.target = item.target;
        a.dataset.target = item.target;
        named = item;
        messengerLink = a;
        a.addEventListener('click', function (ev) {
          ev.preventDefault();
          openTab(a.href, item.target);
        });
      } else if (onMessengerPage()) {
        a.target = 'clinic-portal';
        a.dataset.target = 'clinic-portal';
      }
      if (item.gear) gears.push(a);
      else links.appendChild(a);
    });
    bar.appendChild(links);
    var viewer = data.viewer;
    if (viewer && viewer.name) {
      var who = document.createElement('button');
      who.className = 'dnav-who';
      who.type = 'button';
      who.textContent = viewer.name;
      right.appendChild(who);
      if (viewer.logout) {
        who.addEventListener('click', function () {
          var open = right.querySelector('.dnav-pop');
          if (open) { open.remove(); return; }
          var pop = el('dnav-pop');
          var out = document.createElement('button');
          out.className = 'dnav-logout';
          out.type = 'button';
          out.textContent = '로그아웃';
          out.addEventListener('click', function () { logout(); });
          pop.appendChild(out);
          right.appendChild(pop);
        });
      }
    }
    gears.forEach(function (a) { right.appendChild(a); });
    bar.appendChild(right);
    var place = function () {
      var home = document.getElementById('dental-nav');
      if (home) home.replaceChildren(bar);
      else document.body.insertBefore(bar, document.body.firstChild);
      armFit();
      unread();
      if (data.openMessengerTab && named && window.name !== named.target) {
        var opened = false;
        try { opened = sessionStorage.getItem(KEY) === '1'; } catch (e) {}
        if (!opened) openTab(abs(named.href), named.target);
      }
    };
    if (document.body) place();
    else document.addEventListener('DOMContentLoaded', place);
  }
  function loadMenu() {
    fetch(origin + '/portal/nav/menu', { credentials: 'include', cache: 'no-store' })
      .then(function (r) {
        if (r.status === 401 || r.status === 403) return { items: [] };
        return r.ok ? r.json() : null;
      })
      .then(function (data) { if (data) draw(data); })
      .catch(function () {});
  }
  bindUnread();
  // 메신저 페이지는 clinic:unread 로 숫자를 바꾼다. 그 밖에서는 페이지를 열 때(draw)와 다시 보일 때만 읽는다.
  if (!onMessengerPage() && window.addEventListener && document.addEventListener && !window.__dnavUnreadPoll) {
    window.__dnavUnreadPoll = true;
    window.addEventListener('focus', function () { unread(); });
    document.addEventListener('visibilitychange', function () {
      if (!document.visibilityState || document.visibilityState === 'visible') unread();
    });
  }
  // 스크립트는 문서가 열릴 때 한 번 붙는다. 기기 쿠키가 그 뒤에 생기면 clinic:nav 로 다시 읽는다.
  if (window.addEventListener && !window.__dnavMenu) {
    window.__dnavMenu = true;
    window.addEventListener('clinic:nav', loadMenu);
  }
  loadMenu();
})();
`;
