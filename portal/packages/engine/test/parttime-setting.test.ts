// ToDo 맨 위 결정(2026-10-19): 알바 연차는 1차 버전에서 끔(parttime_leave_enabled=false). 로직은 엔진에 유지.
// legal-check '추가 확인' Q1: 분 단위 정수 저장, 시간 단위 올림, 월 개근분 올림 방식은 설정값.
import { describe, expect, it } from 'vitest';
import { d } from '../src/dates.ts';
import { pendingLedgerEvents } from '../src/catchup.ts';
import { checkRequest, computeLeave } from '../src/ledger.ts';
import { DEFAULT_SETTINGS, SETTING_KEYS } from '../src/policy.ts';
import { prorate } from '../src/proration.ts';
import { makeInput, partTime, regular, use } from './helpers.ts';

const HIRE = '2025-03-02';
const pt18 = () => partTime(HIRE, [1, 3, 5], 360);
const OFF = { parttimeLeaveEnabled: false };

describe('parttime_leave_enabled (기본 꺼짐)', () => {
  it('기본 설정값은 꺼짐이고 설정 키 이름은 parttime_leave_enabled', () => {
    expect(DEFAULT_SETTINGS.parttimeLeaveEnabled).toBe(false);
    expect(SETTING_KEYS.parttimeLeaveEnabled).toBe('parttime_leave_enabled');
  });

  it('꺼져 있으면 알바는 통장·잔액·소멸 예정·다음 발생 예정이 모두 비어 있다(화면·알림 숨김)', () => {
    const r = computeLeave(makeInput({ hire: HIRE, terms: [pt18()], settings: OFF }), d('2026-03-02'));
    expect(r).toMatchObject({
      leaveStatus: 'parttime_disabled',
      events: [],
      balanceMinutes: 0,
      remainingMinutes: 0,
      upcomingExpiries: [],
      nextAccrual: null,
      needsReview: false,
    });
  });

  it('설정값을 넣지 않으면(엔진 기본값) 꺼진 상태로 동작한다', () => {
    const input = { ...makeInput({ hire: HIRE, terms: [pt18()] }), settings: undefined };
    expect(computeLeave(input, d('2026-03-02')).leaveStatus).toBe('parttime_disabled');
  });

  it('꺼져 있으면 알바의 연차 신청은 막는다', () => {
    const c = checkRequest(makeInput({ hire: HIRE, terms: [pt18()], settings: OFF }), d('2025-04-02'), [use('2025-04-07', 'half_am')]);
    expect(c.ok).toBe(false);
    expect(c.reasons[0]).toContain('parttime_leave_enabled');
  });

  it('정규직은 설정과 무관하게 그대로 계산된다', () => {
    const r = computeLeave(makeInput({ hire: HIRE, terms: [regular(HIRE)], settings: OFF }), d('2026-03-02'));
    expect(r.leaveStatus).toBe('active');
    expect(r.balanceMinutes).toBeGreaterThan(0);
  });

  it('나중에 켜면 입사일부터 빠진 기록을 한 번에 따라잡는다(매일 작업이 그대로 처리)', () => {
    const off = makeInput({ hire: HIRE, terms: [pt18()], settings: OFF });
    expect(pendingLedgerEvents(off, new Set(), d('2026-03-02'))).toEqual([]);
    const on = makeInput({ hire: HIRE, terms: [pt18()] });
    const added = pendingLedgerEvents(on, new Set(), d('2026-03-02'));
    expect(added.filter((e) => e.kind === 'grant_monthly')).toHaveLength(11);
    expect(added.some((e) => e.kind === 'grant_annual' && e.minutes === 54 * 60)).toBe(true);
  });
});

describe('비례 연차: 정수 분수 계산과 시간 단위 올림 (legal-check 추가 확인 Q1)', () => {
  it('고용노동부 상담 예: 주 36시간·16일 = 115.2시간 → 합계에서 올려 116시간', () => {
    expect(prorate(16, 36 * 60, DEFAULT_SETTINGS)).toMatchObject({ minutes: 116 * 60, exact: { n: 6912, d: 1 }, roundedUp: true });
  });

  it('주 30시간 = 90시간(올림 없음), 주 18시간 1개월 = 3.6 → 4시간', () => {
    expect(prorate(15, 30 * 60, DEFAULT_SETTINGS)).toMatchObject({ minutes: 90 * 60, roundedUp: false });
    expect(prorate(1, 18 * 60, DEFAULT_SETTINGS)).toMatchObject({ minutes: 240, exact: { n: 216, d: 1 } });
  });

  it('부동소수점 오차가 없다: 시간이 정확히 정수인 경우 올리지 않는다(주 1~39시간 × 1~25일 전부)', () => {
    for (let h = 1; h < 40; h++) {
      for (let days = 1; days <= 25; days++) {
        const p = prorate(days, h * 60, DEFAULT_SETTINGS);
        const exactHoursTimes5 = days * h * 8; // 시간 × 40 = days × h × 8 × (40/40)
        const expectedHours = Math.ceil(exactHoursTimes5 / 40); // 정수 연산과 같은 결과
        expect(p.minutes, `${days}일 × ${h}시간`).toBe(Math.max(expectedHours, 0) * 60);
        expect(Number.isInteger(p.minutes)).toBe(true);
      }
    }
  });

  it('1년 발생(15일 + 가산)은 합계 일수에 대해 한 번 올린다: 16일 × 18/40 × 8 = 57.6 → 58시간', () => {
    const r = computeLeave(makeInput({ hire: HIRE, terms: [pt18()] }), d('2028-03-02'));
    const on = r.events.filter((e) => e.date.toString() === '2028-03-02' && e.minutes > 0);
    expect(on.reduce((s, e) => s + e.minutes, 0)).toBe(58 * 60);
  });
});

describe('1년 미만 월 개근분 올림 방식 (parttime_monthly_rounding)', () => {
  const sum = (settings: object) =>
    computeLeave(makeInput({ hire: HIRE, terms: [pt18()], settings }), d('2026-03-01'))
      .events.filter((e) => e.kind === 'grant_monthly')
      .map((e) => e.minutes / 60);

  it('기본(per_grant): 매달 3.6 → 4시간, 11개월 44시간', () => {
    const months = sum({});
    expect(months).toEqual(Array(11).fill(4));
  });

  it('cumulative: 누적 합계에서 올림 → 11개월 합계 39.6 → 40시간, 각 달은 정수 시간', () => {
    const months = sum({ parttimeMonthlyRounding: 'cumulative' });
    expect(months).toEqual([4, 4, 3, 4, 3, 4, 4, 3, 4, 3, 4]);
    expect(months.reduce((a, b) => a + b, 0)).toBe(40);
  });
});
