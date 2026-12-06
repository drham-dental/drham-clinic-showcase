// 0038 자동 출석: 동의 없이 MAC 거부, 개인 Wi-Fi 주소 거부, 퇴사·철회 때 MAC 삭제,
// 범위 밖은 출석이 아니고, 첫 시각만 남으며 원본 확인은 지운다. 기존 punch는 늘지 않는다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld, type World } from './fixtures.ts';

const seoulDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

describe('0038 자동 출석', () => {
  let db: TestDb;
  let c: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    c = await db.connect('migrator');
    w = await makeWorld(c);
  });
  afterAll(async () => {
    await c?.end();
    await db?.drop();
  });

  const day = () => seoulDay();

  it('기능은 기본 꺼짐이고 60분 간격은 저장되지 않는다', async () => {
    const on = await c.query(`SELECT value FROM core.setting WHERE key = 'lan_attendance_enabled'`);
    expect(on.rows[0].value).toBe(false);
    const bad = await expectSqlError(c.query(
      `UPDATE core.setting SET value = '{"ranges":{"60":[{"start":"09:00","end":"18:00"}]}}'::jsonb WHERE key = 'lan_attendance_schedule'`,
    ));
    expect(bad).toMatch(/1분과 10분/);
  });

  it('동의 없이, 또는 개인 Wi-Fi 주소로는 등록되지 않는다', async () => {
    expect(await expectSqlError(c.query(
      `INSERT INTO attendance.lan_device (staff_id, mac, registered_by) VALUES ($1, '00:1a:2b:3c:4d:5e', $2)`,
      [w.a.staffId, w.ownerAccountId],
    ))).toMatch(/동의/);
    await c.query(
      `INSERT INTO attendance.lan_consent (staff_id, consented_on, recorded_by) VALUES ($1, $2, $3)`,
      [w.a.staffId, day(), w.ownerAccountId],
    );
    expect(await expectSqlError(c.query(
      `INSERT INTO attendance.lan_device (staff_id, mac, registered_by) VALUES ($1, '02:1a:2b:3c:4d:5e', $2)`,
      [w.a.staffId, w.ownerAccountId],
    ))).toMatch(/개인 Wi-Fi 주소/);
    await c.query(
      `INSERT INTO attendance.lan_device (staff_id, mac, registered_by) VALUES ($1, '00:1a:2b:3c:4d:5e', $2)`,
      [w.a.staffId, w.ownerAccountId],
    );
  });

  it('범위 밖은 무시하고, 첫 시각만 출석이며 원본 확인과 punch는 남지 않는다', async () => {
    await c.query(`UPDATE core.setting SET value = 'true'::jsonb WHERE key = 'lan_attendance_enabled'`);
    const d = day();
    expect((await c.query(`SELECT attendance.lan_note_seen($1, $2::timestamptz)`, [w.a.staffId, `${d}T07:00:00+09:00`])).rows[0].lan_note_seen).toBe('outside');
    expect((await c.query(`SELECT attendance.lan_note_seen($1, $2::timestamptz)`, [w.a.staffId, `${d}T09:10:00+09:00`])).rows[0].lan_note_seen).toBe('recorded');
    expect((await c.query(`SELECT attendance.lan_note_seen($1, $2::timestamptz)`, [w.a.staffId, `${d}T09:40:00+09:00`])).rows[0].lan_note_seen).toBe('already');
    const presence = await c.query(`SELECT to_char(seen_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS hm FROM attendance.lan_presence WHERE staff_id = $1 AND work_date = $2`, [w.a.staffId, d]);
    expect(presence.rows[0].hm).toBe('09:10');
    expect((await c.query(`SELECT count(*)::int AS n FROM attendance.lan_observation WHERE staff_id = $1`, [w.a.staffId])).rows[0].n).toBe(0);
    expect((await c.query(`SELECT count(*)::int AS n FROM attendance.punch WHERE staff_id = $1`, [w.a.staffId])).rows[0].n).toBe(0);
    const listed = await c.query(`SELECT staff_id FROM attendance.lan_list_devices()`);
    expect(listed.rows.map((r) => r.staff_id)).not.toContain(w.a.staffId);
  });

  it('지난 원본 확인은 지우고 출석 시각은 남긴다', async () => {
    await c.query(
      `INSERT INTO attendance.lan_observation (staff_id, seen_at, work_date) VALUES ($1, '2020-01-02T00:00:00Z', '2020-01-02')`,
      [w.b.staffId],
    );
    await c.query(`SELECT attendance.lan_purge_observations($1::date)`, [day()]);
    expect((await c.query(`SELECT count(*)::int AS n FROM attendance.lan_observation WHERE staff_id = $1`, [w.b.staffId])).rows[0].n).toBe(0);
    expect((await c.query(`SELECT count(*)::int AS n FROM attendance.lan_presence WHERE staff_id = $1`, [w.a.staffId])).rows[0].n).toBe(1);
  });

  it('동의 철회와 퇴사 때 MAC을 바로 지운다', async () => {
    await c.query(`UPDATE attendance.lan_consent SET withdrawn_on = consented_on WHERE staff_id = $1`, [w.a.staffId]);
    expect((await c.query(`SELECT count(*)::int AS n FROM attendance.lan_device WHERE staff_id = $1`, [w.a.staffId])).rows[0].n).toBe(0);
    await c.query(
      `INSERT INTO attendance.lan_consent (staff_id, consented_on, recorded_by) VALUES ($1, $2, $3)
       ON CONFLICT (staff_id) DO UPDATE SET withdrawn_on = NULL, consented_on = EXCLUDED.consented_on`,
      [w.b.staffId, day(), w.ownerAccountId],
    );
    await c.query(
      `INSERT INTO attendance.lan_device (staff_id, mac, registered_by) VALUES ($1, '00:aa:bb:cc:dd:ee', $2)`,
      [w.b.staffId, w.ownerAccountId],
    );
    await c.query(`UPDATE core.staff SET status = 'retired', last_work_date = hire_date WHERE id = $1`, [w.b.staffId]);
    expect((await c.query(`SELECT count(*)::int AS n FROM attendance.lan_device WHERE staff_id = $1`, [w.b.staffId])).rows[0].n).toBe(0);
  });
});
