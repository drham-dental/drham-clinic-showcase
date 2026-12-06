// 0044 연결 할 일. 메신저 9cb111b8(v0.2.25) 원본을 포털 규칙으로 확인한다. SQL 본문은 46430ed 와 같다. 가짜 데이터만.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { currentVersion, loadMigrations } from '../src/migrate.ts';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';

const TABLES = ['todo_workflow', 'todo_workflow_step', 'todo_workflow_run', 'todo_chain_event'];
const ROLES = ['app_login', 'ops_writer', 'backup_reader', 'r_owner', 'r_desk', 'r_staff', 'r_display', 'messenger_app'];
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

describe('연결 할 일 (0044)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await db?.drop();
  });

  it('0044가 적용되어 있고, 옛 0036 할 일 객체는 없다', async () => {
    expect(loadMigrations().some((file) => file.version === 44 && file.name === 'todo_workflow')).toBe(true);
    expect(await currentVersion(m)).toBeGreaterThanOrEqual(45);
    const old = await m.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'messenger' AND c.relname = 'todo_workflow' AND c.relkind = 'r'`,
    );
    expect(old.rows).toHaveLength(1);
    expect((await m.query(`SELECT to_regclass('messenger.todo') AS t`)).rows[0].t).toBeNull();
  });

  it('권한은 messenger_app 만 읽고 쓰고, backup_reader 는 읽기만. RLS·주인 migrator, PUBLIC 없음, SECURITY DEFINER 없음', async () => {
    const r = await m.query(
      `SELECT t, r AS role, p AS priv, has_table_privilege(r, 'messenger.' || t, p) AS ok
       FROM unnest($1::text[]) t, unnest($2::text[]) r, unnest($3::text[]) p`,
      [TABLES, ROLES, PRIVS],
    );
    for (const t of TABLES) {
      expect(r.rows.filter((x) => x.t === t && x.ok).map((x) => `${x.role}:${x.priv}`).sort(), t).toEqual([
        'backup_reader:SELECT', 'messenger_app:DELETE', 'messenger_app:INSERT', 'messenger_app:SELECT', 'messenger_app:UPDATE',
      ]);
      expect((await m.query(`SELECT relrowsecurity, pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = ('messenger.' || $1)::regclass`, [t])).rows[0]).toEqual({
        relrowsecurity: true,
        owner: 'migrator',
      });
      expect((await m.query(`SELECT has_table_privilege('public', 'messenger.' || $1, 'SELECT') AS ok`, [t])).rows[0].ok).toBe(false);
    }
    const pol = await m.query(
      `SELECT c.relname AS t, pol.polname, pg_get_userbyid(pol.polroles[1]) AS role, array_length(pol.polroles, 1) AS n
         FROM pg_policy pol
         JOIN pg_class c ON c.oid = pol.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'messenger' AND c.relname = ANY($1)
        ORDER BY c.relname`,
      [TABLES],
    );
    expect(pol.rows).toEqual([...TABLES].sort().map((t) => ({ t, polname: `${t}_messenger`, role: 'messenger_app', n: 1 })));
    const secdef = await m.query(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'messenger' AND p.prosecdef
          AND (p.proname LIKE 'todo_workflow%' OR p.proname LIKE 'todo_chain%')`,
    );
    expect(secdef.rows).toEqual([]);
  });

  it('시드 3개와 단계 6개, 할 일 칸 run_id·chain_step, 백업은 데이터 포함. 다시 실행해도 그대로', async () => {
    const flows = await m.query(`SELECT key, name FROM messenger.todo_workflow ORDER BY key`);
    expect(flows.rows).toEqual([
      { key: 'lab-order', name: '기공 의뢰' },
      { key: 'repair', name: '수리 요청' },
      { key: 'supply-order', name: '재료 주문' },
    ]);
    expect((await m.query(`SELECT count(*)::int AS n FROM messenger.todo_workflow_step`)).rows[0].n).toBe(6);
    const cols = (await m.query(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'messenger' AND table_name = 'todo_task' AND column_name IN ('run_id', 'chain_step')
        ORDER BY column_name`,
    )).rows;
    expect(cols).toEqual([
      { column_name: 'chain_step', is_nullable: 'YES' },
      { column_name: 'run_id', is_nullable: 'YES' },
    ]);
    const scope = await m.query(
      `SELECT name, kind, nas, structure_only FROM ops.backup_scope WHERE name LIKE 'messenger.todo_workflow%' OR name = 'messenger.todo_chain_event' ORDER BY name`,
    );
    expect(scope.rows).toEqual([
      { name: 'messenger.todo_chain_event', kind: 'table', nas: true, structure_only: false },
      { name: 'messenger.todo_workflow', kind: 'table', nas: true, structure_only: false },
      { name: 'messenger.todo_workflow_run', kind: 'table', nas: true, structure_only: false },
      { name: 'messenger.todo_workflow_step', kind: 'table', nas: true, structure_only: false },
    ]);
    const args = (await m.query(`SELECT a FROM ops.pg_dump_args() AS a`)).rows.map((x) => x.a).join(' ');
    expect(args).not.toMatch(/todo_workflow|todo_chain_event/);
    const sql = readFileSync(new URL('../migrations/0044_todo_workflow.sql', import.meta.url), 'utf8');
    await m.query(sql);
    expect((await m.query(`SELECT count(*)::int AS n FROM messenger.todo_workflow`)).rows[0].n).toBe(3);
    expect((await m.query(`SELECT count(*)::int AS n FROM messenger.todo_workflow_step`)).rows[0].n).toBe(6);
    expect((await m.query(`SELECT count(*)::int AS n FROM ops.backup_scope WHERE name = 'messenger.todo_workflow'`)).rows[0].n).toBe(1);
    await msg.query(`INSERT INTO messenger.todo_task (target, text, from_place) VALUES ('데스크', '가짜 연결 없는 일', '가짜 데스크')`);
    expect(await expectSqlError(msg.query(`SELECT * FROM core.staff`))).toMatch(/permission denied/);
  });
});
