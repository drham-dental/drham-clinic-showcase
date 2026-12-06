// 0023 메신저 M3 공지·공지 확인(2026-10-27, 메신저 봇 요청 feature/m3-notice 25dd136, 원장 2026-10-26: 공지는 고치지 않음).
// messenger_app만 필요한 만큼(칸 단위 INSERT·UPDATE, purge_after 권한 없음, DELETE는 기한 지난 행만), 다른 역할은 없음.
// 가짜 데이터만.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld, sha256, type World } from './fixtures.ts';

const ROLES = ['app_login', 'ops_writer', 'backup_reader', 'migrator', 'r_owner', 'r_desk', 'r_staff', 'r_display', 'messenger_app'];
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const TABLES = ['notice', 'notice_ack'];

describe('메신저 M3 공지 (0023)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  let app: pg.Client;
  let w: World;
  let place1: string;
  let place2: string;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
    app = await db.connect('app_login');
    w = await makeWorld(m);
    const dev = async (location: string) =>
      (await m.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ($1, 'station', $2, $3) RETURNING id`, [`가짜-${location}`, location, sha256(randomBytes(16))])).rows[0].id as string;
    place1 = await dev('가짜 데스크 1');
    place2 = await dev('가짜 체어 2');
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await app?.end();
    await db?.drop();
  });

  const post = (over: Record<string, unknown> = {}) => {
    const v = { title: '가짜 공지', body: '가짜 내용입니다.', pinned: false, author_label: '데스크 가짜데스크', client_id: null, replaces_id: null, ...over };
    return msg.query(
      `INSERT INTO messenger.notice (title, body, pinned, author_device_id, author_person_id, author_account_id, author_label, client_id, replaces_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (client_id) WHERE client_id IS NOT NULL DO NOTHING RETURNING *`,
      [v.title, v.body, v.pinned, place1, w.desk.staffId, w.deskAccountId, v.author_label, v.client_id, v.replaces_id],
    );
  };
  const archive = (id: string) =>
    msg.query(`UPDATE messenger.notice SET archived_at = now(), archived_by_account_id = $2 WHERE id = $1 RETURNING *`, [id, w.ownerAccountId]);

  it('권한: messenger_app만 요청한 만큼(INSERT·UPDATE는 칸 단위, purge_after 없음), 다른 역할은 없음 — backup_reader 읽기만 예외. RLS 켜짐, PUBLIC 없음', async () => {
    const r = await m.query(
      `SELECT t, r AS role, p AS priv, has_table_privilege(r, 'messenger.' || t, p) AS ok
       FROM unnest($1::text[]) t, unnest($2::text[]) r, unnest($3::text[]) p`,
      [TABLES, ROLES, PRIVS],
    );
    const granted = (t: string) => r.rows.filter((x) => x.t === t && x.ok && x.role !== 'migrator').map((x) => `${x.role}:${x.priv}`).sort();
    expect(granted('notice')).toEqual(['backup_reader:SELECT', 'messenger_app:DELETE', 'messenger_app:SELECT']);
    expect(granted('notice_ack')).toEqual(['backup_reader:SELECT', 'messenger_app:SELECT']);

    const col = async (t: string, p: string) =>
      (await m.query(
        `SELECT attname FROM pg_attribute WHERE attrelid = ('messenger.' || $1)::regclass AND attnum > 0 AND NOT attisdropped
           AND has_column_privilege('messenger_app', attrelid, attname, $2) AND NOT has_table_privilege('messenger_app', attrelid, $2) ORDER BY attnum`,
        [t, p],
      )).rows.map((x) => x.attname);
    expect(await col('notice', 'INSERT')).toEqual(['id', 'title', 'body', 'pinned', 'author_device_id', 'author_person_id', 'author_account_id', 'author_label', 'sensitive_confirmed', 'client_id', 'replaces_id']);
    expect(await col('notice', 'UPDATE')).toEqual(['pinned', 'archived_at', 'archived_by_account_id']);
    expect(await col('notice_ack', 'INSERT')).toEqual(['notice_id', 'device_id']);
    expect(await col('notice_ack', 'UPDATE')).toEqual([]);
    const others = await m.query(
      `SELECT DISTINCT grantee FROM information_schema.column_privileges WHERE table_schema = 'messenger' AND table_name = ANY($1) AND grantee NOT IN ('migrator', 'messenger_app')`,
      [TABLES],
    );
    expect(others.rows).toEqual([]);
    expect((await m.query(`SELECT has_function_privilege('public', 'messenger.notice_guard()', 'EXECUTE') AS ok`)).rows[0].ok).toBe(false);

    for (const t of TABLES) {
      expect((await m.query(`SELECT relrowsecurity, pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = ('messenger.' || $1)::regclass`, [t])).rows[0]).toEqual({ relrowsecurity: true, owner: 'migrator' });
      expect((await m.query(`SELECT has_table_privilege('public', 'messenger.' || $1, 'SELECT') AS ok`, [t])).rows[0].ok).toBe(false);
      expect(await expectSqlError(app.query(`SELECT * FROM messenger.${t}`))).toMatch(/permission denied/);
    }
    const pol = await m.query(`SELECT tablename, policyname, roles::text[] AS roles, cmd FROM pg_policies WHERE schemaname = 'messenger' AND tablename = ANY($1) ORDER BY tablename, policyname`, [TABLES]);
    expect(pol.rows).toEqual([
      { tablename: 'notice', policyname: 'notice_messenger_insert', roles: ['messenger_app'], cmd: 'INSERT' },
      { tablename: 'notice', policyname: 'notice_messenger_purge', roles: ['messenger_app'], cmd: 'DELETE' },
      { tablename: 'notice', policyname: 'notice_messenger_select', roles: ['messenger_app'], cmd: 'SELECT' },
      { tablename: 'notice', policyname: 'notice_messenger_update', roles: ['messenger_app'], cmd: 'UPDATE' },
      { tablename: 'notice_ack', policyname: 'notice_ack_messenger', roles: ['messenger_app'], cmd: 'ALL' },
    ]);
    expect((await m.query(`SELECT has_schema_privilege('messenger_app', 'core', 'USAGE') AS ok`)).rows[0].ok).toBe(false);
  });

  it('올리기: 칸 제한(제목 1~40자·다듬은 값, 내용 1~1000자, 작성자 라벨), 같은 client_id는 한 건, 메신저는 created_at·archived_*·purge_after를 넣지 못함', async () => {
    const cid = randomUUID();
    const first = await post({ client_id: cid, pinned: true });
    expect(first.rowCount).toBe(1);
    expect(first.rows[0]).toMatchObject({ pinned: true, archived_at: null, archived_by_account_id: null, purge_after: null, sensitive_confirmed: false });
    expect((await post({ client_id: cid, title: '다른 제목' })).rowCount).toBe(0);

    expect((await post({ title: '가'.repeat(40) })).rowCount).toBe(1);
    expect(await expectSqlError(post({ title: '가'.repeat(41) }))).toMatch(/check/);
    expect(await expectSqlError(post({ title: '' }))).toMatch(/check/);
    expect(await expectSqlError(post({ title: ' 앞뒤 공백 ' }))).toMatch(/check/);
    expect((await post({ body: '가'.repeat(1000) })).rowCount).toBe(1);
    expect(await expectSqlError(post({ body: '가'.repeat(1001) }))).toMatch(/check/);
    expect(await expectSqlError(post({ body: '   ' }))).toMatch(/check/);
    expect(await expectSqlError(post({ author_label: ' ' }))).toMatch(/check/);
    expect(await expectSqlError(post({ author_label: '가'.repeat(41) }))).toMatch(/check/);
    expect(await expectSqlError(post({ replaces_id: randomUUID() }))).toMatch(/foreign key/);

    const ins = (extra: string, val: string) =>
      msg.query(
        `INSERT INTO messenger.notice (title, body, author_device_id, author_person_id, author_account_id, author_label, ${extra})
         VALUES ('가짜', '가짜', $1, $2, $3, '가짜', ${val})`,
        [place1, w.desk.staffId, w.deskAccountId],
      );
    expect(await expectSqlError(ins('created_at', `'2020-01-01'`))).toMatch(/permission denied/);
    expect(await expectSqlError(ins('purge_after', `now() + interval '10 years'`))).toMatch(/permission denied/);
    expect(await expectSqlError(ins('archived_at', 'now()'))).toMatch(/permission denied/);
    expect(await expectSqlError(ins('archived_by_account_id', `'${w.ownerAccountId}'`))).toMatch(/permission denied/);
    expect(await expectSqlError(m.query(`UPDATE messenger.notice SET replaces_id = id WHERE id = $1`, [first.rows[0].id]))).toMatch(/notice_not_self|고칠 수 없습니다/);
  });

  it('notice_guard: 고치기 거부(제목·내용·작성자·client_id·replaces_id·created_at), 게시 중 고정만 바꿈, 게시 중 purge_after 거부', async () => {
    const old = (await post({ title: '옛 공지' })).rows[0];
    const n = (await post({ title: '고칠 수 없는 공지', replaces_id: old.id })).rows[0];
    const edits: [string, unknown][] = [
      ['title', '고친 제목'],
      ['body', '고친 내용'],
      ['author_label', '다른 사람'],
      ['author_person_id', w.a.staffId],
      ['author_account_id', w.a.accountId],
      ['author_device_id', place2],
      ['sensitive_confirmed', true],
      ['client_id', randomUUID()],
      ['replaces_id', null],
      ['created_at', '2020-01-01T00:00:00Z'],
    ];
    for (const [c, v] of edits) {
      // 메신저는 칸 권한부터 없음
      expect(await expectSqlError(msg.query(`UPDATE messenger.notice SET ${c} = $2 WHERE id = $1`, [n.id, v]))).toMatch(/permission denied/);
      // 주인(migrator)이 고쳐도 트리거가 거부(23514)
      const e = await m.query(`UPDATE messenger.notice SET ${c} = $2 WHERE id = $1`, [n.id, v]).catch((x: { code: string; message: string }) => x);
      expect(e).toMatchObject({ code: '23514', message: expect.stringMatching(/고칠 수 없습니다/) });
    }
    expect(await expectSqlError(m.query(`UPDATE messenger.notice SET purge_after = now() + interval '1 day' WHERE id = $1`, [n.id]))).toMatch(/보관 기한이 없습니다/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.notice SET purge_after = now() WHERE id = $1`, [n.id]))).toMatch(/permission denied/);
    expect((await msg.query(`UPDATE messenger.notice SET pinned = true WHERE id = $1 RETURNING pinned`, [n.id])).rows).toEqual([{ pinned: true }]);
    expect((await msg.query(`UPDATE messenger.notice SET pinned = false WHERE id = $1 RETURNING pinned`, [n.id])).rows).toEqual([{ pinned: false }]);
    expect((await m.query(`SELECT title, body, replaces_id FROM messenger.notice WHERE id = $1`, [n.id])).rows[0]).toEqual({ title: '고칠 수 없는 공지', body: '가짜 내용입니다.', replaces_id: old.id });
    // 내리기 반쪽(누가 내렸는지 없음) 거부
    expect(await expectSqlError(msg.query(`UPDATE messenger.notice SET archived_at = now() WHERE id = $1`, [n.id]))).toMatch(/notice_archived_by/);
  });

  it('내리기: 고정이 풀리고 purge_after = archived_at + 1년, archived_at은 DB 시각. 내린 공지는 아무것도 못 바꿈(되살리기·다시 고정 거부)', async () => {
    const n = (await post({ pinned: true })).rows[0];
    // 미래 시각을 보내도 DB 시각으로(보관 기한 늘리기 막음)
    const a = (await msg.query(
      `UPDATE messenger.notice SET archived_at = now() + interval '5 years', archived_by_account_id = $2 WHERE id = $1 RETURNING *, now() AS db_now`,
      [n.id, w.ownerAccountId],
    )).rows[0];
    expect(a.pinned).toBe(false);
    expect(a.archived_at).toEqual(a.db_now);
    expect(a.archived_by_account_id).toBe(w.ownerAccountId);
    const diff = (await m.query(`SELECT purge_after = archived_at + interval '1 year' AS ok FROM messenger.notice WHERE id = $1`, [n.id])).rows[0];
    expect(diff.ok).toBe(true);

    for (const set of [`archived_at = NULL, archived_by_account_id = NULL`, `pinned = true`, `archived_at = now() + interval '1 day'`, `archived_by_account_id = '${w.a.accountId}'`]) {
      expect(await expectSqlError(msg.query(`UPDATE messenger.notice SET ${set} WHERE id = $1`, [n.id]))).toMatch(/내린 공지는 바꿀 수 없습니다/);
    }
    expect(await expectSqlError(m.query(`UPDATE messenger.notice SET purge_after = purge_after + interval '1 year' WHERE id = $1`, [n.id]))).toMatch(/내린 공지는 바꿀 수 없습니다/);
    expect(await expectSqlError(m.query(`UPDATE messenger.notice SET title = '고침' WHERE id = $1`, [n.id]))).toMatch(/고칠 수 없습니다/);
    // 바뀌지 않는 UPDATE(같은 값)는 그대로 됨
    expect((await msg.query(`UPDATE messenger.notice SET pinned = false WHERE id = $1`, [n.id])).rowCount).toBe(1);
    // 주인이 CHECK를 피해 넣어도 거부: 내린 공지는 고정 아님, purge_after는 내림과 함께
    expect(await expectSqlError(m.query(
      `INSERT INTO messenger.notice (title, body, pinned, author_device_id, author_person_id, author_account_id, author_label, archived_at, archived_by_account_id, purge_after)
       VALUES ('가짜', '가짜', true, $1, $2, $3, '가짜', now(), $3, now() + interval '1 year')`,
      [place1, w.desk.staffId, w.deskAccountId],
    ))).toMatch(/notice_archived_unpinned/);
  });

  it('새 공지로 바꾸기: 새로 올리며 replaces_id로 잇고 옛 공지를 내림. 지우기(M11)는 기한 지난 행만, 옛 공지가 지워지면 replaces_id만 NULL', async () => {
    const old = (await post({ title: '옛 매뉴얼', pinned: true })).rows[0];
    await msg.query('BEGIN');
    const fresh = (await post({ title: '새 매뉴얼', pinned: true, replaces_id: old.id })).rows[0];
    await archive(old.id);
    await msg.query('COMMIT');
    const live = await msg.query(`SELECT id FROM messenger.notice WHERE archived_at IS NULL AND id = ANY($1)`, [[old.id, fresh.id]]);
    expect(live.rows.map((x) => x.id)).toEqual([fresh.id]);

    // 게시 중·보관 중(기한 전) 공지는 메신저가 지우지 못함(조용히 0행)
    expect((await msg.query(`DELETE FROM messenger.notice WHERE id = ANY($1)`, [[old.id, fresh.id]])).rowCount).toBe(0);
    // 기한 지남(시험용으로 주인이 트리거를 잠깐 끄고 시각을 앞당김)
    await m.query('BEGIN');
    await m.query('ALTER TABLE messenger.notice DISABLE TRIGGER notice_guard');
    await m.query(`UPDATE messenger.notice SET created_at = now() - interval '2 years', archived_at = now() - interval '13 months', purge_after = now() - interval '1 month' WHERE id = $1`, [old.id]);
    await m.query('ALTER TABLE messenger.notice ENABLE TRIGGER notice_guard');
    await m.query('COMMIT');
    expect((await msg.query(`DELETE FROM messenger.notice WHERE purge_after <= now() AND id = ANY($1)`, [[old.id, fresh.id]])).rowCount).toBe(1);
    expect((await m.query(`SELECT replaces_id, title, pinned FROM messenger.notice WHERE id = $1`, [fresh.id])).rows[0]).toEqual({ replaces_id: null, title: '새 매뉴얼', pinned: true });
  });

  it('notice_ack: 기기 단위 한 번, core USAGE 없이 core.device 외래키, acked_at은 DB 시각, 고치기·지우기 없음, 공지·기기를 지우면 같이 지워짐', async () => {
    const n = (await post()).rows[0];
    const ack = (dev: string, notice = n.id) =>
      msg.query(`INSERT INTO messenger.notice_ack (notice_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [notice, dev]);
    expect((await ack(place1)).rowCount).toBe(1);
    expect((await ack(place1)).rowCount).toBe(0);
    expect((await ack(place2)).rowCount).toBe(1);
    expect(await expectSqlError(ack(randomUUID()))).toMatch(/foreign key/);
    expect(await expectSqlError(ack(place1, randomUUID()))).toMatch(/foreign key/);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.notice_ack (notice_id, device_id, acked_at) VALUES ($1, $2, '2020-01-01')`, [n.id, w.deskDeviceId]))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.notice_ack SET acked_at = now() WHERE notice_id = $1`, [n.id]))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`DELETE FROM messenger.notice_ack WHERE notice_id = $1`, [n.id]))).toMatch(/permission denied/);
    expect((await msg.query(`SELECT count(*)::int AS n FROM messenger.notice_ack WHERE notice_id = $1`, [n.id])).rows[0].n).toBe(2);

    // 기기를 지우면 그 기기의 확인도(기기는 평소 해제만, migrator만 지움)
    const tmp = (await m.query(`INSERT INTO core.device (name, purpose, token_hash) VALUES ('가짜-지울기기', 'desk', $1) RETURNING id`, [sha256(randomBytes(16))])).rows[0].id;
    await ack(tmp);
    await m.query(`DELETE FROM core.device WHERE id = $1`, [tmp]);
    expect((await m.query(`SELECT count(*)::int AS n FROM messenger.notice_ack WHERE device_id = $1`, [tmp])).rows[0].n).toBe(0);

    // 공지가 기한 지나 지워지면 확인 기록도 CASCADE
    await archive(n.id);
    await m.query('BEGIN');
    await m.query('ALTER TABLE messenger.notice DISABLE TRIGGER notice_guard');
    await m.query(`UPDATE messenger.notice SET purge_after = now() - interval '1 second', created_at = now() - interval '2 years', archived_at = now() - interval '1 year 1 second' WHERE id = $1`, [n.id]);
    await m.query('ALTER TABLE messenger.notice ENABLE TRIGGER notice_guard');
    await m.query('COMMIT');
    expect((await msg.query(`DELETE FROM messenger.notice WHERE purge_after <= now() AND id = $1`, [n.id])).rowCount).toBe(1);
    expect((await m.query(`SELECT count(*)::int AS n FROM messenger.notice_ack WHERE notice_id = $1`, [n.id])).rows[0].n).toBe(0);
  });

  it('백업: 공지·공지 확인 표는 NAS 백업에 구조만(데이터 제외, 원장 2026-10-27 — 내린 공지는 백업하지 않음), 해제할 수 없음', async () => {
    expect((await m.query(`SELECT name, kind, nas, nas_retention_days, structure_only FROM ops.backup_scope WHERE name LIKE 'messenger.notice%' ORDER BY name`)).rows).toEqual([
      { name: 'messenger.notice', kind: 'table', nas: true, nas_retention_days: null, structure_only: true },
      { name: 'messenger.notice_ack', kind: 'table', nas: true, nas_retention_days: null, structure_only: true },
    ]);
    expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.notice'`))).toMatch(/notice_structure_only/);
    expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.notice_ack'`))).toMatch(/notice_structure_only/);
    const args = (await m.query(`SELECT a FROM ops.pg_dump_args() a`)).rows.map((x) => x.a);
    expect(args).toContain('--exclude-table-data=messenger.notice');
    expect(args).toContain('--exclude-table-data=messenger.notice_ack');

    // 확인표(행 수)에서도 빠짐 — 복원하면 비어 있는 게 정상. 게시 중·내린 공지가 있어도 같음
    const live = (await post({ title: '게시 중 공지' })).rows[0];
    const gone = (await post({ title: '내릴 공지' })).rows[0];
    await archive(gone.id);
    await msg.query(`INSERT INTO messenger.notice_ack (notice_id, device_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [live.id, place1]);
    const bk = await db.connect('backup_reader');
    try {
      const items = (await bk.query(`SELECT item FROM ops.backup_checks()`)).rows.map((x) => x.item);
      expect(items.filter((x: string) => x.startsWith('rows:messenger.notice'))).toEqual([]);
      expect(items).toContain('rows:messenger.message');
    } finally {
      await bk.end();
    }
    // 보관 기한은 백업과 무관하게 그대로: 내린 뒤 1년
    expect((await m.query(`SELECT purge_after = archived_at + interval '1 year' AS ok FROM messenger.notice WHERE id = $1`, [gone.id])).rows).toEqual([{ ok: true }]);
  });
});
