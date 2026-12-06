// 백업은 원내 NAS로만(2026-10-21 원장 확정, 클라우드 없음). 마지막 성공 백업 시각, 24시간 경고, 실패·NAS 연결 끊김 경고.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { asRole, createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld, type World } from './fixtures.ts';

describe('NAS 백업 상태와 경고 (원장 필수 요청)', () => {
  let db: TestDb;
  let m: pg.Client;
  let ops: pg.Client;
  let app: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    ops = await db.connect('ops_writer');
    app = await db.connect('app_login');
    w = await makeWorld(m);
  });
  afterAll(async () => {
    await m?.end();
    await ops?.end();
    await app?.end();
    await db?.drop();
  });
  // 기록은 추가 전용이라 시험마다 '지금' 기준 시각을 옮겨 가며 본다
  let now: Date;
  let n = 0;
  beforeEach(() => {
    n += 1;
    now = new Date(Date.now() + (365 + n * 10) * 86_400_000); // 시험마다 10일씩 떨어진 '지금'
  });
  const run = (target: string, ok: boolean, hoursAgo: number) =>
    ops.query(`INSERT INTO ops.backup_run (started_at, finished_at, kind, target, ok) VALUES ($1::timestamptz - make_interval(hours => $2), $1::timestamptz - make_interval(hours => $2), 'daily', $3, $4)`, [now, hoursAgo, target, ok]);
  const warning = async () => (await m.query(`SELECT * FROM ops.backup_warning($1)`, [now])).rows[0];
  const status = async () => Object.fromEntries((await m.query(`SELECT * FROM ops.backup_status($1)`, [now])).rows.map((r) => [r.target, r]));

  it('백업·복원 시험 대상은 NAS뿐(클라우드·서버 SSD 없음)', async () => {
    for (const t of ['cloud', 'ssd']) {
      expect(await expectSqlError(ops.query(`INSERT INTO ops.backup_run (started_at, kind, target, ok) VALUES (now(), 'daily', $1, true)`, [t]))).toMatch(/backup_run_target_check/);
      expect(await expectSqlError(ops.query(`INSERT INTO ops.restore_test (source, ok) VALUES ($1, true)`, [t]))).toMatch(/restore_test_source_check/);
    }
  });

  it('백업 범위 표에 클라우드 칸이 없고, 메신저는 NAS 암호화 백업에만 들어간다', async () => {
    const cols = await m.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'ops' AND table_name = 'backup_scope' ORDER BY column_name`);
    expect(cols.rows.map((r) => r.column_name)).not.toContain('cloud');
    const r = await m.query(`SELECT nas FROM ops.backup_scope WHERE kind = 'schema' AND name = 'messenger'`);
    expect(r.rows).toEqual([{ nas: true }]);
  });

  it('24시간 안에 성공하면 정상, 마지막 성공 시각을 보여 준다', async () => {
    await run('nas', true, 3);
    expect(await warning()).toEqual({ ok: true, message: '백업 정상' });
    const s = await status();
    expect(s.nas.stale).toBe(false);
    expect(new Date(s.nas.last_success).getTime()).toBe(now.getTime() - 3 * 3600_000);
  });

  it('마지막 성공이 24시간을 넘으면 경고', async () => {
    await run('nas', true, 25);
    const w1 = await warning();
    expect(w1.ok).toBe(false);
    expect(w1.message).toContain('NAS 백업이 24시간 넘게 성공하지 않음');
    expect((await status()).nas.stale).toBe(true);
  });

  it('마지막 실행이 실패하면 경고', async () => {
    await run('nas', true, 5);
    await run('nas', false, 1);
    expect((await warning()).message).toContain('NAS 백업 실패');
  });

  it('NAS 연결 끊김(감시 기록)도 경고', async () => {
    await run('nas', true, 1);
    await ops.query(`INSERT INTO ops.health_snapshot (at, metrics) VALUES ($1, '{"nas": {"connected": false}}')`, [new Date(now.getTime() - 60_000)]);
    expect((await warning()).message).toContain('NAS 연결 끊김');
  });

  it('감시 기록은 120분 안이면 NAS 연결로 보고, 그보다 오래되면 알 수 없음', async () => {
    await ops.query(`INSERT INTO ops.health_snapshot (at, metrics) VALUES ($1, '{"nas": {"connected": true}}')`, [new Date(now.getTime() - 30 * 60_000)]);
    expect((await m.query(`SELECT ops.nas_connected($1) AS c`, [now])).rows[0].c).toBe(true);
    const later = new Date(now.getTime() + 150 * 60_000);
    expect((await m.query(`SELECT ops.nas_connected($1) AS c`, [later])).rows[0].c).toBeNull();
  });

  it('데스크는 경고 문구만, 백업 상태 세부는 원장만', async () => {
    const r = await asRole(app, 'r_desk', { accountId: w.deskAccountId }, () => app.query(`SELECT ok FROM ops.backup_warning()`));
    expect(typeof r.rows[0].ok).toBe('boolean');
    expect(await expectSqlError(asRole(app, 'r_desk', { accountId: w.deskAccountId }, () => app.query(`SELECT * FROM ops.backup_status()`)))).toMatch(/permission denied/);
    const o = await asRole(app, 'r_owner', { accountId: w.ownerAccountId }, () => app.query(`SELECT * FROM ops.backup_status()`));
    expect(o.rows.map((x) => x.target)).toEqual(['nas']);
  });

  describe('대시보드(0011): 분기 복원 리허설 수동 기록, 월간 점검 체크', () => {
    const owner = () => ({ accountId: w.ownerAccountId });
    it('원장은 함수로만 리허설을 기록(source=rehearsal, 기록자·메모), 자동 시험 줄은 직접 못 넣음', async () => {
      const row = await asRole(app, 'r_owner', owner(), async () => {
        const r = await app.query(`SELECT ops.record_rehearsal('2026-09-20', 95, true, '원장 PC 가상 머신(가짜)') AS id`);
        return (await app.query(`SELECT source, ok, duration_seconds, details FROM ops.restore_test WHERE id = $1`, [r.rows[0].id])).rows[0];
      });
      expect(row).toMatchObject({ source: 'rehearsal', ok: true, duration_seconds: 5700 });
      expect(row.details).toMatchObject({ manual: true, recorded_by: w.ownerAccountId, note: '원장 PC 가상 머신(가짜)' });
      expect(await expectSqlError(asRole(app, 'r_owner', owner(), () => app.query(`INSERT INTO ops.restore_test (source, ok) VALUES ('nas', true)`)))).toMatch(/permission denied/);
    });
    it('미래 날짜·0분·결과 없음은 거부, 데스크는 기록 불가', async () => {
      expect(await expectSqlError(asRole(app, 'r_owner', owner(), () => app.query(`SELECT ops.record_rehearsal(current_date + 3, 60, true)`)))).toMatch(/오늘이나 그 전/);
      expect(await expectSqlError(asRole(app, 'r_owner', owner(), () => app.query(`SELECT ops.record_rehearsal('2026-09-20', 0, true)`)))).toMatch(/1분~24시간/);
      expect(await expectSqlError(asRole(app, 'r_owner', owner(), () => app.query(`SELECT ops.record_rehearsal('2026-09-20', 30, NULL)`)))).toMatch(/결과/);
      expect(await expectSqlError(asRole(app, 'r_desk', { accountId: w.deskAccountId }, () => app.query(`SELECT ops.record_rehearsal('2026-09-20', 30, true)`)))).toMatch(/permission denied/);
    });
    it('월간 점검 체크는 달마다 한 줄(1일), 고치거나 지울 수 없음', async () => {
      await m.query(`INSERT INTO ops.monthly_check (month, checked_by, note) VALUES ('2026-10-01', $1, '점검표 이상 없음(가짜)')`, [w.ownerAccountId]);
      expect(await expectSqlError(asRole(app, 'r_owner', owner(), () => app.query(`INSERT INTO ops.monthly_check (month, checked_by) VALUES ('2026-10-01', $1)`, [w.ownerAccountId])))).toMatch(/duplicate key/);
      expect((await asRole(app, 'r_owner', owner(), () => app.query(`INSERT INTO ops.monthly_check (month, checked_by) VALUES ('2026-11-01', $1)`, [w.ownerAccountId]))).rowCount).toBe(1);
      expect(await expectSqlError(asRole(app, 'r_owner', owner(), () => app.query(`INSERT INTO ops.monthly_check (month, checked_by) VALUES ('2026-10-15', $1)`, [w.ownerAccountId])))).toMatch(/check/);
      expect(await expectSqlError(m.query(`DELETE FROM ops.monthly_check WHERE month = '2026-10-01'`))).toMatch(/추가만/);
      expect(await expectSqlError(asRole(app, 'r_desk', { accountId: w.deskAccountId }, () => app.query(`SELECT * FROM ops.monthly_check`)))).toMatch(/permission denied/);
    });
  });

  describe('백업 확인표 ops.backup_checks() (0013, 8.1·8.5)', () => {
    const checks = async (c: pg.Client) => Object.fromEntries((await c.query(`SELECT item, value FROM ops.backup_checks()`)).rows.map((r) => [r.item, r.value]));

    it('backup_reader만 부를 수 있다(앱 역할·ops_writer 거부)', async () => {
      const bk = await db.connect('backup_reader');
      try {
        expect(Object.keys(await checks(bk)).length).toBeGreaterThan(20);
      } finally {
        await bk.end();
      }
      expect(await expectSqlError(ops.query(`SELECT * FROM ops.backup_checks()`))).toMatch(/permission denied/);
      expect(await expectSqlError(asRole(app, 'r_owner', { accountId: w.ownerAccountId }, () => app.query(`SELECT * FROM ops.backup_checks()`)))).toMatch(/permission denied/);
    });

    it('표별 행 수: 백업하는 표만(사진·환자 스키마, 구조만인 대기 순번은 빠짐), 마이그레이션 기록 포함', async () => {
      const c = await checks(m);
      expect(c['rows:core.staff']).toBe(String((await m.query(`SELECT count(*) FROM core.staff`)).rows[0].count));
      expect(c['rows:meta.schema_migrations']).toBeDefined();
      expect(c['rows:ops.backup_scope']).toBeDefined();
      expect(Object.keys(c).filter((k) => k.startsWith('rows:photo.') || k.startsWith('rows:patient.'))).toEqual([]);
      expect(c['rows:messenger.queue_entry']).toBeUndefined();
      expect(c['rows:messenger.notice']).toBeUndefined(); // 0023 공지·공지 확인도 구조만
      expect(c['rows:messenger.notice_ack']).toBeUndefined();
      expect(c['rows:messenger.round_item']).toBeUndefined(); // 0031 원장 동선·자주 쓰는 말도 구조만
      expect(c['rows:messenger.todo_word_day']).toBeUndefined();
      expect(c['rows:messenger.todo_word_hidden']).toBeUndefined();
      expect(c['rows:messenger.todo_phrase_day']).toBeUndefined();
      expect(c['rows:messenger.reception_item']).toBeUndefined(); // 환자 이름 — 백업에 데이터 없음
      expect(c['rows:messenger.todo_setting']).toBeDefined();
      expect(c['rows:messenger.todo_task']).toBeDefined(); // 할 일은 백업(보관 기간 확인 전)
      expect(c['rows:messenger.todo_workflow']).toBeDefined(); // 0044 연결 할 일 템플릿·진행은 데이터 포함
      expect(c['rows:messenger.todo_workflow_step']).toBeDefined();
      expect(c['rows:messenger.todo_workflow_run']).toBeDefined();
      expect(c['rows:messenger.todo_chain_event']).toBeDefined();
    });

    it('직원별 잔여 합계 해시: 같은 데이터면 같고, 통장 한 줄이 바뀌면 달라진다', async () => {
      const before = await checks(m);
      expect(before['leave_balance_sha256']).toMatch(/^[0-9a-f]{64}$/);
      expect((await checks(m))['leave_balance_sha256']).toBe(before['leave_balance_sha256']);
      await m.query(
        `INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, expires_on, explanation) VALUES ($1, 'backup-check-test', 'opening', '2026-01-01', 480, '2026-12-31', '시험')`,
        [w.a.staffId],
      );
      const after = await checks(m);
      expect(after['leave_balance_sha256']).not.toBe(before['leave_balance_sha256']);
      expect(Number(after['rows:leave.ledger'])).toBe(Number(before['rows:leave.ledger']) + 1);
      expect(after['leave_balance_staff']).toBeDefined();
    });
  });
});
