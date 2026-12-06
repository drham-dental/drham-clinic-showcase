// 0022 메신저 메시지 보관 설정(Q27)과 사람 목록 표시(Q28) — 2026-10-25 원장 결정. 가짜 데이터만.
// - 보관: 설정 하나(90일 기본 | null = 영구 보관), 넣는 순간 설정을 읽는 기본값, 메신저는 purge_after를 못 넣음, 이미 있는 행은 그대로,
//   CHECK는 NULL 또는 created_at 뒤, 지우기(purge_after <= 시각)는 NULL을 건너뜀.
// - 표시: core.person_label(원장만), 자동 '데스크' 접두어, 표시 이름 덮어쓰기, 원장 기본 '대표원장', 직종은 설정이 켜져야만.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { addStaff, makeWorld, sha256, type World } from './fixtures.ts';

const ROLES = ['app_login', 'ops_writer', 'backup_reader', 'r_owner', 'r_desk', 'r_staff', 'r_display', 'messenger_app'];
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const DAY = 86_400_000;

describe('메신저 보관 설정·사람 목록 표시 (0022)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  let w: World;
  let place: string;
  let conv: string;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
    w = await makeWorld(m);
    place = (await m.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ('가짜 체어 보관', 'station', '가짜 체어 보관', $1) RETURNING id`, [sha256(randomBytes(16))])).rows[0].id;
    conv = (await m.query(`SELECT c.id FROM messenger.conversation c JOIN messenger.channel ch ON ch.id = c.channel_id WHERE ch.key = 'desk'`)).rows[0].id;
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await db?.drop();
  });

  const setRetention = (v: string) => m.query(`UPDATE core.setting SET value = $1::jsonb WHERE key = 'messenger_message_retention_days'`, [v]);
  const setShowJob = (on: boolean) => m.query(`UPDATE core.setting SET value = $1::jsonb WHERE key = 'messenger_directory_show_job_title'`, [JSON.stringify(on)]);
  const send = async () =>
    (await msg.query(
      `INSERT INTO messenger.message (conversation_id, sender_kind, sender_device_id, sender_label, body) VALUES ($1, 'place', $2, '가짜 체어 보관', '가짜 메시지') RETURNING id, purge_after, created_at`,
      [conv, place],
    )).rows[0] as { id: string; purge_after: Date | null; created_at: Date };
  const purgeOf = async (id: string) => (await m.query(`SELECT purge_after FROM messenger.message WHERE id = $1`, [id])).rows[0].purge_after as Date | null;
  const dir = async () => (await msg.query(`SELECT person_id, name, display_prefix, display_name, job_title FROM messenger.v_person_directory`)).rows;

  it('설정 두 개: 기본값(90일·직종 숨김), DB가 형식을 한 번 더 막음(보관 = 1~3650 정수 또는 null, 직종 = true/false)', async () => {
    const r = await m.query(`SELECT key, value FROM core.setting WHERE key LIKE 'messenger_%' ORDER BY key`);
    expect(r.rows).toEqual([
      { key: 'messenger_directory_show_job_title', value: false },
      { key: 'messenger_message_retention_days', value: 90 },
    ]);
    for (const bad of ['0', '3651', '1.5', '"forever"', 'true', '{}']) {
      expect(await expectSqlError(setRetention(bad)), bad).toMatch(/보관 기간/);
    }
    for (const bad of ['1', '"true"', 'null']) {
      expect(await expectSqlError(m.query(`UPDATE core.setting SET value = $1::jsonb WHERE key = 'messenger_directory_show_job_title'`, [bad])), bad).toMatch(/true 또는 false/);
    }
    await setRetention('null');
    await setRetention('90');
  });

  it('purge_after 기본값: 넣는 순간 설정 — 90일이면 now()+90일, 영구 보관이면 NULL. 설정을 바꿔도 이미 있는 메시지는 그대로', async () => {
    const a = await send();
    expect(a.purge_after!.getTime() - a.created_at.getTime()).toBe(90 * DAY);
    await setRetention('null');
    const b = await send();
    expect(b.purge_after).toBeNull();
    expect((await purgeOf(a.id))!.getTime()).toBe(a.purge_after!.getTime()); // 90일 메시지는 그대로 90일
    await setRetention('90');
    const c = await send();
    expect(c.purge_after!.getTime() - c.created_at.getTime()).toBe(90 * DAY);
    expect(await purgeOf(b.id)).toBeNull(); // 영구 보관 중 보낸 메시지는 계속 NULL
    // 설정 행이 없으면 안전한 쪽(90일)
    await m.query('BEGIN');
    try {
      await m.query(`DELETE FROM core.setting WHERE key = 'messenger_message_retention_days'`);
      const r = (await m.query(`SELECT messenger.message_purge_after_default() - now() AS left`)).rows[0].left;
      expect(r).toMatchObject({ days: 90 });
    } finally {
      await m.query('ROLLBACK');
    }
  });

  it('메신저는 purge_after를 정하지 못함(NULL로도), CHECK = NULL 또는 created_at 뒤, 기본값 함수는 messenger_app만 실행', async () => {
    for (const v of ['NULL', `now() + interval '10 years'`, `now() + interval '1 day'`]) {
      expect(await expectSqlError(msg.query(
        `INSERT INTO messenger.message (conversation_id, sender_kind, sender_device_id, sender_label, body, purge_after) VALUES ($1, 'place', $2, '가짜', '가짜', ${v})`,
        [conv, place],
      )), v).toMatch(/permission denied/);
    }
    const a = await send();
    expect(await expectSqlError(msg.query(`UPDATE messenger.message SET purge_after = NULL WHERE id = $1`, [a.id]))).toMatch(/permission denied/);
    expect(await expectSqlError(m.query(`UPDATE messenger.message SET purge_after = created_at WHERE id = $1`, [a.id]))).toMatch(/message_purge_after_created/);
    expect((await m.query(`UPDATE messenger.message SET purge_after = NULL WHERE id = $1`, [a.id])).rowCount).toBe(1); // 이제 NULL 허용
    const nn = (await m.query(`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'message' AND column_name = 'purge_after'`)).rows[0];
    expect(nn).toEqual({ is_nullable: 'YES', column_default: 'messenger.message_purge_after_default()' });
    const f = (await m.query(
      `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.provolatile, p.proconfig,
              (SELECT array_agg(r ORDER BY r) FROM unnest($1::text[]) r WHERE has_function_privilege(r, p.oid, 'EXECUTE')) AS exec
       FROM pg_proc p WHERE p.oid = 'messenger.message_purge_after_default()'::regprocedure`,
      [ROLES],
    )).rows[0];
    expect(f).toEqual({ owner: 'migrator', prosecdef: true, provolatile: 's', proconfig: ['search_path=pg_catalog'], exec: ['messenger_app'] });
    const pub = (await m.query(`SELECT count(*)::int AS n FROM pg_proc p, aclexplode(p.proacl) x WHERE p.oid = 'messenger.message_purge_after_default()'::regprocedure AND x.grantee = 0`)).rows[0].n;
    expect(pub).toBe(0);
  });

  it('지우기(M11, purge_after <= 시각)는 NULL(영구 보관) 메시지를 건너뜀, 보관 기한 색인은 NULL 제외', async () => {
    await m.query(`DELETE FROM messenger.message`);
    const kept: string[] = [];
    await setRetention('null');
    kept.push((await send()).id, (await send()).id);
    await setRetention('90');
    const expiring = await send();
    const del = await msg.query(`DELETE FROM messenger.message WHERE purge_after <= now() + interval '91 days' RETURNING id`);
    expect(del.rows.map((x) => x.id)).toEqual([expiring.id]);
    expect((await m.query(`SELECT id FROM messenger.message ORDER BY id`)).rows.map((x) => x.id).sort()).toEqual(kept.sort());
    const idx = (await m.query(`SELECT pg_get_indexdef('messenger.message_purge'::regclass) AS d`)).rows[0].d;
    expect(idx).toMatch(/WHERE \(purge_after IS NOT NULL\)/);
  });

  it('core.person_label: 원장(r_owner)만 보고·넣고·고침(삭제 없음), 다른 역할 없음, RLS, 한 사람 하나, 원장 계정 라벨은 직원 없는 원장만, 칸 형식, 감사 기록', async () => {
    const r = await m.query(
      `SELECT r AS role, p AS priv FROM unnest($1::text[]) r, unnest($2::text[]) p WHERE has_table_privilege(r, 'core.person_label', p) ORDER BY 1, 2`,
      [ROLES, PRIVS],
    );
    expect(r.rows.map((x) => `${x.role}:${x.priv}`)).toEqual(['backup_reader:SELECT', 'r_owner:INSERT', 'r_owner:SELECT', 'r_owner:UPDATE']);
    expect((await m.query(`SELECT relrowsecurity FROM pg_class WHERE oid = 'core.person_label'::regclass`)).rows[0].relrowsecurity).toBe(true);
    expect(await expectSqlError(msg.query(`SELECT * FROM core.person_label`))).toMatch(/permission denied/);

    const s = await addStaff(m, '가짜라벨');
    expect(await expectSqlError(m.query(`INSERT INTO core.person_label (staff_id, account_id) VALUES ($1, $2)`, [s.staffId, w.ownerAccountId]))).toMatch(/person_label_one_person/);
    expect(await expectSqlError(m.query(`INSERT INTO core.person_label (display_prefix) VALUES ('팀장')`))).toMatch(/person_label_one_person/);
    expect(await expectSqlError(m.query(`INSERT INTO core.person_label (account_id, display_name) VALUES ($1, '가짜')`, [w.a.accountId]))).toMatch(/원장 계정에만/);
    expect(await expectSqlError(m.query(`INSERT INTO core.person_label (account_id, display_prefix) VALUES ($1, '팀장')`, [w.ownerAccountId]))).toMatch(/person_label_owner_no_prefix/);
    for (const bad of [' 팀장', '', '가'.repeat(11)]) {
      expect(await expectSqlError(m.query(`INSERT INTO core.person_label (staff_id, display_prefix) VALUES ($1, $2)`, [s.staffId, bad])), JSON.stringify(bad)).toMatch(/check/);
    }
    expect(await expectSqlError(m.query(`INSERT INTO core.person_label (staff_id, display_name) VALUES ($1, $2)`, [s.staffId, '가'.repeat(21)]))).toMatch(/check/);
    const id = (await m.query(`INSERT INTO core.person_label (staff_id, display_prefix) VALUES ($1, '팀장') RETURNING id`, [s.staffId])).rows[0].id;
    expect(await expectSqlError(m.query(`INSERT INTO core.person_label (staff_id, display_prefix) VALUES ($1, '실장')`, [s.staffId]))).toMatch(/duplicate key|unique/);
    const audit = await m.query(`SELECT operation FROM ops.audit_log WHERE table_name = 'core.person_label' AND row_id = $1`, [id]);
    expect(audit.rows).toEqual([{ operation: 'INSERT' }]);
    await m.query(`UPDATE core.staff SET status = 'retired', last_work_date = '2026-01-31' WHERE id = $1`, [s.staffId]);
  });

  it('v_person_directory 표시: 칸 다섯, 자동 데스크 접두어, 라벨 접두어(팀장), 라벨이 있으면 그것 우선(빈 접두어 = 없음), 표시 이름 덮어쓰기, 원장 기본 대표원장, 직종은 설정을 켜야만', async () => {
    const cols = (await m.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'v_person_directory' ORDER BY ordinal_position`)).rows.map((x) => x.column_name);
    expect(cols).toEqual(['person_id', 'name', 'display_prefix', 'display_name', 'job_title']);
    const v = (await m.query(`SELECT reloptions, pg_get_userbyid(relowner) AS o FROM pg_class WHERE oid = 'messenger.v_person_directory'::regclass`)).rows[0];
    expect(v).toEqual({ reloptions: ['security_barrier=true'], o: 'migrator' });
    const g = await m.query(
      `SELECT r AS role, p AS priv FROM unnest($1::text[]) r, unnest($2::text[]) p WHERE has_table_privilege(r, 'messenger.v_person_directory', p) ORDER BY 1, 2`,
      [ROLES, PRIVS],
    );
    expect(g.rows.map((x) => `${x.role}:${x.priv}`)).toEqual(['backup_reader:SELECT', 'messenger_app:SELECT']);

    const lead = await addStaff(m, '가짜팀장');
    const dentist = await addStaff(m, '가짜보존과');
    await m.query(`UPDATE core.staff SET job_title = '치과의사' WHERE id = $1`, [dentist.staffId]);
    await m.query(`INSERT INTO core.person_label (staff_id, display_prefix) VALUES ($1, '팀장')`, [lead.staffId]);
    await m.query(`INSERT INTO core.person_label (staff_id, display_prefix, display_name) VALUES ($1, '원장', '보존과 원장')`, [dentist.staffId]);
    let rows = await dir();
    const row = (id: string) => rows.find((x) => x.person_id === id);
    expect(row(w.desk.staffId)).toEqual({ person_id: w.desk.staffId, name: '가짜데스크', display_prefix: '데스크', display_name: '데스크 가짜데스크', job_title: null });
    expect(row(lead.staffId)).toEqual({ person_id: lead.staffId, name: '가짜팀장', display_prefix: '팀장', display_name: '팀장 가짜팀장', job_title: null });
    expect(row(dentist.staffId)).toEqual({ person_id: dentist.staffId, name: '가짜보존과', display_prefix: null, display_name: '보존과 원장', job_title: null });
    expect(row(w.a.staffId)).toEqual({ person_id: w.a.staffId, name: '가짜직원가', display_prefix: null, display_name: '가짜직원가', job_title: null });
    expect(row(w.ownerAccountId)).toEqual({ person_id: w.ownerAccountId, name: '대표원장', display_prefix: null, display_name: '대표원장', job_title: null });
    expect(JSON.stringify(rows)).not.toMatch(/010-\d{4}-\d{4}|가상시|desk1|admin/);

    // 데스크 직원도 라벨 행을 만들면 그것이 우선: 빈 접두어 = 접두어 없음, 다른 접두어로 바꿀 수 있음
    await m.query(`INSERT INTO core.person_label (staff_id, display_prefix) VALUES ($1, NULL)`, [w.desk.staffId]);
    rows = await dir();
    expect(row(w.desk.staffId)).toMatchObject({ display_prefix: null, display_name: '가짜데스크' });
    await m.query(`UPDATE core.person_label SET display_prefix = '실장' WHERE staff_id = $1`, [w.desk.staffId]);
    rows = await dir();
    expect(row(w.desk.staffId)).toMatchObject({ display_prefix: '실장', display_name: '실장 가짜데스크' });

    // 원장 표시 이름
    await m.query(`INSERT INTO core.person_label (account_id, display_name) VALUES ($1, '가짜대표')`, [w.ownerAccountId]);
    rows = await dir();
    expect(row(w.ownerAccountId)).toEqual({ person_id: w.ownerAccountId, name: '가짜대표', display_prefix: null, display_name: '가짜대표', job_title: null });
    await m.query(`UPDATE core.person_label SET display_name = NULL WHERE account_id = $1`, [w.ownerAccountId]);
    rows = await dir();
    expect(row(w.ownerAccountId)).toMatchObject({ name: '대표원장', display_name: '대표원장' });

    // 직종 보이기를 켜면 직원 직종만(원장 줄은 계속 NULL), 끄면 다시 NULL
    await setShowJob(true);
    rows = await dir();
    expect(row(w.a.staffId)!.job_title).toBe('치과위생사');
    expect(row(dentist.staffId)!.job_title).toBe('치과의사');
    expect(row(w.ownerAccountId)!.job_title).toBeNull();
    await setShowJob(false);
    rows = await dir();
    expect(rows.every((x) => x.job_title === null)).toBe(true);
    // 설정 행이 없어도 숨김(안전한 쪽)
    await m.query('BEGIN');
    try {
      await m.query(`DELETE FROM core.setting WHERE key = 'messenger_directory_show_job_title'`);
      expect((await m.query(`SELECT count(*)::int AS n FROM messenger.v_person_directory WHERE job_title IS NOT NULL`)).rows[0].n).toBe(0);
    } finally {
      await m.query('ROLLBACK');
    }
  });
});
