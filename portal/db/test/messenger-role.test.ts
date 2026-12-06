// 0018 메신저 역할 정리(2026-10-24, ADR 006 §8):
// 1. messenger_app은 r_display 멤버(INHERIT FALSE, SET TRUE) — 대기실 TV 경로에서만 SET ROLE r_display로 v_queue_display를 읽는다.
// 2. 최소 권한: core.messenger_session·core.is_portal_admin 실행, core.v_staff_directory 읽기, core 스키마 사용권을 거둔다(함수·뷰는 남김).
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';

describe('메신저 역할 정리 (0018)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
    await m.query(`INSERT INTO messenger.queue_entry (patient_name, masked_name, department, sort_order) VALUES ('가짜환자', '가○자', '보존과', 1)`);
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await db?.drop();
  });

  /** 메신저가 대기실 TV 화면을 만들 때: 트랜잭션 안에서만 SET LOCAL ROLE r_display */
  const asDisplay = async <T>(fn: () => Promise<T>): Promise<T> => {
    await msg.query('BEGIN');
    try {
      await msg.query('SET LOCAL ROLE r_display');
      return await fn();
    } finally {
      await msg.query('ROLLBACK');
    }
  };

  describe('r_display 멤버십(물려받지 않음)', () => {
    it('messenger_app의 멤버십은 r_display 하나, INHERIT FALSE·SET TRUE·ADMIN 없음', async () => {
      const r = await m.query(`
        SELECT g.rolname AS role, am.inherit_option AS inherit, am.set_option AS set, am.admin_option AS admin
        FROM pg_auth_members am JOIN pg_roles g ON g.oid = am.roleid
        WHERE am.member = 'messenger_app'::regrole`);
      expect(r.rows).toEqual([{ role: 'r_display', inherit: false, set: true, admin: false }]);
    });

    it('SET ROLE 없이는 v_queue_display를 못 읽는다(r_display 권한이 섞이지 않음)', async () => {
      expect(await expectSqlError(msg.query(`SELECT * FROM messenger.v_queue_display`))).toMatch(/permission denied/);
      const r = await m.query(`SELECT has_table_privilege('messenger_app', 'messenger.v_queue_display', 'SELECT') AS ok`);
      expect(r.rows[0].ok).toBe(false);
    });

    it('SET ROLE r_display로 v_queue_display를 읽는다(가린 이름만), 끝나면 원래 역할', async () => {
      const rows = await asDisplay(async () => {
        expect((await msg.query(`SELECT current_user AS u`)).rows[0].u).toBe('r_display');
        return (await msg.query(`SELECT * FROM messenger.v_queue_display`)).rows;
      });
      expect(rows).toEqual([{ masked_name: '가○자', status: 'waiting', department: '보존과', sort_order: 1, reception_no: null }]);
      expect(JSON.stringify(rows)).not.toMatch(/가짜환자/);
      expect((await msg.query(`SELECT current_user AS u`)).rows[0].u).toBe('messenger_app');
    });

    it('r_display로는 그 뷰 말고 아무것도 못 읽고 못 쓴다(자기 messenger 표도)', async () => {
      for (const q of [
        'SELECT * FROM messenger.queue_entry',
        'SELECT * FROM messenger.department',
        'SELECT * FROM messenger.system_notice',
        'SELECT * FROM core.v_staff_directory',
        'SELECT * FROM core.staff',
        'SELECT * FROM core.account',
        'SELECT * FROM core.session',
        'SELECT * FROM core.device',
        'SELECT * FROM core.setting',
        'SELECT * FROM leave.request',
        'SELECT * FROM attendance.punch',
        'SELECT * FROM ops.access_log',
        `SELECT * FROM core.messenger_session('\\x00'::bytea)`,
        `SELECT core.is_portal_admin('\\x00'::bytea)`,
        `INSERT INTO messenger.queue_entry (patient_name) VALUES ('x')`,
        `UPDATE messenger.queue_entry SET status = 'done'`,
        `DELETE FROM messenger.queue_entry`,
        `CREATE TABLE messenger.x (id int)`,
      ]) {
        expect(await expectSqlError(asDisplay(() => msg.query(q))), q).toMatch(/permission denied/);
      }
    });

    it('r_display가 가진 권한 전부: 스키마는 messenger 사용권 하나, 표·뷰·시퀀스는 v_queue_display SELECT 하나', async () => {
      const schemas = await m.query(`
        SELECT nspname FROM pg_namespace
        WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' AND has_schema_privilege('r_display', oid, 'USAGE')
        ORDER BY 1`);
      expect(schemas.rows.map((x) => x.nspname)).toEqual(['messenger']);
      const rels = await m.query(`
        SELECT n.nspname || '.' || c.relname AS rel,
               array_remove(ARRAY[
                 CASE WHEN has_table_privilege('r_display', c.oid, 'SELECT') THEN 'SELECT' END,
                 CASE WHEN has_table_privilege('r_display', c.oid, 'INSERT') THEN 'INSERT' END,
                 CASE WHEN has_table_privilege('r_display', c.oid, 'UPDATE') THEN 'UPDATE' END,
                 CASE WHEN has_table_privilege('r_display', c.oid, 'DELETE') THEN 'DELETE' END,
                 CASE WHEN has_table_privilege('r_display', c.oid, 'TRUNCATE') THEN 'TRUNCATE' END,
                 CASE WHEN has_table_privilege('r_display', c.oid, 'REFERENCES') THEN 'REFERENCES' END,
                 CASE WHEN has_table_privilege('r_display', c.oid, 'TRIGGER') THEN 'TRIGGER' END], NULL) AS privs,
               has_any_column_privilege('r_display', c.oid, 'SELECT, INSERT, UPDATE, REFERENCES') AS cols
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'v', 'm', 'p', 'f', 'S') AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'`);
      const granted = rels.rows.filter((x) => x.privs.length > 0 || x.cols);
      expect(granted).toEqual([{ rel: 'messenger.v_queue_display', privs: ['SELECT'], cols: true }]);
    });

    it('다른 역할로는 SET ROLE 못 한다(r_owner·r_desk·r_staff·app_login·migrator)', async () => {
      for (const role of ['r_owner', 'r_desk', 'r_staff', 'app_login', 'migrator', 'backup_reader']) {
        await msg.query('BEGIN');
        try {
          expect(await expectSqlError(msg.query(`SET LOCAL ROLE ${role}`)), role).toMatch(/permission denied/);
        } finally {
          await msg.query('ROLLBACK');
        }
      }
    });
  });

  describe('최소 권한: 메신저는 포털 내부 세션 확인(introspect)만 쓴다', () => {
    it('core.messenger_session·core.is_portal_admin 실행, core.v_staff_directory 읽기 거부', async () => {
      const h = '\\x' + randomBytes(32).toString('hex');
      expect(await expectSqlError(msg.query(`SELECT * FROM core.messenger_session($1::bytea)`, [h]))).toMatch(/permission denied/);
      expect(await expectSqlError(msg.query(`SELECT core.is_portal_admin($1::bytea)`, [h]))).toMatch(/permission denied/);
      expect(await expectSqlError(msg.query(`SELECT * FROM core.v_staff_directory`))).toMatch(/permission denied/);
      const r = await m.query(`
        SELECT has_function_privilege('messenger_app', 'core.messenger_session(bytea)', 'EXECUTE') AS ms,
               has_function_privilege('messenger_app', 'core.is_portal_admin(bytea)', 'EXECUTE') AS adm,
               has_table_privilege('messenger_app', 'core.v_staff_directory', 'SELECT') AS dir,
               has_schema_privilege('messenger_app', 'core', 'USAGE') AS core_usage,
               has_function_privilege('public', 'core.messenger_session(bytea)', 'EXECUTE') AS pub_ms,
               has_function_privilege('public', 'core.is_portal_admin(bytea)', 'EXECUTE') AS pub_adm`);
      expect(r.rows[0]).toEqual({ ms: false, adm: false, dir: false, core_usage: false, pub_ms: false, pub_adm: false });
    });

    it('함수·뷰 자체는 남아 있다(지우지 않음), 부를 수 있는 역할 없음', async () => {
      const r = await m.query(`
        SELECT to_regprocedure('core.messenger_session(bytea)') IS NOT NULL AS ms,
               to_regprocedure('core.is_portal_admin(bytea)') IS NOT NULL AS adm,
               to_regclass('core.v_staff_directory') IS NOT NULL AS dir`);
      expect(r.rows[0]).toEqual({ ms: true, adm: true, dir: true });
      const who = await m.query(`
        SELECT r.rolname FROM pg_roles r
        WHERE r.rolname IN ('app_login', 'ops_writer', 'backup_reader', 'messenger_app', 'r_owner', 'r_desk', 'r_staff', 'r_display')
          AND (has_function_privilege(r.oid, 'core.messenger_session(bytea)', 'EXECUTE') OR has_function_privilege(r.oid, 'core.is_portal_admin(bytea)', 'EXECUTE'))`);
      expect(who.rows).toEqual([]);
    });

    it('메신저 자기 표는 그대로(대기 순번·과·시스템 알림)', async () => {
      expect((await msg.query(`SELECT count(*)::int AS n FROM messenger.queue_entry`)).rows[0].n).toBe(1);
      expect((await msg.query(`SELECT count(*)::int AS n FROM messenger.department`)).rows[0].n).toBeGreaterThanOrEqual(2);
      await msg.query(`SELECT count(*) FROM messenger.system_notice`);
    });
  });

  describe('0018 확인 블록: bootstrap이 멤버십을 안 줬거나 잘못 줬으면 마이그레이션 중단', () => {
    // 역할 멤버십은 클러스터 단위라 진짜 messenger_app을 건드리면 다른 시험 DB에 번진다 → 임시 역할 이름으로 같은 블록을 돌린다
    const sql = readFileSync(new URL('../migrations/0018_messenger_role_tidy.sql', import.meta.url), 'utf8');
    const block = sql.slice(sql.indexOf('DO $$'), sql.indexOf('END $$;') + 'END $$;'.length);
    it('없음·INHERIT TRUE·다른 멤버십이면 중단, 맞으면 통과', async () => {
      const sfx = randomBytes(4).toString('hex');
      const disp = `t_disp_${sfx}`;
      const app = `t_msg_${sfx}`;
      const other = `t_other_${sfx}`;
      const run = (c: pg.Client) => c.query(block.replaceAll("'r_display'", `'${disp}'`).replaceAll("'messenger_app'", `'${app}'`));
      const admin = await db.connect('admin');
      try {
        await admin.query(`CREATE ROLE ${disp} NOLOGIN; CREATE ROLE ${app} NOLOGIN; CREATE ROLE ${other} NOLOGIN`);
        expect(await expectSqlError(run(admin))).toMatch(/0018: .*r_display/);
        await admin.query(`GRANT ${disp} TO ${app} WITH INHERIT TRUE, SET TRUE`);
        expect(await expectSqlError(run(admin))).toMatch(/0018: /);
        await admin.query(`GRANT ${disp} TO ${app} WITH INHERIT FALSE, SET TRUE`); // 다시 주면 옵션이 바뀐다(bootstrap 재실행과 같음)
        await run(admin);
        await admin.query(`GRANT ${other} TO ${app} WITH INHERIT FALSE, SET TRUE`);
        expect(await expectSqlError(run(admin))).toMatch(/예상과 다릅니다/);
      } finally {
        await admin.query(`DROP ROLE IF EXISTS ${app}; DROP ROLE IF EXISTS ${disp}; DROP ROLE IF EXISTS ${other}`);
        await admin.end();
      }
    });
  });
});
