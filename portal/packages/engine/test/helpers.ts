// 테스트용 가짜 데이터 도우미. 실제 직원 정보는 쓰지 않는다.
import { addDays, d, eachDay, type DateRange, type PlainDate, type Weekday } from '../src/dates.ts';
import { isScheduledDay, makeCalendar, type WorkCalendar, type WorkTerm } from '../src/schedule.ts';
import type { AttendanceException, ExceptionKind } from '../src/attendance.ts';
import type { LeaveInput, LeaveUnit, LeaveUsage } from '../src/types.ts';
import type { EngineSettings } from '../src/policy.ts';

export const H = 60;

/** 정규직: 월~금 8시간 (주 40시간). */
export function regular(start: string | PlainDate, end: string | PlainDate | null = null): WorkTerm {
  return {
    start: typeof start === 'string' ? d(start) : start,
    end: end === null ? null : typeof end === 'string' ? d(end) : end,
    employmentType: 'regular',
    dailyMinutes: { 1: 480, 2: 480, 3: 480, 4: 480, 5: 480 },
  };
}

/** 알바: 지정 요일 × 시간. */
export function partTime(start: string, days: Weekday[], minutes: number | Partial<Record<Weekday, number>>): WorkTerm {
  const dailyMinutes: Partial<Record<Weekday, number>> = {};
  for (const wd of days) dailyMinutes[wd] = typeof minutes === 'number' ? minutes : (minutes[wd] ?? 0);
  return { start: d(start), end: null, employmentType: 'part_time', dailyMinutes };
}

export function makeInput(opts: {
  id?: string;
  hire: string;
  last?: string;
  terms?: WorkTerm[];
  calendar?: WorkCalendar;
  exceptions?: AttendanceException[];
  usages?: LeaveUsage[];
  pending?: LeaveUsage[];
  promoted?: string[];
  settings?: Partial<EngineSettings>;
}): LeaveInput {
  return {
    employee: { id: opts.id ?? 'emp-test', hireDate: d(opts.hire), lastWorkDate: opts.last ? d(opts.last) : null },
    terms: opts.terms ?? [regular(opts.hire)],
    calendar: opts.calendar ?? makeCalendar(),
    exceptions: opts.exceptions ?? [],
    usages: opts.usages ?? [],
    pending: opts.pending ?? [],
    promotedGrantKeys: opts.promoted ?? [],
    // 1차 버전 기본값은 알바 연차 꺼짐(parttime_leave_enabled=false)이지만, 비례 연차 로직(T12~T14·T17 등)을
    // 계속 검증하려고 테스트에서는 켠다. 꺼진 동작은 parttime-setting.test.ts에서 따로 확인한다.
    settings: { parttimeLeaveEnabled: true, ...opts.settings },
  };
}

let seq = 0;
export function use(date: string, unit: LeaveUnit = 'full', id?: string): LeaveUsage {
  return { id: id ?? `u${++seq}-${date}`, date: d(date), unit };
}

export function exception(start: string | PlainDate, end: string | PlainDate, kind: ExceptionKind): AttendanceException {
  return { start: typeof start === 'string' ? d(start) : start, end: typeof end === 'string' ? d(end) : end, kind };
}

/** from부터 소정근로일을 n일 덮는 기간(마지막 소정근로일까지). */
export function rangeCoveringScheduledDays(
  terms: WorkTerm[],
  calendar: WorkCalendar,
  from: PlainDate,
  n: number,
): DateRange {
  let count = 0;
  for (let cur = from; ; cur = addDays(cur, 1)) {
    if (isScheduledDay(terms, calendar, cur) && ++count === n) return { start: from, end: cur };
  }
}

export function countScheduled(terms: WorkTerm[], calendar: WorkCalendar, range: DateRange): number {
  let n = 0;
  for (const day of eachDay(range.start, range.end)) if (isScheduledDay(terms, calendar, day)) n++;
  return n;
}

/**
 * 기간의 소정근로일이 정확히 target일이 되도록 가짜 휴무일을 고르게 끼워 넣은 달력.
 * (T9·T10의 '연간 소정근로일 250일'을 재현하기 위함)
 */
export function calendarWithScheduledDays(terms: WorkTerm[], range: DateRange, target: number): WorkCalendar {
  const days = [...eachDay(range.start, range.end)].filter((x) => isScheduledDay(terms, makeCalendar(), x));
  const extra = days.length - target;
  if (extra < 0) throw new Error('target이 너무 큽니다');
  const step = days.length / Math.max(extra, 1);
  const off = new Set<string>();
  for (let i = 0; i < extra; i++) off.add(days[Math.floor(i * step)]!.toString());
  return makeCalendar(off);
}
