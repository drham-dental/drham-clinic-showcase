import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { SUBNAV_CSS, SUBNAV_JS, SUBNAV_RELEASE } from '../src/nav/subnav.ts';

describe('subnav 자산', () => {
  it('스타일은 #dental-subnav 안에만 있고, SVG 자손은 revert 하지 않는다', () => {
    expect(SUBNAV_CSS).toContain('#dental-subnav,#dental-subnav :where(:not(svg *)){all:revert;');
    expect(SUBNAV_CSS).not.toContain(':root');
    expect(SUBNAV_CSS).not.toMatch(/(^|[{}])\s*\*/);
    expect(SUBNAV_CSS).toContain('height:44px');
    expect(SUBNAV_CSS).toContain('.tab-badge.is-mute');
    expect(SUBNAV_CSS).toContain('.subnav-l3');
    expect(SUBNAV_CSS).toContain('.subnav-l4');
    expect(SUBNAV_CSS).toContain('.chip.is-attention');
    expect(SUBNAV_CSS).toContain('.chip-dot');
    expect(SUBNAV_CSS).toContain('.alert-action.is-primary');
    expect(SUBNAV_CSS).toContain('.count-badge');
    expect(SUBNAV_CSS).toContain('.view-seg');
    expect(SUBNAV_CSS).toContain('.subwell.is-alert-only');
    expect(SUBNAV_JS).toContain('DentalSubnav');
    expect(SUBNAV_JS).not.toContain('연차 달력');
    const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
    expect(html).toContain(`/portal/subnav.js?v=${SUBNAV_RELEASE}`);
    expect(html).toContain('id="dental-subnav"');
  });
});

describe('subnav.js', () => {
  it('2차와 오른쪽 버튼만 있으면 우물을 그리지 않고, 숫자는 뱃지로만 둔다', () => {
    const page = mount();
    page.render({
      l2: [
        { id: 'cal', label: '연차 달력', href: '/calendar', active: true, badge: { count: 4 } },
        { label: '출퇴근', href: '/owner/attendance-review' },
      ],
      actions: [{ id: 'request', label: '연차 신청', href: '/me/request', primary: true }],
    });
    const root = page.root;
    expect(root.children.map((n) => n.className)).toEqual(['subnav-l2']);
    expect(find(root, (n) => n.className.split(' ').includes('subwell'))).toBeUndefined();
    const on = find(root, (n) => n.attrs['data-subnav'] === 'cal')!;
    expect(on.className).toContain('is-on');
    expect(on.attrs['aria-current']).toBe('page');
    expect(on.attrs['aria-label']).toBe('연차 달력 4');
    expect(on.children.map((n) => n.textContent)).toEqual(['연차 달력', '4']);
    expect(on.children[1]?.className).toBe('tab-badge');
    const action = find(root, (n) => n.attrs['data-subnav'] === 'request')!;
    expect(action.tag).toBe('a');
    expect(action.className).toContain('is-primary');
    expect(action.href).toBe('http://portal.test/me/request');
    expect(page.css.join(' ')).toContain('/portal/subnav.css?v=2');
  });

  it('3·4차와 알림을 한 우물에 모으고, 비면 우물을 지운다', () => {
    const page = mount();
    page.render({
      l2: [{ label: '기공', href: '/reports/', active: true }],
      l3: [
        { label: '건수', href: '/reports/count' },
        { label: '비용', href: '/reports/cost', active: true, badge: { count: 8, mute: true } },
      ],
      l4: [{ label: '원내 기공 보고서', href: '/reports/in', active: true }],
      alerts: {
        chips: [{ text: '미정산', count: 2, suffix: '건', attention: true }],
        actions: [{ label: '미완성 가이드', href: '/reports/guide', count: 12 }],
      },
    });
    const well = find(page.root, (n) => n.className.split(' ').includes('subwell'))!;
    expect(well.className).not.toContain('is-alert-only');
    expect(find(well, (n) => n.className === 'subnav-split')).toBeTruthy();
    const cost = find(well, (n) => n.attrs['aria-label'] === '비용 8')!;
    expect(cost.className).toContain('is-on');
    expect(cost.children[1]?.className).toBe('tab-badge is-mute');
    const chip = find(well, (n) => n.className.includes('is-attention'))!;
    expect(chip.children.map((n) => n.className || n.textContent)).toEqual(['chip-dot', '미정산', ' ', '2', '건']);
    expect(find(well, (n) => n.className === 'count-badge')?.textContent).toBe('12');

    page.render({ l2: [{ label: '일일', href: '/reports/day', active: true }] });
    expect(find(page.root, (n) => n.className.split(' ').includes('subwell'))).toBeUndefined();
    page.api.clear(page.root);
    expect(page.root.children).toEqual([]);
  });

  it('2차가 없는 수술일정은 우물만 그리고, 설정 JSON 으로도 붙는다', () => {
    const page = mount({
      config: {
        alerts: {
          chips: [{ text: '09:30 예약', count: 2, suffix: '건 숨김', dot: true }],
          actions: [{ label: '미완성 가이드', count: 12 }],
        },
      },
    });
    expect(page.root.children.map((n) => n.className)).toEqual(['subwell is-alert-only']);
    expect(find(page.root, (n) => n.className === 'subnav-l2')).toBeUndefined();
    expect(find(page.root, (n) => n.tag === 'button' && n.textContent.startsWith('미완성'))?.tag).toBe('button');
  });

  it('javascript 주소는 버튼으로 떨어뜨린다', () => {
    const page = mount();
    page.render({ l2: [{ label: '나쁨', href: 'javascript:alert(1)' }] });
    const item = page.root.children[0]?.children[0];
    expect(item?.tag).toBe('button');
    expect(item?.href).toBe('');
  });
});

interface FakeNode {
  tag: string;
  children: FakeNode[];
  attrs: Record<string, string>;
  className: string;
  href: string;
  type: string;
  textContent: string;
  appendChild(child: FakeNode): void;
  replaceChildren(...kids: FakeNode[]): void;
  setAttribute(name: string, value: string): void;
}

function mount(opts?: { config?: unknown }) {
  const css: string[] = [];
  const ids = new Map<string, FakeNode>();
  const root = node('div');
  ids.set('dental-subnav', root);
  if (opts?.config) {
    const config = node('script');
    config.textContent = JSON.stringify(opts.config);
    ids.set('dental-subnav-config', config);
  }
  const document = {
    currentScript: { src: 'http://portal.test/portal/subnav.js?v=2' },
    head: {
      appendChild(child: FakeNode) {
        css.push(child.href);
        const id = child.attrs.id || (child as FakeNode & { id?: string }).id;
        if (id) ids.set(id, child);
      },
    },
    body: {},
    getElementById(id: string) { return ids.get(id) ?? null; },
    createElement: (tag: string) => node(tag),
    createTextNode: (text: string) => {
      const n = node('#text');
      n.textContent = text;
      return n;
    },
    addEventListener(_type: string, fn: () => void) { fn(); },
  };
  const window = { document };
  const sandbox = { window, document, location: { href: 'http://portal.test/calendar', origin: 'http://portal.test' }, URL, encodeURIComponent };
  vm.runInNewContext(SUBNAV_JS, sandbox);
  const api = (sandbox.window as unknown as { DentalSubnav: { render(root: FakeNode, config: unknown): void; clear(root: FakeNode): void; mount(root: FakeNode | null, config: unknown): void } }).DentalSubnav;
  return {
    root,
    css,
    api,
    render(config: unknown) { api.render(root, config); },
  };
}

function node(tag: string): FakeNode & { idHold: string } {
  const el = {
    tag,
    children: [] as FakeNode[],
    attrs: {} as Record<string, string>,
    className: '',
    href: '',
    type: '',
    idHold: '',
    _text: '',
    get textContent() {
      if (this.children.length) return this.children.map((child) => child.textContent).join('');
      return this._text;
    },
    set textContent(value: string) {
      this._text = value;
      this.children = [];
    },
    appendChild(child: FakeNode) { this.children.push(child); },
    replaceChildren(...kids: FakeNode[]) { this.children = kids; },
    setAttribute(name: string, value: string) {
      this.attrs[name] = value;
      if (name === 'id') this.idHold = value;
    },
  };
  return el;
}

function find(node: FakeNode | undefined, pred: (node: FakeNode) => boolean): FakeNode | undefined {
  if (!node) return;
  if (pred(node)) return node;
  for (const child of node.children) {
    const hit = find(child, pred);
    if (hit) return hit;
  }
  return;
}
