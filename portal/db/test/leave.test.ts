// ToDo 3.4 leave 표 — 통장 UPDATE·DELETE → 거부, 사유 없는 시기변경 → 거부.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { asRole, createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { ledgerGrant, makeWorld, type World } from './fixtures.ts';

describe('3.4 leave 표', () => {
  let db: TestDb;
  let m: pg.Client;
  let app: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    app = await db.connect('app_login');
    w = await makeWorld(m);
  });
  afterAll(async () => {
    await m?.end();
    await app?.end();
    await db?.drop();
  });

  const owner = () => ({ accountId: w.ownerAccountId });

  it('통장은 추가만: UPDATE·DELETE·TRUNCATE는 표의 주인(migrator)도 거부', async () => {
    const id = await ledgerGrant(m, w.a.staffId, 'k-ledger-1');
    expect(await expectSqlError(m.query('UPDATE leave.ledger SET minutes = 9999 WHERE id = $1', [id]))).toMatch(/추가만 할 수 있는 기록/);
    expect(await expectSqlError(m.query('DELETE FROM leave.ledger WHERE id = $1', [id]))).toMatch(/추가만 할 수 있는 기록/);
    expect(await expectSqlError(m.query('TRUNCATE leave.ledger'))).toMatch(/추가만 할 수 있는 기록/);
  });

  it('원장 역할도 통장 UPDATE·DELETE 권한이 없다', async () => {
    await asRole(app, 'r_owner', owner(), async () => {
      expect(await expectSqlError(app.query('UPDATE leave.ledger SET minutes = 1'))).toMatch(/permission denied/);
    });
    await asRole(app, 'r_owner', owner(), async () => {
      expect(await expectSqlError(app.query('DELETE FROM leave.ledger'))).toMatch(/permission denied/);
    });
  });

  it('같은 멱등 키(entry_key)는 두 번 들어가지 않는다(S15 중복 방지)', async () => {
    await ledgerGrant(m, w.a.staffId, 'k-dup');
    expect(await expectSqlError(ledgerGrant(m, w.a.staffId, 'k-dup'))).toMatch(/ledger_entry_key_key/);
  });

  it('정정은 반대 기록 추가로만: 같은 직원·반대 부호여야 함', async () => {
    const id = await ledgerGrant(m, w.a.staffId, 'k-wrong', 480);
    const ins = (minutes: number) => m.query(
      `INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, explanation, reverses_id)
       VALUES ($1, $2, 'correction', '2025-04-03', $3, '입력 실수 정정', $4)`, [w.a.staffId, `k-fix-${minutes}`, minutes, id]);
    expect(await expectSqlError(ins(-240))).toMatch(/반대 부호/);
    await ins(-480);
  });

  it("'거절' 상태는 없다", async () => {
    expect(await expectSqlError(m.query(
      `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, status, channel, requested_by, decided_by, decided_at)
       VALUES ($1, '2026-11-02', 'full', 480, 'rejected', 'self', $2, $3, now())`, [w.a.staffId, w.a.accountId, w.ownerAccountId],
    ))).toMatch(/request_status_check/);
  });

  async function pending(staff = w.a, date = '2026-11-03'): Promise<string> {
    const r = await m.query(
      `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by) VALUES ($1, $2, 'full', 480, 'self', $3) RETURNING id`,
      [staff.staffId, date, staff.accountId]);
    return r.rows[0].id;
  }

  it('S4: 사유 없는 시기변경 요청 → 거부, 사유가 있으면 저장', async () => {
    const id = await pending();
    await asRole(app, 'r_owner', owner(), async () => {
      expect(await expectSqlError(app.query(
        `UPDATE leave.request SET status = 'reschedule_requested', decided_by = $2, decided_at = now(), reschedule_reason = '  ' WHERE id = $1`,
        [id, w.ownerAccountId]))).toMatch(/reschedule_needs_reason/);
    });
    await asRole(app, 'r_owner', owner(), async () => {
      await app.query(
        `UPDATE leave.request SET status = 'reschedule_requested', decided_by = $2, decided_at = now(), reschedule_reason = '같은 날 2명 부재' WHERE id = $1`,
        [id, w.ownerAccountId]);
    });
  });

  it('같은 날 대기·승인 신청은 하나만', async () => {
    await pending(w.a, '2026-11-10');
    expect(await expectSqlError(pending(w.a, '2026-11-10'))).toMatch(/request_one_active_per_day/);
  });

  it('S5: 직원은 확정 전(대기) 본인 신청을 오늘 이후 날짜만 취소, 승인·지난 날짜·이미 취소된 건은 불가(0052)', async () => {
    const p = await pending(w.a, '2099-11-11');
    const approved = await pending(w.a, '2099-11-12');
    const past = await pending(w.a, '2020-11-13');
    await m.query(`UPDATE leave.request SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [approved, w.ownerAccountId]);
    const staff = { accountId: w.a.accountId, staffId: w.a.staffId };
    await asRole(app, 'r_staff', staff, async () => {
      const r = await app.query(`UPDATE leave.request SET status = 'cancelled_by_staff' WHERE id = $1`, [p]);
      expect(r.rowCount).toBe(1);
    });
    await asRole(app, 'r_staff', staff, async () => {
      expect(await expectSqlError(app.query(`UPDATE leave.request SET status = 'cancelled_by_staff' WHERE id = $1`, [approved]))).toMatch(/확정 전/);
    });
    await asRole(app, 'r_staff', staff, async () => {   // 지난 날짜의 대기 건은 원장만 정리
      expect(await expectSqlError(app.query(`UPDATE leave.request SET status = 'cancelled_by_staff' WHERE id = $1`, [past]))).toMatch(/지난 날짜/);
    });
    // 원장이 이미 취소한 건을 직원이 다시 '직원 취소'로 덮어쓰지 못한다
    const byOwner = await pending(w.a, '2099-11-17');
    await m.query(`UPDATE leave.request SET status = 'cancelled_by_owner', decided_by = $2, decided_at = now() WHERE id = $1`, [byOwner, w.ownerAccountId]);
    await asRole(app, 'r_staff', staff, async () => {
      expect(await expectSqlError(app.query(`UPDATE leave.request SET status = 'cancelled_by_staff' WHERE id = $1`, [byOwner]))).toMatch(/확정 전/);
    });
    await asRole(app, 'r_staff', staff, async () => {   // 상태를 그대로 두는 UPDATE 도 막는다(취소 말고는 못 바꿈)
      expect(await expectSqlError(app.query(`UPDATE leave.request SET status = status WHERE id = $1`, [p]))).toMatch(/취소하는 것만/);
    });
    expect((await m.query('SELECT status FROM leave.request WHERE id = $1', [byOwner])).rows[0].status).toBe('cancelled_by_owner');
    const q = await pending(w.a, '2099-11-16');
    await asRole(app, 'r_staff', staff, async () => {   // 직원이 스스로 승인하는 것도 불가
      expect(await expectSqlError(app.query(`UPDATE leave.request SET status = 'approved' WHERE id = $1`, [q]))).toMatch(/row-level security|바꿀 수 없습니다|확정 전/);
    });
  });

  it('승인된 신청의 취소는 원장만(승인 → 원장 취소)', async () => {
    const id = await pending(w.b, '2026-11-13');
    await m.query(`UPDATE leave.request SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [id, w.ownerAccountId]);
    await asRole(app, 'r_owner', owner(), async () => {
      await app.query(`UPDATE leave.request SET status = 'cancelled_by_owner' WHERE id = $1`, [id]);
    });
  });

  it('신청 내용(날짜 등)은 나중에 바꿀 수 없다', async () => {
    const id = await pending(w.b, '2026-11-16');
    expect(await expectSqlError(m.query(`UPDATE leave.request SET leave_date = '2026-11-17' WHERE id = $1`, [id]))).toMatch(/바꿀 수 없습니다/);
  });

  it('출근율 예외: 같은 직원의 기간 겹침 → 거부', async () => {
    const ins = (from: string, to: string) => m.query(
      `INSERT INTO leave.attendance_exception (staff_id, period, kind, treatment) VALUES ($1, daterange($2::date, $3::date, '[]'), 'unpaid_leave', 'excluded')`,
      [w.a.staffId, from, to]);
    await ins('2026-07-01', '2026-07-14');
    expect(await expectSqlError(ins('2026-07-14', '2026-07-20'))).toMatch(/attendance_exception_no_overlap/);
  });

  it('제62조 일괄 차감 신청은 합의서 연결이 필수', async () => {
    expect(await expectSqlError(m.query(
      `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, status, channel, requested_by, decided_by, decided_at)
       VALUES ($1, '2026-10-02', 'full', 480, 'approved', 'art62_bulk', $2, $2, now())`, [w.b.staffId, w.ownerAccountId],
    ))).toMatch(/check/);
  });
});
