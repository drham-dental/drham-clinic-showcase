// ToDo 3.1 스키마와 역할 — app_login으로 DROP TABLE·다른 스키마 구조 변경 → 거부.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld } from './fixtures.ts';

describe('3.1 스키마와 역할', () => {
  let db: TestDb;
  let app: pg.Client;
  beforeAll(async () => {
    db = await createTestDb();
    const m = await db.connect('migrator');
    await makeWorld(m);
    await m.end();
    app = await db.connect('app_login');
  });
  afterAll(async () => {
    await app?.end();
    await db?.drop();
  });

  it('업무 스키마와 예약 스키마(inventory·revenue·patient)가 있다', async () => {
    const r = await app.query(`SELECT nspname FROM pg_namespace WHERE nspname IN ('core','leave','attendance','ops','inventory','revenue','patient') ORDER BY 1`);
    expect(r.rows.map((x) => x.nspname)).toEqual(['attendance', 'core', 'inventory', 'leave', 'ops', 'patient', 'revenue']);
  });

  it('app_login: 표 삭제·구조 변경·새 표 만들기 → 거부', async () => {
    expect(await expectSqlError(app.query('DROP TABLE core.staff'))).toMatch(/must be owner|권한/);
    expect(await expectSqlError(app.query('ALTER TABLE leave.ledger ADD COLUMN x int'))).toMatch(/must be owner/);
    expect(await expectSqlError(app.query('CREATE TABLE core.hack (x int)'))).toMatch(/permission denied/);
    expect(await expectSqlError(app.query('CREATE TABLE public.hack (x int)'))).toMatch(/permission denied/);
    expect(await expectSqlError(app.query('CREATE TABLE patient.x (x int)'))).toMatch(/permission denied/);
  });

  it('원장 역할로 바꿔도 구조 변경·삭제는 거부(DELETE 권한 없음)', async () => {
    await app.query('BEGIN');
    await app.query('SET LOCAL ROLE r_owner');
    expect(await expectSqlError(app.query('DROP TABLE core.staff'))).toMatch(/must be owner/);
    await app.query('ROLLBACK');
    await app.query('BEGIN');
    await app.query('SET LOCAL ROLE r_owner');
    expect(await expectSqlError(app.query('DELETE FROM core.staff'))).toMatch(/permission denied/);
    await app.query('ROLLBACK');
  });

  it('app_login 자체로는 직원·연차 표를 읽을 수 없다(역할을 골라야 함)', async () => {
    expect(await expectSqlError(app.query('SELECT * FROM core.staff'))).toMatch(/permission denied/);
    expect(await expectSqlError(app.query('SELECT * FROM leave.ledger'))).toMatch(/permission denied/);
    const names = await app.query('SELECT name FROM core.staff_names');   // 키오스크 이름 타일용
    expect(names.rowCount).toBe(3);
  });

  it('ops_writer: ops에 쓰기만 가능, 직원 표는 읽지도 못함', async () => {
    const ops = await db.connect('ops_writer');
    try {
      await ops.query(`INSERT INTO ops.health_snapshot (metrics) VALUES ('{"disk_used_pct": 41}')`);
      expect(await expectSqlError(ops.query('SELECT * FROM core.staff'))).toMatch(/permission denied/);
      expect(await expectSqlError(ops.query('SELECT * FROM ops.health_snapshot'))).toMatch(/permission denied/);
      expect(await expectSqlError(ops.query(`INSERT INTO core.setting (key, value, description) VALUES ('x', '1', 'x')`))).toMatch(/permission denied/);
    } finally {
      await ops.end();
    }
  });

  it('backup_reader: 전부 읽을 수 있지만(행 수준 보안 무시) 쓰기는 못 함', async () => {
    const b = await db.connect('backup_reader');
    try {
      expect((await b.query('SELECT * FROM core.staff_private')).rowCount).toBe(3);
      expect(await expectSqlError(b.query(`UPDATE core.staff SET phone = '1'`))).toMatch(/permission denied/);
    } finally {
      await b.end();
    }
  });

  it('O5: 명령 대기열은 허용 목록 밖 명령을 DB가 받지 않는다', async () => {
    await app.query('BEGIN');
    await app.query('SET LOCAL ROLE r_owner');
    await app.query(`INSERT INTO ops.command_queue (command) VALUES ('backup_now')`);
    expect(await expectSqlError(app.query(`INSERT INTO ops.command_queue (command) VALUES ('rm -rf /')`))).toMatch(/command_queue_command_check/);
    await app.query('ROLLBACK');
  });
});
