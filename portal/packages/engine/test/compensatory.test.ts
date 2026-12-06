import { describe, expect, it } from 'vitest';
import { Temporal, d } from '../src/dates.ts';
import {
  COMP_REASON,
  COMP_WEEK_LOCK_MESSAGE,
  checkCompensatoryEligibility,
  compensatoryAutoCancelMessage,
  compensatoryConflictReasons,
  compensatoryMutationLocked,
  compensatoryOpenFrom,
  compensatoryOpenFromInstant,
  weekMonday,
} from '../src/compensatory.ts';

const clean = {
  eligible: true,
  date: '2026-11-18',
  holidays: [] as string[],
  closures: [] as string[],
  approvedLeave: [] as string[],
  otherCompensatory: [] as string[],
};

describe('보상반차 자격', () => {
  it('대상 직원의 공휴일·휴진·연차가 없는 월~금 주는 오전 반차 1회가 된다', () => {
    const r = checkCompensatoryEligibility(clean);
    expect(r.ok).toBe(true);
    expect(r.weekStart).toBe('2026-11-16');
    expect(weekMonday(d('2026-11-20')).toString()).toBe('2026-11-16');
  });

  it('앞주(미래)도 같은 규칙이다', () => {
    expect(checkCompensatoryEligibility({ ...clean, date: '2027-04-07' }).ok).toBe(true);
  });

  it('대상이 아닌 직원(기공·페이닥터·아르바이트 플래그 꺼짐)은 막는다', () => {
    const r = checkCompensatoryEligibility({ ...clean, eligible: false });
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain(COMP_REASON.ineligible);
  });

  it('토요일·일요일은 지정할 수 없다', () => {
    expect(checkCompensatoryEligibility({ ...clean, date: '2026-11-21' }).reasons).toContain(COMP_REASON.notWeekday);
    expect(checkCompensatoryEligibility({ ...clean, date: '2026-11-22' }).reasons).toContain(COMP_REASON.notWeekday);
  });

  it('그 주 월~금에 공휴일·휴진·본인 연차/반차가 있으면 그 주는 없다', () => {
    expect(checkCompensatoryEligibility({ ...clean, holidays: ['2026-11-16'] }).reasons).toContain(COMP_REASON.holiday);
    expect(checkCompensatoryEligibility({ ...clean, closures: ['2026-11-20'] }).reasons).toContain(COMP_REASON.closure);
    expect(checkCompensatoryEligibility({ ...clean, approvedLeave: ['2026-11-17'] }).reasons).toContain(COMP_REASON.ownLeave);
    expect(checkCompensatoryEligibility({ ...clean, approvedLeave: ['2026-11-19'] }).reasons).toEqual([COMP_REASON.ownLeave]);
  });

  it('토요일·일요일 공휴일은 월~금 근무주를 막지 않는다', () => {
    expect(checkCompensatoryEligibility({ ...clean, holidays: ['2026-11-21', '2026-11-22'] }).ok).toBe(true);
    expect(checkCompensatoryEligibility({ ...clean, closures: ['2026-11-21'] }).ok).toBe(true);
    expect(checkCompensatoryEligibility({ ...clean, approvedLeave: ['2026-11-21'] }).ok).toBe(true);
  });

  it('한 주에 보상반차는 한 번이다', () => {
    const r = checkCompensatoryEligibility({ ...clean, otherCompensatory: ['2026-11-16'] });
    expect(r.ok).toBe(false);
    expect(r.reasons).toContain(COMP_REASON.already);
  });

  it('다른 주 보상반차는 막지 않는다', () => {
    expect(checkCompensatoryEligibility({ ...clean, otherCompensatory: ['2026-11-23'] }).ok).toBe(true);
  });

  it('자동 취소 알림 문구', () => {
    expect(compensatoryAutoCancelMessage('가짜하늘', '2026-11-18', 'leave')).toBe('가짜하늘님 11월 18일 보상반차가 연차 승인으로 자동 취소됐어요');
    expect(compensatoryAutoCancelMessage('가짜하늘', '2026-12-03', 'closure')).toBe('가짜하늘님 12월 3일 보상반차가 휴진으로 자동 취소됐어요');
    expect(compensatoryAutoCancelMessage('가짜하늘', '2027-01-01', 'holiday')).toBe('가짜하늘님 1월 1일 보상반차가 공휴일로 자동 취소됐어요');
  });

  it('사후 충돌은 공휴일·휴진·승인 연차만 본다', () => {
    expect(compensatoryConflictReasons({ date: clean.date, holidays: [], closures: [], approvedLeave: [] })).toEqual([]);
    expect(compensatoryConflictReasons({ date: clean.date, holidays: ['2026-11-20'], closures: [], approvedLeave: [] })).toEqual([
      COMP_REASON.holiday,
    ]);
  });
});

describe('보상반차 이번 주 잠금', () => {
  // 2026-03-15 is Sunday. 23:59 KST is still that Sunday; 00:00 Monday is the next calendar day.
  const sundayNight = Temporal.ZonedDateTime.from('2026-03-15T23:59:00+09:00[Asia/Seoul]');
  const mondayMorning = Temporal.ZonedDateTime.from('2026-03-16T00:00:00+09:00[Asia/Seoul]');

  it('일요일 23:59 KST와 월요일 0시를 다른 주로 본다', () => {
    expect(COMP_WEEK_LOCK_MESSAGE).toContain('원장님만');
    expect(sundayNight.toPlainDate().dayOfWeek).toBe(7);
    expect(mondayMorning.toPlainDate().dayOfWeek).toBe(1);
    expect(compensatoryOpenFromInstant(sundayNight.toInstant()).toString()).toBe('2026-03-16');
    expect(compensatoryOpenFromInstant(mondayMorning.toInstant()).toString()).toBe('2026-03-23');
    expect(compensatoryOpenFrom(d('2026-03-15')).toString()).toBe('2026-03-16');
    expect(compensatoryOpenFrom(d('2026-03-16')).toString()).toBe('2026-03-23');
  });

  it('이번 주와 그 전은 잠기고, 날짜 변경은 원래 날과 새 날 모두 다음 월요일 이후여야 한다', () => {
    const sun = '2026-03-15';
    const mon = '2026-03-16';
    expect(compensatoryMutationLocked(mon, null, sun)).toBe(false);
    expect(compensatoryMutationLocked(mon, null, mon)).toBe(true);
    expect(compensatoryMutationLocked('2026-03-09', null, mon)).toBe(true);
    expect(compensatoryMutationLocked('2026-03-23', '2026-03-16', mon)).toBe(true);
    expect(compensatoryMutationLocked('2026-03-16', '2026-03-23', sun)).toBe(false);
    expect(compensatoryMutationLocked('2026-03-23', '2026-03-25', mon)).toBe(false);
    expect(compensatoryMutationLocked('2026-03-18', null, '2026-03-18')).toBe(true);
  });
});
