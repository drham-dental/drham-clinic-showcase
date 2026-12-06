import { describe, expect, it } from 'vitest';
import { closedDayNames, leaveDayBlocked, pickRange, proxyDayBlocked, scheduledMinutes, type WorkTerm } from '../src/screens/leave-pick';

const week: WorkTerm = {
  start: '2026-01-01',
  end: null,
  daily_minutes: [480, 480, 480, 480, 480, 0, 0],
};

describe('달력에서 고르는 날', () => {
  it('월~금은 근무 분, 토요일은 평균, 일요일·기간 밖은 0', () => {
    expect(scheduledMinutes([week], '2026-11-23')).toBe(480);
    expect(scheduledMinutes([week], '2026-11-28')).toBe(480);
    expect(scheduledMinutes([week], '2026-11-29')).toBe(0);
    expect(scheduledMinutes([week], '2025-12-31')).toBe(0);
  });

  it('지난 날·휴진·공휴일·일요일·이미 쓴 날·이웃 달은 빠지고 토요일은 남는다', () => {
    const base = { today: '2026-11-23', inMonth: true, closed: false, used: false };
    expect(leaveDayBlocked({ ...base, day: '2026-11-22', scheduled: 480 })).toBe(true);
    expect(leaveDayBlocked({ ...base, day: '2026-11-23', scheduled: 480, closed: true })).toBe(true);
    expect(leaveDayBlocked({ ...base, day: '2026-11-29', scheduled: 0 })).toBe(true);
    expect(leaveDayBlocked({ ...base, day: '2026-11-24', scheduled: 480, used: true })).toBe(true);
    expect(leaveDayBlocked({ ...base, day: '2026-11-24', scheduled: 480, inMonth: false })).toBe(true);
    expect(leaveDayBlocked({ ...base, day: '2026-11-28', scheduled: 480 })).toBe(false);
    expect(leaveDayBlocked({ ...base, day: '2026-11-24', scheduled: 480 })).toBe(false);
  });

  it('대체휴무는 휴진으로 치지 않는다', () => {
    const closed = closedDayNames([
      { day: '2026-11-24', kind: 'public_holiday', name: '가짜휴일' },
      { day: '2026-11-25', kind: 'art62_substitution', name: '대체' },
      { day: '2026-11-26', kind: 'clinic_closed', name: '휴진' },
    ]);
    expect(closed.has('2026-11-24')).toBe(true);
    expect(closed.has('2026-11-25')).toBe(false);
    expect(closed.get('2026-11-26')).toBe('휴진');
  });

  it('대리 신청은 일요일·휴일을 빼고 평일은 서버에 맡긴다', () => {
    const base = { today: '2026-11-23', inMonth: true, closed: false, sunday: false, used: false };
    expect(proxyDayBlocked({ ...base, day: '2026-11-29', sunday: true })).toBe(true);
    expect(proxyDayBlocked({ ...base, day: '2026-11-24', closed: true })).toBe(true);
    expect(proxyDayBlocked({ ...base, day: '2026-11-24' })).toBe(false);
  });

  it('드래그 범위에서 휴일·일요일은 일수에서 빠진다', () => {
    const cells = ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'];
    const blocked = (day: string) => day === '2026-11-29';
    expect(pickRange(cells, '2026-11-27', '2026-11-30', blocked)).toEqual(['2026-11-27', '2026-11-28', '2026-11-30']);
    expect(pickRange(cells, '2026-11-30', '2026-11-28', blocked)).toEqual(['2026-11-28', '2026-11-30']);
    expect(pickRange(cells, '2026-11-29', '2026-11-29', blocked)).toEqual([]);
  });
});
