// 연차 달력에서 고를 수 있는 날. 신청 화면(LeaveRequest)과 같은 규칙.
// 지난 날·휴진·공휴일(대체휴무 제외)·근무하지 않는 날·이미 신청·확정한 날은 빠진다.
// 토요일은 근무표에 없어도 연차 가능. 일요일은 근무 분이 없으면 빠진다.
import { dow } from '../lib/format';

export interface WorkTerm {
  start: string;
  end: string | null;
  daily_minutes: number[];
}

export function scheduledMinutes(terms: readonly WorkTerm[], day: string): number {
  const term = terms.find((t) => t.start <= day && (!t.end || t.end >= day));
  if (!term) return 0;
  const wd = dow(day);
  const minutes = term.daily_minutes[(wd + 6) % 7] ?? 0;
  if (minutes === 0 && wd === 6) {
    const days = term.daily_minutes.filter((x) => x > 0);
    return days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : 0;
  }
  return minutes;
}

/** 공휴일·휴진. 대체휴무(art62)는 연차를 막지 않는다. */
export function closedDayNames(days: readonly { day: string; kind: string; name: string }[]): Map<string, string> {
  const closed = new Map<string, string>();
  for (const d of days) if (d.kind !== 'art62_substitution') closed.set(d.day, d.name);
  return closed;
}

export function leaveDayBlocked(input: {
  day: string;
  today: string;
  inMonth: boolean;
  closed: boolean;
  scheduled: number;
  used: boolean;
}): boolean {
  if (!input.inMonth) return true;
  if (input.day < input.today) return true;
  if (input.closed) return true;
  if (input.scheduled === 0) return true;
  if (input.used) return true;
  return false;
}

/**
 * 대상 직원 근무표를 못 읽을 때(대리 신청 직원).
 * 지난 날·이번 달 밖·휴진·공휴일·일요일·이미 있는 연차는 뺀다. 나머지는 서버가 거절한다.
 */
export function proxyDayBlocked(input: {
  day: string;
  today: string;
  inMonth: boolean;
  closed: boolean;
  sunday: boolean;
  used: boolean;
}): boolean {
  if (!input.inMonth) return true;
  if (input.day < input.today) return true;
  if (input.closed) return true;
  if (input.sunday) return true;
  if (input.used) return true;
  return false;
}

/** 칸 순서대로 anchor~end. 고를 수 없는 날은 범위 안에서 뺀다. */
export function pickRange(cells: readonly string[], anchor: string, end: string, blocked: (day: string) => boolean): string[] {
  const i = cells.indexOf(anchor);
  const j = cells.indexOf(end);
  if (i < 0 || j < 0) return [];
  const [from, to] = i <= j ? [i, j] : [j, i];
  const out: string[] = [];
  for (let k = from; k <= to; k++) {
    const day = cells[k]!;
    if (!blocked(day)) out.push(day);
  }
  return out;
}
