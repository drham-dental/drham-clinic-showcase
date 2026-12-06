// ToDo 2.2 근로조건 이력 → 소정근로일·1일 소정근로시간 (정규 40/8, 알바 3일×6시간, 평일4·토7 알바).
import { describe, expect, it } from 'vitest';
import { d } from '../src/dates.ts';
import { computeLeave, usageMinutes } from '../src/ledger.ts';
import { DEFAULT_SETTINGS } from '../src/policy.ts';
import {
  dayBasis,
  EngineInputError,
  isBelowFifteenHours,
  makeCalendar,
  scheduledMinutesOn,
  termOn,
  validateTerms,
  weeklyMinutes,
} from '../src/schedule.ts';
import { makeInput, partTime, regular, use } from './helpers.ts';

const cal = makeCalendar(['2026-10-09']); // 한글날(금) — 가짜 달력

describe('정규 40/8', () => {
  const t = regular('2025-03-02');
  it('주 40시간, 1일 8시간, 토·일 0', () => {
    expect(weeklyMinutes(t)).toBe(2400);
    expect(dayBasis(t)).toEqual({ minutes: 480, uniform: true });
    expect(scheduledMinutesOn([t], cal, d('2026-10-19'))).toBe(480); // 월
    expect(scheduledMinutesOn([t], cal, d('2026-10-24'))).toBe(0); // 토
  });
  it('공휴일·약정 휴무일은 소정근로일이 아니다', () => {
    expect(scheduledMinutesOn([t], cal, d('2026-10-09'))).toBe(0);
  });
  it('입사 전에는 소정근로일이 없다', () => {
    expect(scheduledMinutesOn([t], cal, d('2025-02-28'))).toBe(0);
  });
});

describe('알바 3일 × 6시간', () => {
  const t = partTime('2025-03-02', [1, 3, 5], 360);
  it('주 18시간, 1일 6시간, 화요일은 근무 없음', () => {
    expect(weeklyMinutes(t)).toBe(1080);
    expect(dayBasis(t)).toEqual({ minutes: 360, uniform: true });
    expect(scheduledMinutesOn([t], cal, d('2026-10-20'))).toBe(0);
    expect(isBelowFifteenHours(t)).toBe(false);
  });
});

describe('평일 4시간 · 토요일 7시간 알바 (결정 K 권고안: 그날 소정근로시간만큼 차감)', () => {
  const t = partTime('2025-03-03', [1, 2, 3, 4, 5, 6], { 1: 240, 2: 240, 3: 240, 4: 240, 5: 240, 6: 420 });
  const ctx = { employee: { id: 'x', hireDate: d('2025-03-03'), lastWorkDate: null }, terms: [t], calendar: cal, exceptions: [], settings: DEFAULT_SETTINGS };

  it('주 27시간, 1일 기준은 평균 4.5시간이고 "요일별로 다름"으로 표시', () => {
    expect(weeklyMinutes(t)).toBe(27 * 60);
    expect(dayBasis(t)).toEqual({ minutes: 270, uniform: false });
  });

  it('토요일 종일은 7시간, 평일 종일은 4시간, 토요일 반차는 3.5시간 차감', () => {
    expect(usageMinutes(ctx, use('2026-10-24', 'full')).minutes).toBe(420);
    expect(usageMinutes(ctx, use('2026-10-21', 'full')).minutes).toBe(240);
    expect(usageMinutes(ctx, use('2026-10-24', 'half_am')).minutes).toBe(210);
  });

  it('결정 K가 미확정이라 사용 기록에 원장 확인(Q4)이 붙는다', () => {
    expect(usageMinutes(ctx, use('2026-10-24', 'full')).reviewReasons.join()).toContain('Q4');
  });

  it('1년 발생: 15 × 27/40 × 8 = 81시간', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-03', terms: [t], calendar: cal }), d('2026-03-03'));
    expect(r.events.find((e) => e.kind === 'grant_annual')?.minutes).toBe(81 * 60);
  });
});

describe('근로조건 이력', () => {
  it('정규 → 알바 전환: 날짜별로 해당 조건을 적용한다', () => {
    const terms = validateTerms([regular('2025-03-02', '2026-03-01'), partTime('2026-03-02', [1, 3, 5], 360)]);
    expect(termOn(terms, d('2026-03-01'))?.employmentType).toBe('regular');
    expect(termOn(terms, d('2026-03-02'))?.employmentType).toBe('part_time');
    expect(scheduledMinutesOn(terms, cal, d('2026-03-03'))).toBe(0); // 화요일
  });

  it('1년 중간에 조건이 바뀌면 조각별 비례 합계 + 원장 확인(Q10)', () => {
    const terms = [regular('2025-03-02', '2025-08-31'), partTime('2025-09-01', [1, 3, 5], 360)];
    const r = computeLeave(makeInput({ hire: '2025-03-02', terms }), d('2026-03-02'));
    const annual = r.events.find((e) => e.kind === 'grant_annual');
    // 7200분 × 183/365 + 3240분 × 182/365 = 5225.6분 → 88시간(5280분)
    expect(annual?.minutes).toBe(88 * 60);
    expect(annual?.reviewReasons.join()).toContain('Q10');
  });

  it('기간이 겹치는 근로조건은 거부한다', () => {
    expect(() => validateTerms([regular('2025-03-02'), partTime('2025-06-01', [1], 240)])).toThrow(EngineInputError);
  });

  it('근무 요일이 없는 근로조건은 거부한다', () => {
    expect(() => validateTerms([{ ...regular('2025-03-02'), dailyMinutes: {} }])).toThrow(/근무 요일/);
  });

  it('하루 24시간 초과 같은 잘못된 시간은 거부한다', () => {
    expect(() => validateTerms([{ ...regular('2025-03-02'), dailyMinutes: { 1: 1500 } }])).toThrow(/올바르지/);
  });
});
