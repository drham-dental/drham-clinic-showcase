// ToDo 2.9 주 15시간 판정, 2.10 휴게 규칙(4시간 근무일 휴게 미사용 요청, 2026-12-10 경계).
import { describe, expect, it } from 'vitest';
import { d, dt } from '../src/dates.ts';
import {
  checkFifteenHours,
  computeWorkDay,
  fourWeekAverage,
  isRestWaiverEligible,
  legalMinimumBreak,
  requiredBreak,
  type RestWaiver,
  type WorkRecord,
} from '../src/hours.ts';
import { partTime } from './helpers.ts';

function rec(
  date: string,
  inT: string | null,
  outT: string | null,
  breakMinutes: number | null,
  waiver: RestWaiver['confirmedBy'] | null = null,
): WorkRecord {
  return {
    date: d(date),
    clockIn: inT ? dt(`${date}T${inT}`) : null,
    clockOut: outT ? dt(`${date}T${outT}`) : null,
    breakMinutes,
    restWaiver: waiver && inT ? { requestedAt: dt(`${date}T${inT}`), confirmedBy: waiver } : null,
  };
}

describe('2.10 휴게 미사용 요청 선택지', () => {
  it('2026-12-09까지는 없음, 2026-12-10부터 소정 4시간인 날만', () => {
    expect(isRestWaiverEligible(d('2026-12-09'), 240)).toBe(false);
    expect(isRestWaiverEligible(d('2026-12-10'), 240)).toBe(true);
    expect(isRestWaiverEligible(d('2026-12-10'), 300)).toBe(false);
    expect(isRestWaiverEligible(d('2026-12-10'), 210)).toBe(false);
  });

  it('요청할 수 없는 날의 요청은 무시하고 알린다', () => {
    const r = computeWorkDay(rec('2026-12-09', '09:00', '13:00', null, 'self_pin'), 240);
    expect(r.waiverValid).toBe(false);
    expect(r.warnings.map((w) => w.code)).toContain('waiver_not_eligible');
  });

  it('정확히 240분 근무 + 본인 PIN 요청이면 휴게 0분, 근무 240분 그대로', () => {
    const r = computeWorkDay(rec('2026-12-10', '13:00', '17:00', null, 'self_pin'), 240, 30);
    expect(r).toMatchObject({ breakMinutes: 0, breakSource: 'waiver', netMinutes: 240, waiverValid: true, warnings: [] });
  });

  it('요청했는데 실근로가 4시간을 넘으면 요청 효력 없음 → 휴게 30분 필요 경고(정확히 240분 규칙 유지)', () => {
    const r = computeWorkDay(rec('2026-12-10', '09:00', '13:20', null, 'self_pin'), 240);
    expect(r.waiverValid).toBe(false);
    expect(r.warnings.map((w) => w.code)).toEqual(['waiver_exceeded_four_hours', 'insufficient_break']);
  });

  it('본인 PIN 확인이 없는 요청(데스크 대리 입력 등)은 무시한다', () => {
    const r = computeWorkDay(rec('2026-12-10', '13:00', '17:00', null, 'other'), 240);
    expect(r.waiverValid).toBe(false);
    expect(r.warnings.map((w) => w.code)).toContain('waiver_not_self');
    expect(r.breakSource).toBe('legal_minimum');
  });
});

describe('2.10 휴게 공제 순서: 실제 기록 → 근무표 → 법정 최소 (legal-check 추가 확인 Q2)', () => {
  it('법정 최소 휴게: 4시간 미만 0분, 4~8시간 미만 30분, 8시간 이상 60분', () => {
    expect([239, 240, 479, 480].map(requiredBreak)).toEqual([0, 30, 30, 60]);
  });

  it('실제 휴게 기록이 있으면 그 값을 쓴다(근무표보다 우선)', () => {
    const r = computeWorkDay(rec('2026-10-19', '09:00', '18:00', 45), 480, 60);
    expect(r).toMatchObject({ breakMinutes: 45, breakSource: 'recorded', netMinutes: 495 });
  });

  it('기록이 없으면 근무표(계약)상 휴게를 쓴다', () => {
    const r = computeWorkDay(rec('2026-10-19', '09:00', '18:00', null), 480, 60);
    expect(r).toMatchObject({ breakMinutes: 60, breakSource: 'schedule', netMinutes: 480, warnings: [] });
  });

  it('근무표 휴게가 법정 최소보다 짧으면 휴게 미부여 경고(공제로 덮어쓰지 않음)', () => {
    const r = computeWorkDay(rec('2026-10-19', '09:00', '15:00', null), 360, 0);
    expect(r).toMatchObject({ breakMinutes: 0, breakSource: 'schedule', netMinutes: 360 });
    expect(r.warnings.map((w) => w.code)).toEqual(['insufficient_break']);
  });

  it('기록·근무표가 모두 없으면 실근로 기준 법정 최소를 공제하고 "기본값 공제"로 표시', () => {
    const cases: [string, string, number, number][] = [
      ['09:00', '12:30', 0, 210], // 3시간 30분: 4시간 미만 → 0분
      ['09:00', '13:30', 30, 240], // 4시간 30분 → 30분, 실근로 4시간
      ['09:00', '16:00', 30, 390], // 7시간 → 30분
      ['09:00', '18:00', 60, 480], // 9시간 → 60분, 실근로 8시간
    ];
    for (const [i, o, brk, net] of cases) {
      const r = computeWorkDay(rec('2026-10-19', i, o, null), 480);
      expect(r, `${i}~${o}`).toMatchObject({ breakMinutes: brk, breakSource: 'legal_minimum', netMinutes: net, warnings: [] });
    }
  });

  it('공제하면 기준 아래로 내려가는 경계 구간(체류 4:00~4:29, 8:30~8:59)은 적은 쪽을 공제하고 원장 확인(Q2)', () => {
    expect(legalMinimumBreak(240)).toEqual({ minutes: 0, borderline: true });
    expect(legalMinimumBreak(269)).toEqual({ minutes: 0, borderline: true });
    expect(legalMinimumBreak(270)).toEqual({ minutes: 30, borderline: false });
    expect(legalMinimumBreak(480)).toEqual({ minutes: 30, borderline: false }); // 8시간 체류 − 30분 = 7시간 30분
    expect(legalMinimumBreak(510)).toEqual({ minutes: 30, borderline: true });
    expect(legalMinimumBreak(539)).toEqual({ minutes: 30, borderline: true });
    expect(legalMinimumBreak(540)).toEqual({ minutes: 60, borderline: false });
    const r = computeWorkDay(rec('2026-10-19', '09:00', '17:30', null), 480);
    expect(r).toMatchObject({ breakMinutes: 30, netMinutes: 480 });
    expect(r.reviewReasons.join()).toContain('Q2');
  });

  it('2026-12-09까지는 4시간 근무일에도 휴게 0분 기록이면 경고(S12·S13 경계)', () => {
    const r = computeWorkDay(rec('2026-12-09', '09:00', '13:00', 0, 'self_pin'), 240);
    expect(r.warnings.map((w) => w.code)).toEqual(['waiver_not_eligible', 'insufficient_break']);
  });

  it('출근·퇴근 중 하나가 없거나 순서가 틀리면 근무 0과 경고', () => {
    expect(computeWorkDay(rec('2026-10-19', '09:00', null, null), 480).warnings[0]?.code).toBe('missing_clock');
    expect(computeWorkDay(rec('2026-10-19', '18:00', '09:00', null), 480).warnings[0]?.code).toBe('clock_out_before_in');
  });
});

describe('2.9 주 15시간 판정', () => {
  const t14 = partTime('2026-01-05', [2, 4], 420);
  const t18 = partTime('2026-01-05', [1, 3, 5], 360);

  it('계약 기준: 주 14시간은 연차 미적용, 18시간은 적용', () => {
    expect(checkFifteenHours(t14, new Map(), d('2026-02-01')).leaveApplies).toBe(false);
    expect(checkFifteenHours(t18, new Map(), d('2026-02-01')).leaveApplies).toBe(true);
  });

  it('4주 평균은 주 시작 요일 기준 4개 주의 합 ÷ 4', () => {
    const m = new Map([
      ['2026-01-06', 600],
      ['2026-01-13', 600],
      ['2026-01-20', 600],
      ['2026-01-27', 600],
      ['2026-02-03', 6000], // 다음 주 — 포함되지 않음
    ]);
    const avg = fourWeekAverage(m, d('2026-02-01'));
    expect(avg.weeks.map((w) => w.start.toString())).toEqual(['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26']);
    expect(avg.averageMinutes).toBe(600);
  });

  it('주 15시간 정확히(900분)이면 경고 대상', () => {
    const m = new Map<string, number>();
    for (const w of ['2026-01-06', '2026-01-13', '2026-01-20', '2026-01-27']) m.set(w, 900);
    expect(checkFifteenHours(t14, m, d('2026-02-01')).contractReviewWarning).toBe(true);
  });
});
