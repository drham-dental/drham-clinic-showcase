// 0050: 비밀번호·PIN·OTP 가 바뀌면 그 계정의 다른 세션을 DB가 끝낸다(앱 경로와 상관없이). OTP 재확인 잠금 칸. 가짜 데이터만.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, type TestDb } from './testdb.ts';
import { makeWorld, sha256, type World } from './fixtures.ts';

describe('0050 자격 증명 변경 → 다른 세션 끝냄', () => {
  let db: TestDb;
  let m: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    w = await makeWorld(m);
  });
  afterAll(async () => {
    await m?.end();
    await db?.drop();
  });

  const session = async (account: string, device: string) =>
    (
      await m.query(`INSERT INTO core.session (token_hash, account_id, device_id, expires_at) VALUES ($1, $2, $3, now() + interval '12 hours') RETURNING id`, [
        sha256(randomBytes(16)),
        account,
        device,
      ])
    ).rows[0].id as string;
  const live = async (ids: string[]) =>
    (await m.query(`SELECT id FROM core.session WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL ORDER BY id`, [ids])).rows.map((r) => r.id);

  it('바꾼 요청의 세션(app.session_id)만 남고 같은 계정의 나머지는 끝난다. 다른 계정은 그대로', async () => {
    const keep = await session(w.ownerAccountId, w.deskDeviceId);
    const other = await session(w.ownerAccountId, w.deskDeviceId);
    const someoneElse = await session(w.a.accountId, w.kioskDeviceId);
    const app = await db.connect('app_login');
    try {
      await app.query('BEGIN');
      await app.query(`SET LOCAL ROLE r_owner`);
      await app.query(`SELECT set_config('app.session_id', $1, true), set_config('app.account_id', $2, true)`, [keep, w.ownerAccountId]);
      await app.query(`UPDATE core.account SET password_hash = 'y' WHERE id = $1`, [w.ownerAccountId]);
      await app.query('COMMIT');
    } finally {
      await app.end();
    }
    expect(await live([keep, other, someoneElse])).toEqual([keep, someoneElse].sort());
  });

  it('PIN·OTP 비밀이 바뀌어도 같다. 문맥이 없으면(CLI·관리 작업) 그 계정 세션 모두 끝남', async () => {
    const s1 = await session(w.b.accountId, w.kioskDeviceId);
    const s2 = await session(w.b.accountId, w.deskDeviceId);
    await m.query(`UPDATE core.account SET pin_hash = 'new' WHERE id = $1`, [w.b.accountId]);
    expect(await live([s1, s2])).toEqual([]);
    const o1 = await session(w.ownerAccountId, w.deskDeviceId);
    await m.query(`UPDATE core.account SET totp_secret = '\\x00'::bytea WHERE id = $1`, [w.ownerAccountId]);
    expect(await live([o1])).toEqual([]);
  });

  it('로그인 실패 횟수·잠금·마지막 OTP 칸·PIN 첫 상태 표시만 바뀌면 세션은 그대로', async () => {
    const s = await session(w.a.accountId, w.kioskDeviceId);
    await m.query(`UPDATE core.account SET failed_attempts = 2, locked_at = NULL, totp_last_step = 5, pin_is_initial = false WHERE id = $1`, [w.a.accountId]);
    await m.query(`UPDATE core.account SET pin_hash = pin_hash WHERE id = $1`, [w.a.accountId]); // 같은 값
    expect(await live([s])).toEqual([s]);
  });

  it('OTP 재확인 실패 칸: 기본 0, 음수 거부, 새 접속 기록 이름 sessions_revoked', async () => {
    const r = await m.query(`SELECT otp_reauth_failures, otp_reauth_locked_until FROM core.account WHERE id = $1`, [w.ownerAccountId]);
    expect(r.rows[0]).toEqual({ otp_reauth_failures: 0, otp_reauth_locked_until: null });
    await expect(m.query(`UPDATE core.account SET otp_reauth_failures = -1 WHERE id = $1`, [w.ownerAccountId])).rejects.toThrow(/check/i);
    await m.query(`SELECT ops.log_access('sessions_revoked', 'account:x', '{}'::jsonb)`);
  });
});
