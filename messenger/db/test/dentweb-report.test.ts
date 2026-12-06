// 덴트웹 원장 보고 — 실제 DB(포털 0016 system_notice) + 가짜 포털.
// 이름·전화는 가짜. messenger_dentweb_test 를 새로 만든다.
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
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
import { isOwnerDelivery } from '../../apps/server/src/dentweb/access.js';
import { PgDentwebStore } from '../../apps/server/src/dentweb/store.js';
import { NoticeStore } from '../../apps/server/src/notice/store.js';
import { adminClientConfig, readDevDbEnv } from '../scripts/dev-env.js';
import { createFakeSession, type FakeSession } from '../scripts/dev-session.js';
import type { FakeSessionScenario } from '../scripts/fake-data.js';
import { type FakePortal, startFakePortal } from '../scripts/fake-portal.js';
import { resetDevDb } from '../scripts/reset-dev-db.js';
import { seedFake } from '../scripts/seed-fake.js';

const env = readDevDbEnv({ ...process.env, DB_NAME: 'messenger_dentweb_test' });
const BEARER = 'dev-fake-bearer-for-dentweb-test-000000';
const INGRESS = 'dentweb-test-ingress-token-00000000';
const PHONE = '010-0000-1111';
const NAME = '김민수';
const LEGACY_PHONE = '010-2222-3333';
/** varchar(300) 본문 칸보다 긴 가짜 명단. 잘리면 이 시험이 실패한다. */
const TEXT = [
  `${NAME} ${PHONE} 리콜 (가짜)`,
  ...Array.from({ length: 25 }, (_, i) => `가짜${i} 010-0000-${2000 + i}`),
].join('\n');
const require = createRequire(import.meta.url);
const WebSocket = require('ws') as new (url: string, opts: { headers: Record<string, string> }) => {
  on(event: 'message', cb: (data: Buffer) => void): void;
  on(event: 'error', cb: (err: Error) => void): void;
  close(): void;
};
const sessionsFile = path.join(mkdtempSync(path.join(tmpdir(), 'fake-portal-dentweb-')), 'sessions.json');

let admin: pg.Client;
let portal: FakePortal;
let server: Awaited<ReturnType<typeof buildApp>>;
let db: ReturnType<typeof createDb>;
let port = 0;

const S = {
  deskA: { device: '데스크 PC', staff: '직원 A', role: 'desk', note: '데스크' },
  owner: { device: '원장실 PC', role: 'owner', note: '대표원장' },
  chair3PersonA: { device: '체어 3 PC', staff: '진료 스탭 A', role: 'staff', note: '직원' },
  chair3Shared: { device: '체어 3 PC', note: '체어 3 공용' },
  tv: { device: '대기실 TV', note: 'TV' },
} satisfies Record<string, FakeSessionScenario>;

const sessions: Partial<Record<keyof typeof S, FakeSession>> = {};
const as = (k: keyof typeof S) => {
  const s = sessions[k]!;
  return { cookie: [`dco_device=${s.deviceToken}`, s.token ? `dco_session=${s.token}` : null].filter(Boolean).join('; ') };
};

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
    DENTWEB_INGRESS_TOKEN: INGRESS,
  });
  db = createDb(config);
  const hub = new ChatHub();
  server = await buildApp({
    config,
    checkDb: () => pingDb(db),
    verifier: new PortalIntrospectVerifier({ url: portal.url, bearerToken: BEARER, backgroundCacheMs: 0 }),
    readDisplayQueue: () => readDisplayQueue(db),
    chat: { store: new ChatStore(db), hub, notices: new NoticeStore(db), wsRecheckMs: 60_000 },
    dentweb: {
      store: new PgDentwebStore(db),
      token: INGRESS,
      notify: (event) => hub.sendWhere((s) => isOwnerDelivery(s.viewer), event),
    },
  });
  for (const k of Object.keys(S) as (keyof typeof S)[]) sessions[k] = await createFakeSession(env, S[k], { sessionsFile });
  await server.listen({ host: '127.0.0.1', port: 0 });
  const addr = server.server.address();
  if (!addr || typeof addr === 'string') throw new Error('시험 서버 포트를 열지 못했습니다.');
  port = addr.port;
});

afterAll(async () => {
  await server?.close();
  await db?.destroy();
  await portal?.close();
  await admin?.end();
});

const ingress = (body: unknown) =>
  server.inject({
    method: 'POST',
    url: '/messenger/api/internal/dentweb/reports',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${INGRESS}` },
    payload: JSON.stringify(body),
  });

function openSocket(cookie: string) {
  const msgs: { type?: string; title?: string; link?: string; text?: string }[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/messenger/api/ws`, { headers: { cookie } });
  ws.on('message', (data) => msgs.push(JSON.parse(String(data))));
  return { ws, msgs };
}

const waitFor = async (pred: () => boolean) => {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > 2000) throw new Error('소켓 알림을 받지 못했습니다.');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('덴트웹 보고는 원장만, 전문은 잘리지 않음', () => {
  const payload = { kind: 'recall', external_id: 'fake-recall-2026-11-08', text: TEXT, recipients: ['owner'] };
  const link = '/reports/?kind=recall&id=fake-recall-2026-11-08';

  it('저장·재시도·다른 내용·원장 조회·그 밖 거부·대화 검색에 없음', async () => {
    expect(TEXT.length).toBeGreaterThan(300);
    const ownerSock = openSocket(as('owner').cookie);
    const deskSock = openSocket(as('deskA').cookie);
    await waitFor(() => ownerSock.msgs.some((m) => m.type === 'hello') && deskSock.msgs.some((m) => m.type === 'hello'));

    const created = await ingress(payload);
    expect(created.statusCode).toBe(201);
    const id = created.json().id as string;
    await waitFor(() => ownerSock.msgs.some((m) => m.type === 'dentweb.report'));
    const notice = ownerSock.msgs.find((m) => m.type === 'dentweb.report');
    expect(notice).toEqual({ type: 'dentweb.report', id, kind: 'recall', title: '덴트웹 리콜 명단', link });
    expect(JSON.stringify(notice)).not.toContain(PHONE);
    expect(JSON.stringify(notice)).not.toContain(NAME);
    expect(notice).not.toHaveProperty('text');
    await new Promise((r) => setTimeout(r, 50));
    expect(deskSock.msgs.some((m) => m.type === 'dentweb.report')).toBe(false);
    expect(JSON.stringify(deskSock.msgs)).not.toContain(PHONE);
    ownerSock.ws.close();
    deskSock.ws.close();

    const again = await ingress(payload);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ id, duplicate: true });
    expect((await ingress({ ...payload, text: `${TEXT}\n다른 내용` })).statusCode).toBe(409);
    expect((await ingress({ ...payload, external_id: 'fake-recall-desk', recipients: ['desk'] })).statusCode).toBe(403);
    const tooLong = await ingress({ ...payload, external_id: 'fake-too-long', text: `${TEXT}${'가'.repeat(20_001)}` });
    expect(tooLong.statusCode).toBe(413);
    expect(tooLong.body).not.toContain(PHONE);

    const owner = await server.inject({ url: '/messenger/api/dentweb/reports', headers: as('owner') });
    expect(owner.statusCode).toBe(200);
    expect(owner.json().reports.map((r: { id: string }) => r.id)).toContain(id);
    const mine = owner.json().reports.find((r: { id: string }) => r.id === id);
    expect(mine).toMatchObject({ id, text: TEXT, link });
    expect(mine.text).toBe(TEXT);
    expect(mine.link).not.toContain('source=');
    expect(mine.link).not.toContain(PHONE);
    expect(mine.link).not.toContain(NAME);

    const legacy = await admin.query<{ id: string }>(
      `INSERT INTO messenger.system_notice (source, external_id, kind, level, title, body, target_type, target_value)
       VALUES ('office', 'legacy-fake-1', 'low_stock', 1, '재고 알림', $1::text, 'role', jsonb_build_object('role','owner','text',$1::text))
       RETURNING id::text`,
      [`레거시 ${LEGACY_PHONE}`],
    );
    const legacyId = legacy.rows[0]!.id;
    const ownerAgain = await server.inject({ url: '/messenger/api/dentweb/reports', headers: as('owner') });
    expect(ownerAgain.body).not.toContain(LEGACY_PHONE);
    expect(ownerAgain.body).not.toContain('재고 알림');
    const legacyGet = await server.inject({ url: `/messenger/api/dentweb/reports/${legacyId}`, headers: as('owner') });
    expect(legacyGet.statusCode).toBe(404);
    expect(legacyGet.body).not.toContain(LEGACY_PHONE);

    for (const who of ['deskA', 'chair3PersonA', 'chair3Shared', 'tv'] as const) {
      const list = await server.inject({ url: '/messenger/api/dentweb/reports', headers: as(who) });
      const res = await server.inject({ url: `/messenger/api/dentweb/reports/${id}`, headers: as(who) });
      expect(list.statusCode, `${who} list`).toBe(403);
      expect(res.statusCode, who).toBe(403);
      expect(list.body + res.body).not.toContain(PHONE);
      expect(list.body + res.body).not.toContain(NAME);
      expect(list.body + res.body).not.toContain(LEGACY_PHONE);
    }

    const row = (await admin.query(
      `SELECT source, title, body, link, target_type, target_value->>'role' AS role, char_length(target_value->>'text') AS n
         FROM messenger.system_notice WHERE external_id = 'fake-recall-2026-11-08'`,
    )).rows[0];
    expect(row).toMatchObject({ source: 'dentweb', title: '덴트웹 리콜 명단', body: '원장 화면에서 확인', target_type: 'role', role: 'owner', link });
    expect(Number(row.n)).toBe(TEXT.length);
    expect(row.body).not.toContain(PHONE);
    expect((await admin.query(`SELECT count(*)::int AS n FROM messenger.system_notice WHERE external_id = 'fake-too-long'`)).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM messenger.message WHERE body LIKE $1 OR body LIKE $2`, [`%${PHONE}%`, `%${LEGACY_PHONE}%`])).rows[0].n).toBe(0);

    for (const who of ['owner', 'deskA'] as const) {
      const search = await server.inject({ url: `/messenger/api/search?q=${encodeURIComponent(PHONE)}`, headers: as(who) });
      expect(search.statusCode, who).toBe(200);
      expect(search.body).not.toContain(PHONE);
      expect(search.body).not.toContain(NAME);
      expect(search.body).not.toContain(LEGACY_PHONE);
    }

    const fresh = createDb(parseConfig({
      NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000', LOG_LEVEL: 'silent',
      DB_HOST: env.host, DB_PORT: String(env.port), DB_NAME: env.database, DB_USER: env.appUser, DB_PASSWORD: env.appPassword,
      PORTAL_INTROSPECT_URL: portal.url, PORTAL_INTROSPECT_TOKEN: BEARER,
    }));
    try {
      expect((await new PgDentwebStore(fresh).get(id))?.text).toBe(TEXT);
    } finally {
      await fresh.destroy();
    }
  });

  it('동시에 같은 번호를 넣어도 한 행', async () => {
    const body = { kind: 'daily', external_id: 'fake-daily-race', text: '일일 요약 (가짜)', recipients: ['owner'] };
    const res = await Promise.all([ingress(body), ingress(body), ingress(body), ingress(body)]);
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(res.every((r) => r.statusCode === 201 || r.statusCode === 200)).toBe(true);
    expect(new Set(res.map((r) => r.json().id)).size).toBe(1);
    const saved = (await admin.query(`SELECT count(*)::int AS n, max(target_value->>'text') AS text FROM messenger.system_notice WHERE source = 'dentweb' AND external_id = 'fake-daily-race'`)).rows[0];
    expect(saved.n).toBe(1);
    expect(saved.text).toBe('일일 요약 (가짜)');
  });
});
