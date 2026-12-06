// ToDo 3.3 core 표 — 같은 직원에 겹치는 근로조건 기간 → DB가 거부.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { addStaff } from './fixtures.ts';

describe('3.3 core 표', () => {
  let db: TestDb;
  let m: pg.Client;
  let staffId: string;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    staffId = (await addStaff(m, '가짜직원', '2025-03-02')).staffId; // 2025-03-02부터 근로조건 1건
  });
  afterAll(async () => {
    await m?.end();
    await db?.drop();
  });

  const term = (from: string, to: string | null, minutes = [360, 0, 360, 0, 360, 0, 0]) =>
    m.query(`INSERT INTO core.work_term (staff_id, period, employment_type, daily_minutes) VALUES ($1, daterange($2::date, $3::date, '[]'), 'part_time', $4)`, [staffId, from, to, minutes]);

  it('같은 직원에게 겹치는 근로조건 기간 → 거부', async () => {
    expect(await expectSqlError(term('2025-06-01', '2025-12-31'))).toMatch(/work_term_no_overlap/);
  });

  it('기간을 끝내고 다음 날부터 새 조건(정규 → 알바 전환)은 허용', async () => {
    await m.query(`UPDATE core.work_term SET period = daterange('2025-03-02', '2026-02-28', '[]') WHERE staff_id = $1`, [staffId]);
    await term('2026-03-01', null);
    const r = await m.query(`SELECT employment_type, weekly_minutes FROM core.work_term WHERE staff_id = $1 ORDER BY lower(period)`, [staffId]);
    expect(r.rows).toEqual([{ employment_type: 'regular', weekly_minutes: 2400 }, { employment_type: 'part_time', weekly_minutes: 1080 }]);
  });

  it('알바 판단 = 그날 근로조건의 계약상 주 소정근로시간 < 40시간 (Q16 결정)', async () => {
    const f = await m.query(`SELECT core.is_part_time($1, '2026-02-28') AS before, core.is_part_time($1, '2026-03-01') AS after`, [staffId]);
    expect(f.rows[0]).toEqual({ before: false, after: true });
  });

  it('요일 배열이 7칸이 아니거나 근무 요일이 없거나 하루 24시간을 넘으면 거부', async () => {
    expect(await expectSqlError(term('2030-01-01', null, [480, 480]))).toMatch(/check/);
    expect(await expectSqlError(term('2030-01-01', null, [0, 0, 0, 0, 0, 0, 0]))).toMatch(/check/);
    expect(await expectSqlError(term('2030-01-01', null, [1500, 0, 0, 0, 0, 0, 0]))).toMatch(/check/);
  });

  it('퇴사 상태인데 마지막 근무일이 없으면 거부, 마지막 근무일이 입사일보다 빠르면 거부', async () => {
    expect(await expectSqlError(m.query(`UPDATE core.staff SET status = 'retired' WHERE id = $1`, [staffId]))).toMatch(/check/);
    expect(await expectSqlError(m.query(`UPDATE core.staff SET last_work_date = '2020-01-01' WHERE id = $1`, [staffId]))).toMatch(/check/);
  });

  it('원장(관리자) 계정은 하나만 활성', async () => {
    await m.query(`INSERT INTO core.account (role, login_id, password_hash) VALUES ('owner', 'admin', 'x')`);
    expect(await expectSqlError(m.query(`INSERT INTO core.account (role, login_id, password_hash) VALUES ('owner', 'admin2', 'x')`))).toMatch(/account_single_owner/);
  });

  it('직원 계정은 PIN 해시가, 원장·데스크 계정은 아이디·비밀번호가 있어야 함', async () => {
    expect(await expectSqlError(m.query(`INSERT INTO core.account (staff_id, role) VALUES ($1, 'staff')`, [staffId]))).toMatch(/check/);
    expect(await expectSqlError(m.query(`INSERT INTO core.account (staff_id, role, login_id) VALUES ($1, 'desk', 'd')`, [staffId]))).toMatch(/check/);
  });

  it('S10: 반차 연간 상한을 법정 최소(연 5일분) 미만으로 저장 → 거부, 5일·상한 없음은 허용', async () => {
    const set = (v: string) => m.query(`UPDATE core.setting SET value = $1::jsonb WHERE key = 'half_day_annual_cap_days'`, [v]);
    expect(await expectSqlError(set('3'))).toMatch(/법정 최소\(연 5일분\)/);
    await set('5');
    await set('null');
  });

  it('기본 설정값: 알바 연차 꺼짐, 출퇴근 사진 꺼짐·30일 보관, 중복 스캔 60초, 취소 5초, 같은 날 2명부터 안내, 대기실 번호 모드 꺼짐', async () => {
    const r = await m.query(`SELECT key, value FROM core.setting WHERE key = ANY($1) ORDER BY key`, [
      ['display_number_mode', 'leave_overlap_notice_threshold', 'parttime_leave_enabled', 'attendance_photo_enabled', 'attendance_photo_retention_days', 'punch_duplicate_window_seconds', 'punch_cancel_seconds'],
    ]);
    expect(Object.fromEntries(r.rows.map((x) => [x.key, x.value]))).toEqual({
      attendance_photo_enabled: false,
      attendance_photo_retention_days: 30,
      display_number_mode: false,
      leave_overlap_notice_threshold: 2,
      parttime_leave_enabled: false,
      punch_cancel_seconds: 5,
      punch_duplicate_window_seconds: 60,
    });
  });

  it('기기 등록 코드는 한 번 쓰면 끝(사용 표시와 기기 연결이 짝)', async () => {
    expect(await expectSqlError(m.query(
      `INSERT INTO core.device_enrollment (code_hash, purpose, expires_at, used_at) VALUES (sha256('c'), 'owner', now() + interval '1 hour', now())`,
    ))).toMatch(/check/);
  });

  it('주민등록번호 칸은 어디에도 없다', async () => {
    const r = await m.query(`SELECT table_schema, column_name FROM information_schema.columns
      WHERE table_schema IN ('core','leave','attendance','ops') AND column_name ~* '(rrn|resident|jumin|ssn)'`);
    expect(r.rows).toEqual([]);
  });
});
