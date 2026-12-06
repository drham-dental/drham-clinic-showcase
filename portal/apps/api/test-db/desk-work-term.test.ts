// 3-e·10-e 후속(2026-11-26 원장 답): 데스크 공용 계정은 다른 직원의 근로조건(주 소정근로시간 등)을 읽지 못한다.
// 데스크 화면 계산에 필요한 값은 정의자 함수 결과(4시간 소정근로 날 여부·근무표 휴게, 주 15시간 미만 여부)만. 가짜 직원만(김하나·이두리·박세나).
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inTx } from '../src/db/index.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
let desk: string;
let deskSelf: { staffId: string; deskAccountId?: string };
let full: { staffId: string };
let part: { staffId: string };
let monday: string;

const dowOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
async function punch(staffId: string, day: string, from: string, to: string) {
  await h.m.query(
    `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES
     ($1, $2::date, ($2::text || 'T' || $3 || ':00+09:00')::timestamptz, 'in', 'pin'),
     ($1, $2::date, ($2::text || 'T' || $4 || ':00+09:00')::timestamptz, 'out', 'pin')`,
    [staffId, day, from, to],
  );
}

beforeAll(async () => {
  h = await setup();
  owner = await h.loginOwner((await h.device('owner')).cookie);
  deskSelf = await h.addStaff('김하나', { desk: true });
  desk = await h.loginDesk((await h.device('desk')).cookie);
  // 정규(월~금 8시간, 근무표 휴게 60분)·알바(월·화·수 4시간 = 주 12시간, 15시간 미만)
  full = await h.addStaff('이두리', { hire: addDaysIso(seoulToday(h.clock()), -400), breaks: [60, 60, 60, 60, 60, 0, 0] });
  part = await h.addStaff('박세나', { hire: addDaysIso(seoulToday(h.clock()), -400), minutes: [240, 240, 240, 0, 0, 0, 0], breaks: null });
  const back = addDaysIso(seoulToday(h.clock()), -14);
  monday = addDaysIso(back, -((dowOf(back) + 6) % 7));
  // 공휴일 주는 피한다(근무표 비교가 흔들리지 않게)
  const hol = new Set((await h.m.query(`SELECT day::text AS d FROM core.calendar_day UNION SELECT day::text FROM core.kr_public_holiday`)).rows.map((r: { d: string }) => r.d));
  while ([0, 1, 2, 3, 4].some((i) => hol.has(addDaysIso(monday, i)))) monday = addDaysIso(monday, -7);
  for (let i = 0; i < 3; i++) {
    await punch(full.staffId, addDaysIso(monday, i), '09:00', '18:00');
    await punch(part.staffId, addDaysIso(monday, i), '09:00', '13:00');
  }
  await h.m.query(`UPDATE core.staff SET hourly_hours_sum = true WHERE id IN ($1, $2)`, [full.staffId, part.staffId]);
});
afterAll(async () => {
  await h?.close();
});

describe('DB: 데스크는 근로조건 표의 다른 직원 행을 읽지 못한다', () => {
  // 앱이 데스크 요청에 넣는 문맥 그대로(계정 = 데스크 공용 계정, staff = 연결된 본인 또는 없음)
  const deskRole = (staffId: string | null) => ({ role: 'r_desk' as const, accountId: deskSelf.deskAccountId!, staffId });

  it('core.work_term: 데스크 계정에 연결된 본인 행만 보이고 다른 직원은 0줄', async () => {
    const all = await inTx(h.appDb, deskRole(deskSelf.staffId), (trx) => trx.selectFrom('core.work_term').select(['staff_id', 'weekly_minutes']).execute());
    expect(all.length).toBeGreaterThan(0);
    expect(new Set(all.map((r) => r.staff_id))).toEqual(new Set([deskSelf.staffId]));
    const other = await inTx(h.appDb, deskRole(deskSelf.staffId), (trx) => trx.selectFrom('core.work_term').select('weekly_minutes').where('staff_id', 'in', [full.staffId, part.staffId]).execute());
    expect(other).toEqual([]);
    const noSelf = await inTx(h.appDb, deskRole(null), (trx) => trx.selectFrom('core.work_term').select('id').execute());
    expect(noSelf).toEqual([]);
  });

  it('desk_schedule_days: 날짜·4시간 날 여부·근무표 휴게 세 칸만, 기간 63일 이내, 직원 역할은 쓸 수 없다', async () => {
    const r = await inTx(h.appDb, deskRole(null), (trx) =>
      sql<{ day: string; four_hour_day: boolean; break_minutes: number | null }>`SELECT * FROM attendance.desk_schedule_days(${part.staffId}::uuid, ${monday}::date, ${addDaysIso(monday, 6)}::date)`.execute(trx),
    );
    expect(Object.keys(r.rows[0]!)).toEqual(['day', 'four_hour_day', 'break_minutes']);
    expect(r.rows.map((x) => x.four_hour_day)).toEqual([true, true, true, false, false, false, false]);
    const f = await inTx(h.appDb, deskRole(null), (trx) =>
      sql<{ break_minutes: number | null }>`SELECT break_minutes FROM attendance.desk_schedule_days(${full.staffId}::uuid, ${monday}::date, ${addDaysIso(monday, 6)}::date)`.execute(trx),
    );
    expect(f.rows.map((x) => x.break_minutes)).toEqual([60, 60, 60, 60, 60, null, null]);
    await expect(inTx(h.appDb, deskRole(null), (trx) => sql`SELECT * FROM attendance.desk_schedule_days(${part.staffId}::uuid, ${monday}::date, ${addDaysIso(monday, 63)}::date)`.execute(trx))).rejects.toThrow(/63일/);
    await expect(inTx(h.appDb, { role: 'r_staff', staffId: part.staffId }, (trx) => sql`SELECT * FROM attendance.desk_schedule_days(${part.staffId}::uuid, ${monday}::date, ${monday}::date)`.execute(trx))).rejects.toThrow(/permission denied/);
  });

  it('desk_below_fifteen_hours: 주 15시간 미만 여부만(값 없음), 근로조건 없으면 NULL, 직원 역할은 쓸 수 없다', async () => {
    const q = (id: string) => inTx(h.appDb, deskRole(null), (trx) => sql<{ b: boolean | null }>`SELECT attendance.desk_below_fifteen_hours(${id}::uuid, ${monday}::date) AS b`.execute(trx));
    expect((await q(part.staffId)).rows[0]!.b).toBe(true);
    expect((await q(full.staffId)).rows[0]!.b).toBe(false);
    expect((await q('00000000-0000-4000-8000-000000000000')).rows[0]!.b).toBeNull();
    await expect(inTx(h.appDb, { role: 'r_staff', staffId: part.staffId }, (trx) => sql`SELECT attendance.desk_below_fifteen_hours(${part.staffId}::uuid, ${monday}::date)`.execute(trx))).rejects.toThrow(/permission denied/);
  });
});

describe('API: 데스크 화면 결과는 원장과 같고 근로조건 값은 없다', () => {
  it('주간 근무시간(다른 직원): 하루 실근로·휴게는 원장 결과와 같고, 소정근로·계약 시간은 없다', async () => {
    for (const s of [full, part]) {
      const o = await h.call('GET', `/api/attendance/week?staffId=${s.staffId}&date=${monday}`, { cookie: owner });
      const d = await h.call('GET', `/api/attendance/week?staffId=${s.staffId}&date=${monday}`, { cookie: desk });
      expect(d.status, JSON.stringify(d.body)).toBe(200);
      const pick = (b: { days: { date: string; netMinutes: number; breakMinutes: number; breakSource: string; warnings: unknown[] }[] }) =>
        b.days.map((x) => [x.date, x.netMinutes, x.breakMinutes, x.breakSource, x.warnings.length]);
      expect(pick(d.body)).toEqual(pick(o.body));
      expect(d.body.totalNetMinutes).toBe(o.body.totalNetMinutes);
      expect(d.body.days.every((x: { scheduledMinutes: number | null }) => x.scheduledMinutes === null)).toBe(true);
      expect(d.body.scheduledWeekMinutes).toBeNull();
      expect(d.body.fifteenHours).not.toHaveProperty('contractWeeklyMinutes');
      expect(JSON.stringify(d.body)).not.toMatch(/contractWeeklyMinutes|weekly_minutes|daily_minutes|employment_type/);
      expect(d.body.fifteenHours.belowFifteenHours).toBe(s === part);
      expect(d.body.fifteenHours.leaveApplies).toBe(o.body.fifteenHours.leaveApplies);
      expect(d.body.fifteenHours.contractReviewWarning).toBe(o.body.fifteenHours.contractReviewWarning);
      // 원장 응답은 그대로(계약 시간 포함)
      expect(o.body.fifteenHours.contractWeeklyMinutes).toBe(s === part ? 720 : 2400);
    }
  });

  it('근로시간 합산(데스크 화면): 데스크와 원장의 하루 공제·합계가 같다(근무표 휴게 반영)', async () => {
    const month = monday.slice(0, 7);
    const o = await h.call('GET', `/api/hourly-work?month=${month}`, { cookie: owner });
    const d = await h.call('GET', `/api/hourly-work?month=${month}`, { cookie: desk });
    expect(d.status).toBe(200);
    for (const s of [full, part]) {
      const os = o.body.staff.find((x: { staffId: string }) => x.staffId === s.staffId);
      const ds = d.body.staff.find((x: { staffId: string }) => x.staffId === s.staffId);
      expect(ds.days).toEqual(os.days);
      expect(ds.totalMinutes).toBe(os.totalMinutes);
    }
    const day1 = d.body.staff.find((x: { staffId: string }) => x.staffId === full.staffId).days.find((x: { day: string }) => x.day === monday);
    expect(day1).toMatchObject({ breakMinutes: 60, breakSource: 'schedule', netMinutes: 480 });
  });

  it('데스크 계정 본인 주간은 그대로 소정근로를 본다(본인 근로조건)', async () => {
    const me = await h.call('GET', `/api/attendance/week?date=${monday}`, { cookie: desk });
    expect(me.status).toBe(200);
    expect(typeof me.body.scheduledWeekMinutes).toBe('number');
    expect(me.body.fifteenHours.contractWeeklyMinutes).toBe(2400);
  });
});
