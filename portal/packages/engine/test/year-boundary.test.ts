// 입사 기념일로 연차 연도가 넘어가는 경계. 가짜 직원 id만 쓴다.
// 발생 일수(제60조: 1년 미만 월 1일·최대 11, 1년 이상 15, 3년차부터 2년마다 +1, 최대 25)는 바꾸지 않는다.
import { describe, expect, it } from 'vitest';
import { annualDays } from '../src/accrual.ts';
import { addDays, d } from '../src/dates.ts';
import { checkRequest, computeLeave } from '../src/ledger.ts';
import { makeInput, use } from './helpers.ts';

const DAY = 480;

function weekdaysFrom(start: string, n: number): string[] {
  const out: string[] = [];
  let cur = d(start);
  while (out.length < n) {
    if (cur.dayOfWeek <= 5) out.push(cur.toString());
    cur = addDays(cur, 1);
  }
  return out;
}

function request(hire: string, today: string, date: string, id = 'req') {
  return checkRequest(makeInput({ id: '가짜경계', hire }), d(today), [use(date, 'full', id)]);
}

describe('연차 연도 넘김: 신청 날짜의 연도로 잔여를 본다', () => {
  it('발생 일수 표는 제60조 그대로다', () => {
    expect(annualDays(1)).toBe(15);
    expect(annualDays(2)).toBe(15);
    expect(annualDays(3)).toBe(16);
    expect(annualDays(4)).toBe(16);
    expect(annualDays(5)).toBe(17);
    expect(annualDays(21)).toBe(25);
    expect(annualDays(30)).toBe(25);
  });

  it('기념일 전날: 그 날 신청은 아직 새 연도 발생분을 쓰지 않는다', () => {
    // 입사 2025-03-02. 1년은 2026-03-01에 끝나고, 15일은 2026-03-02에 생긴다. 2026-02-27은 금요일.
    const c = request('2025-03-02', '2026-02-27', '2026-02-27');
    expect(c.ok).toBe(true);
    expect(c.availableAfterMinutes).toBe(10 * DAY);
    const shown = computeLeave(makeInput({ id: '가짜경계', hire: '2025-03-02' }), d('2026-02-27'));
    expect(shown.remainingMinutes).toBe(11 * DAY);
    expect(shown.events.some((e) => e.kind === 'grant_annual')).toBe(false);
  });

  it('기념일 전날에 기념일 이후를 신청하면, 남아 있는 옛 연차가 아니라 새 연도 15일로 받는다', () => {
    const before = computeLeave(makeInput({ id: '가짜경계', hire: '2025-03-02' }), d('2026-03-01'));
    expect(before.remainingMinutes).toBe(11 * DAY);
    const c = request('2025-03-02', '2026-03-01', '2026-03-02');
    expect(c.ok).toBe(true);
    expect(c.minutes).toBe(DAY);
    expect(c.availableAfterMinutes).toBe(14 * DAY);
  });

  it('기념일 당일 신청은 새 연도 15일에서 뺀다', () => {
    const c = request('2025-03-02', '2026-03-02', '2026-03-02');
    expect(c.ok).toBe(true);
    expect(c.availableAfterMinutes).toBe(14 * DAY);
    const shown = computeLeave(makeInput({ id: '가짜경계', hire: '2025-03-02' }), d('2026-03-02'));
    const annual = shown.events.find((e) => e.kind === 'grant_annual' && e.date.toString() === '2026-03-02');
    expect(annual?.minutes).toBe(15 * DAY);
  });

  it('기념일 다음 날과 그 뒤 미래 날짜도 새 연도 잔여로 받는다', () => {
    const next = request('2025-03-02', '2026-03-03', '2026-03-03');
    expect(next.ok).toBe(true);
    expect(next.availableAfterMinutes).toBe(14 * DAY);
    const later = request('2025-03-02', '2026-03-03', '2026-03-16');
    expect(later.ok).toBe(true);
    expect(later.availableAfterMinutes).toBe(14 * DAY);
  });

  it('1년 미만에서 1년 이상으로 넘어가는 미래 날짜는 15일을 쓰고, 11일을 넘어도 새 연도 한도 안이면 된다', () => {
    const days = weekdaysFrom('2026-03-02', 16);
    const input = makeInput({ id: '가짜신년', hire: '2025-03-02' });
    const fifteen = days.slice(0, 15).map((date, i) => use(date, 'full', `y${i}`));
    const ok = checkRequest(input, d('2026-02-20'), fifteen);
    expect(ok.ok).toBe(true);
    expect(ok.minutes).toBe(15 * DAY);
    expect(ok.availableAfterMinutes).toBe(0);
    const over = checkRequest(input, d('2026-02-20'), [...fifteen, use(days[15]!, 'full', 'over')]);
    expect(over.ok).toBe(false);
    expect(over.reasons.join(' ')).toContain('모자랍니다');
  });

  it('3년차 기념일 전날·당일·다음날: 가산 1일이 붙은 16일을 쓰고, 도입 기준일 이후만 남아도 같다', () => {
    expect(annualDays(3)).toBe(16);
    const hire = '2023-11-13';
    const dayBefore = request(hire, '2026-11-12', '2026-11-12', 'before');
    expect(dayBefore.ok).toBe(true);
    expect(dayBefore.availableAfterMinutes).toBe(14 * DAY);
    const onDay = request(hire, '2026-11-13', '2026-11-13', 'on');
    expect(onDay.ok).toBe(true);
    expect(onDay.availableAfterMinutes).toBe(15 * DAY);
    const after = request(hire, '2026-11-14', '2026-11-16', 'after');
    expect(after.ok).toBe(true);
    expect(after.availableAfterMinutes).toBe(15 * DAY);

    const trimmed = {
      ...makeInput({ id: '가짜도입', hire }),
      ledgerStartDate: d('2025-11-13'),
    };
    const shown = computeLeave(trimmed, d('2026-11-12'));
    expect(shown.remainingMinutes).toBe(15 * DAY);
    const future = checkRequest(trimmed, d('2026-11-12'), [use('2026-11-16', 'full', 'next-year')]);
    expect(future.ok).toBe(true);
    expect(future.availableAfterMinutes).toBe(15 * DAY);
  });
});
