// 날짜 도구 (ToDo 2.1, Concept 부록 B2-5).
//
// 입사일·연차일 같은 '날짜'는 시각과 섞지 않고 Temporal.PlainDate로만 다룬다.
// 시각(출퇴근)은 서버가 Asia/Seoul 기준 PlainDateTime으로 바꿔서 넘긴다.
import { Temporal } from 'temporal-polyfill';

export { Temporal };
export type PlainDate = Temporal.PlainDate;
export type PlainDateTime = Temporal.PlainDateTime;

export const TIME_ZONE = 'Asia/Seoul';

/** 1=월요일 … 7=일요일 (ISO, Temporal과 같음). */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const WEEKDAY_NAMES: Record<Weekday, string> = {
  1: '월',
  2: '화',
  3: '수',
  4: '목',
  5: '금',
  6: '토',
  7: '일',
};

/** 'YYYY-MM-DD' → PlainDate. 형식이 틀리면 오류. */
export function d(iso: string): PlainDate {
  return Temporal.PlainDate.from(iso, { overflow: 'reject' });
}

/** 'YYYY-MM-DDTHH:MM' → PlainDateTime (서울 시각). */
export function dt(iso: string): PlainDateTime {
  return Temporal.PlainDateTime.from(iso, { overflow: 'reject' });
}

/** 서버의 현재 시각(Instant)을 서울 날짜로 바꾼다. */
export function todayInSeoul(now: Temporal.Instant): PlainDate {
  return now.toZonedDateTimeISO(TIME_ZONE).toPlainDate();
}

export function addDays(date: PlainDate, days: number): PlainDate {
  return date.add({ days });
}

export function cmp(a: PlainDate, b: PlainDate): number {
  return Temporal.PlainDate.compare(a, b);
}

export const isBefore = (a: PlainDate, b: PlainDate): boolean => cmp(a, b) < 0;
export const isAfter = (a: PlainDate, b: PlainDate): boolean => cmp(a, b) > 0;
export const sameDay = (a: PlainDate, b: PlainDate): boolean => cmp(a, b) === 0;
export const minDate = (a: PlainDate, b: PlainDate): PlainDate => (cmp(a, b) <= 0 ? a : b);
export const maxDate = (a: PlainDate, b: PlainDate): PlainDate => (cmp(a, b) >= 0 ? a : b);

/** start~end 양 끝 포함 달력 일수. end < start이면 0. */
export function daysInclusive(start: PlainDate, end: PlainDate): number {
  if (isBefore(end, start)) return 0;
  return start.until(end, { largestUnit: 'days' }).days + 1;
}

/** start~end(양 끝 포함)의 모든 날짜. */
export function* eachDay(start: PlainDate, end: PlainDate): Generator<PlainDate> {
  for (let cur = start; !isAfter(cur, end); cur = cur.add({ days: 1 })) yield cur;
}

export interface DateRange {
  start: PlainDate;
  end: PlainDate;
}

/** 두 기간의 겹치는 부분. 없으면 null. */
export function intersect(a: DateRange, b: DateRange): DateRange | null {
  const start = maxDate(a.start, b.start);
  const end = minDate(a.end, b.end);
  return isAfter(start, end) ? null : { start, end };
}

export function inRange(date: PlainDate, range: DateRange): boolean {
  return !isBefore(date, range.start) && !isAfter(date, range.end);
}

/**
 * 민법 제160조에 따른 기간 만료일.
 *
 * `start`(첫날 포함)부터 `months`개월 동안의 마지막 날.
 * - 원칙: 마지막 달에서 시작일에 해당하는 날의 전날 (예: 3/2 시작 1개월 → 4/1)
 * - 마지막 달에 해당하는 날이 없으면 그 달의 말일 (예: 1/31 시작 1개월 → 2/28)
 *
 * 1년 = 12개월로 계산한다(2/29 시작 1년 → 다음 해 2/28).
 * `missingDay`가 true면 '해당일 없음' 규칙(제160조 제3항)을 쓴 것이다 → 원장 확인 대상(Q6).
 */
export function civilPeriodEnd(start: PlainDate, months: number): { end: PlainDate; missingDay: boolean } {
  const firstOfTarget = start.with({ day: 1 }).add({ months });
  if (start.day <= firstOfTarget.daysInMonth) {
    return { end: firstOfTarget.with({ day: start.day }).subtract({ days: 1 }), missingDay: false };
  }
  return { end: firstOfTarget.with({ day: firstOfTarget.daysInMonth }), missingDay: true };
}

/** 주 시작 요일(설정, 기본 월요일) 기준으로 date가 속한 주의 첫날. */
export function weekStart(date: PlainDate, weekStartsOn: Weekday = 1): PlainDate {
  const back = (date.dayOfWeek - weekStartsOn + 7) % 7;
  return date.subtract({ days: back });
}

/** date가 속한 주(7일) 범위. */
export function weekRange(date: PlainDate, weekStartsOn: Weekday = 1): DateRange {
  const start = weekStart(date, weekStartsOn);
  return { start, end: start.add({ days: 6 }) };
}

/** 표시용 'YYYY-MM-DD'. */
export function iso(date: PlainDate): string {
  return date.toString();
}

/** 표시용 '2026.3.2.(월)'. */
export function korean(date: PlainDate): string {
  return `${date.year}.${date.month}.${date.day}.(${WEEKDAY_NAMES[date.dayOfWeek as Weekday]})`;
}
