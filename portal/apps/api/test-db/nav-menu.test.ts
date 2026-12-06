// 메뉴 API. 가짜 세션·기기만. 역할 헤더로 항목을 늘리지 못한다.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NAV_ITEMS, type NavItemDef } from '../src/nav/registry.ts';
import { setup, type Harness } from './harness.ts';

let h: Harness;
let freshOwnerNav: { items: unknown; landing_id: string };
beforeAll(async () => {
  h = await setup();
  const row = await h.m.query(`SELECT items, landing_id FROM core.nav_config WHERE device_id IS NULL`);
  freshOwnerNav = row.rows[0];
});
afterAll(async () => {
  await h?.close();
});

const IDENTITY = { 'x-dental-role': 'owner', 'x-forwarded-user': 'admin', 'x-remote-user': 'owner' };

function pathOf(href: string): string {
  if (href.startsWith('/')) return href.split('?')[0] ?? href;
  return new URL(href).pathname;
}

function ids(body: { items?: { id: string; href: string }[] }): string[] {
  return (body.items ?? []).map((item) => item.id);
}

async function withReports(deviceId: string, role: 'lab' | 'desk' | 'staff' | null) {
  await h.m.query(`UPDATE core.device SET reports_role = $2 WHERE id = $1`, [deviceId, role]);
}

describe('GET /portal/nav/menu', () => {
  it('원장·좌석·직원·비로그인을 역할대로 주고, 재고는 기본으로 숨긴다', async () => {
    const ownerDevice = await h.device('owner');
    const owner = await h.loginOwner(ownerDevice.cookie);
    const staff = await h.addStaff('가짜메뉴직원');
    const staffDevice = await h.device('kiosk');
    const staffCookie = await h.loginStaff(staffDevice.cookie, staff.staffId);
    await h.addStaff('가짜메뉴데스크', { desk: true });
    const desk = await h.loginDesk((await h.device('desk')).cookie);

    const ownerMenu = await h.call('GET', '/portal/nav/menu', { cookie: owner, headers: IDENTITY });
    expect(ownerMenu.status).toBe(200);
    expect(ownerMenu.headers['cache-control']).toBe('private, no-store');
    expect(ids(ownerMenu.body)).toEqual(['messenger', 'surgery', 'lab', 'attendance', 'management', 'settings']);
    expect(ownerMenu.body.items.map((item: { href: string }) => pathOf(item.href))).toEqual([
      '/messenger',
      '/reports/surgery',
      '/reports/lab-ledger',
      '/calendar',
      '/reports/',
      '/settings',
    ]);
    expect(ownerMenu.body.items.find((item: { id: string }) => item.id === 'messenger').target).toBe('clinic-messenger');
    expect(ownerMenu.body.items.find((item: { id: string }) => item.id === 'settings').gear).toBe(true);
    expect(ownerMenu.body.items.filter((item: { gear?: boolean }) => item.gear)).toHaveLength(1);
    expect(JSON.stringify(ownerMenu.body)).not.toContain('settingsHref');
    expect(ownerMenu.body.gearMode).toBeUndefined();
    expect(ownerMenu.body.viewer).toEqual({ name: '원장님', logout: true });
    expect(pathOf(ownerMenu.body.landing.href)).toBe('/messenger');
    expect(ownerMenu.body.landing.apply).toBe(true);
    expect(ownerMenu.body.openMessengerTab).toBe(false);
    expect(JSON.stringify(ownerMenu.body)).not.toContain('재고');
    expect(JSON.stringify(ownerMenu.body)).not.toContain('환자');

    for (const role of ['lab', 'desk', 'staff'] as const) {
      const seat = await h.device('station', `가짜${role}`);
      await withReports(seat.id, role);
      const menu = await h.call('GET', '/portal/nav/menu', { cookie: seat.cookie, headers: IDENTITY });
      expect(menu.status, role).toBe(200);
      expect(ids(menu.body), role).toEqual(['messenger', 'surgery', 'lab']);
      expect(pathOf(menu.body.items.find((item: { id: string }) => item.id === 'lab').href), role).toBe('/reports/lab-ledger');
      expect(pathOf(menu.body.landing.href), role).toBe('/messenger');
      expect(menu.body.viewer.logout, role).toBe(false);
      expect(JSON.stringify(menu.body), role).not.toContain('"/reports/"');
    }

    const staffMenu = await h.call('GET', '/portal/nav/menu', { cookie: staffCookie, headers: IDENTITY });
    expect(ids(staffMenu.body)).toEqual(['messenger', 'attendance']);
    expect(staffMenu.body.items.map((item: { href: string }) => pathOf(item.href))).toEqual(['/messenger', '/calendar']);
    expect(staffMenu.body.viewer).toEqual({ name: '가짜메뉴직원', logout: true });
    expect(staffMenu.body.landing.apply).toBe(true);
    expect(staffMenu.body.gearMode).toBeUndefined();
    expect(JSON.stringify(staffMenu.body)).not.toContain('settingsHref');
    expect(JSON.stringify(staffMenu.body)).not.toContain('gearMode');
    expect(staffMenu.body.items.some((item: { gear?: boolean }) => item.gear)).toBe(false);
    expect(JSON.stringify(staffMenu.body)).not.toContain('/reports');

    await withReports(staffDevice.id, 'lab');
    const onSeat = await h.call('GET', '/portal/nav/menu', { cookie: staffCookie });
    expect(ids(onSeat.body)).toEqual(['messenger', 'surgery']);

    const deskMenu = await h.call('GET', '/portal/nav/menu', { cookie: desk, headers: IDENTITY });
    expect(ids(deskMenu.body)).toEqual(['messenger', 'lab', 'attendance']);
    expect(pathOf(deskMenu.body.items.find((item: { id: string }) => item.id === 'lab').href)).toBe('/reports/lab-ledger');
    expect(pathOf(deskMenu.body.items.find((item: { id: string }) => item.id === 'attendance').href)).toBe('/calendar');
    expect(JSON.stringify(deskMenu.body)).not.toContain('/reports/lab-stats');
    expect(JSON.stringify(deskMenu.body)).not.toContain('/reports/surgery');
    expect(ids(deskMenu.body)).not.toContain('management');

    const deviceOnly = await h.call('GET', '/portal/nav/menu', { cookie: ownerDevice.cookie, headers: IDENTITY });
    expect(deviceOnly.status).toBe(200);
    // 원장실 PC 는 로그인 전에도 원장이 저장한 원장 자리 메뉴를 따른다(저장본이 있으면 근태도 그대로, PR-2 '기본'만 바뀜)
    expect(ids(deviceOnly.body)).toEqual(['messenger', 'lab', 'attendance']);
    expect(pathOf(deviceOnly.body.items.find((item: { id: string }) => item.id === 'lab').href)).toBe('/reports/lab-ledger');
    expect(pathOf(deviceOnly.body.items.find((item: { id: string }) => item.id === 'attendance').href)).toBe('/calendar');
    expect(ids(deviceOnly.body)).not.toContain('surgery');
    expect(ids(deviceOnly.body)).not.toContain('management');
    const anon = await h.call('GET', '/portal/nav/menu', { headers: IDENTITY });
    expect(anon.status).toBe(403);
    expect(JSON.stringify(anon.body)).not.toContain('/reports');
  });

  it('로그인 없는 체어는 기공이 보이고 수술일정은 없다. 태블릿·TV·미등록은 메뉴가 없다', async () => {
    const chair = await h.device('station', '체어 7', '체어 7');
    const menu = await h.call('GET', '/portal/nav/menu', { cookie: chair.cookie, headers: IDENTITY });
    expect(menu.status).toBe(200);
    expect(ids(menu.body)).toEqual(['messenger', 'lab']);
    expect(pathOf(menu.body.items.find((item: { id: string }) => item.id === 'lab').href)).toBe('/reports/lab-ledger');
    expect(ids(menu.body)).not.toContain('surgery');
    expect(ids(menu.body)).not.toContain('management');
    expect(ids(menu.body)).not.toContain('settings');
    const role = await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [chair.id]);
    expect(role.rows[0].reports_role).toBeNull();

    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const saved = await h.call('PUT', `/api/nav/config/${chair.id}`, {
      cookie: owner,
      body: {
        landingId: 'surgery',
        items: NAV_ITEMS.map((item) => ({ id: item.id, visible: true })),
      },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.kind).toBe('session');
    expect(saved.body.reportsRole).toBeNull();
    expect(saved.body.items.find((item: { id: string }) => item.id === 'lab')).toMatchObject({ visible: true, locked: false });
    expect(saved.body.items.find((item: { id: string }) => item.id === 'surgery')).toMatchObject({ visible: false, locked: true });
    expect(saved.body.items.find((item: { id: string }) => item.id === 'management')).toMatchObject({ visible: false, locked: true });
    expect(saved.body.items.find((item: { id: string }) => item.id === 'settings')).toMatchObject({ visible: false, locked: true });
    expect(saved.body.landingId).not.toBe('surgery');
    const after = await h.call('GET', '/portal/nav/menu', { cookie: chair.cookie });
    expect(ids(after.body)).toContain('lab');
    expect(ids(after.body)).not.toContain('surgery');
    expect(ids(after.body)).not.toContain('management');
    expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [chair.id])).rows[0].reports_role).toBeNull();

    const fresh = await h.device('station', '체어 3', '체어 3');
    const settings = await h.call('GET', '/api/nav/config', { cookie: owner });
    const row = settings.body.seats.find((item: { key: string }) => item.key === fresh.id);
    expect(row.kind).toBe('session');
    expect(row.reportsRole).toBeNull();
    expect(row.items.find((item: { id: string }) => item.id === 'lab')).toMatchObject({ visible: true, locked: false });
    expect(row.items.find((item: { id: string }) => item.id === 'surgery')).toMatchObject({ visible: false, locked: true });

    const staff = await h.addStaff('가짜체어메뉴');
    const staffMenu = await h.call('GET', '/portal/nav/menu', { cookie: await h.loginStaff(fresh.cookie, staff.staffId) });
    expect(ids(staffMenu.body)).toContain('lab');
    expect(ids(staffMenu.body)).not.toContain('surgery');
    expect(pathOf(staffMenu.body.items.find((item: { id: string }) => item.id === 'lab').href)).toBe('/reports/lab-ledger');

    const kiosk = await h.device('kiosk', '가짜출퇴근');
    expect((await h.call('GET', '/portal/nav/menu', { cookie: kiosk.cookie })).status).toBe(401);
    const kioskStaff = await h.call('GET', '/portal/nav/menu', { cookie: await h.loginStaff(kiosk.cookie, (await h.addStaff('가짜태블릿')).staffId) });
    expect(ids(kioskStaff.body)).not.toContain('lab');
    expect(JSON.stringify(kioskStaff.body)).not.toContain('/reports');
    const tv = await h.device('display', '대기실 TV 메뉴');
    expect((await h.call('GET', '/portal/nav/menu', { cookie: tv.cookie })).body).toEqual({ items: [] });
    expect((await h.call('GET', '/portal/nav/menu', { cookie: tv.cookie })).status).toBe(401);
  });

  it('보이는 항목·순서·첫 화면을 저장하고, 보고서 토글은 좌석에서 잠긴다', async () => {
    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const seat = await h.device('station', '가짜메뉴좌석');
    await withReports(seat.id, 'desk');

    const reordered = await h.call('PUT', '/api/nav/config/default', {
      cookie: owner,
      body: {
        landingId: 'management',
        items: [
          { id: 'messenger', visible: true },
          { id: 'attendance', visible: true },
          { id: 'management', visible: true },
          { id: 'leave', visible: false },
          { id: 'surgery', visible: true },
        ],
      },
    });
    expect(reordered.status).toBe(200);
    expect(reordered.body.landingId).toBe('management');
    const ownerMenu = await h.call('GET', '/portal/nav/menu', { cookie: owner });
    expect(ids(ownerMenu.body).slice(0, 4)).toEqual(['messenger', 'attendance', 'management', 'surgery']);
    expect(pathOf(ownerMenu.body.landing.href)).toBe('/reports/');
    expect(ownerMenu.body.openMessengerTab).toBe(true);

    const denied = await h.call('PUT', `/api/nav/config/${seat.id}`, {
      cookie: owner,
      body: {
        landingId: 'management',
        items: [
          { id: 'reports', visible: true },
          { id: 'home', visible: true },
          { id: 'settings', visible: true },
          { id: 'surgery', visible: true },
          { id: 'messenger', visible: true },
        ],
      },
    });
    expect(denied.status).toBe(200);
    expect(denied.body.items.find((item: { id: string }) => item.id === 'management')).toMatchObject({ visible: false, locked: true });
    expect(denied.body.items.find((item: { id: string }) => item.id === 'settings')).toMatchObject({ visible: false, locked: true });
    expect(denied.body.landingId).not.toBe('management');
    const seated = await h.addStaff('가짜좌석직원');
    const seatedCookie = await h.loginStaff(seat.cookie, seated.staffId);
    const seatMenu = await h.call('GET', '/portal/nav/menu', { cookie: seatedCookie });
    expect(ids(seatMenu.body)).not.toContain('management');
    expect(ids(seatMenu.body)).not.toContain('settings');
    expect(ids(seatMenu.body)).toContain('surgery');
    expect(pathOf(seatMenu.body.landing.href)).not.toBe('/reports/');
    const anonSeat = await h.call('GET', '/portal/nav/menu', { cookie: seat.cookie });
    expect(ids(anonSeat.body)).toEqual(['surgery', 'messenger']);

    const settings = await h.call('GET', '/api/nav/config', { cookie: owner });
    expect(settings.status).toBe(200);
    const lab = settings.body.seats.find((item: { key: string }) => item.key === seat.id);
    expect(lab.items.find((item: { id: string }) => item.id === 'management').locked).toBe(true);
    expect(lab.items.find((item: { id: string }) => item.id === 'settings').locked).toBe(true);
    const ownerSeat = settings.body.seats.find((item: { key: string }) => item.key === 'default');
    expect(ownerSeat.items.find((item: { id: string }) => item.id === 'management').locked).toBe(false);
    expect(ownerSeat.items.map((item: { id: string }) => item.id).slice(0, 4)).toEqual(['messenger', 'attendance', 'management', 'surgery']);

    await h.call('PUT', '/api/nav/config/default', {
      cookie: owner,
      body: {
        landingId: 'messenger',
        items: ['messenger', 'surgery', 'attendance', 'management', 'settings'].map((id) => ({ id, visible: true })),
      },
    });
  });

  it('등록부 항목은 다른 코드를 고치지 않아도 설정과 메뉴 JSON에 들어간다', async () => {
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
      const owner = await h.loginOwner((await h.device('owner')).cookie);
      const settings = await h.call('GET', '/api/nav/config', { cookie: owner });
      const ownerSeat = settings.body.seats.find((item: { key: string }) => item.key === 'default');
      expect(ownerSeat.items.at(-1).id).toBe('lab-slip');
      const menu = await h.call('GET', '/portal/nav/menu', { cookie: owner });
      expect(ids(menu.body)).toContain('lab-slip');
      const seat = settings.body.seats.find((item: { kind: string }) => item.kind === 'seat') ?? settings.body.seats.find((item: { kind: string }) => item.kind === 'session');
      expect(seat.items.find((item: { id: string }) => item.id === 'lab-slip').visible).toBe(false);
    } finally {
      NAV_ITEMS.pop();
    }
  });

  it('nav.js 는 캐시되고 같은 출처에서는 CORS 를 열지 않는다', async () => {
    const res = await h.call('GET', '/portal/nav.js');
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toContain('javascript');
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.raw.toString('utf8')).not.toContain('보고서');
    expect(res.raw.toString('utf8')).toContain("window.top !== window");
    expect(res.raw.toString('utf8')).toContain('dnav-');
    const css = await h.call('GET', '/portal/nav.css');
    expect(css.status).toBe(200);
    expect(css.headers['cache-control']).toBe('public, max-age=300');
    const sub = await h.call('GET', '/portal/subnav.js?v=2');
    expect(sub.status).toBe(200);
    expect(String(sub.headers['content-type'])).toContain('javascript');
    expect(sub.headers['cache-control']).toBe('public, max-age=300');
    expect(sub.raw.toString('utf8')).toContain('DentalSubnav');
    const subCss = await h.call('GET', '/portal/subnav.css');
    expect(subCss.status).toBe(200);
    expect(subCss.headers['cache-control']).toBe('public, max-age=300');
    expect(subCss.raw.toString('utf8')).toContain('#dental-subnav');
    const style = css.raw.toString('utf8');
    expect(style).toContain('.dnav');
    expect(style).toContain('.dnav,.dnav :where(:not(svg *)){all:revert;box-sizing:border-box}');
    expect(style).toContain('all:revert');
    expect(style).not.toMatch(/\.badge\b/);
    expect(style).not.toMatch(/(^|[{}])\s*header\b/);
  });

  it('원장이 켠 근태는 데스크·직원·기공 좌석 메뉴에 들어가고, 경영·설정은 들어가지 않는다', async () => {
    const owner = await h.loginOwner((await h.device('owner')).cookie);
    for (const role of ['lab', 'desk', 'staff'] as const) {
      const seat = await h.device('station', `가짜근태${role}`);
      await withReports(seat.id, role);
      const saved = await h.call('PUT', `/api/nav/config/${seat.id}`, {
        cookie: owner,
        body: {
          landingId: 'attendance',
          items: ['messenger', 'surgery', 'attendance', 'management', 'settings', 'patients', 'lab', 'inventory', 'manual'].map((id) => ({
            id,
            visible: true,
          })),
        },
      });
      expect(saved.status, role).toBe(200);
      expect(saved.body.items.find((item: { id: string }) => item.id === 'attendance'), role).toMatchObject({ visible: true, locked: false });
      expect(saved.body.items.find((item: { id: string }) => item.id === 'management'), role).toMatchObject({ visible: false, locked: true });
      expect(saved.body.items.find((item: { id: string }) => item.id === 'settings'), role).toMatchObject({ visible: false, locked: true });
      const menu = await h.call('GET', '/portal/nav/menu', { cookie: seat.cookie });
      expect(menu.status, role).toBe(200);
      expect(ids(menu.body), role).toContain('attendance');
      expect(ids(menu.body), role).toContain('messenger');
      expect(ids(menu.body), role).toContain('surgery');
      expect(ids(menu.body), role).toContain('lab');
      expect(pathOf(menu.body.items.find((item: { id: string }) => item.id === 'lab').href), role).toBe('/reports/lab-ledger');
      expect(ids(menu.body), role).not.toContain('management');
      expect(ids(menu.body), role).not.toContain('settings');
      expect(pathOf(menu.body.items.find((item: { id: string }) => item.id === 'attendance').href), role).toBe('/calendar');
      const staff = await h.addStaff(`가짜근태사람${role}`);
      const logged = await h.loginStaff(seat.cookie, staff.staffId);
      const seated = await h.call('GET', '/portal/nav/menu', { cookie: logged });
      expect(pathOf(seated.body.items.find((item: { id: string }) => item.id === 'attendance').href), role).toBe('/calendar');
      expect(ids(seated.body), role).toContain('attendance');
      expect(ids(seated.body), role).not.toContain('management');
      expect(ids(seated.body), role).not.toContain('settings');
    }
  });
});

describe('0043 기공 메뉴', () => {
  it('원장 기본 줄과 기기 줄의 기공을 켜고, 순서·첫 화면·체어 역할은 그대로 둔다', async () => {
    const sql = readFileSync(new URL('../../../db/migrations/0043_nav_lab_on.sql', import.meta.url), 'utf8');
    expect(sql).not.toMatch(/UPDATE\s+core\.device/i);
    expect(sql).not.toMatch(/SET\s+reports_role/i);
    expect(sql).not.toMatch(/landing_id\s*=/i);
    expect(freshOwnerNav.landing_id).toBe('messenger');
    expect(freshOwnerNav.items).toEqual([
      { id: 'messenger', visible: true },
      { id: 'patients', visible: false },
      { id: 'surgery', visible: true },
      { id: 'lab', visible: true },
      { id: 'inventory', visible: false },
      { id: 'attendance', visible: true },
      { id: 'manual', visible: false },
      { id: 'management', visible: true },
      { id: 'settings', visible: true },
    ]);

    await h.m.query(`UPDATE core.nav_config SET landing_id = 'messenger', items = $1::jsonb WHERE device_id IS NULL`, [
      JSON.stringify([
        { id: 'messenger', visible: true },
        { id: 'patients', visible: false },
        { id: 'surgery', visible: true },
        { id: 'lab', visible: false },
        { id: 'inventory', visible: false },
        { id: 'attendance', visible: true },
        { id: 'manual', visible: false },
        { id: 'management', visible: true },
        { id: 'settings', visible: true },
      ]),
    ]);

    const missing = await h.device('station', '체어 5', '체어 5');
    const present = await h.device('station', '체어 6', '체어 6');
    const afterOnly = await h.device('desk', '가짜 데스크 줄', '가짜 데스크 줄');
    await h.m.query(
      `INSERT INTO core.nav_config (device_id, items, landing_id) VALUES
        ($1, $2::jsonb, 'attendance'),
        ($3, $4::jsonb, 'messenger'),
        ($5, $6::jsonb, 'settings')`,
      [
        missing.id,
        JSON.stringify([
          { id: 'attendance', visible: true },
          { id: 'messenger', visible: true },
          { id: 'surgery', visible: false },
          { id: 'future-app', visible: true },
        ]),
        present.id,
        JSON.stringify([
          { id: 'lab', visible: false },
          { id: 'messenger', visible: true },
        ]),
        afterOnly.id,
        JSON.stringify([
          { id: 'inventory', visible: false },
          { id: 'settings', visible: true },
        ]),
      ],
    );

    await h.m.query(sql);
    await h.m.query(sql);

    const owner = await h.m.query(`SELECT items, landing_id FROM core.nav_config WHERE device_id IS NULL`);
    expect(owner.rows[0].landing_id).toBe('messenger');
    expect(owner.rows[0].items).toEqual([
      { id: 'messenger', visible: true },
      { id: 'patients', visible: false },
      { id: 'surgery', visible: true },
      { id: 'lab', visible: true },
      { id: 'inventory', visible: false },
      { id: 'attendance', visible: true },
      { id: 'manual', visible: false },
      { id: 'management', visible: true },
      { id: 'settings', visible: true },
    ]);

    const missingRow = await h.m.query(`SELECT items, landing_id FROM core.nav_config WHERE device_id = $1`, [missing.id]);
    expect(missingRow.rows[0].landing_id).toBe('attendance');
    expect(missingRow.rows[0].items).toEqual([
      { id: 'attendance', visible: true },
      { id: 'messenger', visible: true },
      { id: 'surgery', visible: false },
      { id: 'lab', visible: true },
      { id: 'future-app', visible: true },
    ]);

    const presentRow = await h.m.query(`SELECT items, landing_id FROM core.nav_config WHERE device_id = $1`, [present.id]);
    expect(presentRow.rows[0].landing_id).toBe('messenger');
    expect(presentRow.rows[0].items).toEqual([
      { id: 'lab', visible: true },
      { id: 'messenger', visible: true },
    ]);

    const tail = await h.m.query(`SELECT items, landing_id FROM core.nav_config WHERE device_id = $1`, [afterOnly.id]);
    expect(tail.rows[0].landing_id).toBe('settings');
    expect(tail.rows[0].items).toEqual([
      { id: 'lab', visible: true },
      { id: 'inventory', visible: false },
      { id: 'settings', visible: true },
    ]);

    for (const id of [missing.id, present.id, afterOnly.id]) {
      expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [id])).rows[0].reports_role).toBeNull();
    }
  });
});

describe('원장실 자리는 원장 한 줄이고, 설정 칸은 원장만', () => {
  async function ownerNav() {
    const row = await h.m.query(`SELECT items, landing_id FROM core.nav_config WHERE device_id IS NULL`);
    return row.rows[0] as { items: unknown; landing_id: string };
  }
  async function restore(saved: { items: unknown; landing_id: string }) {
    await h.m.query(`UPDATE core.nav_config SET items = $1::jsonb, landing_id = $2 WHERE device_id IS NULL`, [
      JSON.stringify(saved.items),
      saved.landing_id,
    ]);
  }

  it('원장실 기기 메뉴를 원장 줄로 합치고 자리 목록에서 뺀다. 경영은 비로그인에 열리지 않는다', async () => {
    const saved = await ownerNav();
    const ownerDevice = await h.device('owner', '원장실', '원장실');
    const owner = await h.loginOwner(ownerDevice.cookie);
    const stock = JSON.stringify([
      { id: 'messenger', visible: true },
      { id: 'patients', visible: false },
      { id: 'surgery', visible: true },
      { id: 'lab', visible: true },
      { id: 'inventory', visible: false },
      { id: 'attendance', visible: true },
      { id: 'manual', visible: false },
      { id: 'management', visible: true },
      { id: 'settings', visible: true },
    ]);
    try {
      await h.m.query(`UPDATE core.nav_config SET items = $1::jsonb, landing_id = 'messenger' WHERE device_id IS NULL`, [stock]);
      const custom = [
        { id: 'attendance', visible: true },
        { id: 'messenger', visible: true },
        { id: 'surgery', visible: false },
      ];
      await h.m.query(
        `INSERT INTO core.nav_config (device_id, items, landing_id) VALUES ($1, $2::jsonb, 'attendance')`,
        [ownerDevice.id, JSON.stringify(custom)],
      );
      await h.m.query(`SELECT core.fold_owner_office_nav()`);
      const folded = await ownerNav();
      expect(folded.landing_id).toBe('attendance');
      expect(folded.items).toEqual(custom);
      expect((await h.m.query(`SELECT count(*)::int AS n FROM core.nav_config WHERE device_id = $1`, [ownerDevice.id])).rows[0].n).toBe(0);
      await h.m.query(`SELECT core.fold_owner_office_nav()`);
      expect((await ownerNav()).landing_id).toBe('attendance');

      const seats = await h.call('GET', '/api/nav/config', { cookie: owner });
      expect(seats.status).toBe(200);
      expect(seats.body.seats.filter((seat: { name: string }) => seat.name === '원장')).toHaveLength(1);
      expect(seats.body.seats.some((seat: { name: string; key: string }) => seat.name === '원장실' || seat.key === ownerDevice.id)).toBe(false);

      const loggedOut = await h.call('GET', '/portal/nav/menu', { cookie: ownerDevice.cookie });
      expect(loggedOut.status).toBe(200);
      expect(ids(loggedOut.body)[0]).toBe('attendance');
      expect(ids(loggedOut.body)).not.toContain('management');
      expect(ids(loggedOut.body)).not.toContain('settings');
      expect(loggedOut.body.items.some((item: { gear?: boolean }) => item.gear)).toBe(false);

      const ownerGate = await h.call('GET', '/api/reports/gate', {
        cookie: owner,
        headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/settings/surgery' },
      });
      expect(ownerGate.status).toBe(204);
      const surgeryMid = String(ownerGate.headers['x-dental-reports-assertion']).split('.')[1] ?? '';
      const surgeryClaims = JSON.parse(Buffer.from(surgeryMid, 'base64url').toString()) as { role: string; sub: string; path: string };
      expect(surgeryClaims).toMatchObject({ role: 'owner', sub: h.ownerId, path: '/reports/settings/surgery' });
      const labGate = await h.call('GET', '/api/reports/gate', {
        cookie: owner,
        headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/settings/lab' },
      });
      expect(labGate.status).toBe(204);
      const labMid = String(labGate.headers['x-dental-reports-assertion']).split('.')[1] ?? '';
      const labClaims = JSON.parse(Buffer.from(labMid, 'base64url').toString()) as { role: string; path: string };
      expect(labClaims).toMatchObject({ role: 'owner', path: '/reports/settings/lab' });

      const gate = await h.call('GET', '/api/reports/gate', {
        cookie: ownerDevice.cookie,
        headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/' },
      });
      expect(gate.status).not.toBe(204);
      expect(gate.headers['x-dental-reports-assertion']).toBeUndefined();
      const loggedOutSettings = await h.call('GET', '/api/reports/gate', {
        cookie: ownerDevice.cookie,
        headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/settings/surgery' },
      });
      expect(loggedOutSettings.status).not.toBe(204);
      expect(loggedOutSettings.headers['x-dental-reports-assertion']).toBeUndefined();

      const put = await h.call('PUT', `/api/nav/config/${ownerDevice.id}`, {
        cookie: owner,
        body: { landingId: 'messenger', items: [{ id: 'messenger', visible: true }, { id: 'attendance', visible: true }] },
      });
      expect(put.status).toBe(200);
      expect(put.body.key).toBe('default');
      expect(put.body.name).toBe('원장');
      expect((await h.m.query(`SELECT count(*)::int AS n FROM core.nav_config WHERE device_id = $1`, [ownerDevice.id])).rows[0].n).toBe(0);
      expect((await ownerNav()).landing_id).toBe('messenger');

      // 원장 줄이 경영·설정·수술일정을 켜도, 로그아웃한 원장 PC는 세션이 없으면 못 본다.
      await h.m.query(
        `UPDATE core.nav_config SET items = $1::jsonb, landing_id = 'management' WHERE device_id IS NULL`,
        [JSON.stringify([
          { id: 'surgery', visible: true },
          { id: 'management', visible: true },
          { id: 'settings', visible: true },
          { id: 'messenger', visible: true },
          { id: 'attendance', visible: true },
        ])],
      );
      const ownerMenu = await h.call('GET', '/portal/nav/menu', { cookie: owner });
      expect(ids(ownerMenu.body)).toEqual(expect.arrayContaining(['surgery', 'management', 'settings']));
      expect(ownerMenu.body.items.find((item: { id: string }) => item.id === 'settings').gear).toBe(true);
      const hidden = await h.call('GET', '/portal/nav/menu', { cookie: ownerDevice.cookie });
      expect(ids(hidden.body)).not.toContain('management');
      expect(ids(hidden.body)).not.toContain('settings');
      expect(ids(hidden.body)).not.toContain('surgery');
      expect(hidden.body.items.some((item: { gear?: boolean }) => item.gear)).toBe(false);
      for (const item of hidden.body.items as { href: string }[]) {
        const path = item.href.startsWith('/') ? item.href : new URL(item.href).pathname;
        expect(path === '/reports' || path === '/reports/' || path.startsWith('/reports/lab-stats') || path.startsWith('/reports/settings'), item.href).toBe(false);
      }
      for (const path of ['/reports/', '/reports/lab-stats', '/reports/settings/surgery', '/reports/settings/lab']) {
        const denied = await h.call('GET', '/api/reports/gate', {
          cookie: ownerDevice.cookie,
          headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': path },
        });
        expect(denied.status, path).not.toBe(204);
        expect(denied.headers['x-dental-reports-assertion'], path).toBeUndefined();
      }
    } finally {
      await restore(saved);
    }
  });

  it('원장을 이미 고쳤으면 원장실 줄은 버리고 원장을 남긴다', async () => {
    const saved = await ownerNav();
    const office = await h.device('station', '원장실 PC');
    try {
      await h.m.query(`UPDATE core.nav_config SET landing_id = 'management' WHERE device_id IS NULL`);
      await h.m.query(
        `INSERT INTO core.nav_config (device_id, items, landing_id, updated_at) VALUES ($1, $2::jsonb, 'attendance', now())`,
        [office.id, JSON.stringify([{ id: 'messenger', visible: true }])],
      );
      await h.m.query(`SELECT core.fold_owner_office_nav()`);
      expect((await ownerNav()).landing_id).toBe('management');
      expect((await h.m.query(`SELECT count(*)::int AS n FROM core.nav_config WHERE device_id = $1`, [office.id])).rows[0].n).toBe(0);
    } finally {
      await restore(saved);
    }
  });

  it('설정 목록은 원장만. 수술일정·기공·메신저는 앱 주소다', async () => {
    const owner = await h.loginOwner((await h.device('desk', '설정칸데스크')).cookie);
    const open = await h.call('GET', '/api/nav/settings', { cookie: owner });
    expect(open.status).toBe(200);
    expect(open.body.rows.map((row: { title: string; href: string; external: boolean }) => [row.title, row.href, row.external])).toEqual([
      ['공통', '/settings/portal', false],
      ['근태', '/settings/attendance', false],
      ['메신저 보관', '/settings/messenger', false],
      ['메신저', '/messenger/settings', true],
      ['수술일정', '/reports/settings/surgery', true],
      ['기공', '/reports/settings/lab', true],
    ]);
    const menu = await h.call('GET', '/portal/nav/menu', { cookie: owner });
    expect(menu.body.items.filter((item: { gear?: boolean }) => item.gear)).toHaveLength(1);
    expect(menu.body.gearMode).toBeUndefined();

    expect((await h.call('GET', '/api/nav/settings', { cookie: (await h.device('station', '설정칸체어', '체어 설정')).cookie })).status).toBe(401);
    const staff = await h.addStaff('가짜설정직원');
    const staffCookie = await h.loginStaff((await h.device('kiosk', '설정칸태블릿')).cookie, staff.staffId);
    expect((await h.call('GET', '/api/nav/settings', { cookie: staffCookie })).status).toBe(403);
    const staffMenu = await h.call('GET', '/portal/nav/menu', { cookie: staffCookie });
    expect(staffMenu.body.items.some((item: { gear?: boolean }) => item.gear)).toBe(false);
  });
});

describe('GET /portal/nav/summary', () => {
  it('원장은 건수와 확인 항목을 받고, 만료·비로그인은 다시 로그인 힌트, 직원은 403', async () => {
    const ownerDevice = await h.device('owner');
    const owner = await h.loginOwner(ownerDevice.cookie);
    const locked = await h.addStaff('가짜요약잠금');
    await h.m.query(`UPDATE core.account SET locked_at = now() WHERE staff_id = $1`, [locked.staffId]);
    const open = await h.call('GET', '/portal/nav/summary', { cookie: owner });
    expect(open.status).toBe(200);
    expect(open.headers['cache-control']).toBe('private, no-store');
    expect(open.body.loginRequired).toBe(false);
    expect(open.body.expired).toBe(false);
    expect(open.body.hint).toBeNull();
    expect(typeof open.body.count).toBe('number');
    expect(open.body.attention.every((item: { code: string; href: string }) =>
      ['pin_locked', 'missing_clock_in', 'backup'].includes(item.code) && item.href.startsWith('/'))).toBe(true);
    expect(open.body.attention.find((item: { code: string }) => item.code === 'pin_locked')).toMatchObject({ href: '/settings/attendance', level: 'yellow' });
    expect(JSON.stringify(open.body)).not.toMatch(/환자|김하늘/);

    const staff = await h.addStaff('가짜요약직원');
    const staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, staff.staffId);
    expect((await h.call('GET', '/portal/nav/summary', { cookie: staffCookie })).status).toBe(403);

    const anon = await h.call('GET', '/portal/nav/summary', { cookie: ownerDevice.cookie });
    expect(anon.status).toBe(200);
    expect(anon.body).toMatchObject({ loginRequired: true, expired: false, href: '/admin/login', attention: [] });
    expect(anon.body.hint).toContain('다시 로그인');
    expect(anon.body.count).toBeUndefined();

    await h.m.query(`UPDATE core.session SET expires_at = '2000-01-01T00:00:00Z' WHERE token_hash IS NOT NULL`);
    const expired = await h.call('GET', '/portal/nav/summary', { cookie: owner });
    expect(expired.status).toBe(200);
    expect(expired.body.expired).toBe(true);
    expect(expired.body.hint).toContain('만료');
    expect(expired.body.href).toBe('/admin/login');
    expect(expired.body.attention).toEqual([]);
    expect(expired.body.count).toBeUndefined();
    const still = await h.call('GET', '/portal/api/leave/pending-count', { cookie: owner });
    expect(still.status).toBe(401);
  });
});
