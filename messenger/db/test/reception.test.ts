// 접수 대기 DB 저장소 시험: 포털 사본(0001~0031, 0031은 포털 PR #14 3f022c1 — reception_item 포함). 환자 이름은 모두 가짜.
// 포털 표로 저장소가 동작하는지, 표가 없는 DB(0031 이전 접수 없음)에서는 기능을 숨기는지(available=false) 본다.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../../apps/server/src/config.js';
import { createDb } from '../../apps/server/src/db.js';
import { PgTodoStore } from '../../apps/server/src/todo/pg-store.js';
import { adminClientConfig, readDevDbEnv } from '../scripts/dev-env.js';
import { resetDevDb } from '../scripts/reset-dev-db.js';
import { seedFake } from '../scripts/seed-fake.js';

const env = readDevDbEnv({ ...process.env, DB_NAME: 'messenger_reception_test' });
let admin: pg.Client;
let db: ReturnType<typeof createDb>;
const q = async (text: string, values: unknown[] = []) => (await admin.query(text, values)).rows;
let deviceId: string;

beforeAll(async () => {
  await resetDevDb(env, () => {});
  await seedFake(env, () => {});
  admin = new pg.Client(adminClientConfig(env));
  await admin.connect();
  deviceId = (await q(`SELECT id FROM core.device ORDER BY id LIMIT 1`))[0].id;
  const config = parseConfig({
    NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '3000', LOG_LEVEL: 'silent',
    DB_HOST: env.host, DB_PORT: String(env.port), DB_NAME: env.database, DB_USER: env.appUser, DB_PASSWORD: env.appPassword,
    PORTAL_INTROSPECT_URL: 'http://127.0.0.1:9/', PORTAL_INTROSPECT_TOKEN: 'dev-fake-bearer-for-reception-0000000', TODO_STORE: 'db',
  });
  db = createDb(config);
});

afterAll(async () => {
  await db?.destroy();
  await admin?.end();
});

describe('접수 대기(reception_item)', () => {
  it('포털 0031: 접수 → 배정(한 트랜잭션, 동시 409) → 이름은 조인 → 되돌리기 → 지우기', async () => {
    const store = new PgTodoStore(db);
    expect(await store.receptionAvailable()).toBe(true);

    const p = await store.addReception({ patientName: '홍길동', note: '2차프렙 스캔', deviceId });
    expect(await store.listReception()).toMatchObject([{ id: p.id, patientName: '홍길동', note: '2차프렙 스캔' }]);
    const res = await Promise.all([1, 2, 3].map((n) => store.assignReception(p.id, { chair: `${n}번`, doctorStaffId: null, deviceId })));
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    expect(res.filter((r) => !r.ok).map((r) => !r.ok && r.reason)).toEqual(['already_assigned', 'already_assigned']);
    const rounds = await store.listRounds();
    expect(rounds.at(-1)).toMatchObject({ text: '2차프렙 스캔', patientName: '홍길동', receptionId: p.id });
    // 이름은 round_item 에 복사하지 않는다
    expect(await q(`SELECT count(*)::int AS n FROM messenger.round_item WHERE text LIKE '%홍길동%'`)).toEqual([{ n: 0 }]);
    expect(await store.listReception()).toEqual([]);

    expect(await store.unassignReception(p.id)).toBe(true);
    expect((await store.listRounds()).some((r) => r.receptionId === p.id)).toBe(false);
    expect(await store.listReception()).toHaveLength(1);
    expect(await store.unassignReception(p.id)).toBe(false);

    // 이름은 낱말 표에 없다(메모 낱말만)
    const words = (await q(`SELECT word FROM messenger.todo_word_day UNION SELECT word FROM messenger.todo_phrase_day`)).map((r) => r.word);
    expect(words).toContain('스캔');
    expect(words).not.toContain('홍길동');

    // 지난 날짜 접수는 지운다
    await q(`INSERT INTO messenger.reception_item (clinic_day, patient_name) VALUES (messenger.clinic_today() - 1, '김철수')`);
    await store.purgeIfNewDay();
    expect(await q(`SELECT count(*)::int AS n FROM messenger.reception_item WHERE patient_name = '김철수'`)).toEqual([{ n: 0 }]);
    expect(await store.removeReception(p.id)).toBe(true);
  });

  it('포털 트리거가 규칙 밖 이름을 막고, 오류 글에 이름이 없다', async () => {
    const err = await q(`INSERT INTO messenger.reception_item (patient_name) VALUES (' 홍길동')`).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(JSON.stringify({ m: (err as Error).message, d: (err as { detail?: string }).detail })).not.toContain('홍길동');
  });

  it('표가 없는 DB(0031 이전)면 available=false, 동선은 그대로 동작', async () => {
    await q('DROP TABLE messenger.reception_item CASCADE');
    const store = new PgTodoStore(db);
    expect(await store.receptionAvailable()).toBe(false);
    expect(await store.listReception()).toEqual([]);
    await store.addRound({ chair: '1번', text: '체크' });
    expect((await store.listRounds()).map((r) => r.text)).toEqual(['체크']);
  });
});
