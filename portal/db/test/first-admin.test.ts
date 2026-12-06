// 첫 설치 원장 계정(ToDo 7.2 5단계): admin/12345 + 첫 로그인 강제 변경, 다시 실행해도 그대로
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { verifySecret } from '@dental/security';
import { ensureFirstAdmin } from '../src/first-admin.ts';
import { createTestDb, type TestDb } from './testdb.ts';

describe('첫 설치 원장 계정 (install.sh 5단계)', () => {
  let db: TestDb;
  let m: pg.Client;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
  });
  afterAll(async () => {
    await m?.end();
    await db?.drop();
  });

  it('원장 계정이 없으면 admin/12345(첫 로그인 강제 변경)를 만들고, 감사 기록이 남는다', async () => {
    expect(await ensureFirstAdmin(m)).toBe('created');
    const r = (await m.query(`SELECT login_id, password_hash, must_change_password, setup_completed_at FROM core.account WHERE role = 'owner'`)).rows;
    expect(r).toHaveLength(1);
    expect(r[0].login_id).toBe('admin');
    expect(r[0].must_change_password).toBe(true);
    expect(r[0].setup_completed_at).toBeNull();
    expect(await verifySecret(r[0].password_hash, '12345')).toBe(true);
    expect(Number((await m.query(`SELECT count(*) FROM ops.audit_log WHERE table_name = 'core.account'`)).rows[0].count)).toBeGreaterThanOrEqual(1);
  });

  it('다시 실행하면 아무것도 바꾸지 않는다(운영 중 원장 비밀번호를 되돌리지 않음)', async () => {
    await m.query(`UPDATE core.account SET password_hash = 'changed', must_change_password = false WHERE role = 'owner'`);
    expect(await ensureFirstAdmin(m)).toBe('exists');
    const r = (await m.query(`SELECT password_hash, must_change_password FROM core.account WHERE role = 'owner'`)).rows;
    expect(r).toEqual([{ password_hash: 'changed', must_change_password: false }]);
  });
});
