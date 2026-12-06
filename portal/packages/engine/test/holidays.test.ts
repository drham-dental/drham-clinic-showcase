import { describe, expect, it } from 'vitest';
import { compensatoryConvertedMessage, compensatoryLeaveNotice, COMP_LEAVE_FUTURE_NOTICE, COMP_LEAVE_USED_NOTICE } from '../src/compensatory.ts';
import { holidayYearNotice, koreanPublicHolidayName, officialHolidayKind, planHolidaySync, type HolidayDraft } from '../src/holidays.ts';

const draft = (day: string, name: string, kind: HolidayDraft['kind'] = 'statutory'): HolidayDraft => ({
  day,
  name,
  kind,
  source: 'google_ical',
});

describe('공식 공휴일 이름', () => {
  it('공휴일만 고르고 관측일은 뺀다', () => {
    expect(officialHolidayKind('어린이날')).toBe('statutory');
    expect(officialHolidayKind('대체공휴일(삼일절)')).toBe('substitute');
    expect(officialHolidayKind('전국동시지방선거')).toBe('election');
    expect(officialHolidayKind('임시공휴일')).toBe('temporary');
    expect(officialHolidayKind('근로자의 날')).toBe('statutory');
    expect(officialHolidayKind('어버이날')).toBeNull();
    expect(officialHolidayKind('식목일')).toBeNull();
    expect(officialHolidayKind('크리스마스 이브')).toBeNull();
    expect(officialHolidayKind('스승의 날')).toBeNull();
    expect(koreanPublicHolidayName("Children's Day")).toEqual({ name: '어린이날', kind: 'statutory' });
    expect(koreanPublicHolidayName('Christmas Eve')).toBeNull();
  });
});

describe('공휴일 갱신 계획', () => {
  const existing = [
    { day: '2026-01-01', name: '신정' },
    { day: '2026-03-01', name: '삼일절' },
    { day: '2027-01-01', name: '신정' },
  ];

  it('새 날짜만 넣고, 있는 이름은 그대로 두고, 목록에 없는 날짜는 남긴다', () => {
    const plan = planHolidaySync(
      existing,
      [draft('2026-01-01', '다른이름'), draft('2026-05-05', '어린이날'), draft('2028-01-01', '신정')],
      [2026, 2027],
    );
    expect(plan.inserts.map((x) => x.day)).toEqual(['2026-05-05']);
    expect(plan.nameFills).toEqual([]);
    expect(plan.keptMissing).toContain('2026-03-01');
    expect(plan.keptMissing).not.toContain('2026-01-01');
    expect(plan.newYears).toEqual([]);
  });

  it('이름이 비어 있을 때만 채우고, 그 해에 처음이면 해를 알린다', () => {
    const plan = planHolidaySync(
      [{ day: '2028-03-01', name: '   ' }],
      [draft('2028-01-01', '신정'), draft('2028-03-01', '삼일절')],
      [2028],
    );
    expect(plan.inserts.map((x) => x.day)).toEqual(['2028-01-01']);
    expect(plan.nameFills).toEqual([{ day: '2028-03-01', name: '삼일절' }]);
    expect(plan.newYears).toEqual([]);
    const first = planHolidaySync([], [draft('2028-01-01', '신정'), draft('2028-03-01', '삼일절')], [2027, 2028]);
    expect(first.newYears).toEqual([2028]);
    expect(holidayYearNotice(2028, ['2028년 2월 진료일 18일'])).toBe('2028년 공휴일이 달력에 들어갔어요. 2028년 2월 진료일 18일');
    expect(holidayYearNotice(2028, [])).toBe('2028년 공휴일이 달력에 들어갔어요');
  });
});

describe('연차 주와 보상반차', () => {
  it('이미 쓴 날과 아직 안 쓴 날을 구분한다', () => {
    expect(compensatoryLeaveNotice('2026-11-16', '2026-11-18', '2026-11-17')).toEqual({ kind: 'used', message: COMP_LEAVE_USED_NOTICE });
    expect(compensatoryLeaveNotice('2026-11-17', '2026-11-19', '2026-11-17')?.kind).toBe('used');
    expect(compensatoryLeaveNotice('2026-11-20', '2026-11-18', '2026-11-17')?.kind).toBe('future');
    expect(compensatoryLeaveNotice('2026-11-20', '2026-11-18', '2026-11-17')?.message).toBe(COMP_LEAVE_FUTURE_NOTICE);
    expect(compensatoryLeaveNotice('2026-11-16', '2026-11-16', '2026-11-17')?.kind).toBe('future');
    expect(compensatoryLeaveNotice('2026-11-16', '2026-11-23', '2026-11-17')).toBeNull();
    expect(compensatoryConvertedMessage('가짜하늘', '2026-11-16')).toBe('가짜하늘님 11월 16일 보상반차가 연차 사용으로 반차 차감으로 바뀌었어요');
  });
});
