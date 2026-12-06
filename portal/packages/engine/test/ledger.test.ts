// ToDo 2.7 사용 차감과 자투리 시간, 2.8 소멸과 수당 대상 표시.
import { describe, expect, it } from 'vitest';
import { d } from '../src/dates.ts';
import { checkRequest, computeLeave } from '../src/ledger.ts';
import { daysText } from '../src/format.ts';
import { makeCalendar } from '../src/schedule.ts';
import { makeInput, partTime, use } from './helpers.ts';

const HIRE = '2025-03-02';

describe('2.7 사용 차감', () => {
  it('먼저 소멸하는 발생 건부터 차감한다', () => {
    const r = computeLeave(makeInput({ hire: HIRE, usages: [use('2025-05-07', 'full', 'a')] }), d('2025-05-31'));
    const u = r.events.find((e) => e.kind === 'use');
    // 4/2·5/2 발생분은 모두 2026/3/1 소멸 → 날짜가 빠른 4/2분부터
    expect(u?.allocations).toEqual([{ grantKey: 'emp-test|grant_monthly|2025-03-02', minutes: 480 }]);
  });

  it('자투리: 4시간 발생 → 반차 3시간 사용 → 1시간 남고 다음 발생분과 합쳐진다', () => {
    const input = makeInput({ hire: HIRE, terms: [partTime(HIRE, [1, 3, 5], 360)], usages: [use('2025-04-07', 'half_am')] });
    expect(computeLeave(input, d('2025-04-30')).remainingMinutes).toBe(60);
    expect(computeLeave(input, d('2025-05-02')).remainingMinutes).toBe(60 + 240);
  });

  it('잔여(대기 포함)를 넘는 신청은 막고, 막힌 이유를 알려 준다(S2의 계산 부분)', () => {
    // 2025/5/2 기준 2일 발생, 1일 대기 → 2일 신청은 불가, 1일은 가능
    const input = makeInput({ hire: HIRE, pending: [use('2025-05-12', 'full', 'p1')] });
    const two = checkRequest(input, d('2025-05-02'), [use('2025-05-13', 'full', 'r1'), use('2025-05-14', 'full', 'r2')]);
    expect(two.ok).toBe(false);
    expect(two.reasons[0]).toContain('모자랍니다');
    const one = checkRequest(input, d('2025-05-02'), [use('2025-05-13', 'full', 'r3')]);
    expect(one).toMatchObject({ ok: true, minutes: 480, availableAfterMinutes: 0 });
  });

  it('잔여·대기·신청 가능 (Concept §4.1 예: 잔여 5 / 대기 1 / 신청 가능 4)', () => {
    const r = computeLeave(makeInput({ hire: HIRE, pending: [use('2025-08-04', 'full')] }), d('2025-08-02'));
    expect([r.remainingMinutes, r.pendingMinutes, r.availableMinutes].map((m) => m / 480)).toEqual([5, 1, 4]);
  });

  it('승인된 미래 사용은 잔여에서 빠지지만 통장 기록은 그날 생긴다', () => {
    const r = computeLeave(makeInput({ hire: HIRE, usages: [use('2025-08-20', 'full')] }), d('2025-08-02'));
    expect(r.balanceMinutes).toBe(5 * 480);
    expect(r.remainingMinutes).toBe(4 * 480);
    expect(r.scheduledUses).toHaveLength(1);
    expect(r.events.some((e) => e.kind === 'use')).toBe(false);
  });

  it('신청일보다 나중에 생기는 연차는 미리 쓰지 못한다(Q11)', () => {
    // 2026/2/27은 아직 1년 미만. 11일 중 1일만 쓰고, 3/2의 15일은 넣지 않는다.
    const c = checkRequest(makeInput({ hire: HIRE }), d('2026-02-20'), [use('2026-02-27', 'full')]);
    expect(c).toMatchObject({ ok: true, minutes: 480, availableAfterMinutes: 10 * 480 });
    const none = checkRequest(makeInput({ hire: '2026-01-05' }), d('2026-01-10'), [use('2026-01-12', 'full', 'early')]);
    expect(none.ok).toBe(false);
    expect(none.reasons[0]).toContain('모자랍니다');
  });

  it('소정근로일이 아닌 날(일요일·공휴일), 같은 날 두 번, 퇴사 후 사용은 문제로 표시한다', () => {
    const cal = makeCalendar(['2025-05-05']);
    const r = computeLeave(
      makeInput({ hire: HIRE, last: '2025-06-30', calendar: cal, usages: [use('2025-05-04', 'full', 'sun'), use('2025-05-05', 'full', 'hol'), use('2025-05-07', 'full', 'a'), use('2025-05-07', 'half_am', 'b'), use('2025-07-01', 'full', 'after')] }),
      d('2025-06-30'),
    );
    expect(r.issues.map((i) => [i.usageId, i.code])).toEqual([
      ['sun', 'usage_on_non_working_day'],
      ['hol', 'usage_on_non_working_day'],
      ['b', 'duplicate_usage_date'],
      ['after', 'usage_after_last_work_day'],
    ]);
  });

  it('표시: 9일(54시간), 0.5일(4시간), 4시간(1일 6시간 기준 0.67일)', () => {
    expect(daysText(3240, 360).text).toBe('9일(54시간)');
    expect(daysText(240, 480).text).toBe('0.5일(4시간)');
    expect(daysText(240, 360).text).toBe('4시간(1일 6시간 기준 0.67일)');
  });
});

describe('2.8 소멸과 수당 대상', () => {
  it('사용 촉진을 마친 발생 건은 "소멸(촉진 완료)", 수당 대상에서 빠진다', () => {
    const promoted = Array.from({ length: 11 }, (_, i) => `emp-test|grant_monthly|${d('2025-03-02').add({ months: i }).toString()}`);
    const r = computeLeave(makeInput({ hire: HIRE, promoted }), d('2026-03-02'));
    expect(r.events.filter((e) => e.kind === 'expire_promoted')).toHaveLength(11);
    expect(r.payable.expiredMinutes).toBe(0);
  });

  it('1년 발생분은 다음 해 발생일에 소멸한다(소멸 기록 날짜 = 마지막 사용일 다음 날)', () => {
    const r = computeLeave(makeInput({ hire: HIRE }), d('2027-03-02'));
    const e = r.events.find((x) => x.key === 'emp-test|grant_annual|2025-03-02|expire');
    expect(e).toMatchObject({ kind: 'expire_payable', minutes: -7200 });
    expect(e?.date.toString()).toBe('2027-03-02');
  });

  it('소멸 예정 목록: 기준일에 남은 것과 마지막 사용일', () => {
    const r = computeLeave(makeInput({ hire: HIRE }), d('2026-01-15'));
    expect(r.upcomingExpiries.reduce((s, x) => s + x.remainingMinutes, 0)).toBe(10 * 480);
    expect(r.upcomingExpiries[0]?.expiresOn.toString()).toBe('2026-03-01');
  });

  it('소멸·정산 기록에는 날짜별 근거 조항(제60조 제7항→제8항)이 붙는다', () => {
    const r = computeLeave(makeInput({ hire: HIRE }), d('2026-03-02'));
    expect(r.events.find((e) => e.kind === 'expire_payable')?.legalRefs).toEqual(['ART60_EXPIRY', 'ART61']);
  });

  it('다음 발생 예정: 2026/1/15 기준 2026/2/2에 1일', () => {
    const r = computeLeave(makeInput({ hire: HIRE }), d('2026-01-15'));
    expect(r.nextAccrual).toMatchObject({ minutes: 480, kind: 'grant_monthly' });
    expect(r.nextAccrual?.date.toString()).toBe('2026-02-02');
  });

  it('주 15시간 미만은 다음 발생 예정이 없다', () => {
    const r = computeLeave(makeInput({ hire: HIRE, terms: [partTime(HIRE, [2, 4], 360)] }), d('2026-01-15'));
    expect(r.nextAccrual).toBeNull();
  });

  it('기초 잔액: 도입 기준일 이전은 다시 계산하지 않고 기초 잔액에서 시작한다', () => {
    const input = {
      ...makeInput({ hire: '2020-03-02', usages: [use('2026-10-05', 'full'), use('2026-11-04', 'full')] }),
      ledgerStartDate: d('2026-11-01'),
      opening: [{ id: 'ob1', date: d('2026-11-01'), minutes: 5 * 480, expiresOn: d('2027-03-01') }],
    };
    const r = computeLeave(input, d('2026-11-30'));
    // 도입 전 발생·사용(10/5)은 없고, 기초 잔액 5일 − 11/4 사용 1일 = 4일
    expect(r.events.map((e) => e.kind)).toEqual(['opening', 'use']);
    expect(r.balanceMinutes).toBe(4 * 480);
    // 다음 1년 발생(2027/3/2)은 정상적으로 이어진다
    const later = computeLeave(input, d('2027-03-02'));
    expect(later.events.filter((e) => e.kind === 'grant_annual' || e.kind === 'grant_bonus').reduce((s, e) => s + e.minutes, 0)).toBe(18 * 480);
  });
});
