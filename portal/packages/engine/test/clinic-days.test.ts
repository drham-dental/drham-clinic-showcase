import { describe, expect, it } from 'vitest';
import { clinicDaysInMonth, shortClinicMonths, CLINIC_DAY_TARGET } from '../src/clinicDays.ts';
import { d } from '../src/dates.ts';

const set = (days: string[]) => new Set(days);

describe('진료일수', () => {
  it('2027년 2월은 설 연휴·대체공휴일을 빼면 18일이다', () => {
    // 2027-02-01 월요일~02-28. 평일 20. 설 2/6(토)·2/7(일)은 평일 수에서 빠지지 않고, 2/8(월)·2/9(화, 대체)만 빠진다.
    const counted = clinicDaysInMonth(2027, 2, {
      holidays: set(['2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09']),
      closures: set([]),
    });
    expect(counted.days).toBe(18);
    expect(counted.weekdayClinicDays).toBe(18);
    expect(counted.saturdayClinicDays).toBe(0);
    expect(counted.label).toBe('2027년 2월 진료일 18일');
    expect(counted.days).toBeLessThanOrEqual(CLINIC_DAY_TARGET);
  });

  it('2026년 6월은 지방선거(6/3)를 빼고 현충일(토)은 평일 수에 없다', () => {
    const counted = clinicDaysInMonth(2026, 6, {
      holidays: set(['2026-06-03', '2026-06-06']),
      closures: set([]),
    });
    expect(counted.days).toBe(21);
    expect(counted.label).toBe('2026년 6월 진료일 21일');
  });

  it('여름 휴진을 빼면 20일 이하가 되고, 표시된 토요일 진료는 더한다', () => {
    // 2026-08-01 토. 평일 21. 광복절 8/15(토)는 평일 아님. 대체 8/17(월) 1일. 여름 휴진 8/10~8/14(월~금) 5일.
    const holidays = set(['2026-08-15', '2026-08-17']);
    const closures = set(['2026-08-10', '2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14']);
    const base = clinicDaysInMonth(2026, 8, { holidays, closures });
    expect(base.weekdayClinicDays).toBe(15);
    expect(base.days).toBe(15);
    const withSaturday = clinicDaysInMonth(2026, 8, { holidays, closures, saturdayClinic: set(['2026-08-08', '2026-08-15']) });
    // 8/15는 공휴일이라 토요 진료로 세지 않는다. 8/8만 +1.
    expect(withSaturday.saturdayClinicDays).toBe(1);
    expect(withSaturday.days).toBe(16);
  });

  it('이번 달부터 다음 해 말까지 20일 이하만 고른다', () => {
    const holidays = set(['2027-02-08', '2027-02-09', '2026-06-03']);
    const months = shortClinicMonths(d('2026-11-01'), 2027, { holidays: holidays, closures: set(['2027-03-02']) });
    const labels = months.map((m) => m.label);
    expect(labels).toContain('2027년 2월 진료일 18일');
    expect(labels.some((l) => l.startsWith('2026년 6월'))).toBe(false);
    expect(months.every((m) => m.days <= 20)).toBe(true);
    expect(months.some((m) => m.year === 2026 && m.month < 11)).toBe(false);
    expect(months.some((m) => m.year > 2027)).toBe(false);
  });
});
