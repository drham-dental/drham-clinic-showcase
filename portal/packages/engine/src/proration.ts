// 단시간근로자 비례 연차 (ToDo 2.6, Concept §4.6, 령 별표2 제4호 나목, legal-check '추가 확인' Q1).
//
//   연차(시간) = 통상 근로자 연차일수 × (단시간 주 소정근로시간 ÷ 통상 주 소정근로시간) × 8시간
//   시간 단위로 부여하고, 1시간 미만은 1시간으로 본다. 저장은 분(정수).
// 부동소수점(3.6이 3.5999…가 되는 오류)을 피하려고 모든 계산을 정수 분수로 한다.
import { daysInclusive, type DateRange } from './dates.ts';
import { ANNEX2_DAY_MINUTES, FIFTEEN_HOURS, type EngineSettings } from './policy.ts';
import { weeklyMinutes, type WorkTerm } from './schedule.ts';

/** 정수 분수 n/d (d > 0, 약분됨). */
export interface Frac {
  n: number;
  d: number;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

export function frac(n: number, d = 1): Frac {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0) throw new RangeError(`분수 오류: ${n}/${d}`);
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

export const ZERO: Frac = { n: 0, d: 1 };

export function addFrac(a: Frac, b: Frac): Frac {
  const g = gcd(a.d, b.d);
  return frac(a.n * (b.d / g) + b.n * (a.d / g), (a.d / g) * b.d);
}

export function mulFrac(a: Frac, b: Frac): Frac {
  const g1 = gcd(a.n, b.d);
  const g2 = gcd(b.n, a.d);
  return frac((a.n / g1) * (b.n / g2), (a.d / g2) * (b.d / g1));
}

export function toNumber(x: Frac): number {
  return x.n / x.d;
}

/** ⌈n/d⌉ (정수 연산으로 보정) */
function ceilDiv(n: number, d: number): number {
  let q = Math.floor(n / d);
  while (q * d > n) q--;
  while (q * d < n) q++;
  return q;
}

/** 분수 분 → 올림한 정수 분 */
export function ceilMinutes(x: Frac): number {
  return ceilDiv(x.n, x.d);
}

/** 분수 분 → '1시간 미만은 1시간'으로 올린 분(60의 배수) */
export function ceilHourMinutes(x: Frac): number {
  return ceilDiv(x.n, x.d * 60) * 60;
}

export interface ProratedAmount {
  /** 통장에 들어갈 분(정수) */
  minutes: number;
  /** 올림 전 정확한 값(분, 분수) */
  exact: Frac;
  /** 올림 전 정확한 값(분, 표시용 숫자) */
  exactMinutes: number;
  /** 단시간 비례를 적용했는지 */
  partTime: boolean;
  /** 1시간 미만을 1시간으로 올렸는지 */
  roundedUp: boolean;
  /** 계산식 설명 (화면의 '왜?' 버튼용) */
  formula: string;
}

/** 분 → '54시간', '3시간 36분' 같은 표기. */
export function hoursText(minutes: number): string {
  const rounded = Math.round(minutes * 100) / 100;
  const h = Math.floor(rounded / 60);
  const m = Math.round((rounded - h * 60) * 100) / 100;
  if (m === 0) return `${h}시간`;
  if (h === 0) return `${m}분`;
  return `${h}시간 ${m}분`;
}

function daysLabel(days: Frac): string {
  return days.d === 1 ? `${days.n}` : `${Math.round(toNumber(days) * 100) / 100}`;
}

/**
 * 일수 → 분. 주 소정근로시간이 통상 근로자 이상이면 일수 × 1일 소정근로시간(기본 8시간, 분 단위 올림),
 * 미만이면 별표2 비례식 + 1시간 단위 올림.
 */
export function prorate(days: number | Frac, weekly: number, settings: EngineSettings): ProratedAmount {
  const dd = typeof days === 'number' ? frac(days) : days;
  if (weekly >= settings.normalWeeklyMinutes) {
    const exact = mulFrac(dd, frac(settings.normalDailyMinutes));
    const minutes = ceilMinutes(exact);
    return {
      minutes,
      exact,
      exactMinutes: toNumber(exact),
      partTime: false,
      roundedUp: false,
      formula: `${daysLabel(dd)}일 × ${hoursText(settings.normalDailyMinutes)} = ${hoursText(minutes)}`,
    };
  }
  const exact = mulFrac(dd, frac(weekly * ANNEX2_DAY_MINUTES, settings.normalWeeklyMinutes));
  const minutes = ceilHourMinutes(exact);
  const roundedUp = minutes * exact.d !== exact.n;
  return {
    minutes,
    exact,
    exactMinutes: toNumber(exact),
    partTime: true,
    roundedUp,
    formula:
      `${daysLabel(dd)}일 × ${hoursText(weekly)}/${hoursText(settings.normalWeeklyMinutes)} × 8시간 = ${hoursText(toNumber(exact))}` +
      (roundedUp ? ` → 1시간 미만은 1시간으로 보아 ${hoursText(minutes)}` : ''),
  };
}

/**
 * 기간 중에 근로조건이 바뀐 경우(Concept §4.9, Q10): 조각별 비례값을 달력 일수 비율로 나눠 더한 뒤 한 번 올림.
 * 주 15시간 미만인 조각은 0으로 본다(제18조 제3항).
 */
export function prorateSegments(
  days: number | Frac,
  segments: { range: DateRange; term: WorkTerm }[],
  period: DateRange,
  settings: EngineSettings,
): ProratedAmount {
  const total = daysInclusive(period.start, period.end);
  let exact = ZERO;
  let anyPartTime = false;
  const parts: string[] = [];
  for (const seg of segments) {
    const weekly = weeklyMinutes(seg.term);
    const segDays = daysInclusive(seg.range.start, seg.range.end);
    if (weekly < FIFTEEN_HOURS) {
      parts.push(`주 ${hoursText(weekly)} 구간 0`);
      continue;
    }
    const p = prorate(days, weekly, settings);
    anyPartTime ||= p.partTime;
    exact = addFrac(exact, mulFrac(p.exact, frac(segDays, total)));
    parts.push(`${hoursText(p.exactMinutes)} × ${segDays}/${total}일`);
  }
  const minutes = ceilHourMinutes(exact);
  const roundedUp = minutes * exact.d !== exact.n;
  return {
    minutes,
    exact,
    exactMinutes: toNumber(exact),
    partTime: anyPartTime,
    roundedUp,
    formula:
      `근로조건별 비례 합계: ${parts.join(' + ')} = ${hoursText(toNumber(exact))}` +
      (roundedUp ? ` → 1시간 미만은 1시간으로 보아 ${hoursText(minutes)}` : ''),
  };
}
