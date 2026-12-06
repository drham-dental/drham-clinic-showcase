// 0016 시스템 알림(2026-10-24): 다른 앱 → 메신저 알림 표. messenger_app만 INSERT·SELECT·DELETE, 다른 역할은 접근 없음.
// 같은 (source, external_id)는 한 줄, 칸 길이·수준·대상 종류 제한, NAS 백업 포함.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';

const ROLES = ['app_login', 'ops_writer', 'backup_reader', 'migrator', 'r_owner', 'r_desk', 'r_staff', 'r_display', 'messenger_app'];

describe('시스템 알림 messenger.system_notice (0016)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  let app: pg.Client;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
    app = await db.connect('app_login');
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await app?.end();
    await db?.drop();
  });

  const insert = (c: pg.Client, over: Record<string, unknown> = {}) => {
    const v = { source: 'inventory', external_id: 'stock-1', kind: 'stock_low', level: 2, title: '거즈 재고 부족', body: '가짜 알림', target_type: 'role', target_value: JSON.stringify(['desk']), link: null, ...over };
    return c.query(
      `INSERT INTO messenger.system_notice (source, external_id, kind, level, title, body, target_type, target_value, link)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9) ON CONFLICT (source, external_id) DO NOTHING RETURNING id`,
      [v.source, v.external_id, v.kind, v.level, v.title, v.body, v.target_type, v.target_value, v.link],
    );
  };

  it('권한: messenger_app만 SELECT·INSERT·DELETE(UPDATE 없음), 다른 역할은 없음 — 백업 전용 backup_reader의 읽기(모든 표, NAS 백업용)만 예외', async () => {
    const r = await m.query(
      `SELECT r AS role, p AS priv, has_table_privilege(r, 'messenger.system_notice', p) AS ok
       FROM unnest($1::text[]) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p`,
      [ROLES],
    );
    const granted = r.rows.filter((x) => x.ok && x.role !== 'migrator').map((x) => `${x.role}:${x.priv}`).sort();
    expect(granted).toEqual(['backup_reader:SELECT', 'messenger_app:DELETE', 'messenger_app:INSERT', 'messenger_app:SELECT']);
    // backup_reader의 읽기는 이 표에 준 권한이 아니라 pg_read_all_data(pg_dump 전용, bootstrap.ts)에서 옴
    expect((await m.query(`SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE table_schema = 'messenger' AND table_name = 'system_notice' AND grantee <> 'migrator'`)).rows[0].n).toBe(3);
    expect((await m.query(`SELECT relrowsecurity FROM pg_class WHERE oid = 'messenger.system_notice'::regclass`)).rows[0].relrowsecurity).toBe(true);
    expect((await m.query(`SELECT has_table_privilege('public', 'messenger.system_notice', 'SELECT') AS ok`)).rows[0].ok).toBe(false);
    expect(await expectSqlError(app.query(`SELECT * FROM messenger.system_notice`))).toMatch(/permission denied/);
    expect(await expectSqlError(insert(app))).toMatch(/permission denied/);
  });

  it('메신저가 넣고 읽고 지운다. 같은 (source, external_id)를 두 번 보내도 한 줄, 고치기는 거부', async () => {
    expect((await insert(msg)).rowCount).toBe(1);
    expect((await insert(msg, { title: '다른 제목' })).rowCount).toBe(0);
    expect((await insert(msg, { source: 'office' })).rowCount).toBe(1);
    const rows = (await msg.query(`SELECT source, external_id, title, level, target_value, created_at FROM messenger.system_notice ORDER BY id`)).rows;
    expect(rows.map((x) => [x.source, x.title])).toEqual([['inventory', '거즈 재고 부족'], ['office', '거즈 재고 부족']]);
    expect(rows[0].target_value).toEqual(['desk']);
    expect(rows[0].created_at).toBeInstanceOf(Date);
    expect(await expectSqlError(msg.query(`UPDATE messenger.system_notice SET title = 'x'`))).toMatch(/permission denied/);
    expect((await msg.query(`DELETE FROM messenger.system_notice WHERE source = 'office'`)).rowCount).toBe(1);
    // 기본 수준 1
    await msg.query(`INSERT INTO messenger.system_notice (source, external_id, kind, title, target_type, target_value) VALUES ('office', 'd1', 'memo', '가짜', 'channel', '"공지"')`);
    expect((await msg.query(`SELECT level FROM messenger.system_notice WHERE external_id = 'd1'`)).rows[0].level).toBe(1);
  });

  it('칸 제한: 수준 0~3, 대상 종류 channel·role·staff, 제목 40자·본문 300자, 읽음 칸 없음', async () => {
    expect(await expectSqlError(insert(msg, { external_id: 'e1', level: 4 }))).toMatch(/check/);
    expect(await expectSqlError(insert(msg, { external_id: 'e2', level: -1 }))).toMatch(/check/);
    expect(await expectSqlError(insert(msg, { external_id: 'e3', target_type: 'everyone' }))).toMatch(/check/);
    expect(await expectSqlError(insert(msg, { external_id: 'e4', title: '가'.repeat(41) }))).toMatch(/too long/);
    expect(await expectSqlError(insert(msg, { external_id: 'e5', body: '가'.repeat(301) }))).toMatch(/too long/);
    expect(await expectSqlError(insert(msg, { external_id: 'e6', title: '  ' }))).toMatch(/check/);
    expect(await expectSqlError(insert(msg, { external_id: 'e7', source: 'Inventory App' }))).toMatch(/check/);
    expect(await expectSqlError(insert(msg, { external_id: null }))).toMatch(/null/);
    expect((await insert(msg, { external_id: 'ok40', title: '가'.repeat(40), body: '가'.repeat(300), level: 3, target_type: 'staff' })).rowCount).toBe(1);
    expect((await insert(msg, { external_id: 'ok0', level: 0, target_type: 'channel' })).rowCount).toBe(1);
    const cols = (await m.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'system_notice' ORDER BY ordinal_position`)).rows.map((x) => x.column_name);
    expect(cols).toEqual(['id', 'source', 'external_id', 'kind', 'level', 'title', 'body', 'target_type', 'target_value', 'link', 'created_at']);
    expect(cols.some((c) => /read/.test(c))).toBe(false);
  });

  it('NAS 백업은 구조만(본문 제외). 행은 지우지 않고, 공지 표의 구조만 복원은 그대로', async () => {
    const marker = `가짜보고서본문${Date.now()}`;
    await msg.query(
      `INSERT INTO messenger.system_notice (source, external_id, kind, title, body, target_type, target_value)
       VALUES ('reports', 'fake-report-1', 'report', '가짜 알림', $1, 'role', '["owner"]')`,
      [marker],
    );
    const scope = await m.query(`SELECT name, nas, structure_only FROM ops.backup_scope WHERE name IN ('messenger.system_notice', 'messenger.notice', 'messenger.notice_ack') ORDER BY name`);
    expect(scope.rows).toEqual([
      { name: 'messenger.notice', nas: true, structure_only: true },
      { name: 'messenger.notice_ack', nas: true, structure_only: true },
      { name: 'messenger.system_notice', nas: true, structure_only: true },
    ]);
    expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.system_notice'`))).toMatch(/system_notice_structure_only/);
    expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.notice'`))).toMatch(/notice_structure_only/);
    const args = (await m.query(`SELECT a FROM ops.pg_dump_args() a`)).rows.map((x) => x.a);
    expect(args).toContain('--exclude-table-data=messenger.system_notice');
    expect(args).toContain('--exclude-table-data=messenger.notice');
    expect((await msg.query(`SELECT body FROM messenger.system_notice WHERE external_id = 'fake-report-1'`)).rows[0].body).toBe(marker);
  });
});
