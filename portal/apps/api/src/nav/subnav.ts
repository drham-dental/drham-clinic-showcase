// 2·3·4차 메뉴와 알림 줄. 다른 화면(메신저·덴트웹)이 /portal/subnav.js 를 읽는다.
// 클래스 이름은 시안 v2(submenu.css)와 같다. 스타일은 #dental-subnav 안에만 두고,
// all:revert 는 SVG 자손(path 의 d)에 닿지 않게 :where(:not(svg *)) 로 건다.
// 항목 문구는 이 파일에 없다. 호스트가 넘긴 설정만 그린다.

/** index.html 과 다른 봇이 붙이는 ?v= 값. 스타일·스크립트를 바꾸면 같이 올린다. */
export const SUBNAV_RELEASE = '2';

export const SUBNAV_CSS = `#dental-subnav,#dental-subnav :where(:not(svg *)){all:revert;box-sizing:border-box;font-family:Pretendard,'Apple SD Gothic Neo','Noto Sans KR',sans-serif}
#dental-subnav{--navy:#1E2A4A;--amber:#D9822B;--bg:#F7F8FB;--well:#F3F4F8;--line:#E4E7EF;--line-2:#DDE1EA;--text:#1E2A4A;--text-2:#5B6478;--text-3:#8A93A6;--danger:#B42318;display:block;width:100%;margin:0;padding:0;border:0;background:transparent;color:var(--text);font-size:14px;font-weight:600;line-height:1;letter-spacing:0;text-align:left;text-decoration:none}
#dental-subnav:empty{display:none}
#dental-subnav .subnav-l2{display:flex;align-items:stretch;height:44px;min-height:44px;margin:0;padding:0 24px;gap:4px;background:#fff;border:0;border-bottom:1px solid #E4E7EF;box-shadow:0 1px 0 rgba(30,42,74,.03);color:var(--text-2);flex:0 0 auto}
#dental-subnav .subnav-l2 .subnav-item{display:flex;align-items:center;position:relative;height:auto;margin:0;padding:0 12px;gap:6px;border:0;border-radius:0;background:transparent;box-shadow:none;color:#5B6478;font-family:inherit;font-size:14px;font-weight:600;line-height:1;letter-spacing:0;text-align:left;text-decoration:none;white-space:nowrap;cursor:pointer;appearance:none}
#dental-subnav .subnav-l2 .subnav-item.is-on{color:#1E2A4A;font-weight:700}
#dental-subnav .subnav-l2 .subnav-item.is-on:after{content:"";position:absolute;left:10px;right:10px;bottom:0;height:2px;background:#D9822B;border-radius:2px 2px 0 0}
#dental-subnav .subnav-l2-actions{display:flex;align-items:center;margin:0 0 0 auto;padding:0;gap:8px;background:transparent;border:0}
#dental-subnav .subnav-l2-actions .alert-action{height:28px}
#dental-subnav .tab-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;margin:0;padding:0 5px;border:0;border-radius:8px;background:#D9822B;color:#fff;font-family:inherit;font-size:10px;font-weight:700;line-height:1;letter-spacing:0;font-variant-numeric:tabular-nums;text-decoration:none}
#dental-subnav .tab-badge.is-mute{background:#EEF1F8;color:#5B6478}
#dental-subnav .subwell{display:flex;align-items:center;gap:12px;min-height:40px;margin:0;padding:6px 24px;background:#F3F4F8;border:0;border-bottom:1px solid #E4E7EF;color:var(--text-2);flex:0 0 auto}
#dental-subnav .subwell-main{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;margin:0;padding:0;background:transparent;border:0}
#dental-subnav .subnav-split{display:block;width:1px;height:16px;margin:0;padding:0;background:#DDE1EA;border:0;flex:0 0 auto}
#dental-subnav .subnav-l3{display:inline-flex;align-items:center;gap:2px;margin:0;padding:3px;background:#fff;border:0;border-radius:10px}
#dental-subnav .subnav-l3 .subnav-item{display:inline-flex;align-items:center;justify-content:center;height:26px;margin:0;padding:0 11px;gap:5px;border:0;border-radius:8px;background:transparent;box-shadow:none;color:#5B6478;font-family:inherit;font-size:13px;font-weight:500;line-height:1;letter-spacing:0;text-align:center;text-decoration:none;white-space:nowrap;cursor:pointer;appearance:none}
#dental-subnav .subnav-l3 .subnav-item.is-on{background:#1E2A4A;color:#fff;font-weight:700;box-shadow:0 1px 2px rgba(30,42,74,.12)}
#dental-subnav .subnav-l3 .subnav-item.is-on .tab-badge,#dental-subnav .subnav-l3 .subnav-item.is-on .tab-badge.is-mute{background:rgba(255,255,255,.22);color:#fff}
#dental-subnav .subnav-l4{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;margin:0;padding:0;background:transparent;border:0}
#dental-subnav .subnav-l4 .subnav-item{display:inline-flex;align-items:center;height:26px;margin:0;padding:0 11px;gap:5px;border:0;border-radius:999px;background:transparent;box-shadow:none;color:#5B6478;font-family:inherit;font-size:13px;font-weight:500;line-height:1;letter-spacing:0;text-decoration:none;white-space:nowrap;cursor:pointer;appearance:none}
#dental-subnav .subnav-l4 .subnav-item.is-on{background:#fff;color:#1E2A4A;font-weight:700;box-shadow:0 0 0 1px #E4E7EF,0 1px 2px rgba(30,42,74,.05)}
#dental-subnav .subwell .alert-row{display:flex;align-items:center;gap:8px;margin:0 0 0 auto;padding:0;min-height:0;background:transparent;border:0;flex:0 0 auto}
#dental-subnav .subwell.is-alert-only .alert-row{margin-left:0;width:100%;justify-content:space-between}
#dental-subnav .alert-chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;margin:0;padding:0}
#dental-subnav .alert-actions{display:flex;align-items:center;gap:8px;margin:0;padding:0;flex:0 0 auto}
#dental-subnav .chip{display:inline-flex;align-items:center;gap:6px;height:26px;margin:0;padding:0 10px;background:#fff;border:0;border-radius:8px;box-shadow:0 0 0 1px #E4E7EF;color:#5B6478;font-family:inherit;font-size:12px;font-weight:500;line-height:1;letter-spacing:0;text-decoration:none;white-space:nowrap}
#dental-subnav .chip b{color:#1E2A4A;font-weight:700;font-variant-numeric:tabular-nums}
#dental-subnav .chip-dot{display:block;width:6px;height:6px;margin:0;padding:0;border:0;border-radius:50%;background:#D9822B;flex:0 0 auto;font-style:normal}
#dental-subnav .chip.is-attention{background:#FBF6EE;box-shadow:0 0 0 1px #EFDCC0}
#dental-subnav .alert-action{display:inline-flex;align-items:center;gap:6px;height:28px;margin:0;padding:0 12px;background:#fff;border:0;border-radius:8px;box-shadow:0 0 0 1px #DDE1EA;color:#1E2A4A;font-family:inherit;font-size:13px;font-weight:600;line-height:1;letter-spacing:0;text-align:center;text-decoration:none;white-space:nowrap;cursor:pointer;appearance:none}
#dental-subnav .alert-action.is-primary{background:#1E2A4A;color:#fff;box-shadow:none}
#dental-subnav .count-badge{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;margin:0;padding:0 5px;border:0;border-radius:999px;background:#B42318;color:#fff;font-family:inherit;font-size:11px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums}
#dental-subnav .view-seg{display:inline-flex;gap:2px;margin:0;padding:3px;background:#EEF1F8;border:0;border-radius:10px}
#dental-subnav .view-seg .subnav-item,#dental-subnav .view-seg span{display:inline-flex;align-items:center;justify-content:center;min-width:40px;height:28px;margin:0;padding:0 12px;border:0;border-radius:8px;background:transparent;box-shadow:none;color:#5B6478;font-family:inherit;font-size:13px;font-weight:500;line-height:1;text-decoration:none;cursor:pointer;appearance:none}
#dental-subnav .view-seg .is-on{background:#fff;color:#1E2A4A;font-weight:700;box-shadow:0 1px 2px rgba(30,42,74,.08)}
#dental-subnav .subnav-item:focus-visible,#dental-subnav .alert-action:focus-visible{outline:2px solid #D9822B;outline-offset:2px}
`;

export const SUBNAV_JS = `(function () {
  var script = document.currentScript;
  var src = script && script.src ? script.src : '';
  var origin = src ? new URL(src).origin : location.origin;
  var version = '';
  try { version = new URL(src, location.href).searchParams.get('v') || ''; } catch (e) {}

  function abs(href) {
    if (!href || typeof href !== 'string') return '';
    var lower = href.replace(/^\\s+/, '').toLowerCase();
    if (lower.indexOf('javascript:') === 0 || lower.indexOf('data:') === 0) return '';
    try {
      var u = new URL(href, origin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.href;
    } catch (e) { return ''; }
  }
  function ensureCss() {
    if (document.getElementById('subnav-css')) return;
    var link = document.createElement('link');
    link.id = 'subnav-css';
    link.rel = 'stylesheet';
    link.href = origin + '/portal/subnav.css' + (version ? '?v=' + encodeURIComponent(version) : '');
    (document.head || document.documentElement).appendChild(link);
  }
  function el(tag, className) {
    var n = document.createElement(tag);
    if (className) n.className = className;
    return n;
  }
  function countText(n) {
    return n > 999 ? '999+' : String(n);
  }
  function badgeNode(badge) {
    var n;
    if (!badge || typeof badge.count !== 'number' || badge.count < 0 || badge.count % 1 !== 0) return null;
    n = badge.count;
    if (!badge.mute && n < 1) return null;
    var s = el('span', badge.mute ? 'tab-badge is-mute' : 'tab-badge');
    s.textContent = countText(n);
    return s;
  }
  function accessName(item) {
    var name = item.label || '';
    var b = item.badge;
    if (b && typeof b.count === 'number' && b.count >= 0 && b.count % 1 === 0 && (b.mute || b.count >= 1)) {
      name += ' ' + countText(b.count);
    }
    return name;
  }
  function list(items) {
    if (!items || !items.length) return [];
    var out = [];
    for (var i = 0; i < items.length; i++) if (items[i] && items[i].label) out.push(items[i]);
    return out;
  }
  function addItem(parent, item) {
    var href = item.href ? abs(item.href) : '';
    var node = href ? el('a', 'subnav-item') : el('button', 'subnav-item');
    if (href) node.href = href;
    else node.type = 'button';
    if (item.id) node.setAttribute('data-subnav', String(item.id));
    node.setAttribute('aria-label', accessName(item));
    if (item.active) {
      node.className += ' is-on';
      if (href) node.setAttribute('aria-current', 'page');
      else node.setAttribute('aria-pressed', 'true');
    } else if (!href) node.setAttribute('aria-pressed', 'false');
    node.appendChild(document.createTextNode(item.label));
    var badge = badgeNode(item.badge);
    if (badge) node.appendChild(badge);
    parent.appendChild(node);
  }
  function addAction(parent, action, withCount) {
    var href = action.href ? abs(action.href) : '';
    var node = href ? el('a', 'alert-action') : el('button', 'alert-action');
    if (action.primary) node.className += ' is-primary';
    if (href) node.href = href;
    else node.type = 'button';
    if (action.id) node.setAttribute('data-subnav', String(action.id));
    node.setAttribute('aria-label', action.label);
    node.appendChild(document.createTextNode(action.label));
    if (withCount && typeof action.count === 'number' && action.count >= 1 && action.count % 1 === 0) {
      var c = el('span', 'count-badge');
      c.textContent = countText(action.count);
      node.appendChild(c);
    }
    parent.appendChild(node);
  }
  function render(root, config) {
    if (!root) return;
    config = config || {};
    var l2 = list(config.l2);
    var actions = list(config.actions);
    var l3 = list(config.l3);
    var l4 = list(config.l4);
    var alerts = config.alerts || {};
    var chips = [];
    var rawChips = alerts.chips || [];
    var i;
    for (i = 0; i < rawChips.length; i++) {
      if (rawChips[i] && (rawChips[i].text || typeof rawChips[i].count === 'number')) chips.push(rawChips[i]);
    }
    var alertActions = list(alerts.actions);
    var hasWell = l3.length || l4.length || chips.length || alertActions.length;
    var hasL2 = l2.length || actions.length;
    if (!hasL2 && !hasWell) {
      root.replaceChildren();
      return;
    }
    ensureCss();
    root.replaceChildren();
    if (hasL2) {
      var nav = el('nav', 'subnav-l2');
      nav.setAttribute('aria-label', '2차 메뉴');
      for (i = 0; i < l2.length; i++) addItem(nav, l2[i]);
      if (actions.length) {
        var slot = el('div', 'subnav-l2-actions');
        for (i = 0; i < actions.length; i++) addAction(slot, actions[i], false);
        nav.appendChild(slot);
      }
      root.appendChild(nav);
    }
    if (!hasWell) return;
    var well = el('div', 'subwell');
    if (!l3.length && !l4.length) well.className += ' is-alert-only';
    if (l3.length || l4.length) {
      var main = el('div', 'subwell-main');
      if (l3.length) {
        var n3 = el('nav', 'subnav-l3');
        n3.setAttribute('aria-label', '3차 메뉴');
        for (i = 0; i < l3.length; i++) addItem(n3, l3[i]);
        main.appendChild(n3);
      }
      if (l3.length && l4.length) {
        var split = el('span', 'subnav-split');
        split.setAttribute('aria-hidden', 'true');
        main.appendChild(split);
      }
      if (l4.length) {
        var n4 = el('nav', 'subnav-l4');
        n4.setAttribute('aria-label', '4차 메뉴');
        for (i = 0; i < l4.length; i++) addItem(n4, l4[i]);
        main.appendChild(n4);
      }
      well.appendChild(main);
    }
    if (chips.length || alertActions.length) {
      var row = el('div', 'alert-row');
      if (chips.length) {
        var box = el('div', 'alert-chips');
        for (i = 0; i < chips.length; i++) {
          var chip = chips[i];
          var span = el('span', chip.attention ? 'chip is-attention' : 'chip');
          if (chip.dot || chip.attention) span.appendChild(el('i', 'chip-dot'));
          if (chip.text) span.appendChild(document.createTextNode(chip.text));
          if (typeof chip.count === 'number') {
            if (chip.text) span.appendChild(document.createTextNode(' '));
            var b = el('b');
            b.textContent = String(chip.count);
            span.appendChild(b);
          }
          if (chip.suffix) span.appendChild(document.createTextNode(chip.suffix));
          box.appendChild(span);
        }
        row.appendChild(box);
      }
      if (alertActions.length) {
        var acts = el('div', 'alert-actions');
        for (i = 0; i < alertActions.length; i++) addAction(acts, alertActions[i], true);
        row.appendChild(acts);
      }
      well.appendChild(row);
    }
    root.appendChild(well);
  }
  function clear(root) {
    if (root && root.replaceChildren) root.replaceChildren();
  }
  function readConfig() {
    var node = document.getElementById('dental-subnav-config');
    if (!node) return null;
    try { return JSON.parse(node.textContent || ''); } catch (e) { return null; }
  }
  function mount(root, config) {
    var home = root || document.getElementById('dental-subnav');
    var data = config || readConfig();
    if (!home || !data) return;
    render(home, data);
  }
  window.DentalSubnav = { render: render, clear: clear, mount: mount };
  function auto() {
    if (!document.getElementById('dental-subnav-config')) return;
    mount(null, null);
  }
  if (document.body) auto();
  else document.addEventListener('DOMContentLoaded', auto);
})();
`;
