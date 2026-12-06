// ToDo 3.5 attendance 표 + 결정(2026-10-19) QR 카드 출퇴근·출퇴근 사진 확인.
// 확인: 보정 후에도 원본 값 조회 가능, QR 토큰·스캔 방식·사진 참조(30일 자동 파기)·수정 이력.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { asRole, createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { addStaff, issueCard, makeWorld, sha256, type World } from './fixtures.ts';

describe('3.5 출퇴근', () => {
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
  beforeEach(async () => {
    await m.query(`UPDATE core.setting SET value = '60' WHERE key = 'punch_duplicate_window_seconds'`);
    await m.query(`UPDATE core.setting SET value = '5' WHERE key = 'punch_cancel_seconds'`);
  });

  const scan = async (method: string, credential: string | null, staffId: string | null = null, device = w.kioskDeviceId) =>
    (await app.query('SELECT * FROM attendance.record_punch($1, $2, $3, $4)', [method, credential, staffId, device])).rows[0];

  it('QR 카드: DB에는 토큰 원문이 아니라 해시만 있다', async () => {
    const token = await issueCard(m, w.a.staffId);
    const cols = await m.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'attendance' AND table_name = 'card'`);
    expect(cols.rows.map((r) => r.column_name)).not.toContain('token');
    const r = await m.query('SELECT token_hash FROM attendance.card WHERE staff_id = $1', [w.a.staffId]);
    expect(Buffer.compare(r.rows[0].token_hash, sha256(token))).toBe(0);
  });

  it('첫 스캔 = 출근, 60초 안 재스캔 = 무시(기록 없음)', async () => {
    const s = await addStaff(m, '가짜스캔1');
    const token = await issueCard(m, s.staffId);
    const first = await scan('qr', token);
    expect(first).toMatchObject({ result: 'recorded', direction: 'in', staff_name: '가짜스캔1', staff_id: s.staffId });
    const again = await scan('qr', token);
    expect(again).toMatchObject({ result: 'duplicate_ignored', punch_id: first.punch_id });
    const n = await m.query('SELECT count(*)::int AS n FROM attendance.punch WHERE staff_id = $1', [s.staffId]);
    expect(n.rows[0].n).toBe(1);
  });

  it('다음 스캔 = 퇴근, 그다음은 already_complete(Q17). 시각은 서버 시각, 방식(method)·카드·기기 기록', async () => {
    await m.query(`UPDATE core.setting SET value = '0' WHERE key = 'punch_duplicate_window_seconds'`);
    const s = await addStaff(m, '가짜스캔2');
    const token = await issueCard(m, s.staffId);
    expect((await scan('qr', token)).direction).toBe('in');
    expect((await scan('qr', token)).direction).toBe('out');
    expect((await scan('qr', token)).result).toBe('already_complete');
    const rows = await m.query(`SELECT direction, method, card_id IS NOT NULL AS card, device_id = $2 AS kiosk,
      abs(extract(epoch FROM now() - punched_at)) < 60 AS server_time FROM attendance.punch WHERE staff_id = $1 ORDER BY id`, [s.staffId, w.kioskDeviceId]);
    expect(rows.rows).toEqual([
      { direction: 'in', method: 'qr', card: true, kiosk: true, server_time: true },
      { direction: 'out', method: 'qr', card: true, kiosk: true, server_time: true },
    ]);
  });

  it('모르는 토큰·재발급으로 무효가 된 카드 → unknown_card, 새 카드는 동작', async () => {
    const s = await addStaff(m, '가짜분실');
    const old = await issueCard(m, s.staffId);
    expect((await scan('qr', 'not-a-real-token')).result).toBe('unknown_card');
    await m.query(`UPDATE attendance.card SET revoked_at = now(), revoke_reason = '분실' WHERE staff_id = $1`, [s.staffId]);
    const fresh = await issueCard(m, s.staffId);
    expect((await scan('qr', old)).result).toBe('unknown_card');
    expect((await scan('qr', fresh)).result).toBe('recorded');
  });

  it('한 직원에게 활성 QR 카드는 하나만, 무효 처리에는 사유 필수', async () => {
    const s = await addStaff(m, '가짜카드');
    await issueCard(m, s.staffId);
    expect(await expectSqlError(issueCard(m, s.staffId))).toMatch(/card_one_active/);
    expect(await expectSqlError(m.query(`UPDATE attendance.card SET revoked_at = now() WHERE staff_id = $1`, [s.staffId]))).toMatch(/check/);
  });

  it('PIN(카드 분실 시 예비 수단)과 RFID(확장용)도 같은 함수로 기록, 방식이 남는다', async () => {
    const s = await addStaff(m, '가짜예비');
    expect(await scan('pin', null, s.staffId)).toMatchObject({ result: 'recorded', direction: 'in' });
    const r = await addStaff(m, '가짜RFID');
    await m.query(`INSERT INTO attendance.card (staff_id, medium, token_hash) VALUES ($1, 'rfid', $2)`, [r.staffId, sha256('0004521337')]);
    expect(await scan('rfid', '0004521337')).toMatchObject({ result: 'recorded' });
    expect((await scan('qr', '0004521337')).result).toBe('unknown_card'); // 매체가 다르면 인정 안 함
    const methods = await m.query(`SELECT method FROM attendance.punch WHERE staff_id IN ($1, $2) ORDER BY id`, [s.staffId, r.staffId]);
    expect(methods.rows.map((x) => x.method)).toEqual(['pin', 'rfid']);
  });

  it('Q19 결정(2026-10-21): PIN 출퇴근은 사진 기능·동의·카드 유무와 관계없이 모두 원장 확인 대기(출근·퇴근 각각)', async () => {
    const s = await addStaff(m, '가짜Q19');
    await issueCard(m, s.staffId); // 카드가 있어도 PIN이면 확인 대기
    await m.query(`UPDATE core.setting SET value = '0'::jsonb WHERE key = 'punch_duplicate_window_seconds'`);
    try {
      const a = await scan('pin', null, s.staffId);
      const b = await scan('pin', null, s.staffId);
      expect([a.direction, b.direction]).toEqual(['in', 'out']);
      expect([a.needs_review, b.needs_review]).toEqual([true, true]);
      const r = await m.query(`SELECT reason FROM attendance.punch_review WHERE punch_id = ANY($1)`, [[a.punch_id, b.punch_id]]);
      expect(r.rows.map((x) => x.reason)).toEqual(['pin', 'pin']);
    } finally {
      await m.query(`UPDATE core.setting SET value = '60'::jsonb WHERE key = 'punch_duplicate_window_seconds'`);
    }
  });

  it('퇴사한 직원의 카드 → inactive_staff', async () => {
    const s = await addStaff(m, '가짜퇴사', '2025-03-02');
    const token = await issueCard(m, s.staffId);
    await m.query(`UPDATE core.staff SET status = 'retired', last_work_date = '2026-01-31' WHERE id = $1`, [s.staffId]);
    expect((await scan('qr', token)).result).toBe('inactive_staff');
  });

  it('5초 안 취소: 원본은 남고 취소 표시만, 다시 찍으면 출근부터. 시간이 지나면 too_late', async () => {
    const s = await addStaff(m, '가짜취소');
    const token = await issueCard(m, s.staffId);
    const p = await scan('qr', token);
    expect((await app.query('SELECT attendance.cancel_punch($1, $2) AS r', [p.punch_id, w.kioskDeviceId])).rows[0].r).toBe('cancelled');
    expect((await app.query('SELECT attendance.cancel_punch($1, $2) AS r', [p.punch_id, w.kioskDeviceId])).rows[0].r).toBe('already_cancelled');
    expect((await app.query('SELECT attendance.cancel_punch($1, $2) AS r', [p.punch_id, w.deskDeviceId])).rows[0].r).toBe('not_found');
    expect((await m.query('SELECT count(*)::int AS n FROM attendance.punch WHERE id = $1', [p.punch_id])).rows[0].n).toBe(1);
    await m.query(`UPDATE core.setting SET value = '0' WHERE key = 'punch_duplicate_window_seconds'`);
    const again = await scan('qr', token);
    expect(again.direction).toBe('in');
    await m.query(`UPDATE core.setting SET value = '0' WHERE key = 'punch_cancel_seconds'`);
    expect((await app.query('SELECT attendance.cancel_punch($1, $2) AS r', [again.punch_id, w.kioskDeviceId])).rows[0].r).toBe('too_late');
  });

  it('출퇴근 원본은 고칠 수도 지울 수도 없다', async () => {
    expect(await expectSqlError(m.query(`UPDATE attendance.punch SET punched_at = now() - interval '1 hour'`))).toMatch(/추가만/);
    expect(await expectSqlError(m.query('DELETE FROM attendance.punch'))).toMatch(/추가만/);
  });

  it('S14: 데스크 보정은 확인 대기로 → 원장 확인 → 원본 값은 그대로 조회됨', async () => {
    const s = await addStaff(m, '가짜보정');
    await m.query(`INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES
      ($1, '2026-10-13', '2026-10-13T09:41:00+09:00', 'in', 'pin'), ($1, '2026-10-13', '2026-10-13T16:02:00+09:00', 'out', 'pin')`, [s.staffId]);
    const desk = { accountId: w.deskAccountId, staffId: w.desk.staffId };
    // 데스크가 '확인됨'으로 바로 넣으려 하면 거부, '대기'는 허용
    await asRole(app, 'r_desk', desk, async () => {
      expect(await expectSqlError(app.query(
        `INSERT INTO attendance.correction (staff_id, work_date, field, new_time, reason, status, requested_by, confirmed_by, confirmed_at)
         VALUES ($1, '2026-10-13', 'clock_in', '2026-10-13T09:30:00+09:00', '태블릿 오류', 'confirmed', $2, $2, now())`, [s.staffId, w.deskAccountId],
      ))).toMatch(/row-level security/);
    });
    const ins = await m.query(
      `INSERT INTO attendance.correction (staff_id, work_date, field, new_time, reason, requested_by)
       VALUES ($1, '2026-10-13', 'clock_in', '2026-10-13T09:30:00+09:00', '태블릿 오류로 늦게 찍힘', $2) RETURNING id`, [s.staffId, w.deskAccountId]);
    const corrId: string = ins.rows[0].id;
    const before = await m.query(`SELECT clock_in, corrected FROM attendance.daily_record WHERE staff_id = $1`, [s.staffId]);
    expect(before.rows[0]).toMatchObject({ corrected: false });
    expect(before.rows[0].clock_in.toISOString()).toBe('2026-10-13T00:41:00.000Z');
    await m.query(`UPDATE attendance.correction SET status = 'confirmed', confirmed_by = $2, confirmed_at = now() WHERE id = $1`, [corrId, w.ownerAccountId]);
    const after = await m.query(`SELECT original_in, clock_in, corrected FROM attendance.daily_record WHERE staff_id = $1`, [s.staffId]);
    expect(after.rows[0].original_in.toISOString()).toBe('2026-10-13T00:41:00.000Z'); // 원본 보존
    expect(after.rows[0].clock_in.toISOString()).toBe('2026-10-13T00:30:00.000Z');    // 확인된 수정 반영
    expect(after.rows[0].corrected).toBe(true);
    // 확인된 수정은 다시 고칠 수 없다(새 수정 추가), 지울 수도 없다
    expect(await expectSqlError(m.query(`UPDATE attendance.correction SET reason = '바꿈' WHERE id = $1`, [corrId]))).toMatch(/새 수정을 추가/);
    expect(await expectSqlError(m.query(`DELETE FROM attendance.correction WHERE id = $1`, [corrId]))).toMatch(/추가만/);
    // 수정 이력은 감사 기록에도 남는다
    const audit = await m.query(`SELECT operation FROM ops.audit_log WHERE table_name = 'attendance.correction' AND row_id = $1 ORDER BY id`, [corrId]);
    expect(audit.rows.map((r) => r.operation)).toEqual(['INSERT', 'UPDATE']);
  });

  it('보정 사유가 비어 있으면 거부, 휴게 실제 기록도 수정 이력으로 남는다', async () => {
    expect(await expectSqlError(m.query(
      `INSERT INTO attendance.correction (staff_id, work_date, field, new_break_minutes, reason, requested_by) VALUES ($1, '2026-10-13', 'break_minutes', 30, ' ', $2)`,
      [w.a.staffId, w.ownerAccountId]))).toMatch(/check/);
    await m.query(
      `INSERT INTO attendance.correction (staff_id, work_date, field, new_break_minutes, reason, status, requested_by, confirmed_by, confirmed_at)
       VALUES ($1, '2026-10-14', 'break_minutes', 30, '휴게 30분 기록', 'confirmed', $2, $2, now())`, [w.a.staffId, w.ownerAccountId]);
    const r = await m.query(`SELECT recorded_break_minutes FROM attendance.daily_record WHERE staff_id = $1 AND work_date = '2026-10-14'`, [w.a.staffId]);
    expect(r.rows[0].recorded_break_minutes).toBe(30);
  });

  it('휴게 미사용 요청: 2026-12-10 이전 날짜·본인 PIN 확인이 아닌 요청·소정 4시간이 아닌 날 → 거부', async () => {
    const four = await addStaff(m, '가짜4시간', '2026-01-05', [240, 240, 240, 240, 240, 0, 0]);
    const ins = (staffId: string, date: string, by: string) => app.query(
      `INSERT INTO attendance.rest_waiver (staff_id, work_date, confirmed_by, device_id) VALUES ($1, $2, $3, $4)`, [staffId, date, by, w.kioskDeviceId]);
    expect(await expectSqlError(ins(four.staffId, '2026-12-09', 'self_pin'))).toMatch(/check/);
    expect(await expectSqlError(ins(four.staffId, '2026-12-10', 'desk'))).toMatch(/check/);
    expect(await expectSqlError(ins(w.b.staffId, '2026-12-10', 'self_pin'))).toMatch(/정확히 4시간인 날에만/);   // 8시간 근무일
    await ins(four.staffId, '2026-12-10', 'self_pin');
    expect(await expectSqlError(ins(four.staffId, '2026-12-10', 'self_pin'))).toMatch(/unique|중복|duplicate/);
  });
  // 출퇴근 사진은 photo.test.ts(0006 사진 조건)에서 따로 검사한다.
});
