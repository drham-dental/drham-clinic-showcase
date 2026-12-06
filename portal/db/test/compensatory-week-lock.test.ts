// Compensatory half-day week lock. Fake staff only.
// Sunday 23:59 Asia/Seoul and Monday 00:00 are fixed timestamps so the boundary does not follow the CI clock.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { asRole, createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld, type World } from './fixtures.ts';

describe('보상반차 이번 주 잠금', () => {
  let db: TestDb;
  let m: pg.Client;
  let app: pg.Client;
  let w: World;
  let thisMonday = '';
  let earlierMonday = '';
  let openMonday = '';
  let lockedId = '';
  let earlierId = '';
  let openId = '';

  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    app = await db.connect('app_login');
    w = await makeWorld(m);
    await m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [w.a.staffId]);
    await m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [w.desk.staffId]);
    const bounds = await m.query(
      `SELECT leave.week_monday((now() AT TIME ZONE 'Asia/Seoul')::date)::text AS this_monday,
              (leave.week_monday((now() AT TIME ZONE 'Asia/Seoul')::date) - 7)::text AS earlier_monday,
              leave.compensatory_open_from(now())::text AS open_monday`,
    );
    thisMonday = bounds.rows[0].this_monday;
    earlierMonday = bounds.rows[0].earlier_monday;
    openMonday = bounds.rows[0].open_monday;
    const ins = async (day: string) =>
      (
        await m.query(
          `INSERT INTO leave.compensatory_half_day (staff_id, day, entered_by) VALUES ($1, $2, $3) RETURNING id`,
          [w.b.staffId, day, w.ownerAccountId],
        )
      ).rows[0].id as string;
    lockedId = await ins(thisMonday);
    earlierId = await ins(earlierMonday);
    openId = await ins(openMonday);
  });
  afterAll(async () => {
    await m?.end();
    await app?.end();
    await db?.drop();
  });

  const proxy = () => ({ accountId: w.a.accountId, staffId: w.a.staffId });
  const ordinary = () => ({ accountId: w.b.accountId, staffId: w.b.staffId });
  const desk = () => ({ accountId: w.deskAccountId, staffId: w.desk.staffId });
  const owner = () => ({ accountId: w.ownerAccountId });

  it('일요일 23:59 KST와 월요일 0시는 한 주 차이', async () => {
    const r = await m.query(
      `SELECT (timestamptz '2026-03-15 23:59:00+09' AT TIME ZONE 'Asia/Seoul')::date::text AS sun_date,
              EXTRACT(ISODOW FROM (timestamptz '2026-03-15 23:59:00+09' AT TIME ZONE 'Asia/Seoul')::date)::int AS sun_dow,
              leave.compensatory_open_from('2026-03-15 23:59:00+09')::text AS sun_open,
              (timestamptz '2026-03-16 00:00:00+09' AT TIME ZONE 'Asia/Seoul')::date::text AS mon_date,
              EXTRACT(ISODOW FROM (timestamptz '2026-03-16 00:00:00+09' AT TIME ZONE 'Asia/Seoul')::date)::int AS mon_dow,
              leave.compensatory_open_from('2026-03-16 00:00:00+09')::text AS mon_open`,
    );
    expect(r.rows[0]).toEqual({
      sun_date: '2026-03-15',
      sun_dow: 7,
      sun_open: '2026-03-16',
      mon_date: '2026-03-16',
      mon_dow: 1,
      mon_open: '2026-03-23',
    });
    expect(openMonday > thisMonday).toBe(true);
    expect(earlierMonday < thisMonday).toBe(true);
  });

  it('수정 정책은 다음 월요일부터이고, 입력 정책은 날짜로 잠그지 않는다', async () => {
    const pol = await m.query(
      `SELECT pol.polname,
              pg_get_expr(pol.polqual, pol.polrelid) AS using_expr,
              pg_get_expr(pol.polwithcheck, pol.polrelid) AS check_expr
       FROM pg_policy pol
       JOIN pg_class cls ON cls.oid = pol.polrelid
       WHERE cls.relname = 'compensatory_half_day' AND pol.polname IN ('staff_update', 'desk_update', 'staff_write', 'desk_write')`,
    );
    const byName = new Map(pol.rows.map((row) => [row.polname as string, row]));
    for (const name of ['staff_update', 'desk_update']) {
      const row = byName.get(name);
      expect(String(row?.using_expr)).toContain('compensatory_open_from');
      expect(String(row?.check_expr)).toContain('compensatory_open_from');
    }
    for (const name of ['staff_write', 'desk_write']) {
      const row = byName.get(name);
      expect(String(row?.check_expr)).not.toContain('compensatory_open_from');
    }
    const trg = await m.query(`SELECT tgname FROM pg_trigger WHERE tgname = 'compensatory_week_guard' AND NOT tgisinternal`);
    expect(trg.rowCount).toBe(1);
  });

  it('플래그 직원은 이번 주·그 전은 못 고치고, 다음 월요일부터는 고친다. 입력은 된다', async () => {
    await asRole(app, 'r_staff', proxy(), async () => {
      const ins = await app.query(
        `INSERT INTO leave.compensatory_half_day (staff_id, day, entered_by) VALUES ($1, $2, $3) RETURNING id`,
        [w.a.staffId, thisMonday, w.a.accountId],
      );
      expect(ins.rowCount).toBe(1);
      const cancelLocked = await app.query(`UPDATE leave.compensatory_half_day SET status = 'cancelled', cancel_reason = 'manual', cancelled_at = now(), cancelled_by = $2 WHERE id = $1`, [
        lockedId,
        w.a.accountId,
      ]);
      expect(cancelLocked.rowCount).toBe(0);
      const cancelEarlier = await app.query(
        `UPDATE leave.compensatory_half_day SET status = 'cancelled', cancel_reason = 'manual', cancelled_at = now(), cancelled_by = $2 WHERE id = $1`,
        [earlierId, w.a.accountId],
      );
      expect(cancelEarlier.rowCount).toBe(0);
    });

    await asRole(app, 'r_staff', proxy(), async () => {
      const msg = await expectSqlError(
        app.query(`UPDATE leave.compensatory_half_day SET day = ($1::date + 1) WHERE id = $2`, [thisMonday, openId]),
      );
      expect(msg).toMatch(/원장님만/);
    });

    await asRole(app, 'r_staff', proxy(), async () => {
      const moved = await app.query(`UPDATE leave.compensatory_half_day SET day = ($1::date + 2) WHERE id = $2 RETURNING day::text`, [openMonday, openId]);
      expect(String(moved.rows[0].day).slice(0, 10)).toBe(addDays(openMonday, 2));
      const cancelled = await app.query(
        `UPDATE leave.compensatory_half_day SET status = 'cancelled', cancel_reason = 'manual', cancelled_at = now(), cancelled_by = $2 WHERE id = $1 RETURNING status`,
        [openId, w.a.accountId],
      );
      expect(cancelled.rows[0].status).toBe('cancelled');
    });

    const unchanged = await m.query(`SELECT id, status, day::text AS day FROM leave.compensatory_half_day WHERE staff_id = $1 AND status = 'active' ORDER BY day`, [
      w.b.staffId,
    ]);
    expect(unchanged.rows.map((row: { id: string; day: string }) => [row.id, row.day.slice(0, 10)])).toEqual([
      [earlierId, earlierMonday],
      [lockedId, thisMonday],
      [openId, openMonday],
    ]);
  });

  it('플래그 없는 직원은 다음 월요일 보상반차도 고치지 못한다', async () => {
    await asRole(app, 'r_staff', ordinary(), async () => {
      const upd = await app.query(
        `UPDATE leave.compensatory_half_day SET status = 'cancelled', cancel_reason = 'manual', cancelled_at = now(), cancelled_by = $2 WHERE id = $1`,
        [openId, w.b.accountId],
      );
      expect(upd.rowCount).toBe(0);
    });
    const still = await m.query(`SELECT status FROM leave.compensatory_half_day WHERE id = $1`, [openId]);
    expect(still.rows[0].status).toBe('active');
  });

  it('데스크 역할도 플래그가 있어도 이번 주는 못 지우고, 원장은 지운다', async () => {
    await asRole(app, 'r_desk', desk(), async () => {
      const upd = await app.query(
        `UPDATE leave.compensatory_half_day SET status = 'cancelled', cancel_reason = 'manual', cancelled_at = now(), cancelled_by = $2 WHERE id = $1`,
        [lockedId, w.deskAccountId],
      );
      expect(upd.rowCount).toBe(0);
    });
    await asRole(app, 'r_owner', owner(), async () => {
      const upd = await app.query(
        `UPDATE leave.compensatory_half_day SET status = 'cancelled', cancel_reason = 'manual', cancelled_at = now(), cancelled_by = $2 WHERE id = $1 RETURNING status`,
        [lockedId, w.ownerAccountId],
      );
      expect(upd.rows[0].status).toBe('cancelled');
    });
  });
});

function addDays(iso: string, days: number): string {
  const t = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}
