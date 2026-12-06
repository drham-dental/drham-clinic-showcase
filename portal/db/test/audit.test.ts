// ToDo 3.6 감사 기록과 접속 기록 — O2: 접속 기록 1건을 몰래 고치면 사슬 끊김을 찾아냄.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { asRole, createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld, type World } from './fixtures.ts';

describe('3.6 감사 기록과 접속 기록', () => {
  let db: TestDb;
  let m: pg.Client;
  let app: pg.Client;
  let admin: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    app = await db.connect('app_login');
    admin = await db.connect('admin');
    w = await makeWorld(m);
  });
  afterAll(async () => {
    await m?.end();
    await app?.end();
    await admin?.end();
    await db?.drop();
  });

  it('변경 전/후가 공통 트리거 하나로 기록되고, 누가·어느 기기에서 바꿨는지 남는다', async () => {
    await app.query('BEGIN');
    await app.query('SET LOCAL ROLE r_owner');
    await app.query("SELECT set_config('app.account_id', $1, true), set_config('app.device_id', $2, true)", [w.ownerAccountId, w.deskDeviceId]);
    await app.query(`UPDATE core.staff SET phone = '010-1111-2222' WHERE id = $1`, [w.a.staffId]);
    await app.query('COMMIT');
    const r = await m.query(`SELECT db_user, db_role, account_id, device_id, operation, before->>'phone' AS b, after->>'phone' AS a
      FROM ops.audit_log WHERE table_name = 'core.staff' AND operation = 'UPDATE' AND row_id = $1`, [w.a.staffId]);
    expect(r.rows).toEqual([{ db_user: 'app_login', db_role: 'r_owner', account_id: w.ownerAccountId, device_id: w.deskDeviceId, operation: 'UPDATE', b: '010-0000-9999', a: '010-1111-2222' }]);
  });

  it('비밀번호·PIN·토큰 해시는 감사 기록에 복사되지 않는다', async () => {
    const r = await m.query(`SELECT after FROM ops.audit_log WHERE table_name = 'core.account' LIMIT 1`);
    expect(Object.keys(r.rows[0].after)).not.toContain('pin_hash');
    expect(Object.keys(r.rows[0].after)).not.toContain('password_hash');
    const d = await m.query(`SELECT after FROM ops.audit_log WHERE table_name = 'core.device' LIMIT 1`);
    expect(Object.keys(d.rows[0].after)).not.toContain('token_hash');
  });

  it('감사 기록은 고치거나 지울 수 없다(표의 주인도)', async () => {
    expect(await expectSqlError(m.query(`UPDATE ops.audit_log SET after = '{}'`))).toMatch(/추가만/);
    expect(await expectSqlError(m.query(`DELETE FROM ops.audit_log`))).toMatch(/추가만/);
  });

  it('접속 기록은 함수로 남기고, 해시 사슬이 이어진다', async () => {
    await app.query(`SELECT set_config('app.account_id', $1, false)`, [w.a.accountId]);
    for (const e of ['login', 'view_sensitive', 'export', 'logout']) await app.query('SELECT ops.log_access($1, $2)', [e, 'test']);
    await app.query(`SELECT set_config('app.account_id', '', false)`);
    const rows = await m.query('SELECT id, prev_hash, hash, account_id FROM ops.access_log ORDER BY id');
    expect(rows.rowCount).toBe(4);
    for (let i = 1; i < rows.rows.length; i++) expect(Buffer.compare(rows.rows[i].prev_hash, rows.rows[i - 1].hash)).toBe(0);
    expect(rows.rows[0].account_id).toBe(w.a.accountId);
    const v = await m.query('SELECT * FROM ops.verify_access_log_chain()');
    expect(v.rows[0]).toMatchObject({ ok: true, checked: '4', broken_id: null });
  });

  it('접속 기록은 원장 역할로도 고칠 수 없다', async () => {
    await asRole(app, 'r_owner', { accountId: w.ownerAccountId }, async () => {
      expect(await expectSqlError(app.query(`UPDATE ops.access_log SET detail = '{}'`))).toMatch(/permission denied/);
    });
  });

  it('O2: DB 관리자가 트리거를 끄고 1건을 몰래 고치면 → 검사가 그 줄을 찾아낸다', async () => {
    const target = (await m.query('SELECT id FROM ops.access_log ORDER BY id OFFSET 1 LIMIT 1')).rows[0].id;
    await admin.query('ALTER TABLE ops.access_log DISABLE TRIGGER USER');
    await admin.query(`UPDATE ops.access_log SET detail = '{"tampered": true}' WHERE id = $1`, [target]);
    await admin.query('ALTER TABLE ops.access_log ENABLE TRIGGER USER');
    const v = await m.query('SELECT * FROM ops.verify_access_log_chain()');
    expect(v.rows[0]).toMatchObject({ ok: false, broken_id: target, reason: '기록 내용이 바뀜(해시 불일치)' });
  });

  it('O2: 중간 기록을 몰래 지워도 → 연결이 끊긴 곳을 찾아낸다', async () => {
    // 앞 시험에서 이미 변조한 DB와 섞이지 않게 새 DB에서 확인
    const fresh = await createTestDb();
    const fm = await fresh.connect('migrator');
    const fa = await fresh.connect('admin');
    try {
      for (const e of ['login', 'export', 'logout']) await fm.query('SELECT ops.log_access($1)', [e]);
      const ids = (await fm.query('SELECT id FROM ops.access_log ORDER BY id')).rows.map((r) => r.id);
      await fa.query('ALTER TABLE ops.access_log DISABLE TRIGGER USER');
      await fa.query('DELETE FROM ops.access_log WHERE id = $1', [ids[1]]);
      await fa.query('ALTER TABLE ops.access_log ENABLE TRIGGER USER');
      const v = await fm.query('SELECT * FROM ops.verify_access_log_chain()');
      expect(v.rows[0]).toMatchObject({ ok: false, broken_id: ids[2], reason: '직전 기록과 연결이 끊김(앞 기록이 바뀌었거나 지워짐)' });
    } finally {
      await fm.end();
      await fa.end();
      await fresh.drop();
    }
  });
});
