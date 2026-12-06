// 근로시간 합산(시급) 월 집계 (2026-10-29 16:26 원장님: 파트타임 급여 계산용).
// - 하루 근무시간·휴게 공제는 기존 엔진(workDays → computeWorkDay)을 그대로 쓴다. 출퇴근 원본 + 원장이 확인한 보정만 반영.
// - 퇴근(또는 출근) 기록이 빠진 날은 시간을 추정하지 않는다: 0분으로 두고 '보정 필요'로 표시해 데스크가 고치게 한다.
// - 오늘 출근만 있고 아직 퇴근 전이면 '근무 중'(보정 필요 아님, 합계 0분).
import type { Trx } from '../db/index.ts';
import { parseDay } from '../time.ts';
import { workDays } from './attendance.ts';

export type HourlyIssue = 'missing_out' | 'missing_in' | 'out_before_in' | 'in_progress';
export interface HourlyDay {
  day: string;
  clockIn: string | null; // 'HH:MM'(서울)
  clockOut: string | null;
  originalIn: string | null;
  originalOut: string | null;
  corrected: boolean;
  breakMinutes: number;
  breakSource: string;
  netMinutes: number;
  issue: HourlyIssue | null;
}
export interface DeskCorrection { day: string; field: string; time: string | null; reason: string; by: string | null; at: string }
export interface HourlyMonth {
  staffId: string;
  name: string;
  month: string;
  days: HourlyDay[];
  totalMinutes: number;
  workedDays: number;
  /** 보정이 필요한 날(퇴근·출근 누락, 시각 뒤바뀜) */
  needsFix: string[];
  /** 이번 달 보정 기록(데스크·원장, 바로 합계에 반영됨, 원장 참고용) */
  deskCorrections: DeskCorrection[];
}

const HM = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function seoulHm(t: Date | null): string | null {
  return t ? HM.format(t) : null;
}

/** 'N시간 M분' */
export function hoursText(minutes: number): string {
  return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

/** 순수 계산: 그날 상태 */
export function classifyDay(d: { day: string; clockIn: unknown; clockOut: unknown; grossNegative: boolean }, today: string): HourlyIssue | null {
  if (d.clockIn && d.clockOut) return d.grossNegative ? 'out_before_in' : null;
  if (d.clockIn && !d.clockOut) return d.day === today ? 'in_progress' : 'missing_out';
  if (!d.clockIn && d.clockOut) return 'missing_in';
  return null;
}

export function summarizeHours(staffId: string, name: string, month: string, days: HourlyDay[], deskCorrections: DeskCorrection[] = []): HourlyMonth {
  return {
    staffId,
    name,
    month,
    days,
    totalMinutes: days.reduce((s, d) => s + d.netMinutes, 0),
    workedDays: days.filter((d) => d.netMinutes > 0).length,
    needsFix: days.filter((d) => d.issue && d.issue !== 'in_progress').map((d) => d.day),
    deskCorrections,
  };
}

/**
 * 병원 점심 1시간(2026-10-29 19:10 원장님 "정해진 휴게시간은 매일 점심시간 1시간").
 * 직원 근무표에 휴게가 없어 법정 최소로 떨어진 날만, 체류 4시간 이상이면 병원 점심시간(분)을 뺀다.
 * 실제 휴게 기록·휴게 없음 확인·근무표 휴게가 있으면 그대로 둔다. 4시간 미만(점심 없이 짧게 근무)은 법정 최소(0분).
 */
export function clinicLunch(x: { breakMinutes: number; breakSource: string; netMinutes: number; grossMinutes: number }, lunch: number): { breakMinutes: number; breakSource: string; netMinutes: number } {
  if (lunch > 0 && x.breakSource === 'legal_minimum' && x.grossMinutes >= 240) {
    const b = Math.min(lunch, x.grossMinutes);
    return { breakMinutes: b, breakSource: 'clinic_lunch', netMinutes: x.grossMinutes - b };
  }
  return { breakMinutes: x.breakMinutes, breakSource: x.breakSource, netMinutes: x.netMinutes };
}

function lastDay(month: string): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return d.toISOString().slice(0, 10);
}

/** month = 'YYYY-MM', today = 'YYYY-MM-DD'. staffId를 주면 그 직원만 */
export async function hourlyMonths(trx: Trx, month: string, today: string, staffId?: string): Promise<HourlyMonth[]> {
  let q = trx.selectFrom('core.staff').select(['id', 'name']).orderBy('name');
  q = staffId ? q.where('id', '=', staffId) : q.where('hourly_hours_sum', '=', true).where('status', '=', 'active');
  const staff = await q.execute();
  const from = `${month}-01`;
  let to = lastDay(month);
  if (to > today) to = today;
  const lunchRow = await trx.selectFrom('core.setting').select('value').where('key', '=', 'clinic_lunch_break_minutes').executeTakeFirst();
  const lunch = Number(lunchRow?.value ?? 0) || 0;
  const out: HourlyMonth[] = [];
  for (const s of staff) {
    const days: HourlyDay[] = [];
    if (from <= to) {
      const r = await workDays(trx, s.id, parseDay(from), parseDay(to));
      for (const x of r.days) {
        if (!x.clockIn && !x.clockOut) continue;
        const day = x.date.toString();
        days.push({
          day,
          clockIn: seoulHm(x.clockIn),
          clockOut: seoulHm(x.clockOut),
          originalIn: seoulHm(x.originalIn),
          originalOut: seoulHm(x.originalOut),
          corrected: !!x.corrected,
          ...clinicLunch(x, lunch),
          issue: classifyDay({ day, clockIn: x.clockIn, clockOut: x.clockOut, grossNegative: x.warnings.some((w) => w.code === 'clock_out_before_in') }, today),
        });
      }
    }
    // 이번 달 보정 기록(데스크·원장 모두 바로 반영됨, 참고용). 데스크는 계정 표를 못 읽으므로 작성자 역할로 거르지 않는다.
    const desk = await trx
      .selectFrom('attendance.correction')
      .select(['work_date', 'field', 'new_time', 'new_break_minutes', 'reason', 'requested_at'])
      .where('staff_id', '=', s.id)
      .where('status', '=', 'confirmed')
      .where('work_date', '>=', from)
      .where('work_date', '<=', lastDay(month))
      .orderBy('requested_at', 'desc')
      .execute();
    const deskCorrections = desk.map((r) => ({ day: r.work_date, field: r.field, time: r.field === 'break_minutes' ? `${r.new_break_minutes}분` : seoulHm(r.new_time), reason: r.reason, by: null, at: new Date(r.requested_at).toISOString() }));
    out.push(summarizeHours(s.id, s.name, month, days, deskCorrections));
  }
  return out;
}
