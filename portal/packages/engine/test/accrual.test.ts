// ToDo 2.3~2.6 세부: 월 개근, 1년 발생·가산, 출근율·예외, 단시간 비례.
import { describe, expect, it } from 'vitest';
import { annualDays, yearPeriod } from '../src/accrual.ts';
import { summarize, validateExceptions } from '../src/attendance.ts';
import { d } from '../src/dates.ts';
import { computeLeave } from '../src/ledger.ts';
import { DEFAULT_SETTINGS } from '../src/policy.ts';
import { prorate } from '../src/proration.ts';
import { EngineInputError, makeCalendar } from '../src/schedule.ts';
import { calendarWithScheduledDays, exception, makeInput, partTime, rangeCoveringScheduledDays, regular } from './helpers.ts';

describe('2.3 1년 미만 월 개근', () => {
  it('출근 간주(업무상 재해 휴업)는 개근을 깨지 않는다', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02', exceptions: [exception('2025-06-10', '2025-06-20', 'industrial_accident')] }), d('2026-03-01'));
    expect(r.events.filter((e) => e.kind === 'grant_monthly')).toHaveLength(11);
  });

  it('무급휴직이 일부 낀 달은 남은 날을 모두 출근하면 발생하되 원장 확인(Q7)', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02', exceptions: [exception('2025-06-10', '2025-06-13', 'unpaid_leave')] }), d('2025-07-02'));
    const july = r.events.find((e) => e.date.toString() === '2025-07-02');
    expect(july?.kind).toBe('grant_monthly');
    expect(july?.reviewReasons.join()).toContain('Q7');
  });

  it('한 달 전체가 무급휴직이면 발생하지 않고 원장 확인(Q7)', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02', exceptions: [exception('2025-06-02', '2025-07-01', 'unpaid_leave')] }), d('2025-07-02'));
    expect(r.events.find((e) => e.date.toString() === '2025-07-02')).toBeUndefined();
    expect(r.nonGrants.at(-1)?.reviewReasons.join()).toContain('Q7');
  });

  it('주 15시간 미만 알바는 월 연차도 없고 이유가 남는다', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02', terms: [partTime('2025-03-02', [2, 4], 420)] }), d('2025-05-02'));
    expect(r.events).toHaveLength(0);
    expect(r.nonGrants[0]?.reason).toContain('15시간 미만');
    expect(r.nonGrants[0]?.legalRefs).toContain('ART18_3');
  });
});

describe('2.4 1년 이상 15일 + 가산', () => {
  it('완료 근속연수별 일수표(Concept §4.4)', () => {
    const table: [number, number][] = [[1, 15], [2, 15], [3, 16], [4, 16], [5, 17], [7, 18], [9, 19], [11, 20], [13, 21], [15, 22], [17, 23], [19, 24], [21, 25], [30, 25]];
    for (const [n, days] of table) expect(annualDays(n), `근속 ${n}년`).toBe(days);
  });

  it('가산은 기본 15일과 따로 "근속 가산" 기록으로 남는다', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02' }), d('2028-03-02'));
    const on = r.events.filter((e) => e.date.toString() === '2028-03-02' && e.minutes > 0);
    expect(on.map((e) => [e.kind, e.minutes])).toEqual([
      ['grant_annual', 7200],
      ['grant_bonus', 480],
    ]);
    expect(on[1]?.legalRefs).toContain('ART60_4');
  });

  it('1년 발생분은 다음 1년 동안 쓸 수 있다', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02' }), d('2026-03-02'));
    expect(r.events.find((e) => e.kind === 'grant_annual')?.expiresOn?.toString()).toBe('2027-03-01');
  });
});

describe('2.5 출근율과 예외', () => {
  const ctx = (exceptions: ReturnType<typeof exception>[]) => ({
    terms: [regular('2025-03-02')],
    calendar: makeCalendar(),
    exceptions: validateExceptions(exceptions),
  });

  it('결근·출근 간주·제외를 따로 센다', () => {
    const s = summarize(
      ctx([exception('2025-03-03', '2025-03-03', 'absence'), exception('2025-03-04', '2025-03-05', 'maternity_leave'), exception('2025-03-06', '2025-03-07', 'unpaid_leave')]),
      { start: d('2025-03-03'), end: d('2025-03-09') },
    );
    expect(s).toMatchObject({ scheduled: 5, absent: 1, deemed: 2, excluded: 2, attended: 2 });
  });

  it('출근율 80%는 정수로 판정한다: 정확히 80%면 15일, 하루 더 빠지면 개근 월 방식', () => {
    const terms = [regular('2025-03-02')];
    const year2 = yearPeriod(d('2025-03-02'), 2).range;
    const calendar = calendarWithScheduledDays(terms, year2, 260);
    const run = (absent: number) => {
      const ab = rangeCoveringScheduledDays(terms, calendar, year2.start, absent);
      const r = computeLeave(makeInput({ hire: '2025-03-02', terms, calendar, exceptions: [exception(ab.start, ab.end, 'absence')] }), d('2027-03-02'));
      return r.events.filter((e) => e.date.toString() === '2027-03-02' && e.minutes > 0).map((e) => e.kind);
    };
    expect(run(52)).toEqual(['grant_annual']); // 208/260 = 80%
    expect(run(53)).toEqual(['grant_low_attendance']); // 207/260 = 79.6%
  });

  it('2024.10.22. 이전에 시작한 근로시간 단축은 원장 확인(Q12)', () => {
    const s = summarize(ctx([exception('2024-10-01', '2025-04-30', 'childcare_reduction')]), { start: d('2025-03-02'), end: d('2025-04-01') });
    expect(s.reviewReasons.join()).toContain('Q12');
  });

  it('겹치는 예외, 처리 방법 없는 기타 예외는 거부한다', () => {
    expect(() => validateExceptions([exception('2025-03-03', '2025-03-10', 'absence'), exception('2025-03-10', '2025-03-11', 'unpaid_leave')])).toThrow(EngineInputError);
    expect(() => validateExceptions([exception('2025-03-03', '2025-03-03', 'other')])).toThrow(/계산상 처리/);
  });

  it('무급휴직 비례 + 가산 대상자: 가산 포함 일수로 잠정 계산하고 두 값을 모두 알린다(Q5)', () => {
    // 근속 3년차 해(2027/3/2~2028/3/1)에 무급휴직이 길면 16일 기준 비례
    const terms = [regular('2025-03-02')];
    const r = computeLeave(makeInput({ hire: '2025-03-02', terms, exceptions: [exception('2027-03-02', '2027-09-30', 'unpaid_leave')] }), d('2028-03-02'));
    const g = r.events.find((e) => e.kind === 'grant_prorated');
    expect(g?.needsReview).toBe(true);
    expect(g?.reviewReasons.join()).toMatch(/Q5.*가산 포함 16일 기준.*15일 기준이면/);
  });
});

describe('2.6 단시간 비례', () => {
  it('정수로 떨어지면 올림 없음: 15 × 24/40 × 8 = 72시간', () => {
    expect(prorate(15, 24 * 60, DEFAULT_SETTINGS)).toMatchObject({ minutes: 72 * 60, roundedUp: false, partTime: true });
  });

  it('1시간 미만은 1시간: 16 × 18/40 × 8 = 57.6 → 58시간', () => {
    expect(prorate(16, 18 * 60, DEFAULT_SETTINGS)).toMatchObject({ minutes: 58 * 60, exactMinutes: 3456, roundedUp: true });
  });

  it('주 18시간 알바 근속 3년차: 기본 54시간 + 가산 4시간(합계 58시간에서 기본을 뺀 값)', () => {
    const r = computeLeave(makeInput({ hire: '2025-03-02', terms: [partTime('2025-03-02', [1, 3, 5], 360)] }), d('2028-03-02'));
    const on = r.events.filter((e) => e.date.toString() === '2028-03-02' && e.minutes > 0);
    expect(on.map((e) => [e.kind, e.minutes / 60])).toEqual([
      ['grant_annual', 54],
      ['grant_bonus', 4],
    ]);
  });

  it('통상 근로자 이상(주 40시간)은 비례하지 않는다', () => {
    expect(prorate(15, 2400, DEFAULT_SETTINGS)).toMatchObject({ minutes: 7200, partTime: false });
  });

  it('Design 가짜 명단의 주 12시간 알바는 연차 없음, 주 24시간 알바는 1년 72시간', () => {
    const r12 = computeLeave(makeInput({ hire: '2025-03-02', terms: [partTime('2025-03-02', [2, 4], 360)] }), d('2026-03-02'));
    expect(r12.events).toHaveLength(0);
    const r24 = computeLeave(makeInput({ hire: '2025-03-02', terms: [partTime('2025-03-02', [1, 2, 3, 4], 360)] }), d('2026-03-02'));
    expect(r24.events.find((e) => e.kind === 'grant_annual')?.minutes).toBe(72 * 60);
  });
});

describe('빠른 집계가 하루씩 센 결과와 같다', () => {
  it('공휴일·근로조건 변경·예외가 섞인 3년 동안 매달 같은 값', async () => {
    const { eachDay, addDays } = await import('../src/dates.ts');
    const { isScheduledDay } = await import('../src/schedule.ts');
    const { treatmentOf } = await import('../src/attendance.ts');
    const terms = [regular('2024-02-29', '2025-06-30'), partTime('2025-07-01', [1, 3, 6], 300)];
    const calendar = makeCalendar(['2024-05-06', '2024-09-16', '2025-10-03', '2026-02-17']);
    const exceptions = validateExceptions([
      exception('2024-04-01', '2024-04-03', 'absence'),
      exception('2024-08-01', '2024-10-31', 'unpaid_leave'),
      exception('2025-03-10', '2025-03-20', 'maternity_leave'),
    ]);
    const ctx = { terms, calendar, exceptions };
    for (let start = d('2024-02-29'); start.since(d('2027-01-01')).sign < 0; start = start.add({ months: 1 })) {
      const range = { start, end: addDays(start.add({ months: 1 }), -1) };
      const slow = { scheduled: 0, excluded: 0, absent: 0, deemed: 0 };
      for (const day of eachDay(range.start, range.end)) {
        if (!isScheduledDay(terms, calendar, day)) continue;
        slow.scheduled++;
        const e = exceptions.find((x) => day.since(x.start).sign >= 0 && day.since(x.end).sign <= 0);
        const t = e ? treatmentOf(e) : null;
        if (t === 'excluded') slow.excluded++;
        if (t === 'absent') slow.absent++;
        if (t === 'deemed') slow.deemed++;
      }
      expect(summarize(ctx, range), start.toString()).toMatchObject(slow);
    }
  });
});
