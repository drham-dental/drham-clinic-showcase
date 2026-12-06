import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { NAV_CSS, NAV_JS } from '../src/nav/client.ts';
import {
  activeItemId,
  allowedItems,
  buildMenu,
  buildSettingsSeat,
  clampConfig,
  mergeItems,
  moveItem,
  navCorsOrigin,
  type StoredNav,
} from '../src/nav/menu.ts';
import { NAV_ITEMS, type NavItemDef } from '../src/nav/registry.ts';
import { isOwnerOfficeDevice, MESSENGER_BASE, SETTINGS_ROWS } from '../src/nav/settings.ts';

const ownerStored: StoredNav = {
  items: [
    { id: 'home', visible: true },
    { id: 'leave', visible: true },
    { id: 'reports', visible: true },
    { id: 'surgery', visible: true },
    { id: 'messenger', visible: true },
    { id: 'inventory', visible: false },
  ],
  landingId: 'home',
};

const ids = (menu: { items: { id: string }[] } | null) => menu?.items.map((item) => item.id) ?? [];

describe('설정 목록', () => {
  it('메뉴마다 한 줄이고, 수술일정·기공·메신저는 그 앱 주소다', () => {
    expect(SETTINGS_ROWS.map((row) => [row.title, row.href, row.external])).toEqual([
      ['공통', '/settings/portal', false],
      ['근태', '/settings/attendance', false],
      ['메신저 보관', '/settings/messenger', false],
      ['메신저', `${MESSENGER_BASE}/settings`, true],
      ['수술일정', '/reports/settings/surgery', true],
      ['기공', '/reports/settings/lab', true],
    ]);
    expect(SETTINGS_ROWS.filter((row) => row.external).every((row) => row.href.startsWith('/'))).toBe(true);
  });

  it('원장실 기기는 원장 자리로 본다. 톱니는 오른쪽 하나다', () => {
    expect(isOwnerOfficeDevice({ purpose: 'owner', name: '원장실 PC', location: '원장실' })).toBe(true);
    expect(isOwnerOfficeDevice({ purpose: 'station', name: '원장실', location: '체어 1' })).toBe(true);
    expect(isOwnerOfficeDevice({ purpose: 'station', name: '체어 1', location: '원장실 PC' })).toBe(true);
    expect(isOwnerOfficeDevice({ purpose: 'desk', name: '데스크', location: '데스크' })).toBe(false);
    const owner = buildMenu({ role: 'owner', reportsRole: null }, null, { showHidden: false, hasStoredRow: false });
    expect(owner?.items.filter((item) => item.gear)).toEqual([
      expect.objectContaining({ id: 'settings', href: '/settings', gear: true }),
    ]);
    const staff = buildMenu({ role: 'staff', reportsRole: null }, null, { showHidden: false, hasStoredRow: false });
    expect(staff?.items.some((item) => item.gear)).toBe(false);
  });
});

describe('메뉴 권한', () => {
  it('원장은 준비 중 항목을 빼고 전부 본다. 옛 키는 새 키로 바뀐다', () => {
    const menu = buildMenu({ role: 'owner', reportsRole: null }, ownerStored, { showHidden: false, hasStoredRow: true });
    expect(ids(menu)).toEqual(['attendance', 'management', 'surgery', 'messenger', 'lab', 'settings']);
    expect(menu?.items.find((item) => item.id === 'attendance')?.href).toBe('/calendar');
    expect(menu?.items.find((item) => item.id === 'management')?.href).toBe('/reports/');
    expect(menu?.items.find((item) => item.id === 'settings')).toMatchObject({ href: '/settings', gear: true });
    expect(menu?.items.filter((item) => item.gear)).toHaveLength(1);
    expect(menu?.items.find((item) => item.id === 'messenger')).toMatchObject({ href: '/messenger', target: 'clinic-messenger' });
    expect(menu?.landing).toMatchObject({ id: 'messenger', href: '/messenger', apply: true });
    expect(menu?.openMessengerTab).toBe(false);
    expect(ids(menu)).not.toContain('home');
    expect(ids(menu)).not.toContain('inventory');
    const fresh = buildMenu({ role: 'owner', reportsRole: null }, null, { showHidden: false, hasStoredRow: false });
    expect(ids(fresh)).toEqual(['messenger', 'surgery', 'lab', 'attendance', 'management', 'settings']);
    expect(fresh?.items.find((item) => item.id === 'lab')?.href).toBe('/reports/lab-ledger');
    expect(ids(buildMenu({ role: 'owner', reportsRole: null }, null, { showHidden: true, hasStoredRow: false }))).toContain('inventory');
    expect(ids(buildMenu({ role: 'owner', reportsRole: null }, null, { showHidden: true, hasStoredRow: false }))).toContain('patients');
  });

  it('지정 좌석(로그인 없음)은 메신저·수술일정, 첫 화면은 메신저', () => {
    for (const reportsRole of ['lab', 'desk', 'staff'] as const) {
      const menu = buildMenu({ role: null, reportsRole }, null, { showHidden: false, hasStoredRow: false });
      expect(ids(menu), reportsRole).toEqual(['messenger', 'surgery', 'lab']);
      expect(menu?.landing).toMatchObject({ id: 'messenger', href: '/messenger', apply: true });
      expect(menu?.openMessengerTab).toBe(false);
      expect(menu?.items.some((item) => item.id === 'management' || item.id === 'settings')).toBe(false);
    }
  });

  it('직원 세션은 메신저·근태, 수술일정은 좌석 역할이 있을 때만 허용', () => {
    const plain = buildMenu({ role: 'staff', reportsRole: null }, null, { showHidden: false, hasStoredRow: false });
    expect(ids(plain)).toEqual(['messenger', 'lab', 'attendance']);
    expect(plain?.items.find((item) => item.id === 'lab')?.href).toBe('/reports/lab-ledger');
    expect(plain?.items.find((item) => item.id === 'attendance')?.href).toBe('/calendar');
    expect(plain?.landing).toMatchObject({ id: 'messenger', href: '/messenger', apply: true });
    expect(allowedItems({ role: 'staff', reportsRole: 'lab' }, false).map((item) => item.id)).toEqual(['messenger', 'surgery', 'lab', 'attendance']);
    expect(allowedItems({ role: 'desk', reportsRole: null }, false).some((item) => item.id === 'management' || item.id === 'settings' || item.id === 'surgery')).toBe(false);
  });

  it('원장이 켠 항목은 로그인 없는 좌석에도 보인다. 경영·설정은 어느 키로도 안 열린다', () => {
    const items = NAV_ITEMS.map((item) => ({ id: item.id, visible: true }));
    for (const reportsRole of ['lab', 'desk', 'staff'] as const) {
      const menu = buildMenu({ role: null, reportsRole }, { items, landingId: 'attendance' }, { showHidden: true, hasStoredRow: true });
      const got = ids(menu);
      for (const id of ['messenger', 'patients', 'surgery', 'lab', 'inventory', 'attendance', 'manual']) expect(got, reportsRole).toContain(id);
      expect(got, reportsRole).not.toContain('management');
      expect(got, reportsRole).not.toContain('settings');
      expect(menu?.landing?.id, reportsRole).toBe('attendance');
    }
    const hiddenOff = buildMenu({ role: null, reportsRole: 'desk' }, { items, landingId: 'attendance' }, { showHidden: false, hasStoredRow: true });
    expect(ids(hiddenOff)).toEqual(['messenger', 'surgery', 'lab', 'attendance']);
    const session = buildMenu({ role: 'staff', reportsRole: null }, { items, landingId: 'messenger' }, { showHidden: true, hasStoredRow: true });
    expect(ids(session)).toContain('attendance');
    expect(ids(session)).not.toContain('surgery');
    expect(ids(session)).not.toContain('management');
    expect(ids(session)).not.toContain('settings');
  });

  it('로그인하지 않은 일반 기기는 메뉴가 없다', () => {
    expect(buildMenu({ role: null, reportsRole: null }, null, { showHidden: false, hasStoredRow: false })).toBeNull();
  });

  it('근태 첫 화면은 원장·직원·데스크·자리 모두 연차 달력이다', () => {
    const href = (viewer: Parameters<typeof buildMenu>[0]) =>
      buildMenu(viewer, null, { showHidden: false, hasStoredRow: false })?.items.find((item) => item.id === 'attendance')?.href;
    expect(href({ role: 'owner', reportsRole: null })).toBe('/calendar');
    expect(href({ role: 'staff', reportsRole: null })).toBe('/calendar');
    expect(href({ role: 'desk', reportsRole: null })).toBe('/calendar');
    // 로그인하지 않은 일반 자리 기기에는 근태가 없다(리뷰 1-15, PR-2)
    expect(href({ role: null, reportsRole: null, placeDevice: true })).toBeUndefined();
  });

  it('로그인 없는 자리 기기는 세션 메뉴라 기공이 보이고 수술일정은 없다', () => {
    const menu = buildMenu({ role: null, reportsRole: null, placeDevice: true }, null, { showHidden: false, hasStoredRow: false });
    // 근태는 사람이 로그인해야 보인다(리뷰 1-15, PR-2)
    expect(ids(menu)).toEqual(['messenger', 'lab']);
    expect(menu?.items.find((item) => item.id === 'attendance')).toBeUndefined();
    expect(menu?.items.find((item) => item.id === 'lab')).toMatchObject({ href: '/reports/lab-ledger', activePrefixes: ['/reports/lab-ledger'] });
    expect(ids(menu)).not.toContain('surgery');
    expect(ids(menu)).not.toContain('management');
    expect(ids(menu)).not.toContain('settings');
    const turnedOn = NAV_ITEMS.map((item) => ({ id: item.id, visible: true }));
    const stored = buildMenu({ role: null, reportsRole: null, placeDevice: true }, { items: turnedOn, landingId: 'surgery' }, { showHidden: false, hasStoredRow: true });
    expect(ids(stored)).toContain('lab');
    expect(ids(stored)).not.toContain('surgery');
    expect(stored?.landing?.id).toBe('messenger');
  });

  it('체어 설정은 기공을 켜 두고 수술일정·경영·설정은 잠근다', () => {
    const saved = clampConfig(
      { items: NAV_ITEMS.map((item) => ({ id: item.id, visible: true })), landingId: 'surgery' },
      'session',
      null,
      false,
    );
    expect(saved.items.find((item) => item.id === 'lab')).toEqual({ id: 'lab', visible: true });
    expect(saved.items.find((item) => item.id === 'surgery')).toEqual({ id: 'surgery', visible: false });
    expect(saved.items.find((item) => item.id === 'management')).toEqual({ id: 'management', visible: false });
    expect(saved.items.find((item) => item.id === 'settings')).toEqual({ id: 'settings', visible: false });
    expect(saved.landingId).not.toBe('surgery');
    expect(saved.landingId).not.toBe('management');
    const fresh = buildSettingsSeat({ key: 'chair', name: '체어 1', kind: 'session', reportsRole: null }, null, false);
    expect(fresh.items.find((item) => item.id === 'lab')).toMatchObject({ visible: true, locked: false, label: '기공' });
    expect(fresh.items.find((item) => item.id === 'surgery')).toMatchObject({ visible: false, locked: true });
    expect(fresh.reportsRole).toBeNull();
  });

  it('설정은 순서를 바꾸고 숨길 수만 있다. 경영·설정은 원장이 아닌 좌석에 못 준다', () => {
    const hidden = clampConfig(
      {
        items: [
          { id: 'messenger', visible: true },
          { id: 'reports', visible: true },
          { id: 'surgery', visible: false },
          { id: 'home', visible: true },
          { id: 'settings', visible: true },
        ],
        landingId: 'reports',
      },
      'seat',
      'lab',
      false,
    );
    expect(hidden.items.find((item) => item.id === 'management')?.visible).toBe(false);
    expect(hidden.items.find((item) => item.id === 'settings')?.visible).toBe(false);
    expect(hidden.items.find((item) => item.id === 'home')).toBeUndefined();
    expect(hidden.items.map((item) => item.id).slice(0, 3)).toEqual(['messenger', 'management', 'surgery']);
    expect(hidden.landingId).toBe('messenger');
    const seat = buildSettingsSeat({ key: 'lab', name: '기공실', kind: 'seat', reportsRole: 'lab' }, { items: hidden.items, landingId: hidden.landingId }, false);
    expect(seat.items.find((item) => item.id === 'management')).toMatchObject({ visible: false, locked: true, label: '경영' });
    expect(seat.items.find((item) => item.id === 'settings')).toMatchObject({ visible: false, locked: true, label: '설정' });
    expect(seat.items.find((item) => item.id === 'attendance')?.label).toBe('근태');
    const menu = buildMenu({ role: 'staff', reportsRole: 'lab' }, { items: hidden.items, landingId: hidden.landingId }, { showHidden: false, hasStoredRow: true });
    expect(ids(menu)).not.toContain('management');
    expect(ids(menu)).not.toContain('settings');
    expect(ids(menu)).not.toContain('surgery');
    expect(ids(menu)).toContain('messenger');
    const anon = buildMenu({ role: null, reportsRole: 'lab' }, { items: hidden.items, landingId: 'home' }, { showHidden: false, hasStoredRow: true });
    expect(ids(anon)).toEqual(['messenger']);
    expect(anon?.landing?.id).toBe('messenger');
  });

  it('등록부에 항목을 더하면 설정과 원장 메뉴에 나타나고, 다른 좌석은 꺼진 채 맨 뒤다', () => {
    const extra: NavItemDef = {
      id: 'lab-slip',
      label: '기공의뢰서',
      href: '/lab-slip',
      ownerOnly: false,
      hidden: false,
      activePrefixes: ['/lab-slip'],
    };
    NAV_ITEMS.push(extra);
    try {
      const ownerSeat = buildSettingsSeat({ key: 'default', name: '원장', kind: 'owner', reportsRole: null }, ownerStored, false);
      expect(ownerSeat.items.at(-1)?.id).toBe('lab-slip');
      expect(ownerSeat.items.at(-1)?.visible).toBe(true);
      const ownerMenu = buildMenu({ role: 'owner', reportsRole: null }, ownerStored, { showHidden: false, hasStoredRow: true });
      expect(ids(ownerMenu)).toContain('lab-slip');
      const labSeat = buildSettingsSeat({ key: 'lab', name: '기공실', kind: 'seat', reportsRole: 'lab' }, null, false);
      expect(labSeat.items.at(-1)).toMatchObject({ id: 'lab-slip', visible: false, locked: false });
      const labMenu = buildMenu({ role: null, reportsRole: 'lab' }, null, { showHidden: false, hasStoredRow: false });
      expect(ids(labMenu)).not.toContain('lab-slip');
    } finally {
      NAV_ITEMS.pop();
    }
  });

  it('저장본에 없는 새 id 는 뒤에 붙고, 모르는 id 는 보존한다', () => {
    const merged = mergeItems([{ id: 'future-app', visible: true }, { id: 'home', visible: false }, { id: 'leave', visible: true }], 'seat', false);
    expect(merged.find((item) => item.id === 'home')).toBeUndefined();
    expect(merged.find((item) => item.id === 'attendance')).toEqual({ id: 'attendance', visible: true });
    expect(merged.at(-1)?.id).toBe('settings');
    expect(merged.find((item) => item.id === 'surgery')?.visible).toBe(false);
    const saved = clampConfig({ items: [{ id: 'home', visible: true }], landingId: 'home' }, 'session', null, false, [{ id: 'future-app', visible: true }]);
    expect(saved.items.at(-1)).toEqual({ id: 'future-app', visible: true });
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
  });

  it('현재 항목은 경로의 가장 긴 접두로 고른다', () => {
    const items = NAV_ITEMS.map((item) => ({ id: item.id, activePrefixes: item.activePrefixes }));
    expect(activeItemId('/reports/surgery', items)).toBe('surgery');
    expect(activeItemId('/reports/surgery/1', items)).toBe('surgery');
    expect(activeItemId('/reports/lab-ledger', items)).toBe('lab');
    expect(activeItemId('/reports/lab-ledger/1', items)).toBe('lab');
    expect(activeItemId('/reports/lab-ledger-extra', items)).toBe('management');
    expect(activeItemId('/reports/lab-stats', items)).toBe('management');
    expect(activeItemId('/reports/', items)).toBe('management');
    expect(activeItemId('/messenger/room/1', items)).toBe('messenger');
    expect(activeItemId('/calendar', items)).toBe('attendance');
    expect(activeItemId('/me/request', items)).toBe('attendance');
    expect(activeItemId('/owner/staff/1/phone', items)).toBe('attendance');
    expect(activeItemId('/owner/hours', items)).toBe('attendance');
    expect(activeItemId('/owner/settings', items)).toBe('settings');
    expect(activeItemId('/owner/leave-settings/menus', items)).toBe('settings');
    expect(activeItemId('/settings/attendance', items)).toBe('settings');
    expect(activeItemId('/settings/portal', items)).toBe('settings');
    expect(activeItemId('/owner/devices', items)).toBe('settings');
    expect(activeItemId('/home', items)).toBeNull();
  });

  it('메신저가 다른 출처일 때만 그 출처를 허용한다', () => {
    expect(navCorsOrigin(undefined, null, 'clinic.lan')).toBeNull();
    expect(navCorsOrigin('https://clinic.lan', 'https://clinic.lan', 'clinic.lan')).toBeNull();
    expect(navCorsOrigin('https://evil.example', 'https://msg.example', 'clinic.lan')).toBeNull();
    expect(navCorsOrigin('https://msg.example', 'https://msg.example', 'clinic.lan')).toBe('https://msg.example');
  });
});

describe('nav.js', () => {
  it('항목 문구를 담지 않고, 스타일은 dnav- 만 고른다', () => {
    for (const word of ['보고서', '수술일정', '재고', '기공의뢰서']) expect(NAV_JS.includes(word)).toBe(false);
    expect(NAV_JS).toContain('메신저 꺼짐');
    expect(NAV_JS).toContain('/messenger/api/unread-count');
    expect(NAV_JS).toContain('dental-nav');
    expect(NAV_CSS).toContain('.dnav');
    expect(NAV_CSS).toContain('.dnav,.dnav :where(:not(svg *)){all:revert;box-sizing:border-box}');
    expect(NAV_CSS).toContain('all:revert');
    expect(NAV_CSS).not.toMatch(/\.badge\b/);
    expect(NAV_CSS).not.toMatch(/(^|[{}])\s*header\b/);
    expect(NAV_CSS).not.toMatch(/(^|[{},])\s*(a|button|nav|span|div|svg|ul|li|p|h1|header|img|section)\b/);
    expect(NAV_JS).toContain('dnav-count');
    expect(NAV_JS).toContain('clinic-portal');
    expect(NAV_JS).toContain('clinic:unread');
    expect(NAV_JS).toContain('visibilitychange');
    expect(NAV_JS).not.toContain('60000');
    expect(NAV_JS).not.toContain('setInterval');
    expect(NAV_JS).toContain('dnav-off');
    expect(NAV_JS).not.toContain('class="badge"');
    expect(NAV_JS).not.toContain("className = 'badge'");
  });

  it('iframe 안에서는 그리지 않고, 막히면 메신저 항목에 배지를 붙인다', async () => {
    const framed = mountNav({ framed: true, menu: { items: [{ id: 'home', label: '홈', href: '/owner', activePrefixes: ['/owner'] }], openMessengerTab: false } });
    await framed.done;
    expect(framed.fetches).toEqual([]);
    expect(framed.slot.children).toEqual([]);

    const blocked = mountNav({
      openReturns: null,
      menu: {
        items: [
          { id: 'home', label: '홈', href: '/owner', activePrefixes: ['/owner'] },
          { id: 'messenger', label: '메신저', href: '/messenger', activePrefixes: ['/messenger'], target: 'clinic-messenger' },
        ],
        openMessengerTab: true,
        landing: { id: 'home', href: '/owner' },
      },
    });
    await blocked.done;
    await new Promise((resolve) => setImmediate(resolve));
    expect(blocked.opened).toEqual([['http://portal.test/messenger', 'clinic-messenger']]);
    const link = findNode(blocked.slot, (node) => node.dataset.target === 'clinic-messenger');
    expect(link?.children.some((node) => node.textContent === '메신저 꺼짐')).toBe(true);
    expect(findNode(blocked.slot, (node) => node.dataset.nav === 'home')?.current).toBe('page');
    expect(blocked.fetches.some((url) => url.endsWith('/messenger/api/unread-count'))).toBe(true);
    expect(blocked.timers).toEqual([]);
    const before = blocked.fetches.filter((url) => url.endsWith('/messenger/api/unread-count')).length;
    blocked.emit('focus', {});
    blocked.emitDocument('visibilitychange');
    expect(blocked.fetches.filter((url) => url.endsWith('/messenger/api/unread-count')).length).toBe(before + 2);
    blocked.visibility = 'hidden';
    blocked.emitDocument('visibilitychange');
    expect(blocked.fetches.filter((url) => url.endsWith('/messenger/api/unread-count')).length).toBe(before + 2);
  });

  it('기기 변경 이벤트면 메뉴를 다시 읽는다', async () => {
    const page = mountNav({
      menu: {
        items: [{ id: 'lab', label: '기공', href: '/reports/lab-ledger', activePrefixes: ['/reports/lab-ledger'] }],
        openMessengerTab: false,
      },
    });
    await page.done;
    const before = page.fetches.filter((url) => url.includes('/portal/nav/menu')).length;
    page.emit('clinic:nav', {});
    await new Promise((resolve) => setImmediate(resolve));
    expect(page.fetches.filter((url) => url.includes('/portal/nav/menu')).length).toBe(before + 1);
    expect(findNode(page.slot, (node) => node.dataset.nav === 'lab')?.textContent).toBe('기공');
  });

  it('기공장부 주소는 경영이 아니라 기공에 밑줄을 긋는다', async () => {
    const page = mountNav({
      pathname: '/reports/lab-ledger',
      menu: {
        items: [
          { id: 'management', label: '경영', href: '/reports/', activePrefixes: ['/reports'] },
          { id: 'lab', label: '기공', href: '/reports/lab-ledger', activePrefixes: ['/reports/lab-ledger'] },
        ],
        openMessengerTab: false,
      },
    });
    await page.done;
    await new Promise((resolve) => setImmediate(resolve));
    expect(findNode(page.slot, (node) => node.dataset.nav === 'lab')?.current).toBe('page');
    expect(findNode(page.slot, (node) => node.dataset.nav === 'management')?.current).toBeNull();
  });

  it('톱니는 오른쪽 하나만 그린다', async () => {
    const page = mountNav({
      menu: {
        items: [
          { id: 'attendance', label: '근태', href: '/calendar', activePrefixes: ['/calendar'] },
          { id: 'settings', label: '설정', href: '/settings', activePrefixes: ['/settings'], gear: true },
        ],
        openMessengerTab: false,
      },
    });
    await page.done;
    await new Promise((resolve) => setImmediate(resolve));
    expect(findNode(page.slot, (node) => node.className === 'dnav-gear')?.dataset.nav).toBe('settings');
    expect(findNode(page.slot, (node) => node.dataset.nav === 'attendance')?.className).toBe('dnav-link');
  });

  it('메신저 안에서는 다른 메뉴를 clinic-portal 로 열고, 안 읽은 수는 이벤트로 바꾼다', async () => {
    const page = mountNav({
      pathname: '/messenger/room/1',
      menu: {
        items: [
          { id: 'attendance', label: '근태', href: '/calendar', activePrefixes: ['/calendar'] },
          { id: 'messenger', label: '메신저', href: '/messenger', activePrefixes: ['/messenger'], target: 'clinic-messenger' },
        ],
        openMessengerTab: false,
      },
    });
    await page.done;
    await new Promise((resolve) => setImmediate(resolve));
    const attendance = findNode(page.slot, (node) => node.dataset.nav === 'attendance');
    const messenger = findNode(page.slot, (node) => node.dataset.nav === 'messenger');
    expect(attendance?.target).toBe('clinic-portal');
    expect(messenger?.target).toBe('clinic-messenger');
    expect(page.timers).toEqual([]);
    page.emit('clinic:unread', { detail: { count: 4 } });
    expect(findNode(page.slot, (node) => node.className === 'dnav-count')?.textContent).toBe('4');
  });
});

function findNode(node: FakeNode | undefined, pred: (node: FakeNode) => boolean): FakeNode | undefined {
  if (!node) return;
  if (pred(node)) return node;
  for (const child of node.children) {
    const hit = findNode(child, pred);
    if (hit) return hit;
  }
  return;
}

interface FakeNode {
  children: FakeNode[];
  dataset: Record<string, string>;
  textContent: string;
  className: string;
  href: string;
  target?: string;
  current: string | null;
  appendChild(child: FakeNode): void;
  replaceChildren(child?: FakeNode): void;
  querySelector(sel: string): FakeNode | null;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, fn: (ev: { preventDefault(): void }) => void): void;
  click(): void;
}

function mountNav(opts: { framed?: boolean; menu: unknown; openReturns?: object | null; pathname?: string }) {
  const fetches: string[] = [];
  const opened: string[][] = [];
  const slot: FakeNode = node();
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });
  const document = {
    currentScript: { src: 'http://portal.test/portal/nav.js' },
    head: { appendChild() {} },
    body: { firstChild: null, insertBefore(child: FakeNode) { slot.children = [child]; } },
    documentElement: { style: { setProperty() {} } },
    getElementById(id: string) {
      return id === 'dental-nav' ? slot : null;
    },
    createElement: () => node(),
    querySelector(sel: string) {
      if (sel !== '#dental-nav a[data-target]') return null;
      const bar = slot.children[0];
      return bar?.children.find((child) => child.dataset.target) ?? null;
    },
    visibilityState: 'visible',
    addEventListener(type: string, fn: () => void) {
      if (type === 'DOMContentLoaded') fn();
      else documentListeners.set(type, [...(documentListeners.get(type) ?? []), fn]);
    },
  };
  const listeners = new Map<string, ((ev: unknown) => void)[]>();
  const documentListeners = new Map<string, (() => void)[]>();
  const timers: number[] = [];
  const window = {
    name: '',
    top: null as object | null,
    location: { pathname: opts.pathname ?? '/owner', origin: 'http://portal.test' },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    open(href: string, name: string) {
      opened.push([href, name]);
      return opts.openReturns === undefined ? {} : opts.openReturns;
    },
    focus() {},
    document,
  };
  window.top = opts.framed ? {} : window;
  const sandbox = {
    window,
    document,
    location: window.location,
    sessionStorage: { getItem: () => null, setItem() {} },
    fetch(url: string) {
      fetches.push(url);
      return Promise.resolve({
        ok: url.endsWith('/messenger/api/unread-count') ? false : true,
        json: () => Promise.resolve(opts.menu),
      }).finally(() => {
        if (url.includes('/portal/nav/menu')) resolveDone();
      });
    },
    setInterval(_fn: unknown, ms: number) {
      timers.push(ms);
      return timers.length;
    },
    URL,
  };
  vm.runInNewContext(NAV_JS, sandbox);
  return {
    fetches,
    opened,
    slot,
    timers,
    emit(type: string, ev: unknown) {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
    emitDocument(type: string) {
      for (const fn of documentListeners.get(type) ?? []) fn();
    },
    set visibility(value: string) {
      document.visibilityState = value;
    },
    done: opts.framed ? Promise.resolve() : done,
  };
}

function node(): FakeNode {
  const el: FakeNode = {
    children: [],
    dataset: {},
    textContent: '',
    className: '',
    href: '',
    current: null,
    appendChild(child) { this.children.push(child); },
    replaceChildren(child?: FakeNode) { this.children = child ? [child] : []; },
    querySelector(sel: string) {
      const want = sel.startsWith('.') ? sel.slice(1) : '';
      const walk = (n: FakeNode): FakeNode | null => {
        if (want && n.className.split(' ').includes(want)) return n;
        for (const child of n.children) {
          const hit = walk(child);
          if (hit) return hit;
        }
        return null;
      };
      for (const child of this.children) {
        const hit = walk(child);
        if (hit) return hit;
      }
      return null;
    },
    setAttribute(name, value) { if (name === 'aria-current') this.current = value; },
    addEventListener() {},
    click() {},
  };
  return el;
}
