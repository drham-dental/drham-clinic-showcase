// 출퇴근 기록 → 하루 근무시간·휴게 경고·주 15시간 판정 (ToDo 4.7, S11~S13). 계산은 엔진이 한다.
import {
  addDays,
  checkFifteenHours,
  computeWorkDay,
  eachDay,
  FIFTEEN_HOURS,
  fourWeekAverage,
  isBefore,
  scheduledBreakOn,
  scheduledMinutesOn,
  termOn,
  weekRange,
  type PlainDate,
  type WorkRecord,
} from '@dental/engine';
import { sql } from 'kysely';
import type { Trx } from '../db/index.ts';
import { seoulDateTime } from '../time.ts';
import { loadCalendar, loadSettings, toWorkTerm } from './leave.ts';

export interface DayRow {
  work_date: string | null;
  clock_in: Date | null;
  clock_out: Date | null;
  original_in: Date | null;
  original_out: Date | null;
  recorded_break_minutes: number | null;
  corrected: boolean | null;
  methods: string[] | null;
}

/**
 * 데스크 공용 계정이 다른 직원을 계산하는가. 그때는 근로조건 표(core.work_term)를 읽지 못하므로(0052 10)
 * 정의자 함수가 주는 결과(4시간 소정근로 날 여부·근무표 휴게, 주 15시간 미만 여부)만 쓴다.
 * 데스크 계정 본인·원장·직원 본인은 근로조건을 그대로 읽는다.
 */
export async function deskOtherStaff(trx: Trx, staffId: string): Promise<boolean> {
  const r = await sql<{ limited: boolean }>`SELECT current_user = 'r_desk' AND ${staffId}::uuid IS DISTINCT FROM core.current_staff_id() AS limited`.execute(trx);
  return r.rows[0]?.limited === true;
}

/** 그날 소정근로(휴게 미사용 요청 판단용)와 근무표 휴게. 근로조건 또는 데스크용 결과에서 */
type ScheduleOn = (date: PlainDate) => { scheduled: number; scheduledBreak: number | null };

/**
 * 한 직원의 기간 [from, to] 하루하루 근무시간.
 * limited(데스크가 다른 직원): terms 는 빈 배열, scheduledMinutes 는 null(주 소정근로시간을 드러내지 않음).
 */
export async function workDays(trx: Trx, staffId: string, from: PlainDate, to: PlainDate) {
  const rows = await trx
    .selectFrom('attendance.daily_record')
    .select(['work_date', 'clock_in', 'clock_out', 'original_in', 'original_out', 'recorded_break_minutes', 'corrected', 'methods'])
    .where('staff_id', '=', staffId)
    .where('work_date', '>=', from.toString())
    .where('work_date', '<=', to.toString())
    .execute();
  const waivers = await trx
    .selectFrom('attendance.rest_waiver')
    .select(['work_date', 'requested_at', 'confirmed_by'])
    .where('staff_id', '=', staffId)
    .where('work_date', '>=', from.toString())
    .where('work_date', '<=', to.toString())
    .execute();
  const calendar = await loadCalendar(trx);
  const limited = await deskOtherStaff(trx, staffId);
  let terms: ReturnType<typeof toWorkTerm>[] = [];
  let scheduleOn: ScheduleOn;
  if (limited) {
    const facts = await sql<{ day: string; four_hour_day: boolean; break_minutes: number | null }>`
      SELECT day::text AS day, four_hour_day, break_minutes FROM attendance.desk_schedule_days(${staffId}::uuid, ${from.toString()}::date, ${to.toString()}::date)`.execute(trx);
    const byDate = new Map(facts.rows.map((f) => [f.day, f]));
    scheduleOn = (date) => {
      const f = byDate.get(date.toString());
      if (!f || calendar.nonWorkingDays.has(date.toString())) return { scheduled: 0, scheduledBreak: null };
      // 휴게 미사용 요청 판단은 '정확히 240분'만 본다 → 4시간 날이면 240, 아니면 0(값 자체는 밖으로 내지 않음)
      return { scheduled: f.four_hour_day ? 240 : 0, scheduledBreak: f.break_minutes };
    };
  } else {
    const termsRows = await trx.selectFrom('core.work_term').select(['period', 'employment_type', 'daily_minutes', 'daily_break_minutes']).where('staff_id', '=', staffId).where('deleted_at', 'is', null).execute();
    terms = termsRows.map(toWorkTerm);
    scheduleOn = (date) => ({ scheduled: scheduledMinutesOn(terms, calendar, date), scheduledBreak: scheduledBreakOn(terms, calendar, date) });
  }
  const byDay = new Map(rows.map((r) => [r.work_date!, r as DayRow]));
  const waiverByDay = new Map(waivers.map((w) => [w.work_date, w]));
  const days = [];
  for (const date of eachDay(from, to)) {
    const key = date.toString();
    const r = byDay.get(key);
    const w = waiverByDay.get(key);
    const record: WorkRecord = {
      date,
      clockIn: seoulDateTime(r?.clock_in ?? null),
      clockOut: seoulDateTime(r?.clock_out ?? null),
      breakMinutes: r?.recorded_break_minutes ?? null,
      restWaiver: w ? { requestedAt: seoulDateTime(w.requested_at)!, confirmedBy: w.confirmed_by === 'self_pin' ? 'self_pin' : 'other' } : null,
    };
    const { scheduled, scheduledBreak } = scheduleOn(date);
    const result = computeWorkDay(record, scheduled, scheduledBreak);
    days.push({
      ...result,
      scheduledMinutes: limited ? null : scheduled,
      clockIn: r?.clock_in ?? null,
      clockOut: r?.clock_out ?? null,
      originalIn: r?.original_in ?? null,
      originalOut: r?.original_out ?? null,
      corrected: r?.corrected ?? false,
      methods: r?.methods ?? [],
      restWaiver: !!w,
    });
  }
  return { terms, days, limited };
}

/** 주간 근무시간표: 그 주 7일 + 최근 4주 평균으로 주 15시간 판정(계약 기준, 실근로는 경고용) */
export async function weekReport(trx: Trx, staffId: string, date: PlainDate) {
  const settings = await loadSettings(trx);
  const week = weekRange(date, settings.weekStartsOn);
  const from4 = addDays(week.start, -21);
  const { terms, days, limited } = await workDays(trx, staffId, from4, week.end);
  const net = new Map(days.map((x) => [x.date.toString(), x.netMinutes]));
  // 승인된 연차(⑦ 표의 '연차/반차' 칸, 합계에는 소정근로시간만큼 포함 — Design ⑦)
  const leaves = await trx
    .selectFrom('leave.request')
    .select(['leave_date', 'unit', 'minutes'])
    .where('staff_id', '=', staffId)
    .where('status', '=', 'approved')
    .where('leave_date', '>=', week.start.toString())
    .where('leave_date', '<=', week.end.toString())
    .execute();
  const leaveByDay = new Map(leaves.map((l) => [l.leave_date, { unit: l.unit, minutes: l.minutes }]));
  const comp = await trx
    .selectFrom('leave.compensatory_half_day')
    .select('day')
    .where('staff_id', '=', staffId)
    .where('status', '=', 'active')
    .where('day', '>=', week.start.toString())
    .where('day', '<=', week.end.toString())
    .execute();
  const compDays = new Set(comp.map((c) => c.day));
  const thisWeek = days.filter((x) => !isBefore(x.date, week.start)).map((x) => ({
    ...x,
    leave: leaveByDay.get(x.date.toString()) ?? null,
    compensatory: compDays.has(x.date.toString()),
  }));
  const term = termOn(terms, week.end) ?? termOn(terms, week.start);
  // 데스크가 다른 직원을 볼 때: 주 소정근로시간 대신 '주 15시간 미만 대상인가'와 경고 여부만(0052 10)
  let fifteenHours: ReturnType<typeof checkFifteenHours> | DeskFifteenHours | null = term ? checkFifteenHours(term, net, week.end, settings.weekStartsOn) : null;
  if (limited) {
    const r = await sql<{ below: boolean | null }>`SELECT attendance.desk_below_fifteen_hours(${staffId}::uuid, ${week.end.toString()}::date) AS below`.execute(trx);
    const below = r.rows[0]?.below ?? null;
    const { averageMinutes } = fourWeekAverage(net, week.end, settings.weekStartsOn);
    const warn = below === true && averageMinutes >= FIFTEEN_HOURS;
    fifteenHours = below === null ? null : {
      belowFifteenHours: below,
      leaveApplies: !below,
      actualAverageMinutes: averageMinutes,
      contractReviewWarning: warn,
      message: warn ? '계약은 주 15시간 미만인데 최근 4주 실근로 평균이 주 15시간 이상입니다. 원장님께 근로계약 재검토를 알려 주세요.' : below ? '주 15시간 미만 계약' : '주 15시간 이상 계약',
    };
  }
  return {
    staffId,
    weekStart: week.start,
    weekEnd: week.end,
    days: thisWeek,
    totalNetMinutes: thisWeek.reduce((s, x) => s + x.netMinutes, 0),
    totalLeaveMinutes: leaves.reduce((s, l) => s + l.minutes, 0),
    scheduledWeekMinutes: limited ? null : thisWeek.reduce((s, x) => s + (x.scheduledMinutes ?? 0), 0),
    warnings: thisWeek.flatMap((x) => x.warnings.map((w) => ({ date: x.date, ...w }))),
    reviewReasons: thisWeek.flatMap((x) => x.reviewReasons.map((r) => ({ date: x.date, reason: r }))),
    fifteenHours,
  };
}

/** 데스크가 다른 직원의 주간을 볼 때의 15시간 판단(계약 시간 값 없음) */
export interface DeskFifteenHours {
  belowFifteenHours: boolean;
  leaveApplies: boolean;
  actualAverageMinutes: number;
  contractReviewWarning: boolean;
  message: string;
}
