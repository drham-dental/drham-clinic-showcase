// ToDo 3.8 가짜 데이터 — `pnpm seed` 한 번으로 생성, 실제 이름 0건.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { d } from '@dental/engine';
import { seedDatabase, type SeedSummary } from '../seed/seed.ts';
import { DESIGN_FAKE_NAMES, FAKE_DENTIST } from '../seed/fake-data.ts';
import { createTestDb, type TestDb } from './testdb.ts';

describe('3.8 가짜 데이터', () => {
  let db: TestDb;
  let m: pg.Client;
  let summary: SeedSummary;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    summary = await seedDatabase(m, d('2026-10-19'));
  });
  afterAll(async () => {
    await m?.end();
    await db?.drop();
  });

  it('Design.md 가짜 명단 8명 + 가짜 보존과 원장 1명(0022)이 재직, 퇴사한 가짜 1명만 들어간다(실제 이름 0건)', async () => {
    const r = await m.query(`SELECT name FROM core.staff WHERE status = 'active' ORDER BY name`);
    expect(r.rowCount).toBe(9);
    const retired = await m.query(`SELECT name, last_work_date::text AS last FROM core.staff WHERE status = 'retired'`);
    expect(retired.rows).toEqual([{ name: '서가을', last: '2026-10-10' }]);
    for (const row of r.rows) expect([...DESIGN_FAKE_NAMES, FAKE_DENTIST.name]).toContain(row.name);
    const addr = await m.query(`SELECT count(*)::int AS n FROM core.staff_private WHERE address NOT LIKE '%가짜 주소%'`);
    expect(addr.rows[0].n).toBe(0);
    const kind = await m.query(`SELECT value FROM core.setting WHERE key IN ('data_kind', 'clinic_name') ORDER BY key`);
    expect(kind.rows.map((x) => x.value)).toEqual(['닥터함치과', 'fake']);
  });

  it('1년치 신청·출퇴근·예외와 §11 시나리오 재료가 있다', async () => {
    expect(summary.punches).toBeGreaterThan(2000);
    const req = await m.query('SELECT DISTINCT status FROM leave.request ORDER BY 1');
    expect(req.rows.map((x) => x.status)).toEqual(['approved', 'cancelled_by_staff', 'pending', 'reschedule_requested']);
    const ch = await m.query('SELECT DISTINCT channel FROM leave.request ORDER BY 1');
    expect(ch.rows.map((x) => x.channel)).toEqual(['art62_bulk', 'desk_proxy', 'self']);
    const ex = await m.query('SELECT DISTINCT kind FROM leave.attendance_exception ORDER BY 1');
    expect(ex.rows.map((x) => x.kind)).toEqual(['absence', 'unpaid_leave']);
    const corr = await m.query('SELECT DISTINCT status FROM attendance.correction ORDER BY 1');
    expect(corr.rows.map((x) => x.status)).toEqual(['confirmed', 'pending']);
    const art62 = await m.query(`SELECT count(*)::int AS n FROM core.calendar_day WHERE kind = 'art62_substitution' AND agreement_id IS NOT NULL`);
    expect(art62.rows[0].n).toBe(1);
  });

  it('연차 통장 합계 = 계산 엔진의 잔여(정규직), 알바는 1차 버전 설정대로 통장 없음', async () => {
    const r = await m.query(`SELECT s.name, coalesce(b.balance_minutes, 0) AS bal FROM core.staff s LEFT JOIN leave.balance b ON b.staff_id = s.id WHERE s.status = 'active'`);
    const db = Object.fromEntries(r.rows.map((x) => [x.name, Number(x.bal)]));
    expect(db).toEqual(summary.balances);
    expect(db['박구름']).toBe(0);
    expect(db['한솔']).toBe(0);
    expect(db['강노을']).toBeGreaterThan(0);
  });

  it('메신저 표시(0022): 가짜 보존과 원장은 표시 이름, 강노을은 팀장, 윤달은 자동 데스크, 원장은 대표원장, 직종 숨김. 새로 온 원장은 출퇴근·휴가 기록 없음', async () => {
    const r = await m.query(`SELECT name, display_prefix, display_name, job_title FROM messenger.v_person_directory ORDER BY display_name`);
    const by = Object.fromEntries(r.rows.map((x) => [x.name, x]));
    expect(by['오솔']).toEqual({ name: '오솔', display_prefix: null, display_name: '보존과 원장', job_title: null });
    expect(by['강노을']).toMatchObject({ display_prefix: '팀장', display_name: '팀장 강노을' });
    expect(by['윤달']).toMatchObject({ display_prefix: '데스크', display_name: '데스크 윤달' });
    expect(by['대표원장']).toMatchObject({ display_prefix: null, display_name: '대표원장' });
    expect(r.rows.every((x) => x.job_title === null)).toBe(true);
    const dentist = await m.query(
      `SELECT (SELECT count(*) FROM attendance.punch p WHERE p.staff_id = s.id)::int AS punches, (SELECT count(*) FROM leave.request q WHERE q.staff_id = s.id)::int AS requests
       FROM core.staff s WHERE s.name = '오솔'`,
    );
    expect(dentist.rows).toEqual([{ punches: 0, requests: 0 }]);
  });

  it('모든 직원에게 QR 카드가 있고, 출퇴근은 QR 방식', async () => {
    const r = await m.query(`SELECT count(DISTINCT staff_id)::int AS n FROM attendance.card WHERE revoked_at IS NULL AND medium = 'qr'`);
    expect(r.rows[0].n).toBe(9);
    const p = await m.query('SELECT DISTINCT method FROM attendance.punch');
    expect(p.rows).toEqual([{ method: 'qr' }]);
  });

  it('대시보드 미리보기 재료: NAS 백업만(3일 전 실패 1회), 월간 복원 시험·리허설, 호스트 감시 1건', async () => {
    const b = await m.query(`SELECT DISTINCT target FROM ops.backup_run`);
    expect(b.rows).toEqual([{ target: 'nas' }]);
    const fail = await m.query(`SELECT count(*)::int AS n FROM ops.backup_run WHERE NOT ok`);
    expect(fail.rows[0].n).toBe(1);
    const st = await m.query(`SELECT stale FROM ops.backup_status('2026-10-19T12:00:00+09:00')`);
    expect(st.rows[0].stale).toBe(false);
    const rt = await m.query(`SELECT source, count(*)::int AS n FROM ops.restore_test GROUP BY source ORDER BY source`);
    expect(rt.rows).toEqual([{ source: 'nas', n: 2 }, { source: 'rehearsal', n: 1 }]);
    const h = await m.query(`SELECT metrics -> 'nas' ->> 'connected' AS c FROM ops.health_snapshot`);
    expect(h.rows).toEqual([{ c: 'true' }]);
  });

  it('대기실 TV 미리보기: 가짜 대기 순번 6건, 화면용 뷰는 메신저 규칙 모양의 가린 이름만(김○수 꼴)', async () => {
    const r = await m.query(`SELECT masked_name, status, department FROM messenger.v_queue_display`);
    expect(r.rows.map((x) => x.masked_name)).toEqual(['이○룡', '성○향', '홍○동', '남○○수', 'J○○○ S○○○○', '심○']);
    expect(r.rows.map((x) => x.department)).toEqual(['대표원장', '보존과', '대표원장', '보존과', '대표원장', '보존과']);
  });

  it('두 번 실행하면 거부(이미 데이터가 있는 DB)', async () => {
    await expect(seedDatabase(m, d('2026-10-19'))).rejects.toThrow(/이미 데이터가 있는 DB/);
  });

  it('운영 모드(PRODUCTION=1)에서는 거부', async () => {
    process.env.PRODUCTION = '1';
    try {
      await expect(seedDatabase(m, d('2026-10-19'))).rejects.toThrow(/운영 모드/);
    } finally {
      delete process.env.PRODUCTION;
    }
  });
});
