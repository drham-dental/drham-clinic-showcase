// 화면 표시 도우미: 분 → '9일(54시간)' (Concept §4.1, §4.6).
import { hoursText } from './proration.ts';

/**
 * 분을 그 직원의 1일 기준으로 나눈 '일' 표시.
 * 0.5일 단위로 떨어지면 '9일(54시간)', '0.5일(4시간)'. 아니면 '4시간(1일 6시간 기준 0.67일)'.
 */
export function daysText(minutes: number, dayMinutes: number): { days: number; text: string } {
  const days = minutes / dayMinutes;
  const sign = minutes < 0 ? '−' : '';
  const abs = Math.abs(minutes);
  const absDays = Math.abs(days);
  if (Number.isInteger(Math.round(absDays * 2 * 1e6) / 1e6)) {
    const shown = Math.round(absDays * 2) / 2;
    return { days, text: `${sign}${shown}일(${hoursText(abs)})` };
  }
  return { days, text: `${sign}${hoursText(abs)}(1일 ${hoursText(dayMinutes)} 기준 ${Math.round(absDays * 100) / 100}일)` };
}
