// ToDo 2.1 날짜·주 계산 도구 — 경계 테스트: 월말 입사(1/31), 2/29 입사, 연말.
import { describe, expect, it } from 'vitest';
import { Temporal } from 'temporal-polyfill';
import { monthPeriod, yearPeriod } from '../src/accrual.ts';
import { civilPeriodEnd, d, daysInclusive, todayInSeoul, weekRange, weekStart } from '../src/dates.ts';
import { computeLeave } from '../src/ledger.ts';
import { makeInput } from './helpers.ts';

describe('민법 제160조 기간 계산', () => {
  it('보통의 날: 3/2 시작 1개월은 4/1에 끝난다', () => {
    expect(civilPeriodEnd(d('2025-03-02'), 1)).toEqual({ end: d('2025-04-01'), missingDay: false });
  });

  it('1/31 시작 1개월: 2월에 31일이 없으므로 2월 말일(2/28)에 끝난다', () => {
    expect(civilPeriodEnd(d('2025-01-31'), 1)).toEqual({ end: d('2025-02-28'), missingDay: true });
    expect(civilPeriodEnd(d('2024-01-31'), 1)).toEqual({ end: d('2024-02-29'), missingDay: true });
  });

  it('1/31 입사자의 달 기간은 빈틈·겹침 없이 이어진다', () => {
    const hire = d('2025-01-31');
    for (let k = 1; k <= 12; k++) {
      const prev = k === 1 ? null : monthPeriod(hire, k - 1).range;
      const cur = monthPeriod(hire, k).range;
      if (prev) expect(cur.start.toString()).toBe(prev.end.add({ days: 1 }).toString());
    }
    expect(monthPeriod(hire, 1).range.end.toString()).toBe('2025-02-28');
    expect(monthPeriod(hire, 2).range).toEqual({ start: d('2025-03-01'), end: d('2025-03-30') });
    expect(monthPeriod(hire, 3).range).toEqual({ start: d('2025-03-31'), end: d('2025-04-30') });
  });

  it('2/29 입사: 1년은 다음 해 2/28에 끝나고 3/1에 15일이 생긴다', () => {
    expect(yearPeriod(d('2024-02-29'), 1).range.end.toString()).toBe('2025-02-28');
    const r = computeLeave(makeInput({ hire: '2024-02-29' }), d('2025-03-01'));
    const annual = r.events.find((e) => e.kind === 'grant_annual');
    expect(annual?.date.toString()).toBe('2025-03-01');
    // 해석이 갈릴 수 있어 원장 확인 표시(Q6)
    expect(annual?.needsReview).toBe(true);
    expect(annual?.reviewReasons.join()).toContain('Q6');
  });

  it('2/29 입사: 4년 뒤(윤년) 기념일은 다시 2/29에 맞춰진다', () => {
    expect(yearPeriod(d('2024-02-29'), 4).range.end.toString()).toBe('2028-02-28');
    expect(yearPeriod(d('2024-02-29'), 4).missingDay).toBe(false);
  });

  it('1/31 입사: 첫 월 개근 연차는 3/1에 생기고 원장 확인 표시가 붙는다', () => {
    const r = computeLeave(makeInput({ hire: '2025-01-31' }), d('2025-03-31'));
    const monthly = r.events.filter((e) => e.kind === 'grant_monthly');
    expect(monthly.map((e) => e.date.toString())).toEqual(['2025-03-01', '2025-03-31']);
    expect(monthly[0]?.needsReview).toBe(true);
    expect(monthly[1]?.needsReview).toBe(false); // 3/31은 해당일이 있음
  });

  it('연말 입사(12/31): 1/31에 첫 월 연차, 다음 해 12/31에 15일', () => {
    const r = computeLeave(makeInput({ hire: '2025-12-31' }), d('2026-12-31'));
    expect(r.events.find((e) => e.kind === 'grant_monthly')?.date.toString()).toBe('2026-01-31');
    expect(r.events.find((e) => e.kind === 'grant_annual')?.date.toString()).toBe('2026-12-31');
  });

  it('연초 입사(1/1): 1년은 12/31에 끝나고 다음 해 1/1에 발생', () => {
    expect(yearPeriod(d('2026-01-01'), 1).range.end.toString()).toBe('2026-12-31');
    const r = computeLeave(makeInput({ hire: '2026-01-01' }), d('2027-01-01'));
    expect(r.events.find((e) => e.kind === 'grant_annual')?.date.toString()).toBe('2027-01-01');
  });
});

describe('주 계산', () => {
  it('주 시작 요일 기본은 월요일', () => {
    expect(weekStart(d('2026-10-19')).toString()).toBe('2026-10-19'); // 월
    expect(weekStart(d('2026-10-25')).toString()).toBe('2026-10-19'); // 일
  });

  it('주 시작 요일을 일요일로 바꿀 수 있다', () => {
    expect(weekStart(d('2026-10-19'), 7).toString()).toBe('2026-10-18');
    expect(weekRange(d('2026-10-24'), 7)).toEqual({ start: d('2026-10-18'), end: d('2026-10-24') });
  });

  it('연말을 넘는 주', () => {
    expect(weekRange(d('2026-12-31'))).toEqual({ start: d('2026-12-28'), end: d('2027-01-03') });
  });
});

describe('서울 날짜', () => {
  it('UTC 15:00은 서울 다음 날 0시 — 자정 경계에서 날짜가 밀리지 않는다', () => {
    expect(todayInSeoul(Temporal.Instant.from('2026-12-09T14:59:59Z')).toString()).toBe('2026-12-09');
    expect(todayInSeoul(Temporal.Instant.from('2026-12-09T15:00:00Z')).toString()).toBe('2026-12-10');
  });

  it('양 끝 포함 일수', () => {
    expect(daysInclusive(d('2025-03-02'), d('2026-03-01'))).toBe(365);
    expect(daysInclusive(d('2024-03-01'), d('2025-02-28'))).toBe(365);
    expect(daysInclusive(d('2026-03-02'), d('2026-03-01'))).toBe(0);
  });

  it('없는 날짜는 거부한다', () => {
    expect(() => d('2025-02-29')).toThrow();
  });
});
