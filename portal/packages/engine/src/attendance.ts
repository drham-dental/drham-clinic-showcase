// 출근율과 예외 (ToDo 2.5, Concept §4.5·§7.6).
//
// 앱은 '예외 관리' 방식이다: 소정근로일은 모두 출근으로 보고, 원장이 결근·휴직 같은 예외만 입력한다.
// 연차를 쓴 날도 출근으로 본다(Concept §4.5 [확인 필요] → Q8). 지각·조퇴는 결근이 아니다(Q8).
import { cmp, d, isBefore, iso, type DateRange, type PlainDate, type Weekday } from './dates.ts';
import { reviewReason } from './policy.ts';
import { EngineInputError, type WorkCalendar, type WorkTerm } from './schedule.ts';

export type ExceptionKind =
  | 'absence' // 결근
  | 'unpaid_leave' // 무급휴직(개인 사정 등 근로 의무 정지)
  | 'industrial_accident' // 업무상 부상·질병 휴업
  | 'maternity_leave' // 출산전후휴가 등 제74조 제1~3항 휴가
  | 'parental_leave' // 육아휴직
  | 'childcare_reduction' // 육아기 근로시간 단축
  | 'pregnancy_reduction' // 임신기 근로시간 단축
  | 'other';

/** 계산상 처리: 결근 / 출근 간주 / 소정근로일에서 제외. */
export type ExceptionTreatment = 'absent' | 'deemed' | 'excluded';

export interface AttendanceException {
  start: PlainDate;
  end: PlainDate;
  kind: ExceptionKind;
  /** 'other'는 반드시 지정. 나머지는 생략하면 법정 기본 처리. */
  treatment?: ExceptionTreatment;
}

/** 종류별 기본 처리 (제60조 제6항(→제7항), 임금근로시간과-1736). */
export const DEFAULT_TREATMENT: Record<Exclude<ExceptionKind, 'other'>, ExceptionTreatment> = {
  absence: 'absent',
  unpaid_leave: 'excluded',
  industrial_accident: 'deemed',
  maternity_leave: 'deemed',
  parental_leave: 'deemed',
  childcare_reduction: 'deemed',
  pregnancy_reduction: 'deemed',
};

/** 육아기·임신기 단축의 출근 간주는 이날 이후 시작분부터 (2024.10.22. 개정 부칙 제6조). */
export const REDUCTION_DEEMED_FROM = d('2024-10-22');

export function treatmentOf(e: AttendanceException): ExceptionTreatment {
  if (e.treatment) return e.treatment;
  if (e.kind === 'other') throw new EngineInputError('기타 예외는 계산상 처리(결근/출근 간주/제외)를 정해야 합니다.');
  return DEFAULT_TREATMENT[e.kind];
}

/** 예외 목록 검사: 기간 순서, 서로 겹침. 정렬된 사본을 돌려준다. */
export function validateExceptions(list: readonly AttendanceException[]): AttendanceException[] {
  const sorted = [...list].sort((a, b) => cmp(a.start, b.start));
  sorted.forEach((e, i) => {
    if (isBefore(e.end, e.start)) {
      throw new EngineInputError(`예외 기간 종료일(${iso(e.end)})이 시작일(${iso(e.start)})보다 빠릅니다.`);
    }
    treatmentOf(e);
    const prev = sorted[i - 1];
    if (prev && !isBefore(prev.end, e.start)) {
      throw new EngineInputError(`예외 기간이 겹칩니다: ${iso(prev.start)}~${iso(prev.end)} 와 ${iso(e.start)}~`);
    }
  });
  return sorted;
}

export interface AttendanceSummary {
  /** 소정근로일 수 */
  scheduled: number;
  /** 소정근로일에서 제외된 날(무급휴직 등) */
  excluded: number;
  /** 결근 */
  absent: number;
  /** 출근으로 보는 날(육아휴직 등) */
  deemed: number;
  /** 출근(간주 포함) = scheduled − excluded − absent */
  attended: number;
  /** 원장 확인 필요 사유 */
  reviewReasons: string[];
}

export interface AttendanceContext {
  terms: readonly WorkTerm[];
  calendar: WorkCalendar;
  exceptions: readonly AttendanceException[];
}

/**
 * 기간 집계는 하루씩 세므로 자주 불린다(연 단위 × 근속연수). 날짜를 정수(1970-01-01부터 일수)로 바꾼
 * 사본을 컨텍스트마다 한 번만 만들어 쓴다. 결과는 Temporal로 하루씩 센 것과 같다(테스트로 확인).
 */
interface Compiled {
  terms: { start: number; end: number; minutes: number[] }[];
  off: Set<number>;
  exceptions: { start: number; end: number; treatment: ExceptionTreatment }[];
}

const compiledCache = new WeakMap<AttendanceContext, Compiled>();

/** 1970-01-01부터의 일수. */
export function epochDay(date: PlainDate): number {
  return Math.floor(Date.UTC(date.year, date.month - 1, date.day) / 86_400_000);
}

function compile(ctx: AttendanceContext): Compiled {
  let c = compiledCache.get(ctx);
  if (c) return c;
  c = {
    terms: ctx.terms.map((t) => ({
      start: epochDay(t.start),
      end: t.end ? epochDay(t.end) : Number.POSITIVE_INFINITY,
      minutes: [0, 1, 2, 3, 4, 5, 6, 7].map((wd) => t.dailyMinutes[wd as Weekday] ?? 0),
    })),
    off: new Set([...ctx.calendar.nonWorkingDays].map((x) => epochDay(d(x)))),
    exceptions: ctx.exceptions.map((e) => ({ start: epochDay(e.start), end: epochDay(e.end), treatment: treatmentOf(e) })),
  };
  compiledCache.set(ctx, c);
  return c;
}

export function summarize(ctx: AttendanceContext, range: DateRange): AttendanceSummary {
  const s: AttendanceSummary = { scheduled: 0, excluded: 0, absent: 0, deemed: 0, attended: 0, reviewReasons: [] };
  for (const e of ctx.exceptions) {
    if (isBefore(e.end, range.start) || isBefore(range.end, e.start)) continue;
    if ((e.kind === 'childcare_reduction' || e.kind === 'pregnancy_reduction') && isBefore(e.start, REDUCTION_DEEMED_FROM)) {
      s.reviewReasons.push(reviewReason('Q12', `${iso(e.start)} 시작`));
    }
  }
  const c = compile(ctx);
  const from = epochDay(range.start);
  const to = epochDay(range.end);
  const terms = c.terms.filter((t) => t.end >= from && t.start <= to);
  const exceptions = c.exceptions.filter((e) => e.end >= from && e.start <= to);
  for (let n = from; n <= to; n++) {
    const term = terms.find((t) => n >= t.start && n <= t.end);
    if (!term || c.off.has(n)) continue;
    const isoWeekday = ((((n + 3) % 7) + 7) % 7) + 1; // 1970-01-01은 목요일(4)
    if (term.minutes[isoWeekday]! <= 0) continue;
    s.scheduled++;
    const t = exceptions.find((e) => n >= e.start && n <= e.end)?.treatment;
    if (t === 'excluded') s.excluded++;
    else if (t === 'absent') s.absent++;
    else if (t === 'deemed') s.deemed++;
  }
  s.attended = s.scheduled - s.excluded - s.absent;
  return s;
}

/** 출근율 = 출근일 ÷ (소정근로일 − 제외일). 분모가 0이면 null. */
export function attendanceRate(s: AttendanceSummary): number | null {
  const base = s.scheduled - s.excluded;
  return base > 0 ? s.attended / base : null;
}

/** 80% 이상인지 정수 계산으로 판정(부동소수 오차 방지). */
export function atLeast80(numerator: number, denominator: number): boolean {
  return denominator > 0 && numerator * 5 >= denominator * 4;
}

/**
 * 1개월 개근 판정 (제60조 제2항).
 * 결근이 하루라도 있으면 개근 아님. 출근 간주일은 출근.
 * 소정근로일에서 제외되는 휴직이 낀 달은 해석이 갈려(Q7) 원장 확인을 붙인다:
 *  - 남은 소정근로일을 모두 출근했으면 개근(잠정)
 *  - 한 달 전체가 제외되면 개근 아님(잠정)
 */
export function isPerfectMonth(ctx: AttendanceContext, range: DateRange): { perfect: boolean; reviewReasons: string[] } {
  const s = summarize(ctx, range);
  const reasons = [...s.reviewReasons];
  if (s.absent > 0) return { perfect: false, reviewReasons: reasons };
  if (s.excluded > 0) {
    const perfect = s.scheduled - s.excluded > 0;
    reasons.push(reviewReason('Q7', perfect ? '휴직 외 소정근로일은 모두 출근' : '한 달 전체가 휴직'));
    return { perfect, reviewReasons: reasons };
  }
  return { perfect: s.scheduled > 0, reviewReasons: reasons };
}
