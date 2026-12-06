import { Temporal, compensatoryMutationLocked, compensatoryOpenFromInstant } from '@dental/engine';
import { describe, expect, it } from 'vitest';
import { COMP_WEEK_LOCK_MESSAGE, PAST_COMP_DATE_MESSAGE, assertCompensatoryWeekOpen, compensatoryDateChangeBlocked } from '../src/services/compensatory.ts';

const TODAY = '2026-11-19';

describe('지난 보상반차 날짜 변경', () => {
  it('지난 날짜를 다른 날로 옮기지 못하고, 다른 날을 지난 날짜로 옮기지도 못한다', () => {
    expect(PAST_COMP_DATE_MESSAGE).toBe('지난 날짜의 보상반차는 날짜를 바꿀 수 없어요.');
    expect(compensatoryDateChangeBlocked('2026-11-18', '2026-11-20', TODAY)).toBe(true);
    expect(compensatoryDateChangeBlocked('2026-11-18', '2026-11-18', TODAY)).toBe(true);
    expect(compensatoryDateChangeBlocked('2026-11-20', '2026-11-18', TODAY)).toBe(true);
    expect(compensatoryDateChangeBlocked('2026-11-20', '2026-11-23', TODAY)).toBe(false);
    expect(compensatoryDateChangeBlocked(TODAY, '2026-11-20', TODAY)).toBe(false);
    expect(compensatoryDateChangeBlocked('2026-11-20', TODAY, TODAY)).toBe(false);
  });
});

describe('보상반차 이번 주 잠금', () => {
  it('일요일 23:59 KST에는 다음 월요일부터, 월요일 0시에는 그 다음 월요일부터 고친다', () => {
    const sundayNight = Temporal.ZonedDateTime.from('2026-03-15T23:59:00+09:00[Asia/Seoul]');
    const mondayMorning = Temporal.ZonedDateTime.from('2026-03-16T00:00:00+09:00[Asia/Seoul]');
    expect(sundayNight.hour).toBe(23);
    expect(mondayMorning.hour).toBe(0);
    const sun = compensatoryOpenFromInstant(sundayNight.toInstant()).toString();
    const mon = compensatoryOpenFromInstant(mondayMorning.toInstant()).toString();
    expect(sun).toBe('2026-03-16');
    expect(mon).toBe('2026-03-23');
    expect(compensatoryMutationLocked('2026-03-16', null, sundayNight.toPlainDate().toString())).toBe(false);
    expect(compensatoryMutationLocked('2026-03-16', null, mondayMorning.toPlainDate().toString())).toBe(true);
    expect(compensatoryMutationLocked('2026-03-23', '2026-03-18', '2026-03-16')).toBe(true);
    expect(compensatoryMutationLocked('2026-03-23', '2026-03-25', '2026-03-16')).toBe(false);
  });

  it('원장은 이번 주도 고치고, 그 외 역할은 막는다', () => {
    expect(COMP_WEEK_LOCK_MESSAGE).toBe('이번 주와 그 전 보상반차는 원장님만 취소하거나 날짜를 바꿀 수 있습니다.');
    expect(() => assertCompensatoryWeekOpen('owner', '2026-03-16', '2026-03-09', '2026-03-16')).not.toThrow();
    expect(() => assertCompensatoryWeekOpen('staff', '2026-03-16', null, '2026-03-16')).toThrow(COMP_WEEK_LOCK_MESSAGE);
    expect(() => assertCompensatoryWeekOpen('desk', '2026-03-23', '2026-03-16', '2026-03-16')).toThrow(COMP_WEEK_LOCK_MESSAGE);
    expect(() => assertCompensatoryWeekOpen('staff', '2026-03-23', '2026-03-25', '2026-03-16')).not.toThrow();
  });
});
