// 날짜·시간 표시 도우미. 날짜는 'YYYY-MM-DD' 문자열 그대로 다룬다(시간대 밀림 방지). 시각은 서울 기준.
export const DOW = ['일', '월', '화', '수', '목', '금', '토'];

export function parseIso(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.split('-').map(Number);
  return { y: y!, m: m!, d: d! };
}

export function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 요일 0(일)~6(토) */
export function dow(isoDate: string): number {
  const { y, m, d } = parseIso(isoDate);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(isoDate: string, n: number): string {
  const { y, m, d } = parseIso(isoDate);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** '10.19(월)' — 올해가 아니면 '2027.10.21(목)'처럼 연도를 붙인다 */
export function shortDate(isoDate: string, today: string = seoulToday()): string {
  const { y, m, d } = parseIso(isoDate);
  return `${y === parseIso(today).y ? '' : `${y}.`}${m}.${d}(${DOW[dow(isoDate)]})`;
}

/** '2026년 10월 19일 월요일' */
export function longDate(isoDate: string): string {
  const { y, m, d } = parseIso(isoDate);
  return `${y}년 ${m}월 ${d}일 ${DOW[dow(isoDate)]}요일`;
}

/** 서울 날짜(YYYY-MM-DD) */
export function seoulToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

/** 서울 시각 'HH:MM' */
export function hm(t: string | Date | null | undefined): string {
  if (!t) return '';
  const date = typeof t === 'string' ? new Date(t) : t;
  return new Date(date.getTime() + 9 * 3600_000).toISOString().slice(11, 16);
}

/** 서울 날짜·시각 '10.19 14:02' */
export function dateTime(t: string | Date | null | undefined): string {
  if (!t) return '–';
  const date = typeof t === 'string' ? new Date(t) : t;
  const s = new Date(date.getTime() + 9 * 3600_000).toISOString();
  return `${Number(s.slice(5, 7))}.${Number(s.slice(8, 10))} ${s.slice(11, 16)}`;
}

/** 분 → '7시간 30분' / '8시간' */
export function hoursText(minutes: number): string {
  const sign = minutes < 0 ? '−' : '';
  const m = Math.abs(Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${sign}${r}분`;
  return r ? `${sign}${h}시간 ${r}분` : `${sign}${h}시간`;
}

/** 분 → '8:12'(표 칸처럼 좁은 곳용) */
export function hmText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** 분 → 일(1일 기준 분) 소수 첫째 자리까지. 0.5 단위면 그대로 */
export function daysNumber(minutes: number, dayMinutes: number | null | undefined): string {
  if (!dayMinutes) return hoursText(minutes);
  const v = Math.round((minutes / dayMinutes) * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** 화면 표기. 엑셀·출력은 COMP_EXPORT_LABEL */
export const COMP_UI_LABEL = '보상반차';
export const COMP_EXPORT_LABEL = '보상휴가(반차)';
export const UNIT_LABEL: Record<string, string> = { full: '종일', half_am: '오전 반차', half_pm: '오후 반차', comp_am: COMP_UI_LABEL };
