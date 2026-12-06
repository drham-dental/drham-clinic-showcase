// 연차 달력에서 볼 수 있는 달. 2026년 1월부터, 다음 해 12월과 공휴일 자료가 있는 마지막 해 12월 중 더 먼 쪽까지.
import { addDays, daysInMonth, dow, iso, parseIso } from '../lib/format';

export const CALENDAR_FIRST_YEAR = 2026;

export interface YearMonth {
  y: number;
  m: number;
}

export function monthIndex(y: number, m: number): number {
  return y * 12 + (m - 1);
}

/** 다음 해와, 공휴일·휴진이 들어 있는 마지막 해 중 더 늦은 해. 자료가 없어도 다음 해 12월까지는 빈 달로 보여 준다. */
export function calendarEndYear(todayYear: number, lastDataYear: number | null): number {
  return Math.max(todayYear + 1, lastDataYear ?? 0);
}

export function calendarMonths(today: YearMonth, lastDataYear: number | null): YearMonth[] {
  const endYear = calendarEndYear(today.y, lastDataYear);
  const start = monthIndex(CALENDAR_FIRST_YEAR, 1);
  const end = monthIndex(endYear, 12);
  const out: YearMonth[] = [];
  for (let i = start; i <= end; i++) out.push({ y: Math.floor(i / 12), m: (i % 12) + 1 });
  return out;
}

/** 오늘 기준 이동량. 이전은 2026년 1월에서 멈추고, 다음은 마지막 달에서 멈춘다. */
export function calendarOffsetBounds(today: YearMonth, lastDataYear: number | null): { min: number; max: number } {
  const now = monthIndex(today.y, today.m);
  const months = calendarMonths(today, lastDataYear);
  const first = monthIndex(months[0]!.y, months[0]!.m);
  const last = monthIndex(months[months.length - 1]!.y, months[months.length - 1]!.m);
  return { min: first - now, max: last - now };
}

export interface MonthGroup {
  year: number;
  /** 항목 글자는 '11월'. 해는 묶음에 한 번만. */
  months: { m: number; label: string }[];
}

/**
 * 달력 칸. 1일이 속한 주의 일요일부터, 마지막 날이 속한 주의 토요일까지.
 * 일요일에 시작하면 앞을 더하지 않고, 토요일에 끝나면 뒤를 더하지 않는다.
 */
export function monthCells(y: number, m: number): string[] {
  const first = iso(y, m, 1);
  const cells: string[] = [];
  for (let i = dow(first); i > 0; i--) cells.push(addDays(first, -i));
  const lastDay = daysInMonth(y, m);
  for (let d = 1; d <= lastDay; d++) cells.push(iso(y, m, d));
  const last = iso(y, m, lastDay);
  for (let i = 1; i <= 6 - dow(last); i++) cells.push(addDays(last, i));
  return cells;
}

export function inMonth(day: string, y: number, m: number): boolean {
  const p = parseIso(day);
  return p.y === y && p.m === m;
}

/** 칸에 실제로 나오는 첫날·마지막 날과, 공휴일을 불러 올 해. 12월→1월·1월→12월은 이웃 해도 포함한다. */
export function monthGridSpan(y: number, m: number): { from: string; to: string; years: number[] } {
  const cells = monthCells(y, m);
  const from = cells[0]!;
  const to = cells[cells.length - 1]!;
  const years = [...new Set([parseIso(from).y, y, parseIso(to).y])].sort((a, b) => a - b);
  return { from, to, years };
}

/** 월별 합계. 이웃 달 칸에 같은 날이 다시 나와도 그 달 날짜만 센다. */
export function countMonthEntries(
  entries: readonly { leave_date: string; unit: string; status?: string }[],
  y: number,
  m: number,
): { leave: number; pending: number; comp: number } {
  let leave = 0;
  let pending = 0;
  let comp = 0;
  for (const r of entries) {
    if (!inMonth(r.leave_date, y, m)) continue;
    if (r.unit === 'comp_am') {
      comp += 1;
      continue;
    }
    leave += 1;
    if (r.status === 'pending') pending += 1;
  }
  return { leave, pending, comp };
}

export function monthGroups(months: readonly YearMonth[]): MonthGroup[] {
  const groups: MonthGroup[] = [];
  for (const { y, m } of months) {
    let group = groups[groups.length - 1];
    if (!group || group.year !== y) {
      group = { year: y, months: [] };
      groups.push(group);
    }
    group.months.push({ m, label: `${m}월` });
  }
  return groups;
}
