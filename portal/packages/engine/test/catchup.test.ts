// ToDo 2.12 멱등 발생과 따라잡기 — S15 + 성질 테스트:
// "매일 1번씩 N일 실행" 결과 = "N일 뒤 한 번 실행" 결과, 두 번 실행해도 중복 없음.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, d, type PlainDate } from '../src/dates.ts';
import { computeLeave } from '../src/ledger.ts';
import { pendingLedgerEvents, runDailyJob } from '../src/catchup.ts';
import type { LeaveInput, LedgerEvent } from '../src/types.ts';
import { exception, makeInput, partTime, use } from './helpers.ts';

const BASE = d('2024-01-01');
const keysOf = (es: LedgerEvent[]) => es.map((e) => e.key);

/** 가짜 직원 한 명을 무작위로 만든다: 입사일, 정규/알바, 결근 몇 번, 사용 몇 번 */
const arbInput = fc
  .record({
    hireOffset: fc.integer({ min: 0, max: 700 }),
    partTimer: fc.boolean(),
    absences: fc.uniqueArray(fc.integer({ min: 0, max: 500 }), { maxLength: 4 }),
    uses: fc.uniqueArray(fc.integer({ min: 30, max: 500 }), { maxLength: 4 }),
  })
  .map(({ hireOffset, partTimer, absences, uses }): LeaveInput => {
    const hire = addDays(BASE, hireOffset);
    const iso = hire.toString();
    return makeInput({
      hire: iso,
      terms: partTimer ? [partTime(iso, [1, 3, 5], 360)] : undefined,
      exceptions: absences.sort((a, b) => a - b).map((o) => exception(addDays(hire, o), addDays(hire, o), 'absence')),
      usages: uses.map((o, i) => use(addDays(hire, o).toString(), i % 2 ? 'half_am' : 'full', `u${i}`)),
    });
  });

describe('2.12 멱등 발생과 따라잡기', () => {
  it('같은 날 두 번 실행해도 새 기록이 없다', () => {
    const input = makeInput({ hire: '2025-03-02' });
    const ledger: LedgerEvent[] = [];
    runDailyJob(input, ledger, d('2026-03-02'));
    expect(runDailyJob(input, ledger, d('2026-03-02'))).toEqual([]);
  });

  it('성질: 매일 실행한 통장 = 건너뛰며 실행한 통장 = 마지막 날 한 번 실행한 통장', () => {
    fc.assert(
      fc.property(arbInput, fc.integer({ min: 1, max: 6 }), fc.integer({ min: 0, max: 400 }), (input, gap, startOffset) => {
        const hire = input.employee.hireDate;
        const from: PlainDate = addDays(hire, startOffset);
        const to = addDays(from, 70);
        const daily: LedgerEvent[] = [];
        const jumpy: LedgerEvent[] = [];
        const once: LedgerEvent[] = [];
        // 시작 시점까지는 셋 다 한 번에 맞춰 둔다
        for (const l of [daily, jumpy, once]) runDailyJob(input, l, from);
        for (let i = 1; i <= 70; i++) {
          const day = addDays(from, i);
          runDailyJob(input, daily, day);
          if (i % gap === 0) runDailyJob(input, jumpy, day);
        }
        runDailyJob(input, jumpy, to);
        runDailyJob(input, once, to);
        expect(keysOf(jumpy).sort()).toEqual(keysOf(daily).sort());
        expect(keysOf(once).sort()).toEqual(keysOf(daily).sort());
        expect(new Set(keysOf(daily)).size).toBe(daily.length); // 중복 없음
        expect(runDailyJob(input, daily, to)).toEqual([]); // 다시 실행해도 없음
        // 금액까지 같다
        expect(daily.reduce((s, e) => s + e.minutes, 0)).toBe(computeLeave(input, to).balanceMinutes);
      }),
      { numRuns: 25 },
    );
  });

  it('성질: 기준일을 늦춰도 이미 지난 날짜의 기록은 바뀌지 않는다', () => {
    fc.assert(
      fc.property(arbInput, fc.integer({ min: 0, max: 600 }), fc.integer({ min: 1, max: 400 }), (input, a, extra) => {
        const asOf1 = addDays(input.employee.hireDate, a);
        const asOf2 = addDays(asOf1, extra);
        const e1 = computeLeave(input, asOf1).events;
        const e2 = computeLeave(input, asOf2).events.filter((e) => asOf1.since(e.date).sign >= 0);
        expect(e2.map((e) => [e.key, e.minutes])).toEqual(e1.map((e) => [e.key, e.minutes]));
      }),
      { numRuns: 40 },
    );
  });

  it('통장에 이미 있는 기록은 다시 만들지 않는다', () => {
    const input = makeInput({ hire: '2025-03-02' });
    const all = computeLeave(input, d('2025-06-02')).events;
    const missing = pendingLedgerEvents(input, new Set(keysOf(all.slice(0, 1))), d('2025-06-02'));
    expect(keysOf(missing)).toEqual(keysOf(all.slice(1)));
  });
});
