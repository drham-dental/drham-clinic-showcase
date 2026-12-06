// 보고서 문: 원장은 전부. 그 밖은 수술일정 또는 기공장부만. 헤더·쿼리 토큰·로그아웃·만료는 내용을 열지 못한다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyReportsAssertion } from '../src/reports-assertion.ts';
import { setup, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(async () => {
  await h?.close();
});

const PATH = '/reports/?kind=lab&id=fake:r2';
const TARGET = { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': PATH };
const FORGED = {
  ...TARGET,
  'x-dental-role': 'owner',
  'x-forwarded-user': 'admin',
  'x-remote-user': 'owner',
  'x-dental-reports-assertion': 'v1.forged.forged',
};

function assertion(headers: Record<string, unknown>): string {
  const value = headers['x-dental-reports-assertion'];
  expect(typeof value).toBe('string');
  return String(value);
}

describe('보고서 문', () => {
  it('원장만 단언을 받고, 다른 역할·헤더·쿼리 토큰·직접 주소는 거부한다', async () => {
    const ownerDevice = await h.device('owner');
    const owner = await h.loginOwner(ownerDevice.cookie);
    const staff = await h.addStaff('가짜보고서직원');
    const staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, staff.staffId);
    await h.addStaff('가짜보고서데스크', { desk: true });
    const desk = await h.loginDesk((await h.device('desk')).cookie);

    const opened = await h.call('GET', '/api/reports/gate?token=owner&role=owner', { cookie: owner, headers: TARGET });
    expect(opened.status).toBe(204);
    expect(opened.raw.length).toBe(0);
    const token = assertion(opened.headers);
    const now = Math.floor(h.clock().getTime() / 1000);
    const verified = verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: PATH, now });
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.sub).toBe(h.ownerId);
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: '/reports/api/export', now })).toMatchObject({
      ok: false,
      reason: 'path',
    });
    expect(token).not.toContain('v1.forged');
    expect(h.logs.join('\n')).not.toContain(token);
    expect(h.logs.join('\n')).not.toContain(h.config.reportsAssertionKey);

    for (const cookie of [staffCookie, desk]) {
      const denied = await h.call('GET', `/api/reports/gate?token=owner`, { cookie, headers: FORGED });
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe('forbidden');
      expect(denied.headers['x-dental-reports-assertion']).toBeUndefined();
      expect(JSON.stringify(denied.body)).not.toContain('report-body');
    }

    const anon = await h.call('GET', '/api/reports/gate', { cookie: ownerDevice.cookie, headers: TARGET });
    expect(anon.status).toBe(302);
    expect(String(anon.headers.location)).toBe(`/admin/login?next=${encodeURIComponent(PATH)}`);
    expect(anon.headers['x-dental-reports-assertion']).toBeUndefined();

    const noDevice = await h.call('GET', '/api/reports/gate', { headers: { ...FORGED, 'x-dental-reports-path': 'https://evil.example/reports' } });
    expect(noDevice.status).toBe(302);
    expect(String(noDevice.headers.location)).toBe('/admin/login?next=%2Freports%2F');

    const bad = await h.call('GET', '/api/reports/gate', { cookie: owner, headers: { 'x-dental-reports-path': '/reports/../admin', 'x-dental-reports-method': 'GET' } });
    expect(bad.status).toBe(400);
    expect(bad.headers['x-dental-reports-assertion']).toBeUndefined();

    const post = await h.call('POST', '/api/reports/gate', {
      cookie: owner,
      headers: { 'x-dental-reports-method': 'POST', 'x-dental-reports-path': '/reports/api/open' },
      body: { id: 'chair:r12' },
    });
    expect(post.status).toBe(204);
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, assertion(post.headers), { method: 'POST', path: '/reports/api/open', now })).toMatchObject({
      ok: true,
    });
  });

  it('로그아웃·취소·만료·첫 설치 전에는 단언이 없다', async () => {
    const device = await h.device('owner');
    const owner = await h.loginOwner(device.cookie);
    const now = Math.floor(h.clock().getTime() / 1000);
    const first = await h.call('GET', '/api/reports/gate', { cookie: owner, headers: TARGET });
    const token = assertion(first.headers);
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: PATH, now })).toMatchObject({ ok: true });

    expect((await h.call('POST', '/api/auth/logout', { cookie: owner, body: {} })).status).toBe(200);
    const loggedOut = await h.call('GET', '/api/reports/gate', { cookie: owner, headers: FORGED });
    expect(loggedOut.status).toBe(302);
    expect(loggedOut.headers['x-dental-reports-assertion']).toBeUndefined();
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: PATH, now })).toMatchObject({ ok: true });
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: PATH, now: now + 60 })).toMatchObject({ ok: false, reason: 'expired' });

    const again = await h.loginOwner(device.cookie);
    await h.m.query(`UPDATE core.session SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`, [h.ownerId]);
    const revoked = await h.call('GET', '/api/reports/gate', { cookie: again, headers: TARGET });
    expect(revoked.status).toBe(302);
    expect(revoked.headers['x-dental-reports-assertion']).toBeUndefined();

    const third = await h.loginOwner(device.cookie);
    await h.m.query(`UPDATE core.session SET expires_at = $1 WHERE account_id = $2 AND revoked_at IS NULL`, [new Date(h.clock().getTime() - 1000), h.ownerId]);
    const expired = await h.call('GET', '/api/reports/gate', { cookie: third, headers: TARGET });
    expect(expired.status).toBe(401);
    expect(expired.body.code).toBe('session_expired');
    expect(expired.headers['x-dental-reports-assertion']).toBeUndefined();

    const fourth = await h.loginOwner(device.cookie);
    await h.m.query(`UPDATE core.account SET setup_completed_at = NULL WHERE id = $1`, [h.ownerId]);
    const setup = await h.call('GET', '/api/reports/gate', { cookie: fourth, headers: TARGET });
    expect(setup.status).toBe(403);
    expect(setup.body.code).toBe('setup_required');
    expect(setup.headers['x-dental-reports-assertion']).toBeUndefined();
    await h.m.query(`UPDATE core.account SET setup_completed_at = now() WHERE id = $1`, [h.ownerId]);
  });
});

const SURGERY = { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/surgery' };

function claimsOf(token: string): Record<string, unknown> {
  const mid = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(mid, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('지정 좌석 수술일정', () => {
  it('이름 그대로만 역할을 심고 체어·TV·비슷한 이름은 비운다', async () => {
    const rows: { name: string; purpose: string; location: string | null; role: string | null }[] = [
      { name: '기공실장 CAD PC', purpose: 'station', location: '가짜 기공실 시드', role: 'lab' },
      { name: '데스크 1번', purpose: 'desk', location: '가짜 데스크 시드', role: 'desk' },
      { name: '진료실 1', purpose: 'station', location: '가짜 진료실 1', role: 'staff' },
      { name: '진료실 2', purpose: 'station', location: '가짜 진료실 2', role: 'staff' },
      { name: '진료실 3', purpose: 'station', location: '가짜 진료실 3', role: 'staff' },
      { name: '체어 1', purpose: 'station', location: '체어 1', role: null },
      { name: '체어 12', purpose: 'station', location: '체어 12', role: null },
      { name: '대기실 TV', purpose: 'display', location: null, role: null },
      { name: '기공실장 CAD PC 보조', purpose: 'station', location: '가짜 기공 보조', role: null },
      { name: '진료실 1 ', purpose: 'station', location: '가짜 진료실 공백', role: null },
    ];
    for (const row of rows) {
      await h.m.query(`INSERT INTO core.device (name, purpose, token_hash, location) VALUES ($1, $2, $3, $4)`, [
        row.name,
        row.purpose,
        randomBytes(32),
        row.location,
      ]);
    }
    const sql = readFileSync(new URL('../../../db/migrations/0039_device_reports_role.sql', import.meta.url), 'utf8');
    const updates = sql.split('\n').filter((line) => line.startsWith('UPDATE core.device SET reports_role'));
    expect(updates).toHaveLength(5);
    for (const line of updates) await h.m.query(line);
    for (const row of rows) {
      const got = await h.m.query(`SELECT purpose, reports_role FROM core.device WHERE name = $1`, [row.name]);
      expect(got.rows[0]).toEqual({ purpose: row.purpose, reports_role: row.role });
    }
    const id = (await h.m.query(`SELECT id FROM core.device WHERE name = '체어 1'`)).rows[0].id as string;
    await expect(h.m.query(`UPDATE core.device SET reports_role = 'owner' WHERE id = $1`, [id])).rejects.toThrow(/reports_role|check/i);
  });

  it('기공실 좌석은 세션 없이 수술일정만, 직원 세션이 있어도 역할·주체는 기기', async () => {
    const lab = await h.device('station', '가짜 기공 CAD');
    await h.m.query(`UPDATE core.device SET reports_role = 'lab' WHERE id = $1`, [lab.id]);
    const hash = (await h.m.query(`SELECT encode(token_hash, 'hex') AS hex FROM core.device WHERE id = $1`, [lab.id])).rows[0].hex as string;
    const opened = await h.call('GET', '/api/reports/gate?token=owner&role=owner', {
      cookie: lab.cookie,
      headers: { ...SURGERY, 'x-dental-role': 'owner', 'x-forwarded-user': 'admin' },
    });
    expect(opened.status).toBe(204);
    const token = assertion(opened.headers);
    const now = Math.floor(h.clock().getTime() / 1000);
    const payload = claimsOf(token);
    expect(Object.keys(payload)).toEqual(['v', 'aud', 'sub', 'sid', 'role', 'iat', 'exp', 'method', 'path']);
    expect(payload).toMatchObject({ v: 1, aud: 'dentweb-reports', sub: lab.id, role: 'lab', method: 'GET', path: '/reports/surgery' });
    expect(payload.sid).toMatch(/^[0-9a-f-]{36}$/);
    expect(token.toLowerCase()).not.toContain(hash);
    expect(JSON.stringify(payload)).not.toContain(hash);
    expect(h.logs.join('\n')).not.toContain(hash);
    const again = await h.call('GET', '/api/reports/gate', { cookie: lab.cookie, headers: SURGERY });
    expect(claimsOf(assertion(again.headers)).sid).toBe(payload.sid);
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: '/reports/surgery', now })).toMatchObject({ ok: true });
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: '/reports/surgery', now: now + 60 })).toMatchObject({
      ok: false,
      reason: 'expired',
    });
    const mac = token.split('.')[2] ?? '';
    const mid = Math.floor(mac.length / 2);
    const flipped = `${token.slice(0, token.length - mac.length + mid)}${mac[mid] === 'A' ? 'B' : 'A'}${token.slice(token.length - mac.length + mid + 1)}`;
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, flipped, { method: 'GET', path: '/reports/surgery', now })).toMatchObject({ ok: false, reason: 'mac' });

    for (const spec of [
      ['GET', '/reports/api/surgery'],
      ['GET', '/reports/api/surgery?day=2026-11-15'],
      ['GET', '/reports/static/app.css'],
      ['GET', '/reports/surgery?room=1'],
    ] as const) {
      const ok = await h.call('GET', '/api/reports/gate', {
        cookie: lab.cookie,
        headers: { 'x-dental-reports-method': spec[0], 'x-dental-reports-path': spec[1] },
      });
      expect(ok.status, spec[1]).toBe(204);
      expect(claimsOf(assertion(ok.headers))).toMatchObject({ role: 'lab', sub: lab.id, sid: payload.sid, path: spec[1] });
    }
    const post = await h.call('POST', '/api/reports/gate', {
      cookie: lab.cookie,
      headers: { 'x-dental-reports-method': 'POST', 'x-dental-reports-path': '/reports/api/surgery/check' },
      body: { id: 'fake:check' },
    });
    expect(post.status).toBe(204);
    expect(claimsOf(assertion(post.headers))).toMatchObject({ role: 'lab', method: 'POST', path: '/reports/api/surgery/check', sid: payload.sid });

    for (const spec of [
      ['GET', '/reports/'],
      ['GET', '/reports/lab-stats'],
      ['POST', '/reports/api/open'],
      ['POST', '/reports/api/surgery'],
      ['GET', '/reports/api/surgery/check'],
      ['GET', '/reports/static'],
    ] as const) {
      const denied = await h.call(spec[0] === 'POST' ? 'POST' : 'GET', '/api/reports/gate', {
        cookie: lab.cookie,
        headers: { ...FORGED, 'x-dental-reports-method': spec[0], 'x-dental-reports-path': spec[1] },
      });
      expect(denied.status, spec[1]).toBe(403);
      expect(denied.body.code).toBe('forbidden');
      expect(denied.headers['x-dental-reports-assertion']).toBeUndefined();
    }

    const staff = await h.addStaff('가짜기공직원');
    const staffCookie = await h.loginStaff(lab.cookie, staff.staffId);
    const withStaff = await h.call('GET', '/api/reports/gate', { cookie: staffCookie, headers: SURGERY });
    expect(withStaff.status).toBe(204);
    const seated = claimsOf(assertion(withStaff.headers));
    expect(seated).toMatchObject({ role: 'lab', sub: lab.id, sid: payload.sid });
    expect(seated).not.toHaveProperty('account');
    const sessionId = (await h.m.query(`SELECT id FROM core.session WHERE device_id = $1 AND revoked_at IS NULL`, [lab.id])).rows[0].id as string;
    expect(seated.sid).not.toBe(sessionId);
    expect(seated.sub).not.toBe(staff.accountId);
    await h.m.query(`UPDATE core.account SET pin_is_initial = true WHERE id = $1`, [staff.accountId]);
    expect((await h.call('GET', '/api/reports/gate', { cookie: staffCookie, headers: SURGERY })).status).toBe(204);

    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const ownerOpen = await h.call('GET', '/api/reports/gate', { cookie: owner, headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/lab-stats' } });
    expect(ownerOpen.status).toBe(204);
    expect(claimsOf(assertion(ownerOpen.headers))).toMatchObject({ role: 'owner', sub: h.ownerId, path: '/reports/lab-stats' });
    const ownerSession = (await h.m.query(`SELECT id FROM core.session WHERE account_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`, [h.ownerId])).rows[0].id;
    expect(claimsOf(assertion(ownerOpen.headers)).sid).toBe(ownerSession);
  });

  it('데스크 좌석에 직원 세션이 있어도 단언은 데스크 기기이고, 체어·TV·해제된 기기는 거부', async () => {
    const desk = await h.device('desk', '가짜 데스크 좌석', '가짜 데스크 좌석');
    await h.m.query(`UPDATE core.device SET reports_role = 'desk' WHERE id = $1`, [desk.id]);
    const bare = await h.call('GET', '/api/reports/gate', { cookie: desk.cookie, headers: SURGERY });
    const bareSid = claimsOf(assertion(bare.headers)).sid;
    const staff = await h.addStaff('가짜데스크좌석');
    const staffCookie = await h.loginStaff(desk.cookie, staff.staffId);
    const opened = await h.call('GET', '/api/reports/gate', { cookie: staffCookie, headers: { ...FORGED, ...SURGERY } });
    expect(opened.status).toBe(204);
    expect(claimsOf(assertion(opened.headers))).toMatchObject({ role: 'desk', sub: desk.id, sid: bareSid, path: '/reports/surgery' });
    const home = await h.call('GET', '/api/portal/home', { cookie: staffCookie, headers: FORGED });
    expect(home.status).toBe(200);
    expect(home.body.surgery).toEqual({ href: '/reports/surgery', title: '수술일정' });
    expect(home.body.reports).toBeNull();
    expect(home.body.lab).toBeNull();
    const me = await h.call('GET', '/api/auth/me', { cookie: desk.cookie });
    expect(me.body.device.reportsRole).toBe('desk');
    expect(me.body.account).toBeNull();
    expect(JSON.stringify(me.body.device)).not.toMatch(/token/i);

    const ownerOnSeat = await h.loginOwner(desk.cookie);
    const ownerOpen = await h.call('GET', '/api/reports/gate', { cookie: ownerOnSeat, headers: SURGERY });
    expect(claimsOf(assertion(ownerOpen.headers))).toMatchObject({ role: 'owner', sub: h.ownerId });
    expect(claimsOf(assertion(ownerOpen.headers)).sid).not.toBe(bareSid);
    const ownerHome = await h.call('GET', '/api/portal/home', { cookie: ownerOnSeat });
    expect(ownerHome.body.surgery).toBeNull();
    expect(ownerHome.body.reports).toEqual({ href: '/reports/', title: '보고서' });

    const chair = await h.device('station', '체어 4', '체어 4');
    const chairAnon = await h.call('GET', '/api/reports/gate', { cookie: chair.cookie, headers: SURGERY });
    expect(chairAnon.status).toBe(302);
    expect(chairAnon.headers['x-dental-reports-assertion']).toBeUndefined();
    const chairStaff = await h.loginStaff(chair.cookie, (await h.addStaff('가짜체어거부')).staffId);
    const chairDenied = await h.call('GET', '/api/reports/gate', { cookie: chairStaff, headers: SURGERY });
    expect(chairDenied.status).toBe(403);
    expect(chairDenied.headers['x-dental-reports-assertion']).toBeUndefined();
    expect((await h.call('GET', '/api/portal/home', { cookie: chairStaff })).body.surgery).toBeNull();

    const tv = await h.device('display', '대기실 TV 가짜');
    await h.m.query(`UPDATE core.device SET reports_role = 'staff' WHERE id = $1`, [tv.id]);
    const display = await h.call('GET', '/api/reports/gate', { cookie: tv.cookie, headers: SURGERY });
    expect(display.status).toBe(403);
    expect(display.body.code).toBe('display_read_only');
    expect(display.headers['x-dental-reports-assertion']).toBeUndefined();

    const displayLedger = await h.call('GET', '/api/reports/gate', {
      cookie: tv.cookie,
      headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/lab-ledger' },
    });
    expect(displayLedger.status).toBe(403);
    expect(displayLedger.body.code).toBe('display_read_only');
    expect(displayLedger.headers['x-dental-reports-assertion']).toBeUndefined();

    await h.m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [desk.id]);
    const revoked = await h.call('GET', '/api/reports/gate', { cookie: desk.cookie, headers: SURGERY });
    expect(revoked.status).toBe(302);
    expect(revoked.headers['x-dental-reports-assertion']).toBeUndefined();
  });
});

const LEDGER = { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/lab-ledger' };

describe('기공장부 문', () => {
  it('체어·자리 기기는 기공장부만, 역할은 staff 이고 수술일정·경영은 열지 않는다', async () => {
    const chair = await h.device('station', '체어 1(가짜 장부)', '체어 1(가짜 장부)');
    const hash = (await h.m.query(`SELECT encode(token_hash, 'hex') AS hex FROM core.device WHERE id = $1`, [chair.id])).rows[0].hex as string;
    const opened = await h.call('GET', '/api/reports/gate?token=owner&role=owner', {
      cookie: chair.cookie,
      headers: { ...LEDGER, 'x-dental-role': 'owner', 'x-forwarded-user': 'admin' },
    });
    expect(opened.status).toBe(204);
    const token = assertion(opened.headers);
    const now = Math.floor(h.clock().getTime() / 1000);
    const payload = claimsOf(token);
    expect(payload).toMatchObject({ role: 'staff', sub: chair.id, method: 'GET', path: '/reports/lab-ledger' });
    expect(payload.sid).toMatch(/^[0-9a-f-]{36}$/);
    expect(token.toLowerCase()).not.toContain(hash);
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: '/reports/lab-ledger', now })).toMatchObject({ ok: true });
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: '/reports/surgery', now })).toMatchObject({ ok: false, reason: 'path' });
    expect(verifyReportsAssertion(h.config.reportsAssertionKey!, token, { method: 'GET', path: '/reports/lab-stats', now })).toMatchObject({ ok: false, reason: 'role' });
    expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [chair.id])).rows[0].reports_role).toBeNull();

    for (const path of ['/reports/api/lab-ledger', '/reports/api/lab-ledger?day=2026-11-16', '/reports/static/app.css', '/reports/lab-ledger?room=4'] as const) {
      const ok = await h.call('GET', '/api/reports/gate', {
        cookie: chair.cookie,
        headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': path },
      });
      expect(ok.status, path).toBe(204);
      expect(claimsOf(assertion(ok.headers)), path).toMatchObject({ role: 'staff', sub: chair.id, path });
    }

    for (const path of ['/reports/surgery', '/reports/', '/reports/lab-stats', '/reports/lab-ledger/extra', '/reports/api/lab-ledger/export'] as const) {
      const denied = await h.call('GET', '/api/reports/gate', {
        cookie: chair.cookie,
        headers: { ...FORGED, 'x-dental-reports-method': 'GET', 'x-dental-reports-path': path },
      });
      expect(denied.status, path).toBe(302);
      expect(denied.headers['x-dental-reports-assertion'], path).toBeUndefined();
    }
    const posted = await h.call('POST', '/api/reports/gate', {
      cookie: chair.cookie,
      headers: { 'x-dental-reports-method': 'POST', 'x-dental-reports-path': '/reports/lab-ledger' },
      body: { id: 'fake:lab' },
    });
    expect(posted.status).toBe(302);
    expect(posted.headers['x-dental-reports-assertion']).toBeUndefined();

    const deskPlace = await h.device('desk', '가짜 데스크 공용', '가짜 데스크 공용');
    const deskOpen = await h.call('GET', '/api/reports/gate', { cookie: deskPlace.cookie, headers: LEDGER });
    expect(claimsOf(assertion(deskOpen.headers))).toMatchObject({ role: 'staff', sub: deskPlace.id, path: '/reports/lab-ledger' });
    expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [deskPlace.id])).rows[0].reports_role).toBeNull();

    const staff = await h.addStaff('가짜체어장부');
    const staffCookie = await h.loginStaff(chair.cookie, staff.staffId);
    const seated = await h.call('GET', '/api/reports/gate', { cookie: staffCookie, headers: LEDGER });
    expect(seated.status).toBe(204);
    const sessionId = (await h.m.query(`SELECT id FROM core.session WHERE device_id = $1 AND revoked_at IS NULL`, [chair.id])).rows[0].id as string;
    expect(claimsOf(assertion(seated.headers))).toMatchObject({ role: 'staff', sub: staff.accountId, sid: sessionId, path: '/reports/lab-ledger' });
    for (const path of ['/reports/surgery', '/reports/', '/reports/lab-stats'] as const) {
      const denied = await h.call('GET', '/api/reports/gate', {
        cookie: staffCookie,
        headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': path },
      });
      expect(denied.status, path).toBe(403);
      expect(denied.headers['x-dental-reports-assertion'], path).toBeUndefined();
    }
    await h.m.query(`UPDATE core.account SET pin_is_initial = true WHERE id = $1`, [staff.accountId]);
    expect((await h.call('GET', '/api/reports/gate', { cookie: staffCookie, headers: LEDGER })).status).toBe(204);
    const pinSurgery = await h.call('GET', '/api/reports/gate', { cookie: staffCookie, headers: SURGERY });
    expect(pinSurgery.status).toBe(403);
    expect(pinSurgery.body.code).not.toBe('pin_change_required');

    const deskLogin = await h.loginDesk((await h.device('desk', '가짜 장부 데스크', '가짜 장부 데스크')).cookie);
    const deskLedger = await h.call('GET', '/api/reports/gate', { cookie: deskLogin, headers: LEDGER });
    expect(deskLedger.status).toBe(204);
    const deskAccount = (await h.m.query(`SELECT id FROM core.account WHERE role = 'desk' AND login_id = 'desk1'`)).rows[0].id as string;
    expect(claimsOf(assertion(deskLedger.headers))).toMatchObject({ role: 'desk', sub: deskAccount, path: '/reports/lab-ledger' });
    expect((await h.call('GET', '/api/reports/gate', { cookie: deskLogin, headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/lab-stats' } })).status).toBe(403);
    expect((await h.call('GET', '/api/reports/gate', { cookie: deskLogin, headers: SURGERY })).status).toBe(403);

    const lab = await h.device('station', '가짜 기공 장부');
    await h.m.query(`UPDATE core.device SET reports_role = 'lab' WHERE id = $1`, [lab.id]);
    const labOpen = await h.call('GET', '/api/reports/gate', { cookie: lab.cookie, headers: LEDGER });
    expect(claimsOf(assertion(labOpen.headers))).toMatchObject({ role: 'lab', sub: lab.id, path: '/reports/lab-ledger' });
    expect((await h.call('GET', '/api/reports/gate', { cookie: lab.cookie, headers: SURGERY })).status).toBe(204);
    expect((await h.call('GET', '/api/reports/gate', { cookie: lab.cookie, headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/lab-stats' } })).status).toBe(403);

    const kiosk = await h.device('kiosk', '가짜 장부 태블릿');
    const kioskAnon = await h.call('GET', '/api/reports/gate', { cookie: kiosk.cookie, headers: LEDGER });
    expect(kioskAnon.status).toBe(302);
    expect(kioskAnon.headers['x-dental-reports-assertion']).toBeUndefined();
    const kioskStaff = await h.loginStaff(kiosk.cookie, (await h.addStaff('가짜태블릿장부')).staffId);
    const kioskDenied = await h.call('GET', '/api/reports/gate', { cookie: kioskStaff, headers: LEDGER });
    expect(kioskDenied.status).toBe(403);
    expect(kioskDenied.headers['x-dental-reports-assertion']).toBeUndefined();
    await h.m.query(`UPDATE core.device SET reports_role = 'staff' WHERE id = $1`, [kiosk.id]);
    const kioskSeat = await h.call('GET', '/api/reports/gate', { cookie: kiosk.cookie, headers: LEDGER });
    expect(kioskSeat.status).toBe(403);
    expect(kioskSeat.headers['x-dental-reports-assertion']).toBeUndefined();
    expect((await h.call('GET', '/api/reports/gate', { cookie: kiosk.cookie, headers: SURGERY })).status).toBe(204);

    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const ownerLedger = await h.call('GET', '/api/reports/gate', { cookie: owner, headers: LEDGER });
    expect(claimsOf(assertion(ownerLedger.headers))).toMatchObject({ role: 'owner', sub: h.ownerId, path: '/reports/lab-ledger' });
    const ownerStats = await h.call('GET', '/api/reports/gate', { cookie: owner, headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': '/reports/lab-stats' } });
    expect(claimsOf(assertion(ownerStats.headers))).toMatchObject({ role: 'owner', path: '/reports/lab-stats' });
  });
});

const CHECK = '/reports/api/lab-ledger/check';
const NOTE = '/reports/api/lab-ledger/note';
const EXPORT = '/reports/api/lab-ledger/export';

describe('기공장부 제작완료', () => {
  it('POST /reports/api/lab-ledger/check 만 원장·기공·데스크·직원·체어가 열고, 다른 방법·주소는 그대로다', async () => {
    const call = (cookie: string, method: string, path: string) =>
      h.call(method.toUpperCase() === 'POST' ? 'POST' : 'GET', '/api/reports/gate', {
        cookie,
        headers: {
          'x-dental-reports-method': method,
          'x-dental-reports-path': path,
          'x-dental-role': 'owner',
          'x-forwarded-user': 'admin',
          'x-remote-user': 'owner',
        },
        ...(method.toUpperCase() === 'POST' ? { body: { id: 'fake:done' } } : {}),
      });

    const chair = await h.device('station', '체어 제작완료', '체어 제작완료(가짜)');
    const lab = await h.device('station', '기공 제작완료');
    await h.m.query(`UPDATE core.device SET reports_role = 'lab' WHERE id = $1`, [lab.id]);
    const staff = await h.addStaff('가짜제작직원');
    const staffCookie = await h.loginStaff((await h.device('station', '진료 제작완료', '진료 제작완료(가짜)')).cookie, staff.staffId);
    const deskCookie = await h.loginDesk((await h.device('desk', '데스크 제작완료', '데스크 제작완료(가짜)')).cookie);
    const deskAccount = (await h.m.query(`SELECT id FROM core.account WHERE role = 'desk' AND login_id = 'desk1'`)).rows[0].id as string;
    const owner = await h.loginOwner((await h.device('owner')).cookie);

    const chairOpen = await call(chair.cookie, 'POST', CHECK);
    expect(chairOpen.status).toBe(204);
    expect(claimsOf(assertion(chairOpen.headers))).toMatchObject({ role: 'staff', sub: chair.id, method: 'POST', path: CHECK });
    expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [chair.id])).rows[0].reports_role).toBeNull();

    const labOpen = await call(lab.cookie, 'post', CHECK);
    expect(labOpen.status).toBe(204);
    expect(claimsOf(assertion(labOpen.headers))).toMatchObject({ role: 'lab', sub: lab.id, method: 'POST', path: CHECK });

    const staffOpen = await call(staffCookie, 'POST', CHECK);
    expect(staffOpen.status).toBe(204);
    expect(claimsOf(assertion(staffOpen.headers))).toMatchObject({ role: 'staff', sub: staff.accountId, method: 'POST', path: CHECK });

    const deskOpen = await call(deskCookie, 'POST', `${CHECK}?id=fake`);
    expect(deskOpen.status).toBe(204);
    expect(claimsOf(assertion(deskOpen.headers))).toMatchObject({ role: 'desk', sub: deskAccount, method: 'POST', path: `${CHECK}?id=fake` });

    const ownerOpen = await call(owner, 'POST', CHECK);
    expect(ownerOpen.status).toBe(204);
    expect(claimsOf(assertion(ownerOpen.headers))).toMatchObject({ role: 'owner', sub: h.ownerId, method: 'POST', path: CHECK });

    const ownerGet = await call(owner, 'GET', CHECK);
    expect(ownerGet.status).toBe(204);
    expect(claimsOf(assertion(ownerGet.headers))).toMatchObject({ role: 'owner', method: 'GET', path: CHECK });

    for (const [cookie, status] of [
      [chair.cookie, 302],
      [lab.cookie, 403],
      [staffCookie, 403],
      [deskCookie, 403],
    ] as const) {
      const got = await call(cookie, 'GET', CHECK);
      expect(got.status, cookie).toBe(status);
      expect(got.headers['x-dental-reports-assertion']).toBeUndefined();
    }

    const tricks = [
      '/reports/api/lab-ledger/check/',
      '/reports/api/lab-ledger/check/extra',
      '/reports/api/lab-ledger/Check',
      '/reports/api/lab-ledger%2fcheck',
      '/reports/api/lab-ledger/check%2f..',
      '/reports/api/lab-ledger',
      '/reports/lab-ledger',
      '/reports/lab-stats',
      '/reports/',
      '/reports/surgery',
    ];
    for (const path of tricks) {
      for (const cookie of [chair.cookie, staffCookie, deskCookie]) {
        const got = await call(cookie, 'POST', path);
        expect(got.status, `${path} non-seat`).not.toBe(204);
        expect(got.headers['x-dental-reports-assertion'], path).toBeUndefined();
      }
      if (path === '/reports/surgery') continue;
      const labDenied = await call(lab.cookie, 'POST', path);
      expect(labDenied.status, `${path} lab`).not.toBe(204);
      expect(labDenied.headers['x-dental-reports-assertion'], path).toBeUndefined();
    }
    const dotted = await call(chair.cookie, 'POST', '/reports/api/lab-ledger/check/../check');
    expect(dotted.status).not.toBe(204);
    expect(dotted.headers['x-dental-reports-assertion']).toBeUndefined();
    const ownerDotted = await call(owner, 'POST', '/reports/api/lab-ledger/check/../check');
    expect(ownerDotted.status).toBe(400);
    expect(ownerDotted.headers['x-dental-reports-assertion']).toBeUndefined();

    const kiosk = await h.device('kiosk', '태블릿 제작완료');
    const kioskGot = await call(kiosk.cookie, 'POST', CHECK);
    expect(kioskGot.status).toBe(302);
    expect(kioskGot.headers['x-dental-reports-assertion']).toBeUndefined();
  });

  it('POST /reports/api/lab-ledger/note 는 같은 좌석이 열고, 내보내기 GET·POST 는 원장만 연다', async () => {
    const call = (cookie: string, method: string, path: string) =>
      h.call(method.toUpperCase() === 'POST' ? 'POST' : 'GET', '/api/reports/gate', {
        cookie,
        headers: {
          'x-dental-reports-method': method,
          'x-dental-reports-path': path,
          'x-dental-role': 'owner',
          'x-forwarded-user': 'admin',
          'x-remote-user': 'owner',
        },
        ...(method.toUpperCase() === 'POST' ? { body: { text: '가짜 메모' } } : {}),
      });

    const chair = await h.device('station', '체어 기공메모', '체어 기공메모(가짜)');
    const lab = await h.device('station', '기공 메모');
    await h.m.query(`UPDATE core.device SET reports_role = 'lab' WHERE id = $1`, [lab.id]);
    const staff = await h.addStaff('가짜메모직원');
    const staffCookie = await h.loginStaff((await h.device('station', '진료 기공메모', '진료 기공메모(가짜)')).cookie, staff.staffId);
    const deskCookie = await h.loginDesk((await h.device('desk', '데스크 기공메모', '데스크 기공메모(가짜)')).cookie);
    const deskAccount = (await h.m.query(`SELECT id FROM core.account WHERE role = 'desk' AND login_id = 'desk1'`)).rows[0].id as string;
    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const seats = [
      [chair.cookie, 'staff', chair.id],
      [lab.cookie, 'lab', lab.id],
      [staffCookie, 'staff', staff.accountId],
      [deskCookie, 'desk', deskAccount],
    ] as const;

    const chairOpen = await call(chair.cookie, 'POST', NOTE);
    expect(chairOpen.status).toBe(204);
    expect(claimsOf(assertion(chairOpen.headers))).toMatchObject({ role: 'staff', sub: chair.id, method: 'POST', path: NOTE });
    expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [chair.id])).rows[0].reports_role).toBeNull();
    expect(claimsOf(assertion((await call(lab.cookie, 'post', NOTE)).headers))).toMatchObject({ role: 'lab', sub: lab.id, method: 'POST', path: NOTE });
    expect(claimsOf(assertion((await call(staffCookie, 'POST', NOTE)).headers))).toMatchObject({ role: 'staff', sub: staff.accountId, method: 'POST', path: NOTE });
    expect(claimsOf(assertion((await call(deskCookie, 'POST', `${NOTE}?id=fake`)).headers))).toMatchObject({ role: 'desk', sub: deskAccount, method: 'POST', path: `${NOTE}?id=fake` });
    expect(claimsOf(assertion((await call(owner, 'POST', NOTE)).headers))).toMatchObject({ role: 'owner', sub: h.ownerId, method: 'POST', path: NOTE });

    for (const [cookie, status] of [
      [chair.cookie, 302],
      [lab.cookie, 403],
      [staffCookie, 403],
      [deskCookie, 403],
    ] as const) {
      const got = await call(cookie, 'GET', NOTE);
      expect(got.status).toBe(status);
      expect(got.headers['x-dental-reports-assertion']).toBeUndefined();
    }

    const tricks = [
      `${NOTE}/`,
      `${NOTE}/extra`,
      '/reports/api/lab-ledger/Note',
      '/reports/api/lab-ledger%2fnote',
      '/reports/api/lab-ledger/note%2f..',
      EXPORT,
      `${EXPORT}/`,
      '/reports/api/lab-ledger/Export',
      '/reports/api/lab-ledger%2fexport',
      `${EXPORT}?day=1`,
    ];
    for (const path of tricks) {
      for (const method of ['GET', 'POST'] as const) {
        for (const [cookie] of seats) {
          const got = await call(cookie, method, path);
          expect(got.status, `${method} ${path}`).not.toBe(204);
          expect(got.headers['x-dental-reports-assertion'], `${method} ${path}`).toBeUndefined();
        }
      }
    }
    const dotted = await call(chair.cookie, 'POST', '/reports/api/lab-ledger/note/../note');
    expect(dotted.status).not.toBe(204);
    expect(dotted.headers['x-dental-reports-assertion']).toBeUndefined();
    const ownerDotted = await call(owner, 'POST', '/reports/api/lab-ledger/note/../note');
    expect(ownerDotted.status).toBe(400);

    for (const method of ['GET', 'POST'] as const) {
      const opened = await call(owner, method, EXPORT);
      expect(opened.status, method).toBe(204);
      expect(claimsOf(assertion(opened.headers))).toMatchObject({ role: 'owner', sub: h.ownerId, method, path: EXPORT });
    }
  });

  it('POST /reports/api/lab-ledger/fixture 와 그 아래만 같은 좌석이 열고, 내보내기·만료·다른 역할은 열지 않는다', async () => {
    h.advance(11 * 60_000);
    const call = (cookie: string, method: string, path: string, headers: Record<string, string> = {}) =>
      h.call(method.toUpperCase() === 'POST' ? 'POST' : 'GET', '/api/reports/gate', {
        ...(cookie ? { cookie } : {}),
        headers: {
          'x-dental-reports-method': method,
          'x-dental-reports-path': path,
          'x-dental-role': 'owner',
          'x-forwarded-user': 'admin',
          'x-remote-user': 'owner',
          ...headers,
        },
        ...(method.toUpperCase() === 'POST' ? { body: { id: 'fake-fixture' } } : {}),
      });

    const fixture = '/reports/api/lab-ledger/fixture';
    const record = `${fixture}/record`;
    const chair = await h.device('station', '체어 픽스처', '체어 픽스처(가짜)');
    const lab = await h.device('station', '기공 픽스처');
    await h.m.query(`UPDATE core.device SET reports_role = 'lab' WHERE id = $1`, [lab.id]);
    const staff = await h.addStaff('가짜픽스처직원');
    const staffCookie = await h.loginStaff((await h.device('station', '진료 픽스처', '진료 픽스처(가짜)')).cookie, staff.staffId);
    const deskCookie = await h.loginDesk((await h.device('desk', '데스크 픽스처', '데스크 픽스처(가짜)')).cookie);
    const deskAccount = (await h.m.query(`SELECT id FROM core.account WHERE role = 'desk' AND login_id = 'desk1'`)).rows[0].id as string;
    const owner = await h.loginOwner((await h.device('owner')).cookie);
    const seats = [
      [chair.cookie, 'staff', chair.id],
      [lab.cookie, 'lab', lab.id],
      [staffCookie, 'staff', staff.accountId],
      [deskCookie, 'desk', deskAccount],
    ] as const;

    const chairOpen = await call(chair.cookie, 'POST', fixture);
    expect(chairOpen.status).toBe(204);
    expect(claimsOf(assertion(chairOpen.headers))).toMatchObject({ role: 'staff', sub: chair.id, method: 'POST', path: fixture });
    expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [chair.id])).rows[0].reports_role).toBeNull();
    expect(claimsOf(assertion((await call(lab.cookie, 'post', record)).headers))).toMatchObject({ role: 'lab', sub: lab.id, method: 'POST', path: record });
    expect(claimsOf(assertion((await call(staffCookie, 'POST', `${fixture}/record/save`)).headers))).toMatchObject({
      role: 'staff',
      sub: staff.accountId,
      method: 'POST',
      path: `${fixture}/record/save`,
    });
    expect(claimsOf(assertion((await call(deskCookie, 'POST', `${fixture}?id=fake`)).headers))).toMatchObject({
      role: 'desk',
      sub: deskAccount,
      method: 'POST',
      path: `${fixture}?id=fake`,
    });
    expect(claimsOf(assertion((await call(owner, 'POST', `${record}?id=fake`)).headers))).toMatchObject({
      role: 'owner',
      sub: h.ownerId,
      method: 'POST',
      path: `${record}?id=fake`,
    });

    for (const [cookie, status] of [
      [chair.cookie, 302],
      [lab.cookie, 403],
      [staffCookie, 403],
      [deskCookie, 403],
    ] as const) {
      const got = await call(cookie, 'GET', fixture);
      expect(got.status).toBe(status);
      expect(got.headers['x-dental-reports-assertion']).toBeUndefined();
      const sub = await call(cookie, 'GET', record);
      expect(sub.status).toBe(status);
      expect(sub.headers['x-dental-reports-assertion']).toBeUndefined();
    }

    const tricks = [
      '/reports/api/lab-ledger/Fixture',
      '/reports/api/lab-ledger/fixtures',
      '/reports/api/lab-ledger/fixture-extra',
      '/reports/api/lab-ledger/%66ixture',
      '/reports/api/lab-ledger/fixture%2frecord',
      '/reports/api/lab-ledger/fixture/%2e%2e/export',
      '/reports/api/lab-ledger/fixture/%2fexport',
      EXPORT,
      `${EXPORT}/`,
      `${EXPORT}?day=1`,
      '/reports/lab-stats',
      '/reports/',
    ];
    for (const path of tricks) {
      for (const method of ['GET', 'POST'] as const) {
        for (const [cookie] of seats) {
          const got = await call(cookie, method, path);
          expect(got.status, `${method} ${path}`).not.toBe(204);
          expect(got.headers['x-dental-reports-assertion'], `${method} ${path}`).toBeUndefined();
        }
      }
    }
    const dotted = await call(chair.cookie, 'POST', '/reports/api/lab-ledger/fixture/../fixture');
    expect(dotted.status).not.toBe(204);
    expect(dotted.headers['x-dental-reports-assertion']).toBeUndefined();
    const ownerDotted = await call(owner, 'POST', '/reports/api/lab-ledger/fixture/../fixture');
    expect(ownerDotted.status).toBe(400);
    expect(ownerDotted.headers['x-dental-reports-assertion']).toBeUndefined();

    for (const method of ['GET', 'POST'] as const) {
      const opened = await call(owner, method, EXPORT);
      expect(opened.status, method).toBe(204);
      expect(claimsOf(assertion(opened.headers))).toMatchObject({ role: 'owner', sub: h.ownerId, method, path: EXPORT });
      const ownerFixture = await call(owner, method, fixture);
      expect(ownerFixture.status, method).toBe(204);
    }

    const cross = await call(owner, 'POST', record, { origin: 'https://evil.example' });
    expect(cross.status).toBe(403);
    expect(cross.body.code).toBe('cross_origin');
    expect(cross.headers['x-dental-reports-assertion']).toBeUndefined();

    await h.m.query(`UPDATE core.session SET expires_at = $1 WHERE account_id = $2 AND revoked_at IS NULL`, [new Date(h.clock().getTime() - 1000), h.ownerId]);
    const expired = await call(owner, 'POST', fixture);
    expect(expired.status).toBe(401);
    expect(expired.body.code).toBe('session_expired');
    expect(expired.headers['x-dental-reports-assertion']).toBeUndefined();

    const kiosk = await h.device('kiosk', '태블릿 픽스처');
    const kioskOut = await call(kiosk.cookie, 'POST', fixture, { 'x-dental-role': 'patient' });
    expect(kioskOut.status).toBe(302);
    expect(kioskOut.headers['x-dental-reports-assertion']).toBeUndefined();
    const kioskStaff = await h.loginStaff(kiosk.cookie, (await h.addStaff('가짜픽스처태블릿')).staffId);
    const kioskDenied = await call(kioskStaff, 'POST', fixture, { 'x-dental-role': 'unknown' });
    expect(kioskDenied.status).toBe(403);
    expect(kioskDenied.body.code).toBe('forbidden');
    expect(kioskDenied.headers['x-dental-reports-assertion']).toBeUndefined();

    const display = await h.device('display', '대기실 픽스처');
    const displayDenied = await call(display.cookie, 'POST', fixture);
    expect(displayDenied.status).toBe(403);
    expect(displayDenied.headers['x-dental-reports-assertion']).toBeUndefined();

    await expect(h.m.query(`UPDATE core.device SET reports_role = 'patient' WHERE id = $1`, [lab.id])).rejects.toThrow(/reports_role|check/i);
    await expect(h.m.query(`UPDATE core.device SET reports_role = 'unknown' WHERE id = $1`, [lab.id])).rejects.toThrow(/reports_role|check/i);

    const before = (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'unregistered_device' AND target = '/api/reports/gate'`)).rows[0].n as number;
    const anon = await call('', 'POST', fixture);
    expect(anon.status).toBe(302);
    expect(anon.headers['x-dental-reports-assertion']).toBeUndefined();
    const after = (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'unregistered_device' AND target = '/api/reports/gate'`)).rows[0].n as number;
    expect(after).toBe(before + 1);
  });
});

const TODAY = '/reports/api/today-appointments';

describe('오늘 예약', () => {
  it('GET /reports/api/today-appointments 만 데스크·직원·체어가 열고, 기공 좌석과 다른 방법·주소는 연다 하지 않는다', async () => {
    const call = (cookie: string, method: string, path: string) =>
      h.call(method.toUpperCase() === 'POST' ? 'POST' : 'GET', '/api/reports/gate', {
        cookie,
        headers: {
          'x-dental-reports-method': method,
          'x-dental-reports-path': path,
          'x-dental-role': 'owner',
          'x-forwarded-user': 'admin',
          'x-remote-user': 'owner',
        },
        ...(method.toUpperCase() === 'POST' ? { body: { day: '2026-11-17' } } : {}),
      });

    const chair = await h.device('station', '체어 오늘예약', '체어 오늘예약(가짜)');
    const deskSeat = await h.device('desk', '데스크좌석 오늘예약', '데스크좌석 오늘예약(가짜)');
    await h.m.query(`UPDATE core.device SET reports_role = 'desk' WHERE id = $1`, [deskSeat.id]);
    const staffSeat = await h.device('station', '진료실 오늘예약', '진료실 오늘예약(가짜)');
    await h.m.query(`UPDATE core.device SET reports_role = 'staff' WHERE id = $1`, [staffSeat.id]);
    const lab = await h.device('station', '기공 오늘예약');
    await h.m.query(`UPDATE core.device SET reports_role = 'lab' WHERE id = $1`, [lab.id]);
    const staff = await h.addStaff('가짜오늘예약직원');
    const staffCookie = await h.loginStaff((await h.device('station', '진료 오늘예약', '진료 오늘예약(가짜)')).cookie, staff.staffId);
    const labStaff = await h.loginStaff(lab.cookie, (await h.addStaff('가짜오늘예약기공직원')).staffId);
    const deskCookie = await h.loginDesk((await h.device('desk', '데스크 오늘예약', '데스크 오늘예약(가짜)')).cookie);
    const deskAccount = (await h.m.query(`SELECT id FROM core.account WHERE role = 'desk' AND login_id = 'desk1'`)).rows[0].id as string;
    const owner = await h.loginOwner((await h.device('owner')).cookie);

    const chairOpen = await call(chair.cookie, 'GET', TODAY);
    expect(chairOpen.status).toBe(204);
    expect(claimsOf(assertion(chairOpen.headers))).toMatchObject({ role: 'staff', sub: chair.id, method: 'GET', path: TODAY });
    expect((await h.m.query(`SELECT reports_role FROM core.device WHERE id = $1`, [chair.id])).rows[0].reports_role).toBeNull();

    expect(claimsOf(assertion((await call(deskSeat.cookie, 'GET', TODAY)).headers))).toMatchObject({
      role: 'desk',
      sub: deskSeat.id,
      method: 'GET',
      path: TODAY,
    });
    expect(claimsOf(assertion((await call(staffSeat.cookie, 'GET', TODAY)).headers))).toMatchObject({
      role: 'staff',
      sub: staffSeat.id,
      method: 'GET',
      path: TODAY,
    });
    expect(claimsOf(assertion((await call(staffCookie, 'GET', TODAY)).headers))).toMatchObject({
      role: 'staff',
      sub: staff.accountId,
      method: 'GET',
      path: TODAY,
    });
    const deskOpen = await call(deskCookie, 'GET', `${TODAY}?day=2026-11-17`);
    expect(deskOpen.status).toBe(204);
    expect(claimsOf(assertion(deskOpen.headers))).toMatchObject({ role: 'desk', sub: deskAccount, method: 'GET', path: `${TODAY}?day=2026-11-17` });
    const ownerOpen = await call(owner, 'GET', TODAY);
    expect(ownerOpen.status).toBe(204);
    expect(claimsOf(assertion(ownerOpen.headers))).toMatchObject({ role: 'owner', sub: h.ownerId, method: 'GET', path: TODAY });
    const ownerPost = await call(owner, 'POST', TODAY);
    expect(ownerPost.status).toBe(204);
    expect(claimsOf(assertion(ownerPost.headers))).toMatchObject({ role: 'owner', method: 'POST', path: TODAY });

    for (const [cookie, status] of [
      [chair.cookie, 302],
      [deskSeat.cookie, 403],
      [staffSeat.cookie, 403],
      [lab.cookie, 403],
      [staffCookie, 403],
      [deskCookie, 403],
      [labStaff, 403],
    ] as const) {
      for (const method of ['POST', 'HEAD'] as const) {
        const got = await call(cookie, method, TODAY);
        expect(got.status, `${method} ${cookie}`).toBe(status);
        expect(got.headers['x-dental-reports-assertion']).toBeUndefined();
      }
    }
    const labGet = await call(lab.cookie, 'GET', TODAY);
    expect(labGet.status).toBe(403);
    expect(labGet.headers['x-dental-reports-assertion']).toBeUndefined();
    const labStaffGet = await call(labStaff, 'GET', TODAY);
    expect(labStaffGet.status).toBe(403);
    expect(labStaffGet.headers['x-dental-reports-assertion']).toBeUndefined();

    const tricks = [
      `${TODAY}/`,
      `${TODAY}/extra`,
      '/reports/api/Today-Appointments',
      '/reports/api/today-appointments%2f..',
      '/reports/api/%74oday-appointments',
      '/reports/lab-stats',
      '/reports/',
    ];
    for (const path of tricks) {
      for (const cookie of [chair.cookie, staffCookie, deskCookie, deskSeat.cookie, staffSeat.cookie]) {
        const got = await call(cookie, 'GET', path);
        expect(got.status, `${path}`).not.toBe(204);
        expect(got.headers['x-dental-reports-assertion'], path).toBeUndefined();
      }
      const labDenied = await call(lab.cookie, 'GET', path);
      expect(labDenied.status, `${path} lab`).not.toBe(204);
      expect(labDenied.headers['x-dental-reports-assertion'], path).toBeUndefined();
    }
    const dotted = await call(chair.cookie, 'GET', `${TODAY}/../today-appointments`);
    expect(dotted.status).not.toBe(204);
    expect(dotted.headers['x-dental-reports-assertion']).toBeUndefined();
    const ownerDotted = await call(owner, 'GET', `${TODAY}/../today-appointments`);
    expect(ownerDotted.status).toBe(400);
    expect(ownerDotted.headers['x-dental-reports-assertion']).toBeUndefined();

    const kiosk = await h.device('kiosk', '태블릿 오늘예약');
    const kioskGot = await call(kiosk.cookie, 'GET', TODAY);
    expect(kioskGot.status).toBe(302);
    expect(kioskGot.headers['x-dental-reports-assertion']).toBeUndefined();
    await h.m.query(`UPDATE core.device SET reports_role = 'staff' WHERE id = $1`, [kiosk.id]);
    const kioskSeat = await call(kiosk.cookie, 'GET', TODAY);
    expect(kioskSeat.status).toBe(403);
    expect(kioskSeat.headers['x-dental-reports-assertion']).toBeUndefined();
  });
});
