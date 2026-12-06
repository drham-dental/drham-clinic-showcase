// Q14 결정(2026-10-21): 퇴직일로부터 14일 이내 지급, 기한 7일 전부터 알림
import { describe, expect, it } from 'vitest';
import { d } from '../src/dates.ts';
import { settlementAlertDays, settlementDueDate } from '../src/retirement.ts';

describe('퇴직 정산 지급 기한', () => {
  it('퇴직일을 첫날로 세어 14일째까지(월·연말 경계 포함)', () => {
    expect(settlementDueDate(d('2026-10-01')).toString()).toBe('2026-10-14');
    expect(settlementDueDate(d('2026-12-25')).toString()).toBe('2027-01-07');
    expect(settlementDueDate(d('2028-02-20')).toString()).toBe('2028-03-04');
  });
  it('기한 7일 전부터 기한 당일까지만 알림', () => {
    const retire = d('2026-10-01'); // 기한 10/14
    expect(settlementAlertDays(retire, d('2026-10-06'))).toBeNull(); // 8일 남음
    expect(settlementAlertDays(retire, d('2026-10-07'))).toBe(7);
    expect(settlementAlertDays(retire, d('2026-10-14'))).toBe(0);
    expect(settlementAlertDays(retire, d('2026-10-15'))).toBeNull(); // 지남
    expect(settlementAlertDays(retire, d('2026-09-30'))).toBeNull(); // 퇴직 전
  });
});
