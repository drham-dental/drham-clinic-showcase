// 2026-10-28 원장님 결정: 토요일 연차, 지난 연차 연도 날짜를 이번 연차 연도에서 차감, 앞당겨 쓴 연차, 연차 없음 직원.
// 가짜 직원·가짜 날짜만 사용.
import { describe, expect, it } from 'vitest';
import { d } from '../src/dates.ts';
import { checkRequest, computeLeave } from '../src/ledger.ts';
import { makeCalendar } from '../src/schedule.ts';
import { makeInput, use } from './helpers.ts';

describe('토요일 연차 (월~금 근무표여도 가능, 일요일·공휴일은 막음)', () => {
  const HIRE = '2023-02-06';
  it('토요일 종일은 1일(8시간), 반차는 4시간 차감', () => {
    const before = computeLeave(makeInput({ hire: HIRE }), d('2026-09-30'));
    const r = computeLeave(makeInput({ hire: HIRE, usages: [use('2026-08-29', 'full', 'sat'), use('2026-09-05', 'half_am', 'sat2')] }), d('2026-09-30'));
    expect(r.issues).toEqual([]);
    expect(before.remainingMinutes - r.remainingMinutes).toBe(480 + 240);
  });
  it('일요일과 공휴일 토요일은 그대로 막는다', () => {
    const cal = makeCalendar(['2026-08-15']);
    const r = computeLeave(makeInput({ hire: HIRE, calendar: cal, usages: [use('2026-08-30', 'full', 'sun'), use('2026-08-15', 'full', 'holsat')] }), d('2026-09-30'));
    expect(r.issues.map((i) => [i.usageId, i.code])).toEqual([
      ['sun', 'usage_on_non_working_day'],
      ['holsat', 'usage_on_non_working_day'],
    ]);
  });
  it('토요일 신청 검사도 통과한다', () => {
    expect(checkRequest(makeInput({ hire: HIRE }), d('2026-10-28'), [use('2026-10-31', 'full', 'x')]).ok).toBe(true);
  });
});

describe('지난 연차 연도 날짜 → 이번 연차 연도 잔액에서 차감(deductOn)', () => {
  const base = { ...makeInput({ hire: '2023-02-06' }), ledgerStartDate: d('2026-02-06') };
  it('도입 기준일 전 날짜는 deductOn이 없으면 계산하지 않고, 있으면 이번 연도 잔액에서 뺀다(실제 날짜 유지)', () => {
    const asOf = d('2026-10-28');
    const none = computeLeave(base, asOf);
    const ignored = computeLeave({ ...base, usages: [use('2026-01-20', 'full', 'old')] }, asOf);
    expect(ignored.remainingMinutes).toBe(none.remainingMinutes);
    const r = computeLeave({ ...base, usages: [{ ...use('2026-01-20', 'half_pm', 'old'), deductOn: d('2026-02-06') }] }, asOf);
    expect(r.issues).toEqual([]);
    expect(none.remainingMinutes - r.remainingMinutes).toBe(240);
    const ev = r.events.find((e) => e.kind === 'use')!;
    expect(ev.date.toString()).toBe('2026-01-20');
  });
});

describe('앞당겨 쓴 연차(advance)', () => {
  const HIRE = '2026-10-12';
  it('잔액이 없어도 문제로 보지 않고 음수 잔액이 되며, 다음 발생분에서 먼저 뺀다', () => {
    const plain = checkRequest(makeInput({ hire: HIRE }), d('2026-10-28'), [use('2026-10-26', 'full', 'p')]);
    expect(plain.ok).toBe(false);
    const adv = { ...use('2026-10-26', 'full', 'a'), advance: true };
    expect(checkRequest(makeInput({ hire: HIRE }), d('2026-10-28'), [adv]).ok).toBe(true);
    const now = computeLeave(makeInput({ hire: HIRE, usages: [adv] }), d('2026-10-28'));
    expect(now.issues).toEqual([]);
    expect(now.remainingMinutes).toBe(-480);
    const later = computeLeave(makeInput({ hire: HIRE, usages: [adv] }), d('2026-11-13'));
    expect(later.remainingMinutes).toBe(0);
    // 11/12 발생분은 이미 메웠으므로 11/16 신청은 모자람
    expect(checkRequest(makeInput({ hire: HIRE, usages: [adv] }), d('2026-11-13'), [use('2026-11-16', 'full', 'n')]).ok).toBe(false);
  });
});

describe('연차 없음 직원(leaveExempt)', () => {
  it('연차를 계산·표시하지 않고 신청을 막는다', () => {
    const input = { ...makeInput({ hire: '2022-09-19' }), leaveExempt: true };
    const r = computeLeave(input, d('2026-10-28'));
    expect(r).toMatchObject({ leaveStatus: 'no_leave', events: [], remainingMinutes: 0, nextAccrual: null });
    expect(checkRequest(input, d('2026-10-28'), [use('2026-11-02', 'full', 'x')]).ok).toBe(false);
  });
});
