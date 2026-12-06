// 근로조건 이력 → 소정근로일·소정근로시간 (ToDo 2.2, Concept §4.5·§4.6·§4.9·§7.3).
import {
  cmp,
  d,
  intersect,
  isAfter,
  isBefore,
  iso,
  type DateRange,
  type PlainDate,
  type Weekday,
  WEEKDAY_NAMES,
} from './dates.ts';
import { FIFTEEN_HOURS } from './policy.ts';

export type EmploymentType = 'regular' | 'part_time' | 'fixed_term';

/** 근로조건 1건. 직원 1명에 여러 건(이력)이 있고 기간이 겹치면 안 된다. */
export interface WorkTerm {
  /** 적용 시작일(포함). */
  start: PlainDate;
  /** 적용 종료일(포함). null이면 현재까지 계속. */
  end: PlainDate | null;
  employmentType: EmploymentType;
  /** 요일별 소정근로시간(분). 적지 않은 요일은 근무하지 않는 날. 예) {1:480, 2:480, …} */
  dailyMinutes: Partial<Record<Weekday, number>>;
  /** 요일별 근무표(근로계약)상 휴게시간(분). 휴게 기록이 없는 날 이 값을 공제한다. 없으면 법정 최소. */
  dailyBreakMinutes?: Partial<Record<Weekday, number>>;
}

/** 병원 달력. 공휴일과 약정 휴무일은 소정근로일이 아니다. */
export interface WorkCalendar {
  /**
   * 소정근로일에서 빠지는 날('YYYY-MM-DD'): 공휴일, 약정 휴무일.
   * 제62조 합의로 연차를 대체한 휴무일은 원래 근로일이므로 여기에 넣지 않는다(Concept §4.5, Q13).
   */
  nonWorkingDays: ReadonlySet<string>;
}

export function makeCalendar(dates: Iterable<string | PlainDate> = []): WorkCalendar {
  const set = new Set<string>();
  for (const x of dates) set.add(typeof x === 'string' ? d(x).toString() : x.toString());
  return { nonWorkingDays: set };
}

export const EMPTY_CALENDAR: WorkCalendar = makeCalendar();

/** 엔진 입력이 잘못된 경우. 메시지는 화면에 그대로 보여 줄 수 있는 한국어. */
export class EngineInputError extends Error {
  override name = 'EngineInputError';
}

const ALL_WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 7];

/** 근로조건 이력 검사: 요일별 시간 범위, 기간 순서, 기간 겹침. 정렬된 사본을 돌려준다. */
export function validateTerms(terms: readonly WorkTerm[]): WorkTerm[] {
  if (terms.length === 0) throw new EngineInputError('근로조건이 하나도 없습니다.');
  const sorted = [...terms].sort((a, b) => cmp(a.start, b.start));
  sorted.forEach((t, i) => {
    if (t.end && isBefore(t.end, t.start)) {
      throw new EngineInputError(`근로조건 종료일(${iso(t.end)})이 시작일(${iso(t.start)})보다 빠릅니다.`);
    }
    let workDays = 0;
    for (const wd of ALL_WEEKDAYS) {
      const m = t.dailyMinutes[wd];
      if (m === undefined || m === 0) continue;
      if (!Number.isInteger(m) || m < 0 || m > 24 * 60) {
        throw new EngineInputError(`${WEEKDAY_NAMES[wd]}요일 소정근로시간(${m}분)이 올바르지 않습니다.`);
      }
      workDays++;
    }
    if (workDays === 0) throw new EngineInputError(`${iso(t.start)}부터의 근로조건에 근무 요일이 없습니다.`);
    const prev = sorted[i - 1];
    if (prev && (prev.end === null || !isBefore(prev.end, t.start))) {
      throw new EngineInputError(`근로조건 기간이 겹칩니다: ${iso(prev.start)}~ 와 ${iso(t.start)}~`);
    }
  });
  return sorted;
}

/** date에 적용되는 근로조건. 없으면 null. */
export function termOn(terms: readonly WorkTerm[], date: PlainDate): WorkTerm | null {
  for (const t of terms) {
    if (isBefore(date, t.start)) continue;
    if (t.end && isAfter(date, t.end)) continue;
    return t;
  }
  return null;
}

/** 그날의 소정근로시간(분). 근무 요일이 아니거나 공휴일·약정 휴무일이면 0. */
export function scheduledMinutesOn(terms: readonly WorkTerm[], calendar: WorkCalendar, date: PlainDate): number {
  const t = termOn(terms, date);
  if (!t) return 0;
  if (calendar.nonWorkingDays.has(date.toString())) return 0;
  return t.dailyMinutes[date.dayOfWeek as Weekday] ?? 0;
}

/** 그날 근무표상 휴게(분). 근무일이 아니거나 근무표에 휴게가 없으면 null. */
export function scheduledBreakOn(terms: readonly WorkTerm[], calendar: WorkCalendar, date: PlainDate): number | null {
  if (scheduledMinutesOn(terms, calendar, date) === 0) return null;
  return termOn(terms, date)?.dailyBreakMinutes?.[date.dayOfWeek as Weekday] ?? null;
}

export function isScheduledDay(terms: readonly WorkTerm[], calendar: WorkCalendar, date: PlainDate): boolean {
  return scheduledMinutesOn(terms, calendar, date) > 0;
}

/** 계약상 주 소정근로시간(분) = 요일별 시간의 합. */
export function weeklyMinutes(term: WorkTerm): number {
  return ALL_WEEKDAYS.reduce((sum, wd) => sum + (term.dailyMinutes[wd] ?? 0), 0);
}

/** 계약상 주 15시간 미만이면 연차(제60조)·주휴(제55조) 미적용 (제18조 제3항). */
export function isBelowFifteenHours(term: WorkTerm): boolean {
  return weeklyMinutes(term) < FIFTEEN_HOURS;
}

/**
 * 화면에서 분을 '일'로 바꿀 때 쓰는 1일 기준(분).
 * - 요일별 시간이 모두 같으면 그 시간 (정규 8시간, 알바 6시간 등)
 * - 다르면 주 소정근로시간 ÷ 근무일 수(평균) — 결정 K 미확정이라 uniform=false로 알림(Q4)
 */
export function dayBasis(term: WorkTerm): { minutes: number; uniform: boolean } {
  const values = ALL_WEEKDAYS.map((wd) => term.dailyMinutes[wd] ?? 0).filter((m) => m > 0);
  const uniform = values.every((m) => m === values[0]);
  return { minutes: uniform ? values[0]! : weeklyMinutes(term) / values.length, uniform };
}

/** range를 근로조건별로 나눈 조각들. 근로조건이 없는 날은 빠진다. */
export function termSegments(terms: readonly WorkTerm[], range: DateRange): { range: DateRange; term: WorkTerm }[] {
  const out: { range: DateRange; term: WorkTerm }[] = [];
  for (const term of terms) {
    const r = intersect(range, { start: term.start, end: term.end ?? range.end });
    if (r) out.push({ range: r, term });
  }
  return out;
}
