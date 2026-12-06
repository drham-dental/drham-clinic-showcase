import { describe, expect, it } from 'vitest';
import { fitDay, reserveCompRow, splitCalendarDay, visibleEntries, zoneOf } from '../src/screens/LeaveCalendar';

describe('달력 범례 필터와 하루 3명', () => {
  const rows = [
    { unit: 'full', name: '가' },
    { unit: 'half_am', name: '나' },
    { unit: 'half_pm', name: '다' },
    { unit: 'comp_am', name: '라' },
  ];

  it('종류별로만 남긴다', () => {
    expect(visibleEntries(rows, 'all')).toHaveLength(4);
    expect(visibleEntries(rows, 'full').map((r) => r.unit)).toEqual(['full']);
    expect(visibleEntries(rows, 'half_am').map((r) => r.unit)).toEqual(['half_am']);
    expect(visibleEntries(rows, 'half_pm').map((r) => r.unit)).toEqual(['half_pm']);
    expect(visibleEntries(rows, 'comp').map((r) => r.name)).toEqual(['라']);
    expect(visibleEntries(rows, 'holiday')).toEqual([]);
    expect(visibleEntries(rows, 'closed')).toEqual([]);
  });

  it('3명까지는 그대로, 넘치면 +N 자리만 남긴다', () => {
    expect(fitDay(['a', 'b', 'c']).more).toBe(0);
    expect(fitDay(['a', 'b', 'c', 'd'])).toEqual({ shown: ['a', 'b'], more: 2 });
  });

  it('보상반차는 연차 반차와 다른 종류다', () => {
    expect(zoneOf('comp_am')).toBe('comp');
    expect(zoneOf('half_am')).toBe('half_am');
    expect(zoneOf('full')).toBe('full');
  });

  it('보상반차는 위 줄, 차감 연차만 아래 줄', () => {
    const split = splitCalendarDay(rows);
    expect(split.comp.map((r) => r.unit)).toEqual(['comp_am']);
    expect(split.leave.map((r) => r.unit)).toEqual(['full', 'half_am', 'half_pm']);
  });

  it('보상반차 줄은 2명까지', () => {
    expect(fitDay(['a', 'b'], 2)).toEqual({ shown: ['a', 'b'], more: 0 });
    expect(fitDay(['a', 'b', 'c'], 2)).toEqual({ shown: ['a'], more: 2 });
  });

  it('휴진·공휴일만 보상반차 줄을 비운다', () => {
    expect(reserveCompRow({ holiday: false, closure: false })).toBe(true);
    expect(reserveCompRow({ holiday: true, closure: false })).toBe(false);
    expect(reserveCompRow({ holiday: false, closure: true })).toBe(false);
  });
});
