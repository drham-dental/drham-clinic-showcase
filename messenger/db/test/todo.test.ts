// M4 할 일 DB 저장소 통합 시험: 실제 DB(포털 사본 0001~0023 + 0031(포털 PR #14 50828c5)) + PgTodoStore + 할 일 API. 모든 데이터는 가짜.
// messenger_todo_test DB를 새로 만들어 쓴다.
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
import { PgTodoStore } from '../../apps/server/src/todo/pg-store.js';
import { adminClientConfig, readDevDbEnv } from '../scripts/dev-env.js';
import { createFakeSession, type FakeSession } from '../scripts/dev-session.js';
import type { FakeSessionScenario } from '../scripts/fake-data.js';
import { type FakePortal, startFakePortal } from '../scripts/fake-portal.js';
import { resetDevDb } from '../scripts/reset-dev-db.js';
import { seedFake } from '../scripts/seed-fake.js';

const env = readDevDbEnv({ ...process.env, DB_NAME: 'messenger_todo_test' });
const BEARER = 'dev-fake-bearer-for-todo-test-0000000000';
const sessionsFile = path.join(mkdtempSync(path.join(tmpdir(), 'fake-portal-todo-')), 'sessions.json');

let admin: pg.Client;
let portal: FakePortal;
let server: Awaited<ReturnType<typeof buildApp>>;
let db: ReturnType<typeof createDb>;
let store: PgTodoStore;

const S = {
  chair3: { device: '체어 3 PC', note: '체어 3 공용' },
  desk: { device: '데스크 PC', staff: '직원 A', role: 'desk', note: '데스크' },
  owner: { device: '원장실 PC', role: 'owner', note: '대표원장' },
} satisfies Record<string, FakeSessionScenario>;
const sessions: Partial<Record<keyof typeof S, FakeSession>> = {};
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const api = async (who: keyof typeof S, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) => {
  const s = sessions[who]!;
  const res = await server.inject({
    method,
    url: `/messenger/api${url}`,
    headers: {
      cookie: [`dco_device=${s.deviceToken}`, s.token ? `dco_session=${s.token}` : null].filter(Boolean).join('; '),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : {}) as Json };
};
const q = async (text: string, values: unknown[] = []) => (await admin.query(text, values)).rows;

beforeAll(async () => {
  await resetDevDb(env, () => {});
  await seedFake(env, () => {});
  admin = new pg.Client(adminClientConfig(env));
  await admin.connect();
  portal = await startFakePortal({ bearerToken: BEARER, sessionsFile });
  const config = parseConfig({
    NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000', LOG_LEVEL: 'silent',
    DB_HOST: env.host, DB_PORT: String(env.port), DB_NAME: env.database, DB_USER: env.appUser, DB_PASSWORD: env.appPassword,
    PORTAL_INTROSPECT_URL: portal.url, PORTAL_INTROSPECT_TOKEN: BEARER, TODO_STORE: 'db',
  });
  expect(config.todoStore).toBe('db');
  db = createDb(config);
  store = new PgTodoStore(db);
  server = await buildApp({
    config,
    checkDb: () => pingDb(db),
    verifier: new PortalIntrospectVerifier({ url: portal.url, bearerToken: BEARER, backgroundCacheMs: 0 }),
    readDisplayQueue: () => readDisplayQueue(db),
    chat: { store: new ChatStore(db), hub: new ChatHub() },
    todo: store,
  });
  for (const k of Object.keys(S) as (keyof typeof S)[]) sessions[k] = await createFakeSession(env, S[k], { sessionsFile });
});

afterAll(async () => {
  await server?.close();
  await db?.destroy();
  await portal?.close();
  await admin?.end();
});

describe('원장 동선(round_item)', () => {
  it('넣기·순서 바꾸기·완료·되돌리기·지우기, 날짜 = clinic_today()', async () => {
    const a = await store.addRound({ chair: '3번', text: '체크' });
    const b = await store.addRound({ chair: null, text: '마취 발치' });
    const c = await store.addRound({ chair: '수술실', text: '임플란트 체크' });
    expect((await store.listRounds()).map((r) => r.id)).toEqual([a.id, b.id, c.id]);
    expect(await store.moveRound(c.id, 0)).toBe(true);
    expect(await store.setRoundDone(c.id, true)).toBe(true);
    expect((await store.listRounds()).map((r) => r.id)).toEqual([a.id, b.id, c.id]);
    expect(await store.setRoundDone(c.id, false)).toBe(true);
    expect(await store.moveRound(c.id, 0)).toBe(true);
    expect((await store.listRounds()).map((r) => r.id)).toEqual([c.id, a.id, b.id]);
    expect(await store.removeRound(b.id)).toBe(true);
    expect(await store.removeRound('not-a-uuid')).toBe(false);
    const days = await q(`SELECT DISTINCT clinic_day = messenger.clinic_today() AS today FROM messenger.round_item`);
    expect(days).toEqual([{ today: true }]);
  });

  it('서울 날짜가 지난 줄은 지운다', async () => {
    await q(`INSERT INTO messenger.round_item (clinic_day, position, text) VALUES (messenger.clinic_today() - 1, 0, '어제 메모')`);
    expect(await store.purgeIfNewDay()).toBe(1);
    expect((await store.listRounds()).some((r) => r.text === '어제 메모')).toBe(false);
  });

  it('DB도 체어 이름 규칙을 지킨다(앞뒤 공백·13자 거부)', async () => {
    await expect(store.addRound({ chair: ' 1번', text: '체크' })).rejects.toThrow();
    await expect(store.addRound({ chair: '가'.repeat(13), text: '체크' })).rejects.toThrow();
  });
});

describe('자주 쓰는 말(todo_word_day·todo_word_hidden)', () => {
  it('낱말 × 날짜만 남고, 14일 안 서로 다른 3일 이상만 버튼', async () => {
    await store.addRound({ chair: null, text: '가짜낱말 본뜨기' });
    await store.addRound({ chair: null, text: '가짜낱말' }); // 같은 날 = 한 줄
    expect(await q(`SELECT count(*)::int AS n FROM messenger.todo_word_day WHERE word = '가짜낱말'`)).toEqual([{ n: 1 }]);
    // 문장은 어디에도 없다
    expect(await q(`SELECT count(*)::int AS n FROM messenger.todo_word_day WHERE word ~ '\\s'`)).toEqual([{ n: 0 }]);
    const words = async () => (await store.chips()).filter((c) => c.kind === 'word').map((c) => c.label);
    expect(await words()).not.toContain('가짜낱말');
    await q(`INSERT INTO messenger.todo_word_day (word, clinic_day) VALUES ('가짜낱말', messenger.clinic_today() - 20)`);
    expect(await words()).not.toContain('가짜낱말'); // 14일 밖은 세지 않고 지움
    expect(await q(`SELECT count(*)::int AS n FROM messenger.todo_word_day WHERE clinic_day < messenger.clinic_today() - 13`)).toEqual([{ n: 0 }]);
    await q(`INSERT INTO messenger.todo_word_day (word, clinic_day) VALUES ('가짜낱말', messenger.clinic_today() - 13)`);
    expect(await words()).not.toContain('가짜낱말'); // 2일
    await q(`INSERT INTO messenger.todo_word_day (word, clinic_day) VALUES ('가짜낱말', messenger.clinic_today() - 5)`);
    expect(await words()).toContain('가짜낱말'); // 3일
  });

  it('×로 지운 낱말은 숨기고 다시 배우지 않는다', async () => {
    await store.removeChip('가짜낱말');
    expect(await q(`SELECT word FROM messenger.todo_word_hidden`)).toEqual([{ word: '가짜낱말' }]);
    expect(await q(`SELECT count(*)::int AS n FROM messenger.todo_word_day WHERE word = '가짜낱말'`)).toEqual([{ n: 0 }]);
    await store.addRound({ chair: null, text: '가짜낱말' });
    expect(await q(`SELECT count(*)::int AS n FROM messenger.todo_word_day WHERE word = '가짜낱말'`)).toEqual([{ n: 0 }]);
    expect((await store.chips()).some((c) => c.label === '가짜낱말')).toBe(false);
  });

  it('연관 문구 기본값(배운 줄 없을 때)', async () => {
    expect((await store.nextWords(['발치'])).words.slice(0, 2)).toEqual(['봉합', '소독']);
  });

  it('연관 문구는 todo_phrase_day 에: prev2 없으면 NULL, 같은 날 같은 줄은 한 번, ×로 지우면 그 낱말 줄도 지움', async () => {
    await q(`DELETE FROM messenger.todo_phrase_day`);
    for (let i = 0; i < 2; i++) await store.addRound({ chair: null, text: '가짜A 가짜B 가짜C' });
    const rows = await q(`SELECT prev2, prev1, word FROM messenger.todo_phrase_day ORDER BY prev2 NULLS FIRST, prev1`);
    expect(rows).toEqual([
      { prev2: null, prev1: '가짜A', word: '가짜B' },
      { prev2: null, prev1: '가짜B', word: '가짜C' },
      { prev2: '가짜A', prev1: '가짜B', word: '가짜C' },
    ]);
    // 서로 다른 3일이 되면 다음 말로 나온다
    await q(`INSERT INTO messenger.todo_phrase_day (prev2, prev1, word, clinic_day) VALUES (NULL, '가짜A', '가짜B', messenger.clinic_today() - 1), (NULL, '가짜A', '가짜B', messenger.clinic_today() - 2)`);
    expect((await store.nextWords(['가짜A'])).words[0]).toBe('가짜B');
    await store.removeChip('가짜B');
    expect(await q(`SELECT count(*)::int AS n FROM messenger.todo_phrase_day WHERE '가짜B' IN (prev2, prev1, word)`)).toEqual([{ n: 0 }]);
    expect((await store.nextWords(['가짜A'])).words).not.toContain('가짜B');
    // 14일 지난 줄은 지운다
    await q(`INSERT INTO messenger.todo_phrase_day (prev2, prev1, word, clinic_day) VALUES (NULL, '가짜X', '가짜Y', messenger.clinic_today() - 20)`);
    await store.purgeOld();
    expect(await q(`SELECT count(*)::int AS n FROM messenger.todo_phrase_day WHERE prev1 = '가짜X'`)).toEqual([{ n: 0 }]);
  });
});

describe('할 일 보내기(todo_task)', () => {
  it('보내기·받은 곳만 완료(done·done_at·done_by 함께)·되돌리기', async () => {
    const t = await store.sendTask({ target: '데스크', text: '가짜 할 일', from: '원장실' });
    expect(await store.setTaskDone(t.id, true, '직원 A', '기공사')).toBe('not_target');
    expect(await store.setTaskDone(t.id, true, '직원 A', '데스크')).toBe('ok');
    let l = await store.listTasks({ target: '데스크', from: '데스크' });
    expect(l.received[0]).toMatchObject({ id: t.id, done: true, doneBy: '직원 A' });
    expect(l.received[0]!.doneAt).not.toBeNull();
    expect(await store.setTaskDone(t.id, false, '직원 A', '데스크')).toBe('ok');
    l = await store.listTasks({ target: '원장', from: '원장실' });
    expect(l.sent[0]).toMatchObject({ id: t.id, done: false, doneAt: null, doneBy: null });
    expect(await store.setTaskDone('00000000-0000-0000-0000-000000000000', true, 'x', '데스크')).toBe('not_found');
  });

  it("'전체' 할 일은 누구나 완료, 완료 7일 지난 것은 지운다", async () => {
    const t = await store.sendTask({ target: '전체', text: '가짜 전체 할 일', from: '데스크' });
    expect(await store.setTaskDone(t.id, true, '진료실 1', '진료실')).toBe('ok');
    await q(`UPDATE messenger.todo_task SET done_at = now() - interval '8 days' WHERE id = $1`, [t.id]);
    expect(await store.purgeOld()).toBe(1);
  });
});

describe('원장 설정(todo_setting) — API', () => {
  it('기본 체어 이름은 0031 시드, 원장만 바꿈, 이름 규칙 검사', async () => {
    expect((await api('desk', 'GET', '/todo/settings')).body.settings.chairs).toEqual(['1번', '2번', '3번', '4번', '5번', '6번', '7번', '수술실']);
    expect((await api('desk', 'PUT', '/todo/settings', { chairs: ['1번'] })).status).toBe(403);
    expect((await api('owner', 'PUT', '/todo/settings', { chairs: ['가'.repeat(13)] })).status).toBe(400);
    expect((await api('owner', 'PUT', '/todo/settings', { chairs: ['1번 체어', '1번 체어', ' 2번 '] })).body.settings.chairs).toEqual(['1번 체어', '2번']);
    expect(await q(`SELECT value FROM messenger.todo_setting WHERE key = 'chairs'`)).toEqual([{ value: ['1번 체어', '2번'] }]);
  });

  it('PC 종류는 device_kinds 에, 기공실은 lab_device_ids 에도 같이. 기기를 해지하면 둘 다 빠진다', async () => {
    const [lab] = await q(`SELECT device_id FROM messenger.v_place_directory WHERE location LIKE '%기공%' LIMIT 1`);
    const id = lab.device_id as string;
    expect((await api('owner', 'PUT', '/todo/settings', { deviceKinds: { [id]: '기공사' } })).body.settings.deviceKinds).toEqual({ [id]: '기공사' });
    expect(await q(`SELECT value FROM messenger.todo_setting WHERE key = 'lab_device_ids'`)).toEqual([{ value: [id] }]);
    expect(await q(`SELECT value FROM messenger.todo_setting WHERE key = 'device_kinds'`)).toEqual([{ value: { [id]: 'lab' } }]);
    const r = await api('owner', 'PUT', '/todo/settings', { deviceKinds: { [id]: '체어' } });
    expect(r.status).toBe(200);
    expect(r.body.settings.deviceKinds).toEqual({ [id]: '체어' });
    expect(await q(`SELECT key, value FROM messenger.todo_setting WHERE key IN ('lab_device_ids','device_kinds') ORDER BY key`)).toEqual([
      { key: 'device_kinds', value: { [id]: 'chair' } },
      { key: 'lab_device_ids', value: [] },
    ]);
    await api('owner', 'PUT', '/todo/settings', { deviceKinds: { [id]: '기공사' } });
    await q(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [id]);
    expect((await store.getSettings()).deviceKinds).toEqual({});
    expect(await q(`SELECT key, value FROM messenger.todo_setting WHERE key IN ('lab_device_ids','device_kinds') ORDER BY key`)).toEqual([
      { key: 'device_kinds', value: {} },
      { key: 'lab_device_ids', value: [] },
    ]);
  });

  it('체어 이름은 DB(messenger.is_chair_name)와 서버가 같은 규칙: 제어 문자 거부, 가운데 빈칸 허용', async () => {
    const { isChairName } = await import('../../apps/server/src/todo/store.js');
    for (const t of ['1번', '수술 실 2', ' 1', '1 ', '가\t나', '가\u0007나', '가\u007f', '가'.repeat(12), '가'.repeat(13), '가\n나']) {
      const [{ ok }] = await q(`SELECT messenger.is_chair_name($1) AS ok`, [t]);
      expect([t, isChairName(t)]).toEqual([t, ok === true]);
    }
  });

  it('보낸 할 일: from_device_id 로 짝(기기가 지워져 NULL 이면 이름으로)', async () => {
    const s = await api('desk', 'POST', '/todo/tasks', { target: '원장', text: '가짜 기기 짝' });
    const [row] = await q(`SELECT from_device_id::text AS d FROM messenger.todo_task WHERE id = $1`, [s.body.task.id]);
    expect(row.d).toMatch(/^[0-9a-f-]{36}$/);
    // 같은 이름(from_place)으로 다른 기기에서 보낸 줄은 내 보낸 목록에 없다
    const other = (await q(`SELECT id::text AS id FROM core.device WHERE id <> $1::uuid ORDER BY id LIMIT 1`, [row.d]))[0]!.id;
    await q(`INSERT INTO messenger.todo_task (target, text, from_place, from_device_id) SELECT '원장', '가짜 남의 것', from_place, $2::uuid FROM messenger.todo_task WHERE id = $1`, [s.body.task.id, other]);
    await q(`INSERT INTO messenger.todo_task (target, text, from_place, from_device_id) SELECT '원장', '가짜 옛 것', from_place, NULL FROM messenger.todo_task WHERE id = $1`, [s.body.task.id]);
    const sent = ((await api('desk', 'GET', '/todo/tasks')).body.sent as Json[]).map((t) => t.text);
    expect(sent).toContain('가짜 기기 짝');
    expect(sent).toContain('가짜 옛 것');
    expect(sent).not.toContain('가짜 남의 것');
  });

  it('API 로 원장 동선·할 일이 DB에 들어간다', async () => {
    const r = await api('chair3', 'POST', '/todo/rounds', { chair: '2번', text: '스케일링' });
    expect(r.status).toBe(201);
    expect((await api('chair3', 'POST', '/todo/rounds', { chair: '1 ', text: 'x' })).status).toBe(201); // 앞뒤 공백은 떼고 받음
    expect((await api('chair3', 'POST', '/todo/rounds', { chair: '가 \n나', text: 'x' })).status).toBe(400);
    const s = await api('desk', 'POST', '/todo/tasks', { target: '원장', text: '가짜 전달' });
    expect(s.status).toBe(201);
    expect(await q(`SELECT text FROM messenger.todo_task WHERE id = $1`, [s.body.task.id])).toEqual([{ text: '가짜 전달' }]);
  });
});

describe('두 원장 동선: round_item.doctor_staff_id · rounds.* 설정', () => {
  it('2번째 원장·체어별 기본 원장은 todo_setting 에(모양만 DB 검사)', async () => {
    const kim = (await q(`SELECT id::text AS id FROM core.staff ORDER BY id LIMIT 1`))[0]!.id as string;
    const r = await api('owner', 'PUT', '/todo/settings', { secondDoctorStaffId: kim, chairDefaultDoctor: { '6번': kim, '1번': 'owner' } });
    expect(r.status).toBe(200);
    expect(await q(`SELECT key, value FROM messenger.todo_setting WHERE key LIKE 'rounds.%' ORDER BY key`)).toEqual([
      { key: 'rounds.chair_default_doctor', value: { '6번': kim, '1번': 'owner' } },
      { key: 'rounds.second_doctor_staff_id', value: kim },
    ]);
    expect((await api('chair3', 'GET', '/todo/settings')).body.settings).toMatchObject({ secondDoctorStaffId: kim, chairDefaultDoctor: { '6번': kim, '1번': 'owner' } });
    expect((await api('owner', 'PUT', '/todo/settings', { secondDoctorStaffId: null })).body.settings.secondDoctorStaffId).toBeNull();
    expect(await q(`SELECT value FROM messenger.todo_setting WHERE key = 'rounds.second_doctor_staff_id'`)).toEqual([{ value: null }]);
  });

  it('저장·다른 원장 맨 아래로·되돌리기·같은 원장 안에서 순서', async () => {
    await q(`DELETE FROM messenger.round_item`);
    const kim = (await q(`SELECT id::text AS id FROM core.staff ORDER BY id LIMIT 1`))[0]!.id as string;
    await api('owner', 'PUT', '/todo/settings', { secondDoctorStaffId: kim });
    const add = async (chair: string, d?: string) => (await api('chair3', 'POST', '/todo/rounds', { chair, text: '가짜 진료', doctorStaffId: d })).body.item as Json;
    await add('3번');
    const five = await add('5번');
    await add('6번', kim);
    await add('1번');
    const cols = (items: Json[]) => ({
      primary: items.filter((i) => !i.done && i.doctorStaffId === null).map((i) => i.chair),
      second: items.filter((i) => !i.done && i.doctorStaffId === kim).map((i) => i.chair),
    });
    let r = await api('desk', 'POST', `/todo/rounds/${five.id}/doctor`, { doctorStaffId: kim });
    expect(cols(r.body.items as Json[])).toEqual({ primary: ['3번', '1번'], second: ['6번', '5번'] });
    expect(await q(`SELECT doctor_staff_id::text AS d FROM messenger.round_item WHERE id = $1`, [five.id])).toEqual([{ d: kim }]);
    r = await api('desk', 'POST', `/todo/rounds/${five.id}/doctor`, { doctorStaffId: null, toIndex: 1 });
    expect(cols(r.body.items as Json[])).toEqual({ primary: ['3번', '5번', '1번'], second: ['6번'] });
    r = await api('desk', 'POST', `/todo/rounds/${five.id}/move`, { toIndex: 0 });
    expect(cols(r.body.items as Json[])).toEqual({ primary: ['5번', '3번', '1번'], second: ['6번'] });
  });
});
