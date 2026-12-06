// 출근일수 집계 순수 계산(가짜 날짜)
import { describe, expect, it } from 'vitest';
import { combineDays, isLastDayOfMonth, summarize } from '../src/services/dailyAttendance.ts';

describe('출근일수 집계', () => {
  it('카드 출근이 데스크 표시보다 우선, 하루 1일, 해제(none)는 안 셈', () => {
    const days = combineDays(['2026-10-02', '2026-10-05'], [
      { day: '2026-10-05', status: 'planned' },
      { day: '2026-10-06', status: 'attended' },
      { day: '2026-10-07', status: 'none' },
      { day: '2026-10-30', status: 'planned' },
    ]);
    expect(days).toEqual([
      { day: '2026-10-02', status: 'attended', source: 'card' },
      { day: '2026-10-05', status: 'attended', source: 'card' },
      { day: '2026-10-06', status: 'attended', source: 'desk' },
      { day: '2026-10-30', status: 'planned', source: null },
    ]);
    expect(summarize('x', '가짜', '2026-10', days)).toMatchObject({ attended: 3, card: 2, desk: 1, plannedLeft: 1, plannedTotal: 4 });
  });
  it('말일(급여일)', () => {
    expect(isLastDayOfMonth('2026-10-31')).toBe(true);
    expect(isLastDayOfMonth('2026-10-30')).toBe(false);
    expect(isLastDayOfMonth('2028-02-29')).toBe(true);
    expect(isLastDayOfMonth('2026-02-28')).toBe(true);
  });
});
