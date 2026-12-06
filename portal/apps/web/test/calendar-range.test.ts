import { describe, expect, it } from 'vitest';
import { calendarEndYear, calendarMonths, calendarOffsetBounds, countMonthEntries, monthCells, monthGridSpan, monthGroups } from '../src/screens/calendar-range.ts';

describe('연차 달력 범위', () => {
  it('2026년 1월부터 다음 해 12월까지 빈 달도 포함한다', () => {
    const months = calendarMonths({ y: 2026, m: 11 }, null);
    expect(months[0]).toEqual({ y: 2026, m: 1 });
    expect(months.at(-1)).toEqual({ y: 2027, m: 12 });
    expect(months).toContainEqual({ y: 2026, m: 11 });
    expect(months).toContainEqual({ y: 2027, m: 6 });
    expect(calendarEndYear(2026, null)).toBe(2027);
  });

  it('공휴일 자료가 다음 해보다 멀면 그 해 12월까지 늘린다', () => {
    const months = calendarMonths({ y: 2026, m: 11 }, 2028);
    expect(months[0]).toEqual({ y: 2026, m: 1 });
    expect(months.at(-1)).toEqual({ y: 2028, m: 12 });
    expect(months).toContainEqual({ y: 2028, m: 1 });
    const bounds = calendarOffsetBounds({ y: 2026, m: 11 }, 2028);
    expect(bounds.min).toBe(-10);
    expect(bounds.max).toBe(monthSpan(2026, 11, 2028, 12));
  });

  it('목록 항목은 N월이고 해는 묶음에 한 번이다', () => {
    const groups = monthGroups(calendarMonths({ y: 2026, m: 11 }, null));
    expect(groups.map((g) => g.year)).toEqual([2026, 2027]);
    const nov = groups[0]?.months.find((m) => m.m === 11);
    expect(nov?.label).toBe('11월');
    expect(groups.flatMap((g) => g.months).every((m) => m.label === `${m.m}월`)).toBe(true);
    expect(groups.flatMap((g) => g.months).some((m) => m.label.includes('년'))).toBe(false);
  });

  it('2026년 11월은 1일이 일요일이라 앞에서 더하지 않고, 30일 월요일 뒤를 12월 5일까지 채운다', () => {
    const cells = monthCells(2026, 11);
    expect(cells[0]).toBe('2026-11-01');
    expect(cells.slice(-5)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    expect(cells.filter((d) => d.startsWith('2026-11-'))).toHaveLength(30);
    expect(cells.length % 7).toBe(0);
    expect(monthGridSpan(2026, 11)).toEqual({ from: '2026-11-01', to: '2026-12-05', years: [2026] });
  });

  it('2026년 12월은 11월 29·30일과 2027년 1월 1·2일을 채우고 공휴일은 두 해를 불러 온다', () => {
    const cells = monthCells(2026, 12);
    expect(cells.slice(0, 2)).toEqual(['2026-11-29', '2026-11-30']);
    expect(cells[2]).toBe('2026-12-01');
    expect(cells.slice(-2)).toEqual(['2027-01-01', '2027-01-02']);
    expect(cells.filter((d) => d.startsWith('2026-12-'))).toHaveLength(31);
    expect(monthGridSpan(2026, 12)).toEqual({ from: '2026-11-29', to: '2027-01-02', years: [2026, 2027] });
  });

  it('1월 앞쪽은 전년 12월이라 그 해 공휴일도 범위에 넣는다', () => {
    expect(monthCells(2026, 1).slice(0, 4)).toEqual(['2025-12-28', '2025-12-29', '2025-12-30', '2025-12-31']);
    expect(monthGridSpan(2026, 1)).toEqual({ from: '2025-12-28', to: '2026-01-31', years: [2025, 2026] });
  });

  it('월 합계는 이웃 달에 겹쳐 나온 날짜를 세지 않는다', () => {
    const rows = [
      { leave_date: '2026-11-30', unit: 'full', status: 'approved' },
      { leave_date: '2026-12-01', unit: 'full', status: 'pending' },
      { leave_date: '2026-12-01', unit: 'comp_am', status: 'approved' },
      { leave_date: '2027-01-01', unit: 'half_am', status: 'approved' },
    ];
    expect(countMonthEntries(rows, 2026, 11)).toEqual({ leave: 1, pending: 0, comp: 0 });
    expect(countMonthEntries(rows, 2026, 12)).toEqual({ leave: 1, pending: 1, comp: 1 });
    expect(countMonthEntries(rows, 2027, 1)).toEqual({ leave: 1, pending: 0, comp: 0 });
  });
});

function monthSpan(y1: number, m1: number, y2: number, m2: number): number {
  return y2 * 12 + (m2 - 1) - (y1 * 12 + (m1 - 1));
}
