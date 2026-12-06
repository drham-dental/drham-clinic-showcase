// ToDo 3.7 민감 칼럼 보호 — P7·P8을 SQL 수준에서 먼저 통과(앱 버그가 있어도 DB가 막음).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { asRole, createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { ledgerGrant, makeWorld, type World } from './fixtures.ts';

describe('3.7 민감 정보와 본인 데이터 보호', () => {
  let db: TestDb;
  let m: pg.Client;
  let app: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    app = await db.connect('app_login');
    w = await makeWorld(m);
    await ledgerGrant(m, w.a.staffId, 'a-1');
    await ledgerGrant(m, w.b.staffId, 'b-1');
    await m.query(`INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by) VALUES ($1, '2026-10-26', 'full', 480, 'self', $2)`, [w.b.staffId, w.b.accountId]);
  });
  afterAll(async () => {
    await m?.end();
    await app?.end();
    await db?.drop();
  });

  const desk = () => ({ accountId: w.deskAccountId, staffId: w.desk.staffId });
  const staffA = () => ({ accountId: w.a.accountId, staffId: w.a.staffId });

  it('P7: 데스크 계정으로 다른 직원 생년월일·주소 열람 → 서버(DB)가 거부', async () => {
    await asRole(app, 'r_desk', desk(), async () => {
      expect(await expectSqlError(app.query('SELECT birth_date, address FROM core.staff_private'))).toMatch(/permission denied/);
    });
  });

  it('데스크는 다른 직원의 연락처(기본 정보)는 볼 수 있다(결정 ⑥)', async () => {
    await asRole(app, 'r_desk', desk(), async () => {
      const r = await app.query('SELECT name, phone FROM core.staff ORDER BY name');
      expect(r.rowCount).toBe(3);
      expect(r.rows.every((x) => x.phone)).toBe(true);
    });
  });

  it('직원은 본인 민감 정보만 보인다', async () => {
    await asRole(app, 'r_staff', staffA(), async () => {
      const r = await app.query('SELECT staff_id FROM core.staff_private');
      expect(r.rows).toEqual([{ staff_id: w.a.staffId }]);
      const s = await app.query('SELECT id FROM core.staff');
      expect(s.rows).toEqual([{ id: w.a.staffId }]);
    });
  });

  it('P8: 직원 계정으로 다른 직원 연차 통장 열람 → 거부(보이는 행 0)', async () => {
    await asRole(app, 'r_staff', staffA(), async () => {
      const other = await app.query('SELECT * FROM leave.ledger WHERE staff_id = $1', [w.b.staffId]);
      expect(other.rowCount).toBe(0);
      const mine = await app.query('SELECT entry_key FROM leave.ledger');
      expect(mine.rows).toEqual([{ entry_key: 'a-1' }]);
      const bal = await app.query('SELECT staff_id FROM leave.balance');
      expect(bal.rows).toEqual([{ staff_id: w.a.staffId }]);
    });
  });

  it('직원은 다른 직원의 신청 내용은 못 보고, 연차 달력에서 이름·날짜·종일/반차(+겹침 알림 제외 여부)만 본다(결정 D)', async () => {
    await asRole(app, 'r_staff', staffA(), async () => {
      expect((await app.query('SELECT * FROM leave.request')).rowCount).toBe(0);
      const cal = await app.query('SELECT * FROM leave.calendar');
      // 0052: 본인 칩·대리 표시용으로 staff_id·channel·requested_by 가 더해졌다(API 는 본인 건에만 대리 표시를 쓴다). 사유·메모는 없다
      expect(cal.rows).toEqual([{ leave_date: expect.any(Date), name: '가짜직원나', unit: 'full', status: 'pending', overlap_exempt: false,
        staff_id: w.b.staffId, channel: 'self', requested_by: w.b.accountId }]);
      expect(Object.keys(cal.rows[0])).not.toContain('memo');
    });
  });

  it('직원이 다른 직원 이름으로 신청 → 거부, 본인 신청은 허용', async () => {
    const ins = (staffId: string) => app.query(
      `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by) VALUES ($1, '2026-11-20', 'full', 480, 'self', $2)`,
      [staffId, w.a.accountId]);
    await asRole(app, 'r_staff', staffA(), async () => {
      expect(await expectSqlError(ins(w.b.staffId))).toMatch(/row-level security/);
    });
    await asRole(app, 'r_staff', staffA(), async () => {
      await ins(w.a.staffId);
    });
  });

  it('데스크 공용 계정은 대리 신청을 못 하고(0052, Q1), 본인 것만 신청한다. 다른 직원 신청·통장·출근율 예외도 안 보인다', async () => {
    await asRole(app, 'r_desk', desk(), async () => {
      expect(await expectSqlError(app.query(
        `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by)
         VALUES ($1, (now() AT TIME ZONE 'Asia/Seoul')::date, 'full', 480, 'desk_proxy', $2)`,
        [w.b.staffId, w.deskAccountId]))).toMatch(/row-level security/);
    });
    await asRole(app, 'r_desk', desk(), async () => {
      const own = await app.query(
        `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by)
         VALUES ($1, '2099-01-05', 'full', 480, 'self', $2) RETURNING channel`, [w.desk.staffId, w.deskAccountId]);
      expect(own.rows[0].channel).toBe('self');
      expect((await app.query('SELECT staff_id FROM leave.request')).rows.every((r) => r.staff_id === w.desk.staffId)).toBe(true);
      expect((await app.query('SELECT staff_id FROM leave.ledger WHERE staff_id = $1', [w.a.staffId])).rowCount).toBe(0);
      expect((await app.query('SELECT staff_id FROM leave.attendance_exception WHERE staff_id <> $1', [w.desk.staffId])).rowCount).toBe(0);
      // 데스크가 다른 직원 신청을 승인하는 것은 불가: 행 수준 보안 때문에 바뀌는 행이 0개
      const upd = await app.query(`UPDATE leave.request SET status = 'approved' WHERE staff_id = $1`, [w.b.staffId]);
      expect(upd.rowCount).toBe(0);
      expect(await expectSqlError(app.query(`UPDATE leave.request SET decided_at = now() WHERE staff_id = $1`, [w.b.staffId]))).toMatch(/permission denied/);
    });
    // 플래그가 켜진 사람의 데스크 계정이어도 대리는 안 된다(개인 직원 로그인에서만)
    await m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [w.desk.staffId]);
    try {
      await asRole(app, 'r_desk', desk(), async () => {
        expect((await app.query('SELECT core.staff_may_proxy_leave() AS ok')).rows[0].ok).toBe(false);
      });
    } finally {
      await m.query(`UPDATE core.staff SET can_request_leave_for_others = false WHERE id = $1`, [w.desk.staffId]);
    }
  });

  it('데스크·직원은 감사 기록·접속 기록·운영 표를 볼 수 없다', async () => {
    for (const [role, ctx] of [['r_desk', desk()], ['r_staff', staffA()]] as const) {
      await asRole(app, role, ctx, async () => {
        expect(await expectSqlError(app.query('SELECT * FROM ops.audit_log'))).toMatch(/permission denied/);
      });
      await asRole(app, role, ctx, async () => {
        expect(await expectSqlError(app.query('SELECT * FROM ops.backup_run'))).toMatch(/permission denied/);
      });
    }
  });

  it('중간관리자(플래그): 꺼지면 desk_proxy 거부, 켜면 대기 신청만. 동료 행(전화번호)·신청 사유·출근율 메모·통장은 직접 못 보고 계산 함수만(0052)', async () => {
    const ins = () =>
      app.query(
        `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by, memo)
         VALUES ($1, '2099-12-03', 'full', 480, 'desk_proxy', $2, '가짜 대리 메모') RETURNING id, channel, requested_by, staff_id`,
        [w.b.staffId, w.a.accountId],
      );
    await asRole(app, 'r_staff', staffA(), async () => {
      expect(await expectSqlError(ins())).toMatch(/row-level security/);
    });
    await asRole(app, 'r_staff', staffA(), async () => {
      expect(await expectSqlError(app.query('SELECT leave.proxy_leave_input($1)', [w.b.staffId]))).toMatch(/볼 수 없습니다/);
    });
    await m.query(`UPDATE leave.request SET memo = '가짜 개인 사유', reschedule_reason = NULL WHERE staff_id = $1`, [w.b.staffId]);
    await m.query(`INSERT INTO leave.attendance_exception (staff_id, period, kind, treatment, note) VALUES ($1, daterange('2026-01-05', '2026-01-06'), 'absence', 'absent', '가짜 결근 메모')`, [w.b.staffId]);
    await m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [w.a.staffId]);
    try {
      // 본인이 넣은 대리 건이어도 승인은 못 한다(트리거: 직원은 확정 전 취소만)
      await asRole(app, 'r_staff', staffA(), async () => {
        await ins();
        expect(await expectSqlError(app.query(`UPDATE leave.request SET status = 'approved' WHERE staff_id = $1 AND channel = 'desk_proxy'`, [w.b.staffId]))).toMatch(/확정 전/);
      });
      await asRole(app, 'r_staff', staffA(), async () => {
        const r = await ins();
        const proxyId = r.rows[0].id;
        expect(r.rows[0]).toMatchObject({ channel: 'desk_proxy', requested_by: w.a.accountId, staff_id: w.b.staffId });
        expect((await app.query('SELECT staff_id FROM core.staff_private')).rows).toEqual([{ staff_id: w.a.staffId }]);
        // 동료 core.staff 행(전화번호 포함)은 더 이상 안 보인다. 이름은 staff_names 로만
        expect((await app.query('SELECT id FROM core.staff')).rows).toEqual([{ id: w.a.staffId }]);
        expect((await app.query('SELECT name FROM core.staff_names WHERE id = $1', [w.b.staffId])).rowCount).toBe(1);
        // 동료의 본인 신청(사유)·근로조건·통장·출근율 예외는 0행. 본인이 넣은 대리 건만 보인다
        const reqs = (await app.query('SELECT id FROM leave.request WHERE staff_id = $1', [w.b.staffId])).rows.map((x) => x.id);
        expect(reqs).toEqual([proxyId]);
        for (const t of ['core.work_term', 'leave.ledger', 'leave.attendance_exception', 'leave.use_promotion']) {
          expect((await app.query(`SELECT 1 FROM ${t} WHERE staff_id = $1`, [w.b.staffId])).rowCount, t).toBe(0);
        }
        // 계산 함수: 필요한 칸만 — 전화번호·사유·결근 메모 없음
        const input = (await app.query('SELECT leave.proxy_leave_input($1) AS j', [w.b.staffId])).rows[0].j;
        const text = JSON.stringify(input);
        expect(input.staff.name).toBe('가짜직원나');
        expect(input.exceptions).toHaveLength(1);
        expect(text).not.toMatch(/010-|가짜 개인 사유|가짜 결근 메모|가짜 대리 메모|memo|note|reschedule|phone/);
        // 본인 것은 함수로 받지 않는다(본인 화면은 RLS 로 읽음)
        // 본인이 넣은 대리 건은 확정 전·오늘 이후만 취소
        expect((await app.query(`UPDATE leave.request SET status = 'cancelled_by_staff' WHERE id = $1`, [proxyId])).rowCount).toBe(1);
        await app.query('SAVEPOINT s');
        await expect(app.query('SELECT leave.proxy_leave_input($1)', [w.a.staffId])).rejects.toThrow(/볼 수 없습니다/);
        await app.query('ROLLBACK TO SAVEPOINT s');
      });
    } finally {
      await m.query(`UPDATE core.staff SET can_request_leave_for_others = false WHERE id = $1`, [w.a.staffId]);
    }
  });

  it('요청 문맥이 비어 있으면(로그인 정보 없음) 직원 역할은 아무것도 보지 못한다', async () => {
    await asRole(app, 'r_staff', {}, async () => {
      expect((await app.query('SELECT * FROM leave.ledger')).rowCount).toBe(0);
      expect((await app.query('SELECT * FROM core.staff_private')).rowCount).toBe(0);
    });
  });
});
