// 개발 DB 통합 테스트: 실제 PostgreSQL 18(npm run db:dev:up)이 켜져 있어야 한다.
// messenger_test DB를 새로 만들어 쓰므로 messenger_dev 의 데이터는 건드리지 않는다.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/server/src/app.js';
import { parseConfig } from '../../apps/server/src/config.js';
import { PortalIntrospectVerifier, type SessionVerifier } from '../../apps/server/src/auth/session-verifier.js';
import { createDb, pingDb, readDisplayQueue } from '../../apps/server/src/db.js';
import { adminClientConfig, appClientConfig, DevDbError, readDevDbEnv } from '../scripts/dev-env.js';
import { mkdtempSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFakeSession } from '../scripts/dev-session.js';
import { type FakePortal, startFakePortal } from '../scripts/fake-portal.js';
import { FAKE_DEVICES, FAKE_SESSION_SCENARIOS, FAKE_STAFF } from '../scripts/fake-data.js';
import { resetDevDb } from '../scripts/reset-dev-db.js';
import { seedFake } from '../scripts/seed-fake.js';

const env = readDevDbEnv({ ...process.env, DB_NAME: 'messenger_test' });
const quiet = () => {};
let admin: pg.Client;
let app: pg.Client;

beforeAll(async () => {
  await resetDevDb(env, quiet);
  expect(await seedFake(env, quiet)).toBe('seeded');
  admin = new pg.Client(adminClientConfig(env));
  app = new pg.Client(appClientConfig(env));
  await Promise.all([admin.connect(), app.connect()]);
});

afterAll(async () => {
  await Promise.all([admin?.end(), app?.end()]);
});

describe('가짜 데이터 시드', () => {
  it('기기 15대: 데스크 1 · 원장실 1 · 공용 PC 12(상담실 포함) · 대기실 TV 1', async () => {
    const { rows } = await admin.query<{ purpose: string; n: string }>(
      'SELECT purpose, count(*) AS n FROM core.device GROUP BY purpose ORDER BY purpose',
    );
    expect(Object.fromEntries(rows.map((r) => [r.purpose, Number(r.n)]))).toEqual({ desk: 1, display: 1, owner: 1, station: 12 });
    expect(FAKE_DEVICES).toHaveLength(15);
  });

  it('가짜 직원과 data_kind=fake 표시', async () => {
    const staff = await admin.query('SELECT name FROM core.staff');
    expect(staff.rowCount).toBe(FAKE_STAFF.length);
    const kind = await admin.query(`SELECT value #>> '{}' AS v FROM core.setting WHERE key = 'data_kind'`);
    expect(kind.rows[0].v).toBe('fake');
  });

  it('포털 계정은 가짜 해시뿐(로그인 불가), 원장은 첫 설치 완료·직원 기록 없음(대표원장 경로)', async () => {
    const { rows } = await admin.query<{ role: string; n: number }>('SELECT role, count(*)::int AS n FROM core.account GROUP BY role ORDER BY role');
    expect(rows).toEqual([{ role: 'desk', n: 2 }, { role: 'owner', n: 1 }, { role: 'staff', n: 9 }]);
    const owner = await admin.query(`SELECT staff_id, setup_completed_at IS NOT NULL AS setup FROM core.account WHERE role = 'owner'`);
    expect(owner.rows).toEqual([{ staff_id: null, setup: true }]);
    const hashes = await admin.query(`SELECT count(*)::int AS n FROM core.account WHERE coalesce(password_hash, pin_hash) NOT LIKE 'dev-fake-%'`);
    expect(hashes.rows[0].n).toBe(0);
  });

  it('사람 표시 라벨(포털 0022 core.person_label): 팀장 접두어·보존과 원장 표시 이름', async () => {
    const { rows } = await admin.query(
      `SELECT s.name, l.display_prefix, l.display_name FROM core.person_label l JOIN core.staff s ON s.id = l.staff_id ORDER BY s.name COLLATE "C"`,
    );
    expect(rows).toEqual([
      { name: '원장 B (가짜)', display_prefix: null, display_name: '보존과 원장' },
      { name: '진료 스탭 A', display_prefix: '팀장', display_name: null },
    ]);
  });

  it('두 번 실행해도 중복으로 넣지 않는다', async () => {
    expect(await seedFake(env, quiet)).toBe('already');
    const { rows } = await admin.query('SELECT count(*)::int AS n FROM core.device');
    expect(rows[0].n).toBe(15);
  });
});

describe('메신저 DB 역할(messenger_app) 권한 — 포털 사본 그대로(0018 회수 반영)', () => {
  it.each(['core.account', 'core.staff', 'core.session', 'core.device', 'core.staff_private', 'core.v_staff_directory', 'core.person_label', 'leave.request'])(
    '%s 는 읽을 수 없다',
    async (table) => {
      await expect(app.query(`SELECT 1 FROM ${table} LIMIT 1`)).rejects.toThrow(/permission denied/);
    },
  );

  it('core 스키마 사용권(USAGE)이 없다', async () => {
    const { rows } = await app.query(`SELECT has_schema_privilege('core', 'USAGE') AS ok`);
    expect(rows[0].ok).toBe(false);
  });

  it.each(['core.messenger_session(bytea)', 'core.is_portal_admin(bytea)'])('%s 실행 권한이 없다', async (fn) => {
    const { rows } = await admin.query(`SELECT has_function_privilege('messenger_app', $1, 'EXECUTE') AS ok`, [fn]);
    expect(rows[0].ok).toBe(false);
    await expect(app.query(`SELECT ${fn.replace('(bytea)', "('\\x00'::bytea)")}`)).rejects.toThrow(/permission denied/);
  });

  it('계정 잠금 칸을 바꿀 수 없다', async () => {
    await expect(app.query('UPDATE core.account SET failed_attempts = 0')).rejects.toThrow(/permission denied/);
  });

  it('메신저 표·뷰·기본값 함수의 주인은 migrator(포털처럼 슈퍼유저가 아님) — 뷰는 주인 권한으로 core 를 읽는다', async () => {
    const { rows } = await admin.query(
      `SELECT c.oid::regclass::text AS obj, pg_get_userbyid(c.relowner) AS owner FROM pg_class c
        WHERE c.oid IN ('messenger.message'::regclass, 'messenger.v_person_directory'::regclass, 'messenger.v_place_directory'::regclass)
       UNION ALL
       SELECT 'messenger.message_purge_after_default()', pg_get_userbyid(proowner) FROM pg_proc WHERE oid = 'messenger.message_purge_after_default()'::regprocedure
       ORDER BY 1`,
    );
    expect(rows.every((r) => r.owner === 'migrator')).toBe(true);
    expect(rows).toHaveLength(4);
    const su = await admin.query(`SELECT rolsuper, rolcreaterole FROM pg_roles WHERE rolname = 'migrator'`);
    expect(su.rows[0]).toEqual({ rolsuper: false, rolcreaterole: false });
    // messenger_app 은 core 를 못 읽어도 뷰(주인 migrator)로는 읽힌다
    expect((await app.query('SELECT count(*)::int AS n FROM messenger.v_person_directory')).rows[0].n).toBeGreaterThan(0);
  });

  it('r_display 멤버십은 하나뿐: INHERIT FALSE · SET TRUE · ADMIN 없음 (포털 0018·bootstrap.ts 와 같음)', async () => {
    const { rows } = await admin.query(
      `SELECT r.rolname, am.inherit_option, am.set_option, am.admin_option
         FROM pg_auth_members am JOIN pg_roles r ON r.oid = am.roleid
        WHERE am.member = 'messenger_app'::regrole`,
    );
    expect(rows).toEqual([{ rolname: 'r_display', inherit_option: false, set_option: true, admin_option: false }]);
  });
});

describe('대기실 TV 경로 — SET LOCAL ROLE r_display 로만(포털 0018)', () => {
  beforeAll(async () => {
    await admin.query(`INSERT INTO messenger.queue_entry (patient_name, masked_name, sort_order, department) VALUES ('이서연', '이○연', 1, '보존과')`);
  });
  afterAll(async () => {
    await admin.query('DELETE FROM messenger.queue_entry');
  });

  it('SET ROLE 없이 messenger_app 으로 뷰를 읽으면 거부된다(INHERIT FALSE)', async () => {
    await expect(app.query('SELECT masked_name FROM messenger.v_queue_display')).rejects.toThrow(/permission denied/);
  });

  it('BEGIN; SET LOCAL ROLE r_display; SELECT …; COMMIT; 이면 가린 이름만 읽히고, 끝나면 역할이 돌아온다', async () => {
    await app.query('BEGIN');
    try {
      await app.query('SET LOCAL ROLE r_display');
      const { rows } = await app.query('SELECT * FROM messenger.v_queue_display');
      expect(rows).toEqual([{ masked_name: '이○연', status: 'waiting', department: '보존과', sort_order: 1, reception_no: null }]);
      await app.query('SAVEPOINT s');
      // SET ROLE 동안에는 messenger_app 자기 권한도 빠진다: 원본 표·시스템 알림 표 모두 거부
      await expect(app.query('SELECT patient_name FROM messenger.queue_entry')).rejects.toThrow(/permission denied/);
      await app.query('ROLLBACK TO SAVEPOINT s');
      await expect(app.query('SELECT 1 FROM messenger.system_notice')).rejects.toThrow(/permission denied/);
    } finally {
      await app.query('ROLLBACK');
    }
    const { rows } = await app.query('SELECT current_user AS u');
    expect(rows[0].u).toBe('messenger_app');
  });

  it('메신저 서버의 readDisplayQueue 가 같은 길로 읽는다(실제 DB)', async () => {
    const db = createDb(parseConfig({
      NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000', LOG_LEVEL: 'silent',
      DB_HOST: env.host, DB_PORT: String(env.port), DB_NAME: env.database, DB_USER: env.appUser, DB_PASSWORD: env.appPassword,
      PORTAL_INTROSPECT_URL: 'http://127.0.0.1:9/internal/session/introspect', PORTAL_INTROSPECT_TOKEN: 'dev-fake-bearer-for-db-test-000000000000',
    }));
    try {
      expect(await readDisplayQueue(db)).toEqual([{ masked_name: '이○연', status: 'waiting', department: '보존과', sort_order: 1, reception_no: null }]);
    } finally {
      await db.destroy();
    }
  });
});

describe('대기실 TV 역할(r_display) — 포털 0015', () => {
  it('가린 이름 뷰만 읽고 원본 표는 못 읽는다. 번호 모드면 이름 대신 접수 번호만', async () => {
    await admin.query('BEGIN');
    try {
      await admin.query(
        `INSERT INTO messenger.queue_entry (patient_name, masked_name, sort_order, department, reception_no) VALUES ('김민수', '김○수', 1, '보존과', '17')`,
      );
      await admin.query('SET LOCAL ROLE r_display');
      const view = await admin.query('SELECT * FROM messenger.v_queue_display');
      expect(view.rows).toEqual([{ masked_name: '김○수', status: 'waiting', department: '보존과', sort_order: 1, reception_no: null }]);
      await admin.query('SAVEPOINT s');
      await expect(admin.query('SELECT patient_name FROM messenger.queue_entry')).rejects.toThrow(/permission denied/);
      await admin.query('ROLLBACK TO SAVEPOINT s');
      await admin.query('RESET ROLE');
      await admin.query(`UPDATE core.setting SET value = 'true' WHERE key = 'display_number_mode'`);
      await admin.query('SET LOCAL ROLE r_display');
      const numbered = await admin.query('SELECT masked_name, reception_no FROM messenger.v_queue_display');
      expect(numbered.rows).toEqual([{ masked_name: null, reception_no: '17' }]);
    } finally {
      await admin.query('ROLLBACK');
    }
  });
});

// 메신저 서버 설정(가짜 값). 세션 확인은 가짜 포털(fake-portal.ts, ADR 006 §7.1 규격)에 HTTP 로 묻는다
const BEARER = 'dev-fake-bearer-for-db-test-000000000000';
function testConfig(over: Record<string, string> = {}) {
  return parseConfig({
    NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000', LOG_LEVEL: 'silent',
    DB_HOST: env.host, DB_PORT: String(env.port), DB_NAME: env.database, DB_USER: env.appUser, DB_PASSWORD: env.appPassword,
    PORTAL_INTROSPECT_URL: 'http://127.0.0.1:9/internal/session/introspect', PORTAL_INTROSPECT_TOKEN: BEARER,
    ...over,
  });
}
async function buildMessenger(config: ReturnType<typeof testConfig>, verifier?: SessionVerifier) {
  const db = createDb(config);
  const server = await buildApp({
    config,
    checkDb: () => pingDb(db),
    verifier: verifier ?? new PortalIntrospectVerifier({ url: config.session.introspectUrl, bearerToken: config.session.introspectToken }),
    readDisplayQueue: () => readDisplayQueue(db),
  });
  return { server, close: async () => (await server.close(), await db.destroy()) };
}

describe('포털 세션 확인 — 메신저 → 가짜 포털(HTTP, 확정 규격) + 실제 DB', () => {
  const sessionsFile = path.join(mkdtempSync(path.join(tmpdir(), 'fake-portal-')), 'sessions.json');
  let portal: FakePortal;
  let messenger: Awaited<ReturnType<typeof buildMessenger>>;
  beforeAll(async () => {
    portal = await startFakePortal({ bearerToken: BEARER, sessionsFile });
    messenger = await buildMessenger(testConfig({ PORTAL_INTROSPECT_URL: portal.url }));
  });
  afterAll(async () => {
    await messenger?.close();
    await portal?.close();
  });
  const call = (url: string, s: { token: string | null; deviceToken: string }, extra: Record<string, string> = {}, server = messenger.server) =>
    server.inject({
      url,
      headers: { cookie: [`dco_device=${s.deviceToken}`, s.token ? `dco_session=${s.token}` : null].filter(Boolean).join('; '), ...extra },
    });
  const me = (s: { token: string | null; deviceToken: string }, extra: Record<string, string> = {}, server = messenger.server) =>
    call('/messenger/api/me', s, extra, server);
  const session = (name: keyof typeof FAKE_SESSION_SCENARIOS, issuedSecondsAgo = 0) =>
    createFakeSession(env, FAKE_SESSION_SCENARIOS[name]!, { sessionsFile, issuedSecondsAgo });

  it('데스크 PC + 직원 A → 근무자 모드, 무조작 자동 로그아웃 없음(idle null) → 다시 확인 시각 = 최대 12시간', async () => {
    const s = await session('desk');
    expect(s.record!.idle_seconds).toBe(0); // 포털 0019 기본: 데스크 0
    const res = await me(s, { 'x-messenger-interaction': 'user' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ mode: 'person', place: { label: '데스크', purpose: 'desk' }, person: { name: '직원 A' }, role: 'desk', isAdmin: false });
    const left = Date.parse(body.recheckAt) - Date.now();
    expect(left).toBeGreaterThan(11.9 * 3600_000);
    expect(left).toBeLessThanOrEqual(12 * 3600_000);
  });

  it('데스크 세션은 8시간 무조작이어도 유지(idle 없음), 12시간이 지나면 끝', async () => {
    expect((await me(await session('desk', 8 * 3600))).statusCode).toBe(200);
    expect((await me(await session('desk', 12 * 3600 + 1))).statusCode).toBe(401);
  });

  it('원장실 PC + 원장(직원 기록 없음, 포털 이름 null) → is_portal_admin 으로 관리자, 이름은 "대표원장"', async () => {
    expect((await me(await session('owner'))).json()).toMatchObject({ mode: 'person', place: { label: '원장실' }, person: { name: '대표원장' }, role: 'owner', isAdmin: true });
  });

  it('체어 3 PC 개인 PIN 로그인 → 개인 모드(이름), 무조작 60초', async () => {
    const res = await me(await session('chair3'));
    expect(res.json()).toMatchObject({ mode: 'person', place: { label: '체어 3', purpose: 'station' }, person: { name: '진료 스탭 A' } });
    expect(Date.parse(res.json().recheckAt) - Date.now()).toBeLessThanOrEqual(60_000);
  });

  it('체어 3 개인 로그인이 1분 무입력으로 끝나면 같은 쿠키로도 공용 상태(장소 모드)로 돌아간다', async () => {
    const res = await me(await session('chair3', 61));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mode: 'place', place: { label: '체어 3', purpose: 'station' }, person: null, role: null, isAdmin: false, pinChangeRequired: false, recheckAt: null });
    expect(res.body).not.toContain('진료 스탭');
  });

  it('체어 기기 쿠키만(사람 로그인 없음) → kind:device → 공용 상태(장소 모드)', async () => {
    const res = await me(await session('chair3-nobody'));
    expect(res.json()).toMatchObject({ mode: 'place', place: { label: '체어 3', purpose: 'station' }, person: null });
  });

  it('데스크 기기 쿠키만 → {active:false} → 401 login_required (데스크는 개인 로그인)', async () => {
    const res = await me(await session('desk-nobody'));
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('login_required');
  });

  it('퇴사자 세션 → 체어 1 은 공용 기기라 공용 상태로, 개인 이름은 나오지 않음', async () => {
    const res = await me(await session('retired'));
    expect(res.json()).toMatchObject({ mode: 'place', place: { label: '체어 1' }, person: null });
    expect(res.body).not.toContain('퇴사');
  });

  it('다른 기기의 기기 쿠키와 함께 보내면 포털이 거절(기기 묶음) → 401 — 끝난 세션이어도 폴백하지 않음', async () => {
    const desk = await session('desk');
    const chair = await session('chair3');
    expect((await me({ token: desk.token, deviceToken: chair.deviceToken })).statusCode).toBe(401);
    const endedChair = await session('chair3', 120);
    const room = await session('room1');
    expect((await me({ token: endedChair.token, deviceToken: room.deviceToken })).statusCode).toBe(401);
  });

  it('touch: 사람 조작만 포털 세션을 연장, 백그라운드는 연장하지 않는다', async () => {
    portal.received.length = 0;
    const s = await session('chair3', 40); // 40초 전에 만든 체어 개인 로그인(무조작 60초 중 20초 남음)
    const before = Date.parse((await me(s)).json().recheckAt); // 백그라운드
    const bg = Date.parse((await me(s)).json().recheckAt); // 백그라운드(잠깐 다시 쓰거나 다시 물어도 같음)
    expect(bg).toBe(before);
    const touched = Date.parse((await me(s, { 'x-messenger-interaction': 'user' })).json().recheckAt); // 사람 조작
    expect(touched - before).toBeGreaterThan(30_000);
    expect(portal.received.every((r) => r.hasDevice)).toBe(true); // device_token 은 늘 함께
    expect(portal.received.filter((r) => r.touch === true)).toHaveLength(1);
  });

  it('대기실 TV(기기 쿠키만) → 표시 전용, 가린 대기 현황만(r_display 로 뷰 하나)', async () => {
    const tv = await session('tv');
    expect((await me(tv)).json()).toEqual({ mode: 'display', place: { label: '대기실', purpose: 'display' }, person: null, role: null, isAdmin: false, pinChangeRequired: false, recheckAt: null });
    await admin.query(`INSERT INTO messenger.queue_entry (patient_name, masked_name, sort_order, department) VALUES ('김민수', '김○수', 1, '보존과')`);
    try {
      const res = await call('/messenger/api/display/queue', tv);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ items: [{ masked_name: '김○수', status: 'waiting', department: '보존과', sort_order: 1, reception_no: null }] });
      expect(res.body).not.toContain('김민수');
      expect((await call('/messenger/api/channels', tv)).statusCode).toBe(403);
    } finally {
      await admin.query('DELETE FROM messenger.queue_entry');
    }
  });

  it('메신저 bearer 토큰이 틀리면 → 503(로그인 확인 불가)', async () => {
    const wrong = await buildMessenger(testConfig({ PORTAL_INTROSPECT_URL: portal.url, PORTAL_INTROSPECT_TOKEN: 'dev-fake-wrong-bearer-000000000000000' }));
    try {
      const res = await me(await session('desk'), {}, wrong.server);
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe('session_check_unavailable');
    } finally {
      await wrong.close();
    }
  });

  it('포털이 429 면 메신저도 Retry-After 를 그대로 알려 준다', async () => {
    const busy = await buildMessenger(testConfig({ PORTAL_INTROSPECT_URL: portal.url }));
    portal.simulate({ status: 429, code: 'rate_limited', retryAfter: 17 });
    try {
      const res = await me(await session('desk'), {}, busy.server);
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBe('17');
    } finally {
      portal.simulate(null);
      await busy.close();
    }
  });

  it('포털이 꺼져 있으면 503', async () => {
    const down = await buildMessenger(testConfig());
    try {
      expect((await me(await session('desk'), {}, down.server)).statusCode).toBe(503);
    } finally {
      await down.close();
    }
  });
});

describe('가짜 포털 — 확정 규격대로 답하는지(오류 코드)', () => {
  const sessionsFile = path.join(mkdtempSync(path.join(tmpdir(), 'fake-portal-')), 'sessions.json');
  let portal: FakePortal;
  beforeAll(async () => {
    portal = await startFakePortal({ bearerToken: BEARER, sessionsFile, limits: { authFailuresPerMinute: 3 } });
  });
  afterAll(async () => portal?.close());
  const post = (body: string, headers: Record<string, string> = {}) =>
    fetch(portal.url, { method: 'POST', body, headers: { authorization: `Bearer ${BEARER}`, 'content-type': 'application/json', ...headers } });

  it('400·413·415·404', async () => {
    expect((await post('{}')).status).toBe(400); // token·device_token 둘 다 없음
    expect((await post(JSON.stringify({ token: 'x', touch: 'yes' }))).status).toBe(400);
    expect((await post(JSON.stringify({ token: 'x'.repeat(513) }))).status).toBe(400);
    expect((await post(JSON.stringify({ token: 'x'.repeat(3000) }))).status).toBe(413);
    expect((await post('{}', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await fetch(portal.url.replace('introspect', 'other'), { method: 'POST' })).status).toBe(404);
    expect(await (await post(JSON.stringify({ token: 'unknown' }))).json()).toEqual({ active: false });
  });

  it('401 → 인증 실패가 한도를 넘으면 맞는 토큰도 429 + Retry-After', async () => {
    for (let i = 0; i < 3; i++) expect((await post('{}', { authorization: 'Bearer wrong' })).status).toBe(401);
    const res = await post(JSON.stringify({ token: 'unknown' }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await res.json()).code).toBe('rate_limited');
  });
});

describe('서버 health — 실제 DB', () => {
  it('DB가 켜져 있으면 /messenger/api/health 가 200 ok (포털 없이도)', async () => {
    const m = await buildMessenger(testConfig());
    try {
      const res = await m.server.inject('/messenger/api/health');
      expect(res.statusCode).toBe(200);
      expect(res.json().checks.db).toBe('ok');
    } finally {
      await m.close();
    }
  });

  it('비밀번호가 틀리면 db: down (503)', async () => {
    const m = await buildMessenger(testConfig({ DB_PASSWORD: 'wrong-fake-password' }));
    try {
      const res = await m.server.inject('/messenger/api/health');
      expect(res.statusCode).toBe(503);
      expect(res.json().checks.db).toBe('down');
    } finally {
      await m.close();
    }
  });
});

describe('안전장치', () => {
  it('_dev/_test 로 끝나지 않는 DB 이름은 거부', () => {
    expect(() => readDevDbEnv({ ...process.env, DB_NAME: 'dental' })).toThrow(DevDbError);
  });
  it('원격 주소는 거부', () => {
    expect(() => readDevDbEnv({ ...process.env, DB_HOST: '192.0.2.10' })).toThrow(DevDbError);
  });
  it('NODE_ENV=production 이면 거부', () => {
    expect(() => readDevDbEnv({ ...process.env, NODE_ENV: 'production' })).toThrow(DevDbError);
  });
});
