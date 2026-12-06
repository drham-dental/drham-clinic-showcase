// 날짜·시각 도우미. 모든 날짜 판단은 서버 시각, 서울 기준(ToDo 0.2 C6).
import { d, Temporal, todayInSeoul, TIME_ZONE, type PlainDate, type PlainDateTime } from '@dental/engine';
import type { AppDeps } from './auth.ts';
import { badRequest } from './errors.ts';

/** 서버 시각 기준 오늘(서울 날짜). 모든 날짜 판단은 서버 시각으로 한다(ToDo 0.2 C6). */
export function todayOf(deps: Pick<AppDeps, 'clock'>): PlainDate {
  return todayInSeoul(Temporal.Instant.fromEpochMilliseconds(deps.clock().getTime()));
}

/** DB 시각(timestamptz) → 서울 날짜·시각 */
export function seoulDateTime(t: Date | string | null): PlainDateTime | null {
  if (t === null) return null;
  const ms = typeof t === 'string' ? Date.parse(t) : t.getTime();
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(TIME_ZONE).toPlainDateTime();
}

/** '2026-10-19' + '09:05' → 서울 시각 입력값 */
export function seoulTimestamp(date: string, hhmm: string): string {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) throw badRequest('시각은 09:05처럼 입력하세요.');
  return `${date}T${hhmm}:00+09:00`;
}

export function parseDay(iso: string): PlainDate {
  try {
    return d(iso);
  } catch {
    throw badRequest('날짜 형식이 올바르지 않습니다(예: 2026-10-19).');
  }
}

