// 연차 발생 (ToDo 2.3 1년 미만 월 개근, 2.4 1년 이상 15일 + 가산, 2.5 출근율과 예외, 2.6 단시간 비례).
import {
  atLeast80,
  isPerfectMonth,
  summarize,
  type AttendanceContext,
  type AttendanceSummary,
} from './attendance.ts';
import { addDays, civilPeriodEnd, isAfter, isBefore, korean, type DateRange, type PlainDate } from './dates.ts';
import type { LegalRefId } from './legalRefs.ts';
import { FIFTEEN_HOURS, reviewReason, type EngineSettings } from './policy.ts';
import {
  addFrac,
  ceilHourMinutes,
  frac,
  hoursText,
  prorate,
  prorateSegments,
  toNumber,
  ZERO,
  type Frac,
  type ProratedAmount,
} from './proration.ts';
import { termSegments, weeklyMinutes, type WorkTerm } from './schedule.ts';
import type { Employee, GrantKind, LedgerEvent, NonGrant } from './types.ts';

/** 1년 미만 월 개근 연차의 최대 개월 수 (12번째 달은 1년 발생과 겹침, 대법원 2021다227100). */
export const MAX_MONTHLY_GRANTS = 11;
export const ANNUAL_BASE_DAYS = 15;
export const ANNUAL_MAX_DAYS = 25;

/** 근속 n년을 마친 다음 날의 연차일수 = 15 + ⌊(n−1)/2⌋, 최대 25 (제60조 제1·4항). */
export function annualDays(completedYears: number): number {
  return Math.min(ANNUAL_MAX_DAYS, ANNUAL_BASE_DAYS + Math.floor((completedYears - 1) / 2));
}

/** 입사일 기준 k번째 달(1부터)의 기간. 민법 제160조. */
export function monthPeriod(hireDate: PlainDate, k: number): { range: DateRange; missingDay: boolean } {
  const start = k === 1 ? hireDate : addDays(civilPeriodEnd(hireDate, k - 1).end, 1);
  const { end, missingDay } = civilPeriodEnd(hireDate, k);
  return { range: { start, end }, missingDay };
}

/** 입사일 기준 k번째 해(1부터)의 기간. */
export function yearPeriod(hireDate: PlainDate, k: number): { range: DateRange; missingDay: boolean } {
  const start = k === 1 ? hireDate : addDays(civilPeriodEnd(hireDate, 12 * (k - 1)).end, 1);
  const { end, missingDay } = civilPeriodEnd(hireDate, 12 * k);
  return { range: { start, end }, missingDay };
}

export interface AccrualContext extends AttendanceContext {
  employee: Employee;
  terms: readonly WorkTerm[];
  settings: EngineSettings;
}

export interface AccrualOutput {
  grants: LedgerEvent[];
  nonGrants: NonGrant[];
}

function employedOn(employee: Employee, date: PlainDate): boolean {
  return !isBefore(date, employee.hireDate) && (employee.lastWorkDate === null || !isAfter(date, employee.lastWorkDate));
}

function periodText(r: DateRange): string {
  return `${korean(r.start)}~${korean(r.end)}`;
}

/** 기간의 근로조건으로 일수 → 분. 조건이 바뀌었으면 조각별 비례(Q10). 15시간 미만 조각만 있으면 null. */
function amountFor(
  ctx: AccrualContext,
  days: number | Frac,
  period: DateRange,
): { amount: ProratedAmount; reviewReasons: string[]; refs: LegalRefId[] } | null {
  const segments = termSegments(ctx.terms, period);
  if (segments.length === 0) return null;
  if (segments.every((s) => weeklyMinutes(s.term) < FIFTEEN_HOURS)) return null;
  if (segments.length === 1) {
    const amount = prorate(days, weeklyMinutes(segments[0]!.term), ctx.settings);
    return { amount, reviewReasons: [], refs: amount.partTime ? ['ART18_1', 'ANNEX2'] : [] };
  }
  const amount = prorateSegments(days, segments, period, ctx.settings);
  return {
    amount,
    reviewReasons: [reviewReason('Q10', '기간 중 근로조건 변경')],
    refs: ['ART18_1', 'ANNEX2'],
  };
}

function belowFifteenNonGrant(period: DateRange, date: PlainDate, basis: NonGrant['basis']): NonGrant {
  return {
    period,
    date,
    basis,
    reason: '주 소정근로시간이 15시간 미만이라 연차가 발생하지 않습니다.',
    legalRefs: ['ART18_3'],
    reviewReasons: [],
  };
}

/** 1년 미만: 1개월 개근 시 1일, 최대 11일 (T1, T2, T7, T13). */
function monthlyGrants(ctx: AccrualContext, asOf: PlainDate, out: AccrualOutput): void {
  const { employee } = ctx;
  const firstYear = yearPeriod(employee.hireDate, 1).range;
  let cumulativeExact = ZERO; // parttimeMonthlyRounding='cumulative'일 때 누적 정확값(분)
  for (let k = 1; k <= MAX_MONTHLY_GRANTS; k++) {
    const { range, missingDay } = monthPeriod(employee.hireDate, k);
    if (!isBefore(range.end, firstYear.end)) break;
    const date = addDays(range.end, 1);
    if (isAfter(date, asOf)) break;
    if (!employedOn(employee, date)) {
      if (employee.lastWorkDate && !isBefore(employee.lastWorkDate, range.start)) {
        out.nonGrants.push({
          period: range,
          date,
          basis: 'monthly',
          reason: `1개월을 마친 다음 날(${korean(date)}) 재직하지 않아 발생하지 않습니다.`,
          legalRefs: ['MOEL_2861'],
          reviewReasons: [],
        });
      }
      break;
    }
    const pm = isPerfectMonth(ctx, range);
    const reasons = [...pm.reviewReasons];
    if (missingDay) reasons.push(reviewReason('Q6', `입사일 ${korean(employee.hireDate)}`));
    const amt = amountFor(ctx, 1, range);
    if (!amt) {
      out.nonGrants.push(belowFifteenNonGrant(range, date, 'monthly'));
      continue;
    }
    if (!pm.perfect) {
      out.nonGrants.push({
        period: range,
        date,
        basis: 'monthly',
        reason: `${periodText(range)}에 개근하지 않아 발생하지 않습니다.`,
        legalRefs: ['ART60_2'],
        reviewReasons: reasons,
      });
      continue;
    }
    reasons.push(...amt.reviewReasons);
    let minutes = amt.amount.minutes;
    let formula = amt.amount.formula;
    if (amt.amount.partTime && ctx.settings.parttimeMonthlyRounding === 'cumulative') {
      // 누적 합계로 올림: 이번 달분 = 올림(누적) − 올림(직전 누적)
      const before = ceilHourMinutes(cumulativeExact);
      cumulativeExact = addFrac(cumulativeExact, amt.amount.exact);
      minutes = ceilHourMinutes(cumulativeExact) - before;
      formula =
        `${hoursText(amt.amount.exactMinutes)}(누적 ${hoursText(toNumber(cumulativeExact))} → ${hoursText(before + minutes)}, ` +
        `합계에서 1시간 미만 올림) → 이번 달 ${hoursText(minutes)}`;
    }
    out.grants.push({
      key: `${employee.id}|grant_monthly|${range.start}`,
      employeeId: employee.id,
      date,
      kind: 'grant_monthly',
      minutes,
      expiresOn: firstYear.end,
      period: range,
      legalRefs: ['ART60_2', 'MOEL_2861', ...amt.refs, ...(missingDay ? (['CIVIL_160'] as const) : [])],
      explanation: `${k}개월째(${periodText(range)}) 개근 → ${formula}`,
      needsReview: reasons.length > 0,
      reviewReasons: reasons,
    });
  }
}

function rateText(s: AttendanceSummary): string {
  const base = s.scheduled - s.excluded;
  const pct = base > 0 ? Math.floor((s.attended / base) * 1000) / 10 : 0;
  return `출근율 ${pct}%(${s.attended}/${base}일)`;
}

/** 1년 이상: 출근율 80% 이상 15일 + 가산, 미만이면 개근 월마다 1일, 무급휴직 비례 (T4~T6, T8~T12). */
function annualGrants(ctx: AccrualContext, asOf: PlainDate, out: AccrualOutput): void {
  const { employee } = ctx;
  for (let k = 1; ; k++) {
    const { range, missingDay } = yearPeriod(employee.hireDate, k);
    const date = addDays(range.end, 1);
    if (isAfter(date, asOf)) break;
    if (!employedOn(employee, date)) {
      if (employee.lastWorkDate && !isBefore(employee.lastWorkDate, range.start)) {
        out.nonGrants.push({
          period: range,
          date,
          basis: 'annual',
          reason: `1년 근로를 마친 다음 날(${korean(date)}) 재직하지 않아 발생하지 않습니다.`,
          legalRefs: ['SC_2021DA227100', 'MOEL_2861'],
          reviewReasons: [],
        });
      }
      break;
    }
    const expiresOn = yearPeriod(employee.hireDate, k + 1).range.end;
    const baseReasons: string[] = missingDay ? [reviewReason('Q6', `입사일 ${korean(employee.hireDate)}`)] : [];
    const baseRefs: LegalRefId[] = missingDay ? ['CIVIL_160'] : [];

    const total = annualDays(k);
    const amtTotal = amountFor(ctx, total, range);
    if (!amtTotal) {
      out.nonGrants.push(belowFifteenNonGrant(range, date, 'annual'));
      continue;
    }

    const s = summarize(ctx, range);
    baseReasons.push(...s.reviewReasons, ...amtTotal.reviewReasons);
    if (s.deemed > 0) baseRefs.push('ART60_DEEMED');
    const remaining = s.scheduled - s.excluded;
    const common = { employeeId: employee.id, date, expiresOn, period: range };

    if (s.scheduled === 0) {
      out.nonGrants.push({
        period: range,
        date,
        basis: 'annual',
        reason: '이 1년 동안 소정근로일이 없습니다.',
        legalRefs: ['ART60_1'],
        reviewReasons: baseReasons,
      });
      continue;
    }

    const goodAttendance = atLeast80(s.attended, remaining);

    if (atLeast80(remaining, s.scheduled) && goodAttendance) {
      // 기본 15일 + 가산 (근로조건이 바뀌었으면 비례 합계에서 기본분을 뺀 나머지가 가산)
      const amtBase = amountFor(ctx, ANNUAL_BASE_DAYS, range)!;
      const bonusMinutes = amtTotal.amount.minutes - amtBase.amount.minutes;
      const excludedNote = s.excluded > 0 ? ` · 소정근로일 제외 ${s.excluded}일(남은 일수 80% 이상이라 감액 없음)` : '';
      out.grants.push({
        ...common,
        key: `${employee.id}|grant_annual|${range.start}`,
        kind: 'grant_annual',
        minutes: amtBase.amount.minutes,
        legalRefs: ['ART60_1', 'SC_2021DA227100', ...amtBase.refs, ...baseRefs, ...(s.excluded > 0 ? (['MOEL_1736'] as const) : [])],
        explanation: `근속 ${k}년(${periodText(range)}) ${rateText(s)}${excludedNote} → 기본 ${amtBase.amount.formula}`,
        needsReview: baseReasons.length > 0,
        reviewReasons: [...baseReasons],
      });
      if (total > ANNUAL_BASE_DAYS) {
        out.grants.push({
          ...common,
          key: `${employee.id}|grant_bonus|${range.start}`,
          kind: 'grant_bonus',
          minutes: bonusMinutes,
          legalRefs: ['ART60_4', ...amtTotal.refs, ...baseRefs],
          explanation:
            `근속 ${k}년 가산 ${total - ANNUAL_BASE_DAYS}일(15 + ⌊(${k}−1)/2⌋ = ${total}일, 25일 한도)` +
            (amtTotal.amount.partTime ? ` → 합계 ${amtTotal.amount.formula}, 가산분 ${hoursText(bonusMinutes)}` : ''),
          needsReview: baseReasons.length > 0,
          reviewReasons: [...baseReasons],
        });
      }
      continue;
    }

    if (!atLeast80(remaining, s.scheduled) && goodAttendance) {
      // 무급휴직 등으로 남은 소정근로일이 80% 미만: 비례 감액 (T9, 임금근로시간과-1736)
      const daysFrac = frac(total * remaining, s.scheduled);
      const days = toNumber(daysFrac);
      const amt = amountFor(ctx, daysFrac, range)!;
      const minutes = amt.amount.minutes; // 분 단위 올림(정규) 또는 시간 단위 올림(단시간)
      const literal = (ANNUAL_BASE_DAYS * remaining) / s.scheduled;
      const reasons = [
        ...baseReasons,
        reviewReason(
          'Q5',
          total > ANNUAL_BASE_DAYS
            ? `가산 포함 ${total}일 기준 ${round2(days)}일로 잠정 계산(15일 기준이면 ${round2(literal)}일)`
            : `${round2(days)}일`,
        ),
      ];
      out.grants.push({
        ...common,
        key: `${employee.id}|grant_prorated|${range.start}`,
        kind: 'grant_prorated',
        minutes,
        legalRefs: ['ART60_1', 'MOEL_1736', ...(total > ANNUAL_BASE_DAYS ? (['ART60_4'] as const) : []), ...amt.refs, ...baseRefs],
        explanation:
          `근속 ${k}년 소정근로일 ${s.scheduled}일 중 ${s.excluded}일 제외 → 남은 ${remaining}일(${pct(remaining, s.scheduled)}%) < 80% → ` +
          `${total} × ${remaining} ÷ ${s.scheduled} = ${round2(days)}일 (${hoursText(minutes)})`,
        needsReview: true,
        reviewReasons: reasons,
      });
      continue;
    }

    // 출근율 80% 미만: 그 1년 중 개근한 달마다 1일 (T8, 제60조 제2항)
    let perfectMonths = 0;
    const reasons = [...baseReasons];
    for (let m = 12 * (k - 1) + 1; m <= 12 * k; m++) {
      const pm = isPerfectMonth(ctx, monthPeriod(employee.hireDate, m).range);
      if (pm.perfect) perfectMonths++;
      reasons.push(...pm.reviewReasons);
    }
    if (s.excluded > 0) reasons.push(reviewReason('Q5', '휴직 제외 후 출근율도 80% 미만'));
    reasons.push(reviewReason('Q9'));
    if (perfectMonths === 0) {
      out.nonGrants.push({
        period: range,
        date,
        basis: 'annual',
        reason: `${rateText(s)}로 80% 미만이고 개근한 달이 없어 발생하지 않습니다.`,
        legalRefs: ['ART60_1', 'ART60_2'],
        reviewReasons: unique(reasons),
      });
      continue;
    }
    const amt = amountFor(ctx, perfectMonths, range)!;
    const uniq = unique(reasons);
    out.grants.push({
      ...common,
      key: `${employee.id}|grant_low_attendance|${range.start}`,
      kind: 'grant_low_attendance',
      minutes: amt.amount.minutes,
      legalRefs: ['ART60_2', ...(k === 1 ? (['MOEL_2018_GUIDE'] as const) : []), ...amt.refs, ...baseRefs],
      explanation:
        `근속 ${k}년(${periodText(range)}) ${rateText(s)} < 80% → 15일 대신 개근한 ${perfectMonths}개월 × 1일: ${amt.amount.formula}` +
        (k === 1 ? ' · 1년차에 받은 월 개근 연차와 별도로 발생(고용노동부 2018 설명자료)' : ''),
      needsReview: uniq.length > 0,
      reviewReasons: uniq,
    });
  }
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function pct(a: number, b: number): number {
  return Math.floor((a / b) * 1000) / 10;
}

function unique(xs: string[]): string[] {
  return [...new Set(xs)];
}

/** asOf까지 발생한 연차와 발생하지 않은 이유. 결과는 asOf에만 의존(멱등·따라잡기 가능). */
export function generateGrants(ctx: AccrualContext, asOf: PlainDate): AccrualOutput {
  const out: AccrualOutput = { grants: [], nonGrants: [] };
  monthlyGrants(ctx, asOf, out);
  annualGrants(ctx, asOf, out);
  return out;
}

export const GRANT_KINDS: readonly GrantKind[] = [
  'opening',
  'grant_monthly',
  'grant_annual',
  'grant_bonus',
  'grant_low_attendance',
  'grant_prorated',
];

/**
 * 제61조 사용 촉진에서 이 발생 건이 어느 항의 대상인지.
 * - 제1항(1년간 쓰지 않으면 소멸하는 연차 — 소멸 6개월 전 통지): 1년 시점 발생분(grant_annual·grant_bonus·grant_prorated)과
 *   1년 시점 출근율 80% 미만으로 개근 월수만큼 생긴 몫(grant_low_attendance). 1년 이상 근로자의 제60조 제1·2·4항 휴가다.
 * - 제2항(계속 근로 1년 미만 근로자의 제60조 제2항 월 개근 연차 — 소멸 3개월·1개월 전 통지): 1년차 월 개근(grant_monthly).
 * - 처음 잔액(opening)은 원장이 옮겨 적은 값이라 어느 항인지 이 계산이 정하지 않는다(null).
 * 촉진을 마친 건은 소멸 때 수당 대상이 아니다(ledger.ts expire_promoted).
 */
export function promotionClause(kind: GrantKind): 'ART61_1' | 'ART61_2' | null {
  if (kind === 'grant_monthly') return 'ART61_2';
  if (kind === 'opening') return null;
  return 'ART61_1';
}
