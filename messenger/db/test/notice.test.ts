// M3 공지 통합 시험: 메신저 서버 → 가짜 포털(introspect, HTTP) + 실제 DB(포털 사본 0001~0023, 공지 표는 0023).
// ToDo M3 시험: 공지 올리고 다른 PC에서 확인 → 숫자 증가("n대 중 n대 확인"). 원장님 2026-10-26: 공지는 고치지 않고 새로 올린 뒤 옛 공지를 내린다.
// 모든 데이터는 가짜. messenger_notice_test DB를 새로 만들어 쓴다.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../apps/server/src/app.js';
import { PortalIntrospectVerifier } from '../../apps/server/src/auth/session-verifier.js';
import { ChatHub } from '../../apps/server/src/chat/hub.js';
import { ChatStore } from '../../apps/server/src/chat/store.js';
import { parseConfig } from '../../apps/server/src/config.js';
import { createDb, pingDb, readDisplayQueue } from '../../apps/server/src/db.js';
import { NoticeStore } from '../../apps/server/src/notice/store.js';
import { adminClientConfig, appClientConfig, readDevDbEnv } from '../scripts/dev-env.js';
import { createFakeSession, type FakeSession } from '../scripts/dev-session.js';
import { FAKE_NOTICE, type FakeSessionScenario } from '../scripts/fake-data.js';
import { type FakePortal, startFakePortal } from '../scripts/fake-portal.js';
import { resetDevDb } from '../scripts/reset-dev-db.js';
import { seedFake } from '../scripts/seed-fake.js';

const env = readDevDbEnv({ ...process.env, DB_NAME: 'messenger_notice_test' });
const BEARER = 'dev-fake-bearer-for-notice-test-00000000';
const sessionsFile = path.join(mkdtempSync(path.join(tmpdir(), 'fake-portal-notice-')), 'sessions.json');

let admin: pg.Client;
let portal: FakePortal;
let server: Awaited<ReturnType<typeof buildApp>>;
let db: ReturnType<typeof createDb>;

const S = {
  chair3Shared: { device: '체어 3 PC', note: '체어 3 공용 상태' },
  room1Shared: { device: '진료실 1 PC', note: '진료실 1 공용 상태' },
  chair3PersonA: { device: '체어 3 PC', staff: '진료 스탭 A', role: 'staff', note: '체어 3 개인 로그인(일반 직원)' },
  deskA: { device: '데스크 PC', staff: '직원 A', role: 'desk', note: '데스크 근무자' },
  owner: { device: '원장실 PC', role: 'owner', note: '대표원장' },
  tv: { device: '대기실 TV', note: 'TV' },
} satisfies Record<string, FakeSessionScenario>;

const sessions: Partial<Record<keyof typeof S, FakeSession>> = {};
const as = (k: keyof typeof S) => {
  const s = sessions[k]!;
  return { cookie: [`dco_device=${s.deviceToken}`, s.token ? `dco_session=${s.token}` : null].filter(Boolean).join('; ') };
};

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const api = async (who: keyof typeof S, method: 'GET' | 'POST', url: string, body?: unknown) => {
  const res = await server.inject({
    method,
    url: `/messenger/api${url}`,
    headers: { ...as(who), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Json };
};
const list = async (who: keyof typeof S, archived = false) => (await api(who, 'GET', `/notices${archived ? '?archived=1' : ''}`)).body;
const find = async (who: keyof typeof S, id: string) => ((await list(who)).notices as Json[]).find((n) => n.id === id);

beforeAll(async () => {
  await resetDevDb(env, () => {});
  await seedFake(env, () => {});
  admin = new pg.Client(adminClientConfig(env));
  await admin.connect();
  portal = await startFakePortal({ bearerToken: BEARER, sessionsFile });
  const config = parseConfig({
    NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000', LOG_LEVEL: 'silent',
    DB_HOST: env.host, DB_PORT: String(env.port), DB_NAME: env.database, DB_USER: env.appUser, DB_PASSWORD: env.appPassword,
    PORTAL_INTROSPECT_URL: portal.url, PORTAL_INTROSPECT_TOKEN: BEARER,
  });
  db = createDb(config);
  server = await buildApp({
    config,
    checkDb: () => pingDb(db),
    verifier: new PortalIntrospectVerifier({ url: portal.url, bearerToken: BEARER, backgroundCacheMs: 0 }),
    readDisplayQueue: () => readDisplayQueue(db),
    chat: { store: new ChatStore(db), hub: new ChatHub(), notices: new NoticeStore(db), wsRecheckMs: 60_000 },
  });
  for (const k of Object.keys(S) as (keyof typeof S)[]) sessions[k] = await createFakeSession(env, S[k], { sessionsFile });
});

afterAll(async () => {
  await server?.close();
  await db?.destroy();
  await portal?.close();
  await admin?.end();
});

describe('공지 보기', () => {
  it('시드 공지: 고정, 대표원장, 14대 중 1대(원장실) 확인 — 대기실 TV 는 대상이 아님', async () => {
    const r = await list('chair3Shared');
    expect(r.canWrite).toBe(false);
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0]).toMatchObject({ title: FAKE_NOTICE.title, pinned: true, authorLabel: '대표원장', archivedAt: null, ackedHereAt: null, acks: { acked: 1, total: 14 } });
    expect(r.unacked).toBe(1);
    expect((await list('owner')).notices[0].ackedHereAt).not.toBeNull();
  });

  it('대기실 TV 는 공지를 읽지도 확인하지도 못한다(403)', async () => {
    expect((await api('tv', 'GET', '/notices')).body.error).toBe('display_read_only');
  });
});

describe('공지 올리기 — 원장·데스크 개인 로그인만', () => {
  it('공용 상태·일반 직원 개인 로그인은 403, 표에 아무것도 남지 않음', async () => {
    const before = (await admin.query('SELECT count(*)::int AS n FROM messenger.notice')).rows[0].n;
    for (const who of ['chair3Shared', 'chair3PersonA'] as const) {
      const r = await api(who, 'POST', '/notices', { title: '몰래 공지', body: '내용' });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('notice_write_not_allowed');
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM messenger.notice')).rows[0].n).toBe(before);
  });

  it('데스크가 올리면 작성자는 display_name, 올린 기기(데스크)는 확인한 것으로 — 14대 중 1대', async () => {
    const r = await api('deskA', 'POST', '/notices', { title: '오늘 오후 점심시간 변경', body: '오늘 점심은 13:30~14:30 입니다.' });
    expect(r.status).toBe(201);
    expect(r.body.notice).toMatchObject({ authorLabel: '데스크 직원 A', pinned: false, ackedHereAt: expect.any(String), acks: { acked: 1, total: 14 } });
    const row = (await admin.query('SELECT author_person_id, author_account_id, author_device_id, purge_after FROM messenger.notice WHERE id = $1', [r.body.notice.id])).rows[0];
    expect(row.purge_after).toBeNull(); // 게시 중에는 보관 기한 없음
    expect(row.author_device_id).toBe((await admin.query(`SELECT id FROM core.device WHERE name = '데스크 PC'`)).rows[0].id);
  });

  it('원장이 올리면 작성자 "대표원장", 고정 켜고 올리기', async () => {
    const r = await api('owner', 'POST', '/notices', { title: '감염관리 교육 일정', body: '목요일 18시 감염관리 교육(가짜).', pinned: true });
    expect(r.body.notice).toMatchObject({ authorLabel: '대표원장', pinned: true });
  });

  it('같은 clientId 로 두 번 보내도 한 건(201 → 200, 같은 id)', async () => {
    const clientId = '01900000-0000-7000-8000-0000000c1d11';
    const a = await api('deskA', 'POST', '/notices', { title: '두 번 누름', body: '한 번만', clientId });
    const b = await api('deskA', 'POST', '/notices', { title: '두 번 누름', body: '한 번만', clientId });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.notice.id).toBe(a.body.notice.id);
    await api('deskA', 'POST', `/notices/${a.body.notice.id}/archive`);
  });

  it('전화번호 형태는 422 로 먼저 확인, 확인하고 올리면 기록이 남는다', async () => {
    const first = await api('deskA', 'POST', '/notices', { title: '연락처 안내', body: '대표번호 1588-1234 로 안내' });
    expect(first.status).toBe(422);
    const ok = await api('deskA', 'POST', '/notices', { title: '연락처 안내', body: '대표번호 1588-1234 로 안내', confirmSensitive: true });
    expect(ok.status).toBe(201);
    expect((await admin.query('SELECT sensitive_confirmed FROM messenger.notice WHERE id = $1', [ok.body.notice.id])).rows[0].sensitive_confirmed).toBe(true);
    await api('deskA', 'POST', `/notices/${ok.body.notice.id}/archive`);
  });
});

describe('확인 — 기기 단위, 다른 PC에서 확인하면 숫자 증가', () => {
  let id = '';
  beforeAll(async () => {
    id = (await api('deskA', 'POST', '/notices', { title: '재료 주문 마감', body: '금요일 15시까지 재료 주문 목록을 적어 주세요.' })).body.notice.id;
  });

  it('체어 3·진료실 1에서 확인 → 1 → 2 → 3, 미확인 뱃지는 줄어든다', async () => {
    const before = (await list('chair3Shared')).unacked;
    expect((await find('chair3Shared', id))!.acks).toEqual({ acked: 1, total: 14 });
    const a = await api('chair3Shared', 'POST', `/notices/${id}/ack`);
    expect(a.status).toBe(200);
    expect(a.body.notice).toMatchObject({ acks: { acked: 2, total: 14 }, ackedHereAt: expect.any(String) });
    expect((await list('chair3Shared')).unacked).toBe(before - 1);
    await api('room1Shared', 'POST', `/notices/${id}/ack`);
    expect((await find('deskA', id))!.acks).toEqual({ acked: 3, total: 14 });
  });

  it('같은 기기에서 다시 눌러도 그대로(처음 시각 유지), 같은 체어 3에서 개인 로그인해도 이미 확인됨(기기 단위)', async () => {
    const first = (await find('chair3Shared', id))!.ackedHereAt;
    const again = await api('chair3Shared', 'POST', `/notices/${id}/ack`);
    expect(again.body.notice).toMatchObject({ ackedHereAt: first, acks: { acked: 3 } });
    expect((await find('chair3PersonA', id))!.ackedHereAt).toBe(first);
  });

  it('기기별 확인 표: 자리 14곳(TV 없음), 확인한 3곳만 시각', async () => {
    const r = await api('chair3Shared', 'GET', `/notices/${id}/acks`);
    expect(r.body.places).toHaveLength(14);
    expect(r.body.places.slice(0, 2).map((p: Json) => p.location)).toEqual(['데스크', '원장실']); // 데스크 → 원장실 → 공용 PC
    expect(r.body.places.some((p: Json) => p.location === '대기실')).toBe(false);
    expect(r.body.places.filter((p: Json) => p.ackedAt).map((p: Json) => p.location).sort()).toEqual(['데스크', '진료실 1', '체어 3'].sort());
    expect(r.body.notice.acks).toEqual({ acked: 3, total: 14 });
  });

  it('없는 공지는 404', async () => {
    expect((await api('chair3Shared', 'POST', '/notices/01900000-0000-7000-8000-00000000dead/ack')).status).toBe(404);
    expect((await api('chair3Shared', 'GET', '/notices/01900000-0000-7000-8000-00000000dead/acks')).status).toBe(404);
  });
});

describe('고정·내리기 — 고치지 않고 새로 올린 뒤 옛 공지를 내린다', () => {
  it('고정은 원장·데스크만, 고정한 공지가 맨 위', async () => {
    const n = (await api('deskA', 'POST', '/notices', { title: '고정 시험', body: '맨 위로' })).body.notice;
    expect((await api('chair3Shared', 'POST', `/notices/${n.id}/pin`, { pinned: true })).status).toBe(403);
    expect((await api('deskA', 'POST', `/notices/${n.id}/pin`, { pinned: true })).body.notice.pinned).toBe(true);
    const all = (await list('chair3Shared')).notices as Json[];
    const firstUnpinned = all.findIndex((x) => !x.pinned);
    expect(all.slice(0, firstUnpinned === -1 ? all.length : firstUnpinned).map((x) => x.id)).toContain(n.id);
    expect(all.slice(firstUnpinned).every((x) => !x.pinned)).toBe(true);
    expect((await api('deskA', 'POST', `/notices/${n.id}/pin`, { pinned: false })).body.notice.pinned).toBe(false);
  });

  it('바꿀 내용은 replacesId 로 새로 올리면 옛 공지는 같이 내려가고(1년 보관), 새 공지 확인은 올린 기기 하나부터', async () => {
    const old = (await api('deskA', 'POST', '/notices', { title: '주차 안내', body: '지하 2층만 이용', pinned: true })).body.notice;
    await api('chair3Shared', 'POST', `/notices/${old.id}/ack`);
    const next = await api('deskA', 'POST', '/notices', { title: '주차 안내(바뀜)', body: '지하 1·2층 이용', pinned: true, replacesId: old.id });
    expect(next.status).toBe(201);
    expect(next.body.notice).toMatchObject({ replacesId: old.id, acks: { acked: 1 } });
    const live = ((await list('chair3Shared')).notices as Json[]).map((n) => n.id);
    expect(live).toContain(next.body.notice.id);
    expect(live).not.toContain(old.id);
    const archived = ((await list('chair3Shared', true)).notices as Json[]).find((n) => n.id === old.id)!;
    expect(archived).toMatchObject({ pinned: false, archivedAt: expect.any(String), acks: { acked: 2 } });
    const row = (await admin.query(`SELECT purge_after = archived_at + interval '1 year' AS one_year, archived_by_account_id FROM messenger.notice WHERE id = $1`, [old.id])).rows[0];
    expect(row.one_year).toBe(true);
    expect(row.archived_by_account_id).not.toBeNull();
    // 내린 공지는 확인·고정·다시 대신하기 모두 409, 다시 내리면 그대로(200)
    expect((await api('room1Shared', 'POST', `/notices/${old.id}/ack`)).body.error).toBe('notice_archived');
    expect((await api('deskA', 'POST', `/notices/${old.id}/pin`, { pinned: true })).status).toBe(409);
    expect((await api('deskA', 'POST', '/notices', { title: '또', body: '또', replacesId: old.id })).status).toBe(409);
    expect((await api('deskA', 'POST', `/notices/${old.id}/archive`)).status).toBe(200);
  });

  it('내리기는 원장·데스크만, 공용 상태는 403', async () => {
    const n = (await api('owner', 'POST', '/notices', { title: '내리기 시험', body: '곧 내림' })).body.notice;
    expect((await api('chair3Shared', 'POST', `/notices/${n.id}/archive`)).status).toBe(403);
    const r = await api('owner', 'POST', `/notices/${n.id}/archive`);
    expect(r.body.notice.archivedAt).not.toBeNull();
  });
});

describe('실시간 — 모든 연결에 notice.changed', () => {
  const waitFor = <T>(arr: T[], pred: (x: T) => boolean, ms = 3000) =>
    new Promise<void>((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => (arr.some(pred) ? resolve() : Date.now() - t0 > ms ? reject(new Error('시간 초과')) : setTimeout(tick, 20));
      tick();
    });

  it('데스크가 올리면 체어 3 연결에 알림, 진료실 1이 확인해도 알림', async () => {
    const got: Json[] = [];
    const ws = await server.injectWS('/messenger/api/ws', { headers: as('chair3Shared') }, { onInit: (w) => w.on('message', (d: Buffer) => got.push(JSON.parse(String(d)))) });
    await waitFor(got, (e) => e.type === 'hello');
    const id = (await api('deskA', 'POST', '/notices', { title: '실시간 시험', body: '바로 보여야 함' })).body.notice.id;
    await waitFor(got, (e) => e.type === 'notice.changed' && e.noticeId === id);
    got.length = 0;
    await api('room1Shared', 'POST', `/notices/${id}/ack`);
    await waitFor(got, (e) => e.type === 'notice.changed' && e.noticeId === id);
    ws.terminate();
  });
});

describe('포털 0023 표 규칙 — messenger_app 연결로 직접', () => {
  let app: pg.Client;
  let id = '';
  beforeAll(async () => {
    app = new pg.Client(appClientConfig(env));
    await app.connect();
    id = (await api('deskA', 'POST', '/notices', { title: '규칙 시험', body: '고칠 수 없음' })).body.notice.id;
  });
  afterAll(async () => app?.end());
  const pgCode = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);

  it('제목·내용 고치기는 트리거가 거부(23514), 고정 켜고 끄기는 된다', async () => {
    expect(await pgCode(app.query(`UPDATE messenger.notice SET title = '몰래 고침' WHERE id = $1`, [id]))).toBe('42501'); // 칸 권한부터 없음
    expect(await pgCode(admin.query(`UPDATE messenger.notice SET body = '관리자도 못 고침' WHERE id = $1`, [id]))).toBe('23514'); // 트리거
    expect(await pgCode(app.query(`UPDATE messenger.notice SET pinned = true WHERE id = $1`, [id]))).toBe('ok');
    expect(await pgCode(app.query(`UPDATE messenger.notice SET pinned = false WHERE id = $1`, [id]))).toBe('ok');
  });

  it('created_at·purge_after 는 넣거나 고칠 수 없다(42501)', async () => {
    const dev = (await admin.query(`SELECT id FROM core.device WHERE name = '데스크 PC'`)).rows[0].id;
    const cols = `title, body, author_device_id, author_person_id, author_account_id, author_label`;
    const vals = `'t', 'b', $1, $1, $1, '데스크'`;
    expect(await pgCode(app.query(`INSERT INTO messenger.notice (${cols}, purge_after) VALUES (${vals}, now() + interval '9 years')`, [dev]))).toBe('42501');
    expect(await pgCode(app.query(`INSERT INTO messenger.notice (${cols}, created_at) VALUES (${vals}, now() - interval '1 day')`, [dev]))).toBe('42501');
    expect(await pgCode(app.query(`UPDATE messenger.notice SET purge_after = now() WHERE id = $1`, [id]))).toBe('42501');
  });

  it('내리면 트리거가 고정을 풀고 보관 기한(+1년)을 정한다, 되살리기는 거부(23514)', async () => {
    await app.query(`UPDATE messenger.notice SET pinned = true WHERE id = $1`, [id]);
    await app.query(`UPDATE messenger.notice SET archived_at = now(), archived_by_account_id = author_account_id WHERE id = $1`, [id]);
    const r = (await admin.query(`SELECT pinned, purge_after = archived_at + interval '1 year' AS one_year FROM messenger.notice WHERE id = $1`, [id])).rows[0];
    expect(r).toEqual({ pinned: false, one_year: true });
    expect(await pgCode(app.query(`UPDATE messenger.notice SET archived_at = NULL WHERE id = $1`, [id]))).toBe('23514');
    expect(await pgCode(app.query(`UPDATE messenger.notice SET pinned = true WHERE id = $1`, [id]))).toBe('23514');
  });

  it('확인은 실제 기기만(core.device 외래키 23503), 고치기 권한 없음(42501), acked_at 을 넣으면 42501(늘 DB 시각)', async () => {
    const live = (await api('deskA', 'POST', '/notices', { title: '확인 규칙', body: '외래키' })).body.notice.id;
    expect(await pgCode(app.query(`INSERT INTO messenger.notice_ack (notice_id, device_id) VALUES ($1, '01900000-0000-7000-8000-00000000dead')`, [live]))).toBe('23503');
    expect(await pgCode(app.query(`UPDATE messenger.notice_ack SET acked_at = now() WHERE notice_id = $1`, [live]))).toBe('42501');
    const dev = (await admin.query(`SELECT id FROM core.device WHERE name = '체어 5 PC'`)).rows[0].id;
    expect(await pgCode(app.query(`INSERT INTO messenger.notice_ack (notice_id, device_id, acked_at) VALUES ($1, $2, now() - interval '1 day')`, [live, dev]))).toBe('42501');
    expect((await admin.query(`SELECT count(*)::int AS n FROM messenger.notice_ack WHERE notice_id = $1 AND device_id = $2`, [live, dev])).rows[0].n).toBe(0);
    // 칸을 빼고 넣으면 DB 시각
    const ok = await app.query(`INSERT INTO messenger.notice_ack (notice_id, device_id) VALUES ($1, $2) RETURNING acked_at, now() AS db_now`, [live, dev]);
    expect(ok.rows[0].acked_at.getTime()).toBe(ok.rows[0].db_now.getTime());
  });

  it('앱이 보낸 archived_at(미래·과거)은 트리거가 DB 시각(now())으로 덮어쓰고, 보관 기한은 그 시각 + 1년', async () => {
    for (const sent of [`now() + interval '10 years'`, `now() - interval '5 years'`]) {
      const n = (await api('deskA', 'POST', '/notices', { title: '시각 시험', body: sent })).body.notice.id;
      await app.query('BEGIN');
      try {
        const t = (await app.query('SELECT now() AS t')).rows[0].t as Date; // 트랜잭션 안 now() 는 같은 값
        await app.query(`UPDATE messenger.notice SET archived_at = ${sent}, archived_by_account_id = author_account_id WHERE id = $1`, [n]);
        const r = (await app.query(`SELECT archived_at, purge_after = archived_at + interval '1 year' AS one_year FROM messenger.notice WHERE id = $1`, [n])).rows[0];
        expect(r.archived_at.getTime()).toBe(t.getTime());
        expect(r.one_year).toBe(true);
        await app.query('COMMIT');
      } catch (e) {
        await app.query('ROLLBACK');
        throw e;
      }
    }
  });

  it('메신저 API 로 내린 시각도 DB 시각(서버 시계가 아님)', async () => {
    const n = (await api('deskA', 'POST', '/notices', { title: 'API 내리기 시각', body: 'DB now()' })).body.notice.id;
    await api('deskA', 'POST', `/notices/${n}/archive`);
    const r = (await admin.query(`SELECT abs(extract(epoch FROM now() - archived_at)) < 5 AS near, purge_after = archived_at + interval '1 year' AS one_year FROM messenger.notice WHERE id = $1`, [n])).rows[0];
    expect(r).toEqual({ near: true, one_year: true });
  });

  it('게시 중·보존 중(기한 남음) 공지 DELETE 는 오류 없이 0행(RLS), 행은 그대로', async () => {
    const live = (await api('deskA', 'POST', '/notices', { title: '게시 중', body: '지우면 안 됨' })).body.notice.id;
    const kept = (await api('deskA', 'POST', '/notices', { title: '보존 중', body: '내린 뒤 1년 안' })).body.notice.id;
    await api('deskA', 'POST', `/notices/${kept}/archive`);
    for (const target of [live, kept]) {
      const del = await app.query(`DELETE FROM messenger.notice WHERE id = $1`, [target]);
      expect(del.rowCount).toBe(0);
    }
    expect((await app.query(`DELETE FROM messenger.notice WHERE id = ANY($1::uuid[]) RETURNING id`, [[live, kept]])).rowCount).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM messenger.notice WHERE id = ANY($1::uuid[])`, [[live, kept]])).rows[0].n).toBe(2);
  });

  it('대체된 옛 공지를 보관 기한 뒤 지우면 새 공지의 replaces_id 는 NULL(ON DELETE SET NULL — 트리거 예외), 새 공지는 남는다', async () => {
    const old = (await api('deskA', 'POST', '/notices', { title: '옛 안내', body: '곧 대체됨' })).body.notice.id;
    const next = (await api('deskA', 'POST', '/notices', { title: '새 안내', body: '옛 안내를 대신함', replacesId: old })).body.notice;
    expect(next.replacesId).toBe(old);
    await admin.query('BEGIN'); // 시각 옮기기·지우기 모두 되돌린다(다른 시험의 '기한 지난 공지' 수에 영향 없게)
    try {
      await admin.query(`ALTER TABLE messenger.notice DISABLE TRIGGER notice_guard`);
      await admin.query(
        `UPDATE messenger.notice SET created_at = now() - interval '2 years', archived_at = now() - interval '13 months',
                purge_after = now() - interval '1 month' WHERE id = $1`,
        [old],
      );
      await admin.query(`ALTER TABLE messenger.notice ENABLE TRIGGER notice_guard`);
      await admin.query('SET LOCAL ROLE messenger_app'); // M11 과 같은 역할·조건(RLS 적용)
      const del = await admin.query(`DELETE FROM messenger.notice WHERE purge_after <= now() AND id = $1 RETURNING id`, [old]);
      expect(del.rows.map((r) => r.id)).toEqual([old]);
      const r = (await admin.query(`SELECT replaces_id, title, archived_at FROM messenger.notice WHERE id = $1`, [next.id])).rows[0];
      expect(r).toEqual({ replaces_id: null, title: '새 안내', archived_at: null });
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  it('replaces_id = id(자기 자신을 대신)는 23514, id 바꾸기는 거부(앱 42501, 관리자도 트리거 23514)', async () => {
    const dev = (await admin.query(`SELECT id FROM core.device WHERE name = '데스크 PC'`)).rows[0].id;
    const self = '01900000-0000-7000-8000-0000000005e1';
    expect(
      await pgCode(app.query(
        `INSERT INTO messenger.notice (id, title, body, author_device_id, author_person_id, author_account_id, author_label, replaces_id)
         VALUES ($1, '자기 자신', '대신', $2, $2, $2, '데스크', $1)`, [self, dev])),
    ).toBe('23514');
    const n = (await api('deskA', 'POST', '/notices', { title: 'id 시험', body: 'id 는 그대로' })).body.notice.id;
    expect(await pgCode(app.query(`UPDATE messenger.notice SET id = $2 WHERE id = $1`, [n, '01900000-0000-7000-8000-0000000005e2']))).toBe('42501');
    expect(await pgCode(admin.query(`UPDATE messenger.notice SET id = $2 WHERE id = $1`, [n, '01900000-0000-7000-8000-0000000005e2']))).toBe('23514');
    expect(await pgCode(admin.query(`UPDATE messenger.notice SET replaces_id = id WHERE id = $1`, [n]))).toBe('23514');
  });

  it('M11 지우기 조건(purge_after <= now())은 게시 중(NULL)·기한 남은 공지를 건너뛴다', async () => {
    const expired = (await api('deskA', 'POST', '/notices', { title: '오래된 공지', body: '1년 지남' })).body.notice.id;
    await admin.query(`ALTER TABLE messenger.notice DISABLE TRIGGER notice_guard`); // 시험용으로 시각만 옮긴다
    try {
      await admin.query(
        `UPDATE messenger.notice SET created_at = now() - interval '2 years', archived_at = now() - interval '13 months',
                archived_by_account_id = author_account_id, pinned = false, purge_after = now() - interval '1 month' WHERE id = $1`,
        [expired],
      );
    } finally {
      await admin.query(`ALTER TABLE messenger.notice ENABLE TRIGGER notice_guard`);
    }
    await app.query('BEGIN');
    try {
      const del = await app.query(`DELETE FROM messenger.notice WHERE purge_after <= now() RETURNING id`);
      expect(del.rows.map((r) => r.id)).toEqual([expired]);
      expect((await app.query(`SELECT count(*)::int AS n FROM messenger.notice_ack WHERE notice_id = $1`, [expired])).rows[0].n).toBe(0); // 확인 기록도 같이
    } finally {
      await app.query('ROLLBACK');
    }
  });
});
