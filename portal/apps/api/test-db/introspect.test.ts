// 내부 세션 확인(POST /internal/session/introspect) — 2026-10-24 원장 결정 A, ADR 006 §7.
// 메신저는 SESSION_SECRET 없이 포털 세션 쿠키 원본만 보내고, 포털이 직접 확인한다.
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { PREVIEW_INTROSPECT_TOKEN, sha256Hex } from '../src/config.ts';
import { buildInternalServer, INTERNAL_BODY_LIMIT, INTROSPECT_PATH } from '../src/internal.ts';
import { setup, type Harness } from './harness.ts';

let h: Harness;
let internal: FastifyInstance;
const internalLogs: string[] = [];
const AUTH = { authorization: `Bearer ${PREVIEW_INTROSPECT_TOKEN}` };

beforeAll(async () => {
  h = await setup();
  internal = buildInternalServer(h.config, {
    db: h.appDb,
    clock: h.clock,
    logStream: new Writable({ write: (c, _e, cb) => (internalLogs.push(String(c)), cb()) }),
  });
  await internal.ready();
});
afterAll(async () => {
  await internal?.close();
  await h?.close();
});

/** 'dco_device=…; dco_session=…' → 쿠키 값 */
function cookieValue(cookies: string, name: string): string {
  const m = new RegExp(`${name}=([^;]+)`).exec(cookies);
  if (!m) throw new Error(`${name} 쿠키 없음`);
  return m[1]!;
}

async function introspect(body: unknown, headers: Record<string, string> = AUTH, app: FastifyInstance = internal) {
  const res = await app.inject({ method: 'POST', url: INTROSPECT_PATH, headers: { 'content-type': 'application/json', ...headers }, payload: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.statusCode, body: res.json() as Record<string, unknown>, headers: res.headers };
}

/** 가짜 데스크 계정(desk1)으로 로그인 — 계정은 파일 안에서 한 번만 만든다 */
async function deskLogin() {
  const has = await h.m.query(`SELECT 1 FROM core.account WHERE login_id = 'desk1'`);
  if (!has.rowCount) await h.addStaff('가짜데스크', { desk: true });
  const desk = await h.device('desk');
  return { desk, token: cookieValue(await h.loginDesk(desk.cookie), 'dco_session') };
}

async function lastSeen(token: string): Promise<number> {
  const r = await h.m.query(`SELECT last_seen_at FROM core.session WHERE token_hash = $1`, [
    (await import('@dental/security')).tokenDigest(h.config.secrets.SESSION_SECRET, token),
  ]);
  return new Date(r.rows[0].last_seen_at).getTime();
}

describe('유효한 세션', () => {
  it('직원 세션: 계정·직원·이름·역할·기기·위치·만료를 돌려주고 관리자는 아님', async () => {
    const s = await h.addStaff('가짜확인직원');
    const kiosk = await h.device('kiosk');
    const cookies = await h.loginStaff(kiosk.cookie, s.staffId);
    const r = await introspect({ token: cookieValue(cookies, 'dco_session') });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({
      active: true,
      kind: 'person',
      account_id: s.accountId,
      staff_id: s.staffId,
      name: '가짜확인직원',
      role: 'staff',
      device_id: kiosk.id,
      device_purpose: 'kiosk',
      location: null,
      is_portal_admin: false,
    });
    expect(Object.keys(r.body).sort()).toEqual(
      ['account_id', 'active', 'device_id', 'device_purpose', 'expires_at', 'idle_expires_at', 'is_portal_admin', 'kind', 'location', 'name', 'role', 'staff_id'].sort(),
    );
    const expires = Date.parse(String(r.body.expires_at));
    const idle = Date.parse(String(r.body.idle_expires_at));
    expect(idle - h.clock().getTime()).toBeLessThanOrEqual(60_000 + 1000);
    expect(expires - h.clock().getTime()).toBeGreaterThan(11 * 3600_000);
  });

  it('보통 요청처럼 무조작 시계를 다시 시작하고(touch 기본), touch=false면 읽기만', async () => {
    const s = await h.addStaff('가짜연장직원');
    const kiosk = await h.device('kiosk');
    const token = cookieValue(await h.loginStaff(kiosk.cookie, s.staffId), 'dco_session');
    const t0 = await lastSeen(token);
    h.advance(40_000);
    try {
      expect((await introspect({ token, touch: false })).body.active).toBe(true);
      expect(await lastSeen(token)).toBe(t0);
      const r = await introspect({ token });
      expect(r.body.active).toBe(true);
      expect(await lastSeen(token)).toBeGreaterThanOrEqual(t0 + 40_000);
      expect(Date.parse(String(r.body.idle_expires_at))).toBeGreaterThanOrEqual(t0 + 40_000 + 60_000 - 1000);
      // 연장했으므로 처음 로그인 기준 60초가 지나도 살아 있다
      h.advance(40_000);
      expect((await introspect({ token, touch: false })).body.active).toBe(true);
    } finally {
      h.resetClock();
    }
  });

  it('device_token을 주면 세션의 기기와 같은 기기 쿠키여야 한다', async () => {
    const s = await h.addStaff('가짜기기직원');
    const kiosk = await h.device('kiosk');
    const other = await h.device('kiosk');
    const token = cookieValue(await h.loginStaff(kiosk.cookie, s.staffId), 'dco_session');
    expect((await introspect({ token, device_token: cookieValue(kiosk.cookie, 'dco_device') })).body.active).toBe(true);
    expect((await introspect({ token, device_token: cookieValue(other.cookie, 'dco_device') })).body).toEqual({ active: false });
  });
});

describe('기기만 확인(device_token만): 대기실 TV(display)·진료실·체어 PC(station)', () => {
  const dev = (cookie: string) => cookieValue(cookie, 'dco_device');

  it('등록·해제 안 된 display 기기 → active, kind device, 사람 칸은 null, 만료 칸 없음', async () => {
    const tv = await h.device('display', undefined, '대기실(가짜)');
    const r = await introspect({ device_token: dev(tv.cookie) });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toEqual({
      active: true,
      kind: 'device',
      device_id: tv.id,
      device_purpose: 'display',
      location: '대기실(가짜)',
      account_id: null,
      staff_id: null,
      name: null,
      role: null,
      is_portal_admin: false,
    });
    // touch는 무시(세션이 없음)
    expect((await introspect({ device_token: dev(tv.cookie), touch: false })).body.kind).toBe('device');
  });

  it('해제된 display 기기 → {active:false}', async () => {
    const tv = await h.device('display');
    expect((await introspect({ device_token: dev(tv.cookie) })).body.active).toBe(true);
    await h.m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [tv.id]);
    expect((await introspect({ device_token: dev(tv.cookie) })).body).toEqual({ active: false });
  });

  it('station 기기만 → kind device, device_purpose station, 위치(2026-10-24 22:08 원장 결정: 체어 PC는 공용 상태 로그인)', async () => {
    const pc = await h.device('station', undefined, '체어 3(가짜)');
    const r = await introspect({ device_token: dev(pc.cookie) });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      active: true,
      kind: 'device',
      device_id: pc.id,
      device_purpose: 'station',
      location: '체어 3(가짜)',
      account_id: null,
      staff_id: null,
      name: null,
      role: null,
      is_portal_admin: false,
    });
    await h.m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [pc.id]);
    expect((await introspect({ device_token: dev(pc.cookie) })).body).toEqual({ active: false });
  });

  it('kiosk 기기만으로는 {active:false}(개인 로그인 기기)', async () => {
    const d = await h.device('kiosk');
    expect((await introspect({ device_token: dev(d.cookie) })).body).toEqual({ active: false });
  });

  it('desk·owner 기기만 → kind device(2026-10-31 원장 결정: 메신저 바로 열림), 해제하면 {active:false}', async () => {
    for (const purpose of ['desk', 'owner'] as const) {
      const d = await h.device(purpose);
      const r = await introspect({ device_token: dev(d.cookie) });
      expect(r.body, purpose).toEqual({
        active: true,
        kind: 'device',
        device_id: d.id,
        device_purpose: purpose,
        location: null,
        account_id: null,
        staff_id: null,
        name: null,
        role: null,
        is_portal_admin: false,
      });
      await h.m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [d.id]);
      expect((await introspect({ device_token: dev(d.cookie) })).body, purpose).toEqual({ active: false });
    }
  });

  it('모르는 기기 토큰 → {active:false}', async () => {
    expect((await introspect({ device_token: 'garbage-device-token' })).body).toEqual({ active: false });
  });

  it('유효한 세션 토큰 + 다른 기기 토큰(display·station 포함) → {active:false}, 기기만 확인으로 넘어가지 않음(불일치 유지)', async () => {
    const s = await h.addStaff('가짜불일치직원');
    const kiosk = await h.device('kiosk');
    const tv = await h.device('display');
    const pcA = await h.device('station');
    const pcB = await h.device('station');
    const token = cookieValue(await h.loginStaff(kiosk.cookie, s.staffId), 'dco_session');
    expect((await introspect({ token, device_token: dev(tv.cookie) })).body).toEqual({ active: false });
    expect((await introspect({ token, device_token: dev(pcA.cookie) })).body).toEqual({ active: false });
    expect((await introspect({ token, device_token: dev(kiosk.cookie) })).body).toMatchObject({ active: true, kind: 'person' });
    // 체어 A에서 로그인한 세션 + 체어 B 기기 토큰 → 불일치
    const tokenA = cookieValue(await h.loginStaff(pcA.cookie, s.staffId), 'dco_session');
    expect((await introspect({ token: tokenA, device_token: dev(pcB.cookie) })).body).toEqual({ active: false });
    // 만료된 체어 A 세션 + 체어 B 기기 토큰 → 다른 기기의 세션이므로 폴백하지 않음
    h.advance(61_000);
    try {
      expect((await introspect({ token: tokenA, device_token: dev(pcB.cookie) })).body).toEqual({ active: false });
      expect((await introspect({ token: tokenA, device_token: dev(pcA.cookie) })).body).toMatchObject({ active: true, kind: 'device', device_id: pcA.id });
    } finally {
      h.resetClock();
    }
  });
});

describe('폴백: 사람 세션이 없거나 끝나면 공용 기기(display·station)로 돌아감 — 2026-10-24 22:08 원장 결정', () => {
  const dev = (cookie: string) => cookieValue(cookie, 'dco_device');
  const deviceView = (id: string, location: string) => ({
    active: true,
    kind: 'device',
    device_id: id,
    device_purpose: 'station',
    location,
    account_id: null,
    staff_id: null,
    name: null,
    role: null,
    is_portal_admin: false,
  });

  it('체어 PC: 개인 PIN 로그인 중이면 person 우선, 로그아웃하면 device', async () => {
    const s = await h.addStaff('가짜체어직원');
    const pc = await h.device('station', undefined, '체어 4(가짜)');
    const cookies = await h.loginStaff(pc.cookie, s.staffId);
    const token = cookieValue(cookies, 'dco_session');
    const r = await introspect({ token, device_token: dev(pc.cookie) });
    expect(r.body).toMatchObject({ active: true, kind: 'person', staff_id: s.staffId, name: '가짜체어직원', device_id: pc.id, device_purpose: 'station', location: '체어 4(가짜)' });
    // 개인 로그인은 결정 J대로 무조작 60초
    expect(Date.parse(r.body.idle_expires_at as string) - Date.parse(r.body.expires_at as string)).toBeLessThan(0);
    expect((await h.call('POST', '/api/auth/logout', { cookie: cookies, body: {} })).status).toBe(200);
    expect((await introspect({ token, device_token: dev(pc.cookie) })).body).toEqual(deviceView(pc.id, '체어 4(가짜)'));
    // 기기 토큰 없이 끝난 세션만 오면 그대로 false
    expect((await introspect({ token })).body).toEqual({ active: false });
  });

  it('체어 PC: 무조작 60초가 지나면 device, 12시간이 지나도 device', async () => {
    const s = await h.addStaff('가짜체어만료');
    const pc = await h.device('station', undefined, '체어 5(가짜)');
    const token = cookieValue(await h.loginStaff(pc.cookie, s.staffId), 'dco_session');
    h.advance(59_000);
    try {
      expect((await introspect({ token, device_token: dev(pc.cookie), touch: false })).body.kind).toBe('person');
      h.advance(2_000);
      expect((await introspect({ token, device_token: dev(pc.cookie) })).body).toEqual(deviceView(pc.id, '체어 5(가짜)'));
      h.advance(13 * 3600_000);
      expect((await introspect({ token, device_token: dev(pc.cookie) })).body).toEqual(deviceView(pc.id, '체어 5(가짜)'));
    } finally {
      h.resetClock();
    }
  });

  it('모르는 세션 토큰 + 공용 기기(station·display) → device, + desk·owner → device, + kiosk·모르는 기기·기기 없음 → false', async () => {
    const pc = await h.device('station', undefined, '체어 6(가짜)');
    const tv = await h.device('display', undefined, '대기실 2(가짜)');
    expect((await introspect({ token: 'garbage', device_token: dev(pc.cookie) })).body).toEqual(deviceView(pc.id, '체어 6(가짜)'));
    expect((await introspect({ token: 'garbage', device_token: dev(tv.cookie) })).body).toMatchObject({ active: true, kind: 'device', device_purpose: 'display', device_id: tv.id });
    const k = await h.device('kiosk');
    expect((await introspect({ token: 'garbage', device_token: dev(k.cookie) })).body).toEqual({ active: false });
    for (const purpose of ['desk', 'owner'] as const) {
      const d = await h.device(purpose);
      expect((await introspect({ token: 'garbage', device_token: dev(d.cookie) })).body, purpose).toMatchObject({ active: true, kind: 'device', device_purpose: purpose, device_id: d.id });
    }
    expect((await introspect({ token: 'garbage', device_token: 'garbage-device' })).body).toEqual({ active: false });
    expect((await introspect({ token: 'garbage' })).body).toEqual({ active: false });
  });

  it('출퇴근 태블릿(kiosk) 세션이 끝나면 kiosk 기기 토큰으로는 폴백하지 않음', async () => {
    const s = await h.addStaff('가짜태블릿만료');
    const kiosk = await h.device('kiosk');
    const cookies = await h.loginStaff(kiosk.cookie, s.staffId);
    await h.call('POST', '/api/auth/logout', { cookie: cookies, body: {} });
    expect((await introspect({ token: cookieValue(cookies, 'dco_session'), device_token: dev(kiosk.cookie) })).body).toEqual({ active: false });
  });
});

describe('데스크·원장실 PC: 기본 무조작 자동 로그아웃 없음(idle_expires_at null), 최대 12시간 — 2026-10-24 22:10·22:20 원장 결정', () => {
  it('원장실 PC 기본: person, idle_expires_at null', async () => {
    const owner = await h.device('owner');
    const token = cookieValue(await h.loginOwner(owner.cookie), 'dco_session');
    const r = await introspect({ token, device_token: cookieValue(owner.cookie, 'dco_device') });
    expect(r.body).toMatchObject({ active: true, kind: 'person', role: 'owner', device_purpose: 'owner', idle_expires_at: null });
    expect(typeof r.body.expires_at).toBe('string');
  });

  it('데스크: 계속 개인 세션(person), idle_expires_at null, 9시간 무조작에도 active, 12시간 지나면 false', async () => {
    const { desk, token } = await deskLogin();
    const r = await introspect({ token, device_token: cookieValue(desk.cookie, 'dco_device') });
    expect(r.body).toMatchObject({ active: true, kind: 'person', role: 'desk', device_purpose: 'desk' });
    expect(r.body.idle_expires_at).toBeNull();
    expect(Date.parse(r.body.expires_at as string) - h.clock().getTime()).toBeGreaterThan(11.9 * 3600_000);
    try {
      h.advance(9 * 3600_000);
      expect((await introspect({ token, touch: false })).body).toMatchObject({ active: true, kind: 'person', role: 'desk' });
      h.advance(3 * 3600_000 + 1000);
      expect((await introspect({ token })).body).toEqual({ active: false });
      // 사람 세션이 끝나도 등록된 desk 기기 토큰이면 기기만 확인(메신저용)
      expect((await introspect({ token, device_token: cookieValue(desk.cookie, 'dco_device') })).body).toMatchObject({ active: true, kind: 'device', device_purpose: 'desk', account_id: null });
    } finally {
      h.resetClock();
    }
  });
});

describe('is_portal_admin: 첫 설치를 마친 원장 세션만', () => {
  it('원장(첫 설치 완료) → true, 데스크 → false', async () => {
    const owner = await h.device('owner');
    const ownerToken = cookieValue(await h.loginOwner(owner.cookie), 'dco_session');
    const r = await introspect({ token: ownerToken });
    expect(r.body).toMatchObject({ active: true, role: 'owner', staff_id: null, name: null, is_portal_admin: true, device_purpose: 'owner' });

    const { token: deskToken } = await deskLogin();
    expect((await introspect({ token: deskToken })).body).toMatchObject({ active: true, role: 'desk', name: '가짜데스크', is_portal_admin: false });
  });

  it('첫 설치(비밀번호 변경·OTP)를 마치기 전 원장 세션은 active:false(관리자 아님)', async () => {
    const owner = await h.device('owner');
    const ownerToken = cookieValue(await h.loginOwner(owner.cookie), 'dco_session');
    await h.m.query(`UPDATE core.account SET setup_completed_at = NULL WHERE id = $1`, [h.ownerId]);
    try {
      expect((await introspect({ token: ownerToken })).body).toEqual({ active: false });
    } finally {
      await h.m.query(`UPDATE core.account SET setup_completed_at = now() WHERE id = $1`, [h.ownerId]);
    }
    expect((await introspect({ token: ownerToken })).body.is_portal_admin).toBe(true);
  });
});

describe('만료·모르는 토큰은 200 {active:false}(자세한 이유 없음)', () => {
  it('무조작 시간이 지난 세션', async () => {
    const s = await h.addStaff('가짜만료직원');
    const kiosk = await h.device('kiosk');
    const token = cookieValue(await h.loginStaff(kiosk.cookie, s.staffId), 'dco_session');
    h.advance(61_000);
    try {
      const r = await introspect({ token });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ active: false });
    } finally {
      h.resetClock();
    }
  });

  it('최대 시각(12시간)이 지난 세션, 로그아웃한 세션', async () => {
    const s = await h.addStaff('가짜최대직원');
    const kiosk = await h.device('kiosk');
    const cookies = await h.loginStaff(kiosk.cookie, s.staffId);
    const token = cookieValue(cookies, 'dco_session');
    await h.m.query(`UPDATE core.session SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [
      (await import('@dental/security')).tokenDigest(h.config.secrets.SESSION_SECRET, token),
    ]);
    expect((await introspect({ token })).body).toEqual({ active: false });

    const cookies2 = await h.loginStaff(kiosk.cookie, s.staffId);
    expect((await h.call('POST', '/api/auth/logout', { cookie: cookies2, body: {} })).status).toBe(200);
    expect((await introspect({ token: cookieValue(cookies2, 'dco_session') })).body).toEqual({ active: false });
  });

  it('엉터리 토큰', async () => {
    for (const token of ['garbage', 'x'.repeat(512), '한글토큰', 'dco_session=abc']) {
      const r = await introspect({ token });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ active: false });
    }
  });
});

describe('부르는 쪽 인증: 토큰이 없거나 틀리면 401', () => {
  it('Authorization 없음·틀린 토큰·Bearer 아님·해시 자체를 보냄 → 401', async () => {
    const s = await h.addStaff('가짜인증직원');
    const kiosk = await h.device('kiosk');
    const token = cookieValue(await h.loginStaff(kiosk.cookie, s.staffId), 'dco_session');
    const fresh = buildInternalServer(h.config, { db: h.appDb, clock: h.clock });
    try {
      const cases: Record<string, string>[] = [
        {},
        { authorization: 'Bearer wrong-token' },
        { authorization: `Basic ${PREVIEW_INTROSPECT_TOKEN}` },
        { authorization: `Bearer ${sha256Hex(PREVIEW_INTROSPECT_TOKEN)}` },
        { authorization: `Bearer ${PREVIEW_INTROSPECT_TOKEN} ` },
      ];
      for (const headers of cases) {
        const r = await introspect({ token }, headers, fresh);
        expect(r.status).toBe(401);
        expect(r.body).toEqual({ code: 'unauthorized', message: 'client token missing or invalid' });
      }
    } finally {
      await fresh.close();
    }
  });

  it('열쇠 파일이 없으면(설치 전) 503', async () => {
    const off = buildInternalServer({ ...h.config, introspectClients: null }, { db: h.appDb, clock: h.clock });
    try {
      expect((await introspect({ token: 'x' }, AUTH, off)).status).toBe(503);
    } finally {
      await off.close();
    }
  });
});

describe('요청 형식·크기·횟수 제한', () => {
  it('본문 형식이 틀리면 400, 2KB 넘으면 413, JSON이 아니면 415, 다른 경로·메서드는 404', async () => {
    for (const body of [{}, { touch: true }, { device_token: '' }, { device_token: 7 }, { token: '' }, { token: 123 }, { token: 'a', touch: 'yes' }, { token: 'a', device_token: '' }, [], '{"token":']) {
      expect((await introspect(body)).status).toBe(400);
    }
    const big = await introspect({ token: 'a'.repeat(INTERNAL_BODY_LIMIT + 10) });
    expect(big.status).toBe(413);
    expect(big.body.code).toBe('payload_too_large');
    const text = await internal.inject({ method: 'POST', url: INTROSPECT_PATH, headers: { ...AUTH, 'content-type': 'text/plain' }, payload: 'token' });
    expect(text.statusCode).toBe(415);
    expect((await internal.inject({ method: 'GET', url: INTROSPECT_PATH, headers: AUTH })).statusCode).toBe(404);
    expect((await internal.inject({ method: 'GET', url: '/health' })).statusCode).toBe(404);
    expect((await internal.inject({ method: 'POST', url: '/api/auth/login', headers: AUTH, payload: {} })).statusCode).toBe(404);
  });

  it('IP별 1분 창: 인증 실패가 많으면 맞는 토큰도 429, 요청 수 상한도 429(Retry-After)', async () => {
    const limited = buildInternalServer(h.config, { db: h.appDb, clock: h.clock, rateLimit: { perMinute: 6, failuresPerMinute: 2 } });
    try {
      expect((await introspect({ token: 'a' }, { authorization: 'Bearer nope' }, limited)).status).toBe(401);
      expect((await introspect({ token: 'a' }, { authorization: 'Bearer nope' }, limited)).status).toBe(401);
      const blocked = await introspect({ token: 'a' }, AUTH, limited);
      expect(blocked.status).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      h.advance(61_000);
      for (let i = 0; i < 6; i++) expect((await introspect({ token: 'a' }, AUTH, limited)).status).toBe(200);
      expect((await introspect({ token: 'a' }, AUTH, limited)).status).toBe(429);
    } finally {
      h.resetClock();
      await limited.close();
    }
  });
});

describe('공개 서버(PORT 3000·Caddy 뒤)에는 /internal/* 가 없다', () => {
  it('모든 메서드가 404(화면 index.html로도 빠지지 않음), 맞는 토큰이어도', async () => {
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      for (const url of [INTROSPECT_PATH, '/internal', '/internal/', '/internal/x/y']) {
        const r = await h.call(method, url, { headers: AUTH, ...(method === 'GET' || method === 'DELETE' ? {} : { body: { token: 'a' } }) });
        expect(r.status, `${method} ${url}`).toBe(404);
        expect(String(r.headers['content-type'])).toContain('json');
      }
    }
  });
});

describe('토큰은 로그에 남지 않는다', () => {
  it('부르는 쪽 토큰·세션 토큰·기기 토큰 모두', async () => {
    const s = await h.addStaff('가짜로그직원');
    const kiosk = await h.device('kiosk');
    const cookies = await h.loginStaff(kiosk.cookie, s.staffId);
    const token = cookieValue(cookies, 'dco_session');
    const device = cookieValue(kiosk.cookie, 'dco_device');
    await introspect({ token, device_token: device });
    await introspect({ token }, { authorization: 'Bearer leaked-client-token-xyz' });
    await introspect({ token: 'b'.repeat(INTERNAL_BODY_LIMIT + 10) });
    const all = internalLogs.join('\n');
    expect(all.length).toBeGreaterThan(0);
    for (const secret of [PREVIEW_INTROSPECT_TOKEN, token, device, 'leaked-client-token-xyz', 'bbbbbbbbbbbbbbbb']) {
      expect(all).not.toContain(secret);
    }
  });
});
