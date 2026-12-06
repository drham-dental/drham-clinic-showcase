// M2 채널·메시지 통합 시험: 메신저 서버 → 가짜 포털(introspect, HTTP) + 실제 DB(포털 사본 0001~0023, M2 표는 0021/0022).
// 원장님 요구(2026-10-24 22:13~22:14): 자리끼리 메시지, 개인 아이디 → 자리, 공용 상태는 자기 자리·장소/팀 대화방만,
// 직원 1:1 은 개인 로그인 때만, 보낸 사람은 공용이면 자리 이름·개인이면 이름, 원장실 로그아웃 중 받은 메시지는 다음 로그인 때.
// 이름 표시(원장님 2026-10-25, 포털 0022): 사람 목록 display_name 을 그대로 — '데스크 직원 A'(자동 접두어)·'팀장 진료 스탭 A'·'보존과 원장'·'대표원장'.
// 모든 데이터는 가짜. messenger_chat_test DB를 새로 만들어 쓴다.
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
import { adminClientConfig, appClientConfig, readDevDbEnv } from '../scripts/dev-env.js';
import { createFakeSession, type FakeSession } from '../scripts/dev-session.js';
import type { FakeSessionScenario } from '../scripts/fake-data.js';
import { type FakePortal, startFakePortal } from '../scripts/fake-portal.js';
import { resetDevDb } from '../scripts/reset-dev-db.js';
import { seedFake } from '../scripts/seed-fake.js';

const env = readDevDbEnv({ ...process.env, DB_NAME: 'messenger_chat_test' });
const BEARER = 'dev-fake-bearer-for-chat-test-0000000000';
const sessionsFile = path.join(mkdtempSync(path.join(tmpdir(), 'fake-portal-chat-')), 'sessions.json');

let admin: pg.Client;
let portal: FakePortal;
let server: Awaited<ReturnType<typeof buildApp>>;
let db: ReturnType<typeof createDb>;
let hub: ChatHub;

const S = {
  chair3Shared: { device: '체어 3 PC', note: '체어 3 공용 상태' },
  room1Shared: { device: '진료실 1 PC', note: '진료실 1 공용 상태' },
  chair3PersonA: { device: '체어 3 PC', staff: '진료 스탭 A', role: 'staff', note: '체어 3 개인 로그인' },
  deskA: { device: '데스크 PC', staff: '직원 A', role: 'desk', note: '직원 A(데스크)' },
  deskB: { device: '데스크 PC', staff: '직원 B', role: 'desk', note: '직원 B(데스크)' },
  // 직원 기록 없는 원장 계정(포털 이름 null → 대표원장)
  owner: { device: '원장실 PC', role: 'owner', note: '대표원장' },
  // 두 번째 원장(보존과) — 직원 PIN 계정, 표시 이름 '보존과 원장'
  ownerB: { device: '원장실 PC', staff: '원장 B (가짜)', role: 'staff', note: '보존과 원장' },
  tv: { device: '대기실 TV', note: 'TV' },
} satisfies Record<string, FakeSessionScenario>;

const sessions: Partial<Record<keyof typeof S, FakeSession>> = {};
const as = (k: keyof typeof S) => {
  const s = sessions[k]!;
  return { cookie: [`dco_device=${s.deviceToken}`, s.token ? `dco_session=${s.token}` : null].filter(Boolean).join('; ') };
};

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const api = async (who: keyof typeof S, method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown) => {
  const res = await server.inject({
    method,
    url: `/messenger/api${url}`,
    headers: { ...as(who), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Json };
};

let places: Json[] = [];
const placeId = (location: string) => places.find((p) => p.location === location)!.deviceId as string;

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
  hub = new ChatHub();
  server = await buildApp({
    config,
    checkDb: () => pingDb(db),
    verifier: new PortalIntrospectVerifier({ url: portal.url, bearerToken: BEARER, backgroundCacheMs: 0 }),
    readDisplayQueue: () => readDisplayQueue(db),
    chat: { store: new ChatStore(db), hub, wsRecheckMs: 200 },
  });
  for (const k of Object.keys(S) as (keyof typeof S)[]) sessions[k] = await createFakeSession(env, S[k], { sessionsFile });
  places = (await api('chair3Shared', 'GET', '/places')).body.places;
});

afterAll(async () => {
  await server?.close();
  await db?.destroy();
  await portal?.close();
  await admin?.end();
});

describe('자리 목록 — messenger.v_place_directory 에서만', () => {
  it('자리(station·desk·owner)만, 받는 쪽 키는 device_id, 자기 자리 표시', async () => {
    expect(places.map((p) => p.location).sort()).toEqual(
      ['기공실', '데스크', '상담실', '원장실', '진료실 1', '진료실 2', '진료실 3', '체어 1', '체어 2', '체어 3', '체어 4', '체어 5', '체어 6', '체어 7'].sort(),
    );
    expect(places.every((p) => /^[0-9a-f-]{36}$/.test(p.deviceId))).toBe(true);
    expect(places.find((p) => p.location === '체어 3')!.isSelf).toBe(true);
    expect(places.some((p) => p.location === '대기실')).toBe(false);
  });

  it('직원 목록은 개인 로그인만(공용 상태 403), 자기 자신은 빠짐, 0022 표시 이름(display_name) 순', async () => {
    expect((await api('chair3Shared', 'GET', '/people')).status).toBe(403);
    const people = (await api('deskA', 'GET', '/people')).body.people as Json[];
    const strip = ({ personId, ...rest }: Json) => (expect(personId).toMatch(/^[0-9a-f-]{36}$/), rest);
    // 0022 뷰: 재직 중이고 쓰는 계정이 있는 직원 8명 + 직원 기록 없는 원장 계정 1 = 9, − 자기 자신(직원 A) = 8. 직종은 기본 숨김(null)
    expect(people.map(strip).sort((a, b) => a.displayName.localeCompare(b.displayName))).toEqual(
      [
        { name: '대표원장', displayPrefix: null, displayName: '대표원장', jobTitle: null },
        { name: '원장 B (가짜)', displayPrefix: null, displayName: '보존과 원장', jobTitle: null },
        { name: '직원 B', displayPrefix: '데스크', displayName: '데스크 직원 B', jobTitle: null },
        { name: '진료 스탭 A', displayPrefix: '팀장', displayName: '팀장 진료 스탭 A', jobTitle: null },
        { name: '진료 스탭 B', displayPrefix: null, displayName: '진료 스탭 B', jobTitle: null },
        { name: '진료 스탭 C', displayPrefix: null, displayName: '진료 스탭 C', jobTitle: null },
        { name: '기공사 A', displayPrefix: null, displayName: '기공사 A', jobTitle: null },
        { name: '아르바이트 A', displayPrefix: null, displayName: '아르바이트 A', jobTitle: null },
      ].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    );
    expect(people.map((p) => p.name)).not.toContain('퇴사 직원 A');
    // 정렬은 DB 의 display_name 순(뷰·서버 모두 ORDER BY display_name)
    const dbOrder = (await admin.query(`SELECT display_name FROM messenger.v_person_directory WHERE name <> '직원 A' ORDER BY display_name, person_id`)).rows.map((r) => r.display_name);
    expect(people.map((p) => p.displayName)).toEqual(dbOrder);
  });
});

describe('채널(팀·장소 대화방)', () => {
  it('공용 체어 3: 구성원인 채널만(기공실 없음)', async () => {
    const list = (await api('chair3Shared', 'GET', '/conversations')).body.conversations as Json[];
    expect(list.filter((c) => c.kind === 'channel').map((c) => c.channel.key)).toEqual(['notice', 'desk', 'clinic']);
  });

  it('공지 채널은 원장·데스크 개인 로그인만 쓸 수 있다', async () => {
    const notice = ((await api('chair3Shared', 'GET', '/conversations')).body.conversations as Json[]).find((c) => c.channel?.key === 'notice')!;
    expect(notice.channel.canPost).toBe(false);
    const denied = await api('chair3Shared', 'POST', `/conversations/${notice.id}/messages`, { body: '공지 시험' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('post_not_allowed');
    expect((await api('deskA', 'POST', `/conversations/${notice.id}/messages`, { body: '10/23(금) 오후 휴진(가짜 공지)' })).status).toBe(201);
  });

  it('구성원이 아닌 채널은 id 를 알아도 404', async () => {
    const lab = ((await api('owner', 'GET', '/conversations')).body.conversations as Json[]).find((c) => c.channel?.key === 'lab')!;
    expect((await api('chair3Shared', 'GET', `/conversations/${lab.id}/messages`)).status).toBe(404);
    expect((await api('chair3Shared', 'POST', `/conversations/${lab.id}/messages`, { body: '몰래' })).status).toBe(404);
  });
});

describe('자리 ↔ 자리, 사람 → 자리', () => {
  it('공용 체어 3 → 데스크: 보낸 사람은 자리 이름, 데스크 근무자가 보고 이름으로 답한다', async () => {
    const open = await api('chair3Shared', 'POST', '/conversations/place', { toDeviceId: placeId('데스크') });
    expect(open.status).toBe(201);
    const sent = await api('chair3Shared', 'POST', `/conversations/${open.body.conversationId}/messages`, { body: '체어3 진료 끝났습니다. 수납 안내 부탁드려요.' });
    expect(sent.status).toBe(201);
    expect(sent.body.message).toMatchObject({ senderKind: 'place', senderLabel: '체어 3', mine: true, deletable: true });

    const deskList = (await api('deskA', 'GET', '/conversations')).body.conversations as Json[];
    const conv = deskList.find((c) => c.id === open.body.conversationId)!;
    expect(conv).toMatchObject({ kind: 'place', title: '체어 3', peer: { kind: 'place', label: '체어 3' }, unread: 1 });

    const reply = await api('deskA', 'POST', `/conversations/${conv.id}/messages`, { body: '네, 바로 안내하겠습니다.' });
    expect(reply.body.message).toMatchObject({ senderKind: 'person', senderLabel: '데스크 직원 A' });
    const seen = (await api('chair3Shared', 'GET', `/conversations/${conv.id}/messages`)).body.messages as Json[];
    expect(seen.map((m) => [m.senderLabel, m.mine])).toEqual([['체어 3', true], ['데스크 직원 A', false]]);
  });

  it('같은 두 자리 사이 대화방은 하나(어느 쪽에서 열어도)', async () => {
    const a = await api('chair3Shared', 'POST', '/conversations/place', { toDeviceId: placeId('데스크') });
    const b = await api('deskA', 'POST', '/conversations/place', { toDeviceId: placeId('체어 3'), as: 'place' });
    expect(b.body.conversationId).toBe(a.body.conversationId);
  });

  it('개인 아이디(직원 A, 표시 "데스크 직원 A") → 체어 2: 체어 2 자리에서 보이고, 같은 데스크 PC의 다른 직원(B)에게는 안 보인다', async () => {
    const open = await api('deskA', 'POST', '/conversations/place', { toDeviceId: placeId('체어 2') });
    await api('deskA', 'POST', `/conversations/${open.body.conversationId}/messages`, { body: '체어2 환자 입실 안내드립니다.' });
    const chair2 = await createFakeSession(env, { device: '체어 2 PC', note: '' }, { sessionsFile });
    const list = await server.inject({ url: '/messenger/api/conversations', headers: { cookie: `dco_device=${chair2.deviceToken}` } });
    expect((list.json().conversations as Json[]).find((c) => c.id === open.body.conversationId)).toMatchObject({ title: '데스크 직원 A', unread: 1 });
    const deskB = (await api('deskB', 'GET', '/conversations')).body.conversations as Json[];
    expect(deskB.some((c) => c.id === open.body.conversationId)).toBe(false);
    expect((await api('deskB', 'GET', `/conversations/${open.body.conversationId}/messages`)).status).toBe(404);
  });

  it('자기 자리로는 보낼 수 없고, 자리가 아닌 기기(TV)로도 보낼 수 없다', async () => {
    expect((await api('chair3Shared', 'POST', '/conversations/place', { toDeviceId: placeId('체어 3') })).body.error).toBe('same_place');
    const tvId = (await admin.query(`SELECT id FROM core.device WHERE name = '대기실 TV'`)).rows[0].id;
    expect((await api('chair3Shared', 'POST', '/conversations/place', { toDeviceId: tvId })).status).toBe(404);
  });

  it('원장실이 로그아웃 중 받은 메시지는 다음 로그인 때 보인다(안 읽음 1 → 읽음)', async () => {
    const open = await api('room1Shared', 'POST', '/conversations/place', { toDeviceId: placeId('원장실') });
    await api('room1Shared', 'POST', `/conversations/${open.body.conversationId}/messages`, { body: '원장님 체크 부탁드립니다(진료실 1).' });
    // 원장실 PC는 공용 기기가 아니라 로그인 없이는 아무것도 볼 수 없다
    const ownerDevice = await createFakeSession(env, { device: '원장실 PC', note: '' }, { sessionsFile });
    expect((await server.inject({ url: '/messenger/api/conversations', headers: { cookie: `dco_device=${ownerDevice.deviceToken}` } })).statusCode).toBe(401);
    // 다음 로그인
    const list = (await api('owner', 'GET', '/conversations')).body.conversations as Json[];
    const conv = list.find((c) => c.id === open.body.conversationId)!;
    expect(conv).toMatchObject({ title: '진료실 1', unread: 1, lastMessage: { senderLabel: '진료실 1' } });
    expect((await api('owner', 'POST', `/conversations/${conv.id}/read`)).status).toBe(204);
    expect(((await api('owner', 'GET', '/conversations')).body.conversations as Json[]).find((c) => c.id === conv.id)!.unread).toBe(0);
  });
});

describe('직원 1:1 — 개인 로그인 때만', () => {
  let convId = '';
  it('직원 A → 진료 스탭 A: 체어 3에서 개인 로그인한 진료 스탭 A가 본다(1:1 제목·보낸 사람 = 상대의 display_name)', async () => {
    const target = ((await api('deskA', 'GET', '/people')).body.people as Json[]).find((p) => p.name === '진료 스탭 A')!;
    const open = await api('deskA', 'POST', '/conversations/direct', { toPersonId: target.personId });
    convId = open.body.conversationId;
    await api('deskA', 'POST', `/conversations/${convId}/messages`, { body: '오후 2시 신환 두 분 차트 미리 출력해 주세요.' });
    const list = (await api('chair3PersonA', 'GET', '/conversations')).body.conversations as Json[];
    expect(list.find((c) => c.id === convId)).toMatchObject({ kind: 'direct', title: '데스크 직원 A', unread: 1, lastMessage: { senderLabel: '데스크 직원 A' } });
    // 반대쪽에서 보면 제목은 '팀장 진료 스탭 A', 답장의 보낸 사람도 display_name
    const deskList = (await api('deskA', 'GET', '/conversations')).body.conversations as Json[];
    expect(deskList.find((c) => c.id === convId)).toMatchObject({ title: '팀장 진료 스탭 A', peer: { kind: 'person', label: '팀장 진료 스탭 A' } });
    const reply = await api('chair3PersonA', 'POST', `/conversations/${convId}/messages`, { body: '네, 출력해 두겠습니다.' });
    expect(reply.body.message).toMatchObject({ senderKind: 'person', senderLabel: '팀장 진료 스탭 A' });
  });

  it('원장님 두 분: 직원 기록 없는 원장 계정은 "대표원장", 보존과 원장은 표시 이름으로 보내고 1:1 제목도 같다', async () => {
    const people = (await api('owner', 'GET', '/people')).body.people as Json[];
    const ownerB = people.find((p) => p.displayName === '보존과 원장')!;
    expect(ownerB).toMatchObject({ name: '원장 B (가짜)', displayPrefix: null, jobTitle: null });
    expect(people.some((p) => p.displayName === '대표원장')).toBe(false); // 자기 자신은 빠짐
    const open = await api('owner', 'POST', '/conversations/direct', { toPersonId: ownerB.personId });
    const sent = await api('owner', 'POST', `/conversations/${open.body.conversationId}/messages`, { body: '오늘 오후 수술 일정 확인 부탁드립니다.' });
    expect(sent.body.message).toMatchObject({ senderKind: 'person', senderLabel: '대표원장' });
    const ownerList = (await api('owner', 'GET', '/conversations')).body.conversations as Json[];
    expect(ownerList.find((c) => c.id === open.body.conversationId)).toMatchObject({ title: '보존과 원장' });
    const bList = (await api('ownerB', 'GET', '/conversations')).body.conversations as Json[];
    expect(bList.find((c) => c.id === open.body.conversationId)).toMatchObject({ title: '대표원장', unread: 1 });
    const reply = await api('ownerB', 'POST', `/conversations/${open.body.conversationId}/messages`, { body: '네, 확인했습니다.' });
    expect(reply.body.message).toMatchObject({ senderLabel: '보존과 원장' });
    // DB 에도 보낼 때의 표시 이름이 남는다(sender_label 스냅숏)
    const labels = (await admin.query(`SELECT sender_label FROM messenger.message WHERE conversation_id = $1 ORDER BY created_at`, [open.body.conversationId])).rows.map((r) => r.sender_label);
    expect(labels).toEqual(['대표원장', '보존과 원장']);
  });

  it('같은 체어 3 이라도 공용 상태에서는 1:1 이 보이지 않는다(목록·주소 모두)', async () => {
    const list = (await api('chair3Shared', 'GET', '/conversations')).body.conversations as Json[];
    expect(list.some((c) => c.kind === 'direct')).toBe(false);
    expect((await api('chair3Shared', 'GET', `/conversations/${convId}/messages`)).status).toBe(404);
    const msgId = ((await api('deskA', 'GET', `/conversations/${convId}/messages`)).body.messages as Json[])[0]!.id;
    expect((await api('chair3Shared', 'GET', `/messages/${msgId}`)).status).toBe(404);
  });

  it('공용 상태에서는 1:1 을 열 수 없다', async () => {
    const r = await api('chair3Shared', 'POST', '/conversations/direct', { toPersonId: '01900000-0000-7000-8000-000000000000' });
    expect(r.status).toBe(403);
  });

  it('체어 3 개인 로그인은 체어 3 자리 대화도 본다(자리 메시지는 그 자리 기기에서)', async () => {
    const list = (await api('chair3PersonA', 'GET', '/conversations')).body.conversations as Json[];
    expect(list.some((c) => c.kind === 'place' && c.title === '데스크')).toBe(true);
  });
});

describe('보내기 규칙', () => {
  let conv = '';
  beforeAll(async () => {
    conv = (await api('chair3Shared', 'POST', '/conversations/place', { toDeviceId: placeId('상담실') })).body.conversationId;
  });

  it('전화·주민번호 형태는 먼저 확인(422), 확인하고 보내면 기록이 남는다', async () => {
    const first = await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '보호자 010-1234-5678 연락 요망' });
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({ error: 'sensitive_pattern', kinds: ['phone'] });
    const ok = await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '보호자 010-1234-5678 연락 요망', confirmSensitive: true });
    expect(ok.status).toBe(201);
    const row = await admin.query('SELECT sensitive_confirmed FROM messenger.message WHERE id = $1', [ok.body.message.id]);
    expect(row.rows[0].sensitive_confirmed).toBe(true);
  });

  it('500자까지(이모지도 한 글자), 빈 내용·501자는 400', async () => {
    expect((await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '가'.repeat(499) + '😀' })).status).toBe(201);
    expect((await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '가'.repeat(501) })).body.error).toBe('too_long');
    expect((await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '   ' })).body.error).toBe('empty_body');
  });

  it('같은 clientId 로 두 번 보내도 한 건', async () => {
    const clientId = '01900000-0000-7000-8000-0000000c1d01';
    const a = await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '한 번만', clientId });
    const b = await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '한 번만', clientId });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.message.id).toBe(a.body.message.id);
  });

  it('작성 기기에서 5분 안에만 지운다(본문만 지우고 id 는 남음)', async () => {
    const m = (await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '잘못 보냄' })).body.message;
    expect((await api('chair3PersonA', 'DELETE', `/messages/${m.id}`)).status).toBe(403); // 같은 기기라도 개인 로그인은 다른 사람
    const del = await api('chair3Shared', 'DELETE', `/messages/${m.id}`);
    expect(del.body.message).toMatchObject({ id: m.id, body: null, deleted: true });
    const old = (await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '오래된 메시지' })).body.message;
    await admin.query(`UPDATE messenger.message SET created_at = now() - interval '6 minutes' WHERE id = $1`, [old.id]);
    expect((await api('chair3Shared', 'DELETE', `/messages/${old.id}`)).body.error).toBe('delete_not_allowed');
  });

  it('JSON 이 깨진 요청은 400(500 이 아님)', async () => {
    const res = await server.inject({ method: 'POST', url: `/messenger/api/conversations/${conv}/messages`, headers: { ...as('chair3Shared'), 'content-type': 'application/json' }, payload: '{깨짐' });
    expect(res.statusCode).toBe(400);
  });

  it('대기실 TV 는 대화를 쓸 수 없다(403)', async () => {
    expect((await api('tv', 'GET', '/conversations')).body.error).toBe('display_read_only');
  });
});

describe('할 일(M7) 연동이 막히지 않는 구조', () => {
  it('메시지 하나를 링크로 다시 찾을 수 있다(GET /messages/:id)', async () => {
    const conv = (await api('deskA', 'POST', '/conversations/place', { toDeviceId: placeId('진료실 2') })).body.conversationId;
    const m = (await api('deskA', 'POST', `/conversations/${conv}/messages`, { body: '보험 청구 마감 건 오늘 18시까지 확인해 주세요.' })).body.message;
    const got = await api('deskA', 'GET', `/messages/${m.id}`);
    expect(got.body).toMatchObject({ message: { id: m.id, body: '보험 청구 마감 건 오늘 18시까지 확인해 주세요.' }, conversationId: conv, link: `/messenger/c/${conv}?m=${m.id}` });
  });

  // 할 일 표(messenger.todo)는 0021/0022 에 없다(M7 에서 칸을 정해 포털에 다시 요청). 출처 메시지가 지워져도 할 일이 남는지는 그때 시험한다.
});

describe('실시간(WebSocket)', () => {
  const waitFor = <T>(arr: T[], n = 1, ms = 3000) =>
    new Promise<void>((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => (arr.length >= n ? resolve() : Date.now() - t0 > ms ? reject(new Error('시간 초과')) : setTimeout(tick, 20));
      tick();
    });

  it('새 메시지는 볼 수 있는 연결에만(데스크 개인 로그인은 받고, 기공실 채널은 체어에 안 감)', async () => {
    const desk: Json[] = [];
    const chair: Json[] = [];
    // 연결이 열리기 전에 듣기 시작한다(첫 hello 를 놓치지 않게)
    const deskWs = await server.injectWS('/messenger/api/ws', { headers: as('deskA') }, { onInit: (ws) => ws.on('message', (d: Buffer) => desk.push(JSON.parse(String(d)))) });
    const chairWs = await server.injectWS('/messenger/api/ws', { headers: as('chair3Shared') }, { onInit: (ws) => ws.on('message', (d: Buffer) => chair.push(JSON.parse(String(d)))) });
    await waitFor(desk);
    await waitFor(chair);

    const conv = (await api('chair3Shared', 'POST', '/conversations/place', { toDeviceId: placeId('데스크') })).body.conversationId;
    await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body: '실시간 시험' });
    await waitFor(desk, 2);
    expect(desk[1]).toMatchObject({ type: 'message.new', conversationId: conv, message: { senderLabel: '체어 3', body: '실시간 시험', mine: false } });
    await waitFor(chair, 2);
    expect(chair[1]).toMatchObject({ type: 'message.new', message: { mine: true } });

    const lab = ((await api('owner', 'GET', '/conversations')).body.conversations as Json[]).find((c) => c.channel?.key === 'lab')!;
    await api('owner', 'POST', `/conversations/${lab.id}/messages`, { body: '보철물 완성됐나요?' });
    await new Promise((r) => setTimeout(r, 200));
    expect(chair.filter((e) => e.conversationId === lab.id)).toHaveLength(0);
    deskWs.terminate();
    chairWs.terminate();
  });

  it('체어 PC 개인 로그인이 끝나면 연결이 공용 상태로 바뀐다(session.changed)', async () => {
    const s = await createFakeSession(env, S.chair3PersonA, { sessionsFile, issuedSecondsAgo: 59 });
    const got: Json[] = [];
    const ws = await server.injectWS(
      '/messenger/api/ws',
      { headers: { cookie: `dco_device=${s.deviceToken}; dco_session=${s.token}` } },
      { onInit: (w) => w.on('message', (d: Buffer) => got.push(JSON.parse(String(d)))) },
    );
    await waitFor(got);
    expect(got[0]).toEqual({ type: 'hello', mode: 'person' });
    await waitFor(got, 2, 4000);
    expect(got[1]).toEqual({ type: 'session.changed', mode: 'place' });
    ws.terminate();
  });

  it('세션이 없는 데스크 기기는 연결 자체가 거부된다', async () => {
    const d = await createFakeSession(env, { device: '데스크 PC', note: '' }, { sessionsFile });
    await expect(server.injectWS('/messenger/api/ws', { headers: { cookie: `dco_device=${d.deviceToken}` } })).rejects.toThrow();
  });
});

describe('포털 0021/0022 규칙 — messenger_app 연결로 직접', () => {
  let app: pg.Client;
  let conv = '';
  beforeAll(async () => {
    app = new pg.Client(appClientConfig(env));
    await app.connect();
    conv = (await api('chair3Shared', 'POST', '/conversations/place', { toDeviceId: placeId('기공실') })).body.conversationId;
  });
  afterAll(async () => app?.end());

  const post = async (body: string) => (await api('chair3Shared', 'POST', `/conversations/${conv}/messages`, { body })).body.message.id as string;
  const pgCode = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code);

  it('메시지 본문 고치기는 거부(트리거 check_violation 23514)', async () => {
    const id = await post('고치면 안 되는 메시지');
    expect(await pgCode(app.query(`UPDATE messenger.message SET body = '몰래 고침' WHERE id = $1`, [id]))).toBe('23514');
  });

  it('지운 메시지 되살리기·삭제 시각 바꾸기는 거부, 지우기 한 방향만 된다', async () => {
    const id = await post('지울 메시지');
    expect(await pgCode(app.query(`UPDATE messenger.message SET body = NULL, deleted_at = now() WHERE id = $1`, [id]))).toBe('ok');
    expect(await pgCode(app.query(`UPDATE messenger.message SET body = '되살림', deleted_at = NULL WHERE id = $1`, [id]))).toBe('23514');
    expect(await pgCode(app.query(`UPDATE messenger.message SET deleted_at = now() - interval '1 day' WHERE id = $1`, [id]))).toBe('23514');
  });

  it('purge_after 를 정해 넣기·고치기는 권한 거부(42501), 넣지 않으면 기본 90일', async () => {
    const dev = placeId('체어 3');
    expect(
      await pgCode(app.query(
        `INSERT INTO messenger.message (conversation_id, sender_kind, sender_device_id, sender_label, body, purge_after)
         VALUES ($1, 'place', $2, '체어 3', '오래 두기', now() + interval '10 years')`, [conv, dev])),
    ).toBe('42501');
    const ok = await app.query(
      `INSERT INTO messenger.message (conversation_id, sender_kind, sender_device_id, sender_label, body)
       VALUES ($1, 'place', $2, '체어 3', '기본 보관') RETURNING purge_after - created_at AS keep`, [conv, dev]);
    expect(ok.rows[0].keep.days).toBe(90);
    const id = await post('보관 기한 고치기 시험');
    expect(await pgCode(app.query(`UPDATE messenger.message SET purge_after = now() + interval '1 year' WHERE id = $1`, [id]))).toBe('42501');
  });

  it('메신저 API 로 이미 지운 메시지를 다시 지우면 그대로(200, 트리거에 걸리지 않음)', async () => {
    const id = await post('두 번 지우기');
    expect((await api('chair3Shared', 'DELETE', `/messages/${id}`)).status).toBe(200);
    const again = await api('chair3Shared', 'DELETE', `/messages/${id}`);
    expect(again.status).toBe(200);
    expect(again.body.message).toMatchObject({ deleted: true, body: null });
  });

  it('읽음은 last_read_at 만 고칠 수 있다', async () => {
    await api('chair3Shared', 'POST', `/conversations/${conv}/read`);
    expect(await pgCode(app.query(`UPDATE messenger.conversation_read SET last_read_at = now() WHERE conversation_id = $1`, [conv]))).toBe('ok');
    expect(await pgCode(app.query(`UPDATE messenger.conversation_read SET reader_id = $2 WHERE conversation_id = $1`, [conv, placeId('데스크')]))).toBe('42501');
  });

  it('channel_device 는 실제 기기만(core.device 외래키 23503), messenger_app 으로도 검사된다', async () => {
    const ch = (await app.query(`SELECT id FROM messenger.channel WHERE key = 'lab'`)).rows[0].id;
    expect(await pgCode(app.query(`INSERT INTO messenger.channel_device (channel_id, device_id) VALUES ($1, '01900000-0000-7000-8000-00000000dead')`, [ch]))).toBe('23503');
    expect(await pgCode(app.query(`INSERT INTO messenger.channel_device (channel_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ch, placeId('상담실')]))).toBe('ok');
  });

  it('1:1 상대 목록(0022 칸 다섯): 마지막 근무일이 지난 직원은 빠지고, 직원 기록 없는 원장 계정은 "대표원장"', async () => {
    await admin.query('BEGIN');
    try {
      const st = await admin.query(`INSERT INTO core.staff (name, job_title, hire_date, last_work_date) VALUES ('그만둘 직원 A', '치과위생사', '2024-01-02', current_date - 1) RETURNING id`);
      await admin.query(`INSERT INTO core.account (staff_id, role, pin_hash) VALUES ($1, 'staff', 'dev-fake-hash-not-a-real-password')`, [st.rows[0].id]);
      const rows = (await admin.query(`SELECT name, display_prefix, display_name, job_title FROM messenger.v_person_directory`)).rows as Json[];
      expect(rows.map((r) => r.name)).not.toContain('그만둘 직원 A');
      expect(rows).toContainEqual({ name: '대표원장', display_prefix: null, display_name: '대표원장', job_title: null });
      expect(rows).toContainEqual({ name: '원장 B (가짜)', display_prefix: null, display_name: '보존과 원장', job_title: null });
      expect(rows).toContainEqual({ name: '진료 스탭 A', display_prefix: '팀장', display_name: '팀장 진료 스탭 A', job_title: null });
      expect(rows).toContainEqual({ name: '직원 A', display_prefix: '데스크', display_name: '데스크 직원 A', job_title: null }); // 데스크 계정 → 자동 접두어
      expect(rows).toContainEqual({ name: '진료 스탭 B', display_prefix: null, display_name: '진료 스탭 B', job_title: null });
      expect(rows).toHaveLength(9); // 직원 8 + 원장 계정 1
    } finally {
      await admin.query('ROLLBACK');
    }
  });

  it('포털에서 직종 보이기(messenger_directory_show_job_title)를 켜면 직원 직종이 보인다(원장 줄은 늘 null)', async () => {
    await admin.query(`UPDATE core.setting SET value = 'true' WHERE key = 'messenger_directory_show_job_title'`);
    try {
      const people = (await api('deskA', 'GET', '/people')).body.people as Json[];
      expect(people.find((p) => p.name === '진료 스탭 B')).toMatchObject({ displayName: '진료 스탭 B', jobTitle: '치과위생사' });
      expect(people.find((p) => p.name === '직원 B')).toMatchObject({ displayName: '데스크 직원 B', jobTitle: '데스크' });
      expect(people.find((p) => p.name === '원장 B (가짜)')).toMatchObject({ displayName: '보존과 원장', jobTitle: '치과의사' });
      expect(people.find((p) => p.displayName === '대표원장')).toMatchObject({ jobTitle: null });
    } finally {
      await admin.query(`UPDATE core.setting SET value = 'false' WHERE key = 'messenger_directory_show_job_title'`);
    }
    const off = (await api('deskA', 'GET', '/people')).body.people as Json[];
    expect(off.every((p) => p.jobTitle === null)).toBe(true);
  });

  it('보관 설정 null(영구 보관): 새 메시지 purge_after 는 NULL, 기존 메시지는 그대로, 지우기 조건(purge_after <= now())은 NULL 을 건너뛴다', async () => {
    const before = await post('설정 바꾸기 전 메시지');
    const beforeKeep = (await admin.query(`SELECT purge_after FROM messenger.message WHERE id = $1`, [before])).rows[0].purge_after as Date;
    expect(beforeKeep).not.toBeNull();
    await admin.query(`UPDATE core.setting SET value = 'null' WHERE key = 'messenger_message_retention_days'`);
    let forever = '';
    try {
      forever = await post('영구 보관 메시지');
      const rows = (await admin.query(`SELECT id, purge_after FROM messenger.message WHERE id = ANY($1::uuid[])`, [[before, forever]])).rows as Json[];
      expect(rows.find((r) => r.id === forever)!.purge_after).toBeNull();
      expect((rows.find((r) => r.id === before)!.purge_after as Date).getTime()).toBe(beforeKeep.getTime()); // 새 메시지부터만
    } finally {
      await admin.query(`UPDATE core.setting SET value = '90' WHERE key = 'messenger_message_retention_days'`);
    }
    // 90일로 돌려도 이미 NULL 로 들어간 메시지는 그대로
    expect((await admin.query(`SELECT purge_after FROM messenger.message WHERE id = $1`, [forever])).rows[0].purge_after).toBeNull();

    // 기한이 지난 메시지 하나를 만든다(관리자 연결로 시각만 옮김 — CHECK purge_after > created_at 유지)
    const expired = await post('기한 지난 메시지');
    await admin.query(`UPDATE messenger.message SET created_at = now() - interval '100 days', purge_after = now() - interval '10 days' WHERE id = $1`, [expired]);
    // M11 지우기와 같은 조건을 messenger_app 으로 — NULL(영구 보관)·기한 남은 메시지는 빠진다. 시험이라 되돌린다
    await app.query('BEGIN');
    try {
      const del = await app.query(`DELETE FROM messenger.message WHERE purge_after <= now() AND conversation_id = $1 RETURNING id`, [conv]);
      expect(del.rows.map((r) => r.id)).toEqual([expired]);
      const left = (await app.query(`SELECT id FROM messenger.message WHERE id = ANY($1::uuid[])`, [[before, forever, expired]])).rows.map((r) => r.id);
      expect(left.sort()).toEqual([before, forever].sort());
    } finally {
      await app.query('ROLLBACK');
    }
  });
});
