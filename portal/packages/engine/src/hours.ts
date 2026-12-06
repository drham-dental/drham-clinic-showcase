// 근무시간과 휴게 (ToDo 2.9 주 15시간 판정, 2.10 휴게 규칙, Concept §4.7·§4.10).
//
// 시각은 서버 시각(ToDo 0.2 C6)을 서울 기준 PlainDateTime으로 받는다.
import { ART54_PROVISO_DATE } from './legalRefs.ts';
import { addDays, isBefore, weekStart, type PlainDate, type PlainDateTime, type Weekday } from './dates.ts';
import { FIFTEEN_HOURS, reviewReason } from './policy.ts';
import { weeklyMinutes, type WorkTerm } from './schedule.ts';

/** 휴게 미사용 요청 기록 (제54조 제1항 단서). 본인이 PIN으로 확인한 것만 효력이 있다. */
export interface RestWaiver {
  /** 요청 일시(서버 시각) */
  requestedAt: PlainDateTime;
  /** 'self_pin' = 출근 시 본인이 PIN으로 직접 선택. 그 밖(데스크 대리 입력 등)은 무효. */
  confirmedBy: 'self_pin' | 'other';
}

/** 하루 출퇴근 기록. */
export interface WorkRecord {
  date: PlainDate;
  clockIn: PlainDateTime | null;
  clockOut: PlainDateTime | null;
  /** 실제 휴게시간 기록(분). null = 기록 없음 → 근무표 휴게 → 법정 최소 순. 0은 '휴게 없음'이 기록된 것. */
  breakMinutes: number | null;
  /** 그날의 휴게 미사용 요청. 없으면 null(기본값 '선택 안 함'). */
  restWaiver: RestWaiver | null;
}

export type HoursWarningCode =
  | 'insufficient_break' // 휴게 부족(휴게 미부여 경고)
  | 'waiver_not_eligible' // 요청할 수 없는 날의 요청
  | 'waiver_not_self' // 본인 PIN 확인이 없는 요청
  | 'waiver_exceeded_four_hours' // 요청했지만 4시간 초과 근무
  | 'missing_clock' // 출근 또는 퇴근 누락
  | 'clock_out_before_in'; // 퇴근이 출근보다 빠름

export interface HoursWarning {
  code: HoursWarningCode;
  message: string;
}

/**
 * 휴게 공제의 출처 (docs/legal-check.md '추가 확인' Q2 권장 규칙 1·2).
 * recorded = 실제 휴게 기록, waiver = 휴게 미사용 요청(0분), schedule = 근무표(계약)상 휴게,
 * legal_minimum = 법정 최소 기본값(화면에 '기본값 공제'로 표시), none = 근무 시간 없음.
 */
export type BreakSource = 'recorded' | 'waiver' | 'schedule' | 'legal_minimum' | 'none';

export interface WorkDayResult {
  date: PlainDate;
  /** 출근~퇴근 체류 시간 */
  grossMinutes: number;
  breakMinutes: number;
  breakSource: BreakSource;
  /** 실근로 = 체류 − 휴게 */
  netMinutes: number;
  /** 법정 최소 휴게 */
  requiredBreakMinutes: number;
  waiverEligible: boolean;
  waiverValid: boolean;
  warnings: HoursWarning[];
  reviewReasons: string[];
}

/**
 * '휴게 미사용 요청' 선택지를 보여 줄 수 있는 날인가 (Concept 부록 B2-15).
 * 2026-12-10 이후이고 그날 소정근로시간이 정확히 4시간(240분)인 경우만.
 */
export function isRestWaiverEligible(date: PlainDate, scheduledMinutes: number): boolean {
  return !isBefore(date, ART54_PROVISO_DATE) && scheduledMinutes === 240;
}

/** 실근로시간에 필요한 법정 최소 휴게: 4시간 미만 0분, 4~8시간 미만 30분, 8시간 이상 60분 (제54조 제1항, 법제처 15-0847). */
export function requiredBreak(netMinutes: number): number {
  if (netMinutes >= 8 * 60) return 60;
  if (netMinutes >= 4 * 60) return 30;
  return 0;
}

/**
 * 휴게 기록·근무표 휴게가 모두 없을 때의 법정 최소 기본 공제.
 * 기준이 '실근로'라 공제 뒤 실근로로 다시 판정한다: b = 법정최소(체류 − 법정최소(체류)).
 * 체류 4:00~4:29, 8:30~8:59(공제하면 기준 아래로 내려가는 구간)는 더 적은 쪽(근로자 유리)을 쓰고
 * borderline=true로 알린다(Q2).
 */
export function legalMinimumBreak(grossMinutes: number): { minutes: number; borderline: boolean } {
  const minutes = requiredBreak(grossMinutes - requiredBreak(grossMinutes));
  return { minutes, borderline: requiredBreak(grossMinutes - minutes) > minutes };
}

/**
 * 하루 근무시간과 휴게 경고 (S11, S12, S13의 계산 부분).
 * 휴게 공제 순서: 실제 휴게 기록 → 휴게 미사용 요청(0분) → 근무표 휴게 → 법정 최소 기본값.
 * @param scheduledMinutes 그날 소정근로시간(분) — 휴게 미사용 요청 가능 여부 판단
 * @param scheduledBreakMinutes 근무표(근로계약)상 그날 휴게(분). 없으면 null.
 */
export function computeWorkDay(
  record: WorkRecord,
  scheduledMinutes: number,
  scheduledBreakMinutes: number | null = null,
): WorkDayResult {
  const warnings: HoursWarning[] = [];
  const reviewReasons: string[] = [];
  const eligible = isRestWaiverEligible(record.date, scheduledMinutes);
  const result: WorkDayResult = {
    date: record.date,
    grossMinutes: 0,
    breakMinutes: 0,
    breakSource: 'none',
    netMinutes: 0,
    requiredBreakMinutes: 0,
    waiverEligible: eligible,
    waiverValid: false,
    warnings,
    reviewReasons,
  };

  const w = record.restWaiver;
  if (w && !eligible) {
    warnings.push({
      code: 'waiver_not_eligible',
      message: '휴게 미사용 요청은 2026.12.10. 이후, 소정근로 4시간인 날에만 할 수 있습니다. 요청을 무시했습니다.',
    });
  } else if (w && w.confirmedBy !== 'self_pin') {
    warnings.push({
      code: 'waiver_not_self',
      message: '휴게 미사용 요청은 직원 본인이 PIN으로 직접 선택해야 합니다. 대신 입력한 요청은 무시했습니다.',
    });
  }
  const waiver = w !== null && eligible && w.confirmedBy === 'self_pin';

  if (!record.clockIn || !record.clockOut) {
    if (record.clockIn || record.clockOut) warnings.push({ code: 'missing_clock', message: '출근 또는 퇴근 기록이 없습니다.' });
    return result;
  }
  const gross = record.clockIn.until(record.clockOut, { largestUnit: 'minutes' }).minutes;
  if (gross < 0) {
    warnings.push({ code: 'clock_out_before_in', message: '퇴근 시각이 출근 시각보다 빠릅니다.' });
    return result;
  }
  result.grossMinutes = gross;

  if (record.breakMinutes !== null) {
    result.breakMinutes = Math.min(record.breakMinutes, gross);
    result.breakSource = 'recorded';
  } else if (waiver) {
    result.breakMinutes = 0;
    result.breakSource = 'waiver';
  } else if (scheduledBreakMinutes !== null) {
    result.breakMinutes = Math.min(scheduledBreakMinutes, gross);
    result.breakSource = 'schedule';
  } else {
    const lm = legalMinimumBreak(gross);
    result.breakMinutes = lm.minutes;
    result.breakSource = 'legal_minimum';
    if (lm.borderline) {
      reviewReasons.push(reviewReason('Q2', `체류 ${gross}분은 경계 구간이라 기본값 ${lm.minutes}분만 공제`));
    }
  }
  result.netMinutes = gross - result.breakMinutes;

  const required = requiredBreak(result.netMinutes);
  if (waiver && result.netMinutes <= 240) {
    result.waiverValid = true;
    result.requiredBreakMinutes = 0;
  } else {
    result.requiredBreakMinutes = required;
    if (waiver) {
      warnings.push({
        code: 'waiver_exceeded_four_hours',
        message: `휴게 미사용을 요청했지만 실근로가 4시간을 넘었습니다(${result.netMinutes}분). 휴게 ${required}분이 필요합니다.`,
      });
    }
  }
  // 기본값으로 공제한 날은 경고하지 않는다(공제가 곧 법정 최소). 기록·근무표가 짧으면 경고(덮어쓰지 않음).
  if (result.breakSource !== 'legal_minimum' && result.breakMinutes < result.requiredBreakMinutes) {
    warnings.push({
      code: 'insufficient_break',
      message: `실근로 ${result.netMinutes}분에 휴게 ${result.breakMinutes}분 — 법정 최소 ${result.requiredBreakMinutes}분보다 적습니다(휴게 미부여 경고).`,
    });
  }
  return result;
}

/** 4주 평균 1주 실근로(분). weekContaining이 속한 주까지 거꾸로 4주. */
export function fourWeekAverage(
  dailyNetMinutes: ReadonlyMap<string, number>,
  weekContaining: PlainDate,
  weekStartsOn: Weekday = 1,
): { averageMinutes: number; weeks: { start: PlainDate; minutes: number }[] } {
  const lastStart = weekStart(weekContaining, weekStartsOn);
  const weeks: { start: PlainDate; minutes: number }[] = [];
  for (let w = 3; w >= 0; w--) {
    const start = addDays(lastStart, -7 * w);
    let minutes = 0;
    for (let i = 0; i < 7; i++) minutes += dailyNetMinutes.get(addDays(start, i).toString()) ?? 0;
    weeks.push({ start, minutes });
  }
  const total = weeks.reduce((s, w) => s + w.minutes, 0);
  return { averageMinutes: total / 4, weeks };
}

export interface FifteenHourCheck {
  contractWeeklyMinutes: number;
  /** 계약상 15시간 미만 → 연차·주휴 미적용 (T15) */
  leaveApplies: boolean;
  actualAverageMinutes: number;
  /** 계약은 15시간 미만인데 실근로 4주 평균이 15시간 이상 → '계약 재검토 필요' 경고 */
  contractReviewWarning: boolean;
  message: string;
}

/** 주 15시간 판정 (제18조 제3항): 기준은 계약상 소정근로시간, 실근로는 경고용 (Concept §4.7). */
export function checkFifteenHours(
  term: WorkTerm,
  dailyNetMinutes: ReadonlyMap<string, number>,
  weekContaining: PlainDate,
  weekStartsOn: Weekday = 1,
): FifteenHourCheck {
  const contract = weeklyMinutes(term);
  const { averageMinutes } = fourWeekAverage(dailyNetMinutes, weekContaining, weekStartsOn);
  const leaveApplies = contract >= FIFTEEN_HOURS;
  const warn = !leaveApplies && averageMinutes >= FIFTEEN_HOURS;
  const h = (m: number) => Math.round((m / 60) * 10) / 10;
  return {
    contractWeeklyMinutes: contract,
    leaveApplies,
    actualAverageMinutes: averageMinutes,
    contractReviewWarning: warn,
    message: warn
      ? `계약은 주 ${h(contract)}시간인데 최근 4주 실근로 평균이 주 ${h(averageMinutes)}시간입니다. 근로계약 재검토가 필요합니다.`
      : leaveApplies
        ? `계약상 주 ${h(contract)}시간 — 연차 적용 대상입니다.`
        : `계약상 주 ${h(contract)}시간 — 주 15시간 미만이라 연차·주휴 적용 대상이 아닙니다.`,
  };
}
