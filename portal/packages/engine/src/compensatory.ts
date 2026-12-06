// 보상반차(오버타임 수당 상쇄용 오전 반차). 연차 통장·잔여 계산과 무관하다.
// 주(월~금)에 공휴일·치과 휴진일·본인 연차/반차가 없고, 대상 직원이며, 그 주 1회까지.
import { type Temporal, addDays, cmp, d, todayInSeoul, type PlainDate } from './dates.ts';

/** 화면(UI) 표기 */
export const COMPENSATORY_UI_LABEL = '보상반차';
/** 엑셀·출력·내보내기 표기 */
export const COMPENSATORY_EXPORT_LABEL = '보상휴가(반차)';

export type CompAutoCancelReason = 'holiday' | 'closure' | 'leave';

const AUTO_CANCEL_HOW: Record<CompAutoCancelReason, string> = {
  holiday: '공휴일로',
  closure: '휴진으로',
  leave: '연차 승인으로',
};

/** 원장·입력 권한자 알림 문구. day는 YYYY-MM-DD */
export function compensatoryAutoCancelMessage(name: string, day: string, reason: CompAutoCancelReason): string {
  const [, month, date] = day.split('-');
  return `${name}님 ${Number(month)}월 ${Number(date)}일 보상반차가 ${AUTO_CANCEL_HOW[reason]} 자동 취소됐어요`;
}

/** 이미 쓴 보상반차를 연차 반차로 바꿀 때. day는 보상반차 날짜 */
export function compensatoryConvertedMessage(name: string, day: string): string {
  const [, month, date] = day.split('-');
  return `${name}님 ${Number(month)}월 ${Number(date)}일 보상반차가 연차 사용으로 반차 차감으로 바뀌었어요`;
}

/** 연차 신청 전에 띄우는 안내. 신청 자체는 막지 않는다. */
/** API/DB rejection when a non-owner cancels or moves a compensatory half-day in the current Seoul week or earlier. */
export const COMP_WEEK_LOCK_MESSAGE = '이번 주와 그 전 보상반차는 원장님만 취소하거나 날짜를 바꿀 수 있습니다.';

export const COMP_LEAVE_USED_NOTICE =
  '이번 주에 이미 보상반차를 쓰셨어요. 연차를 쓰는 주에는 보상반차가 없어서, 이미 쓴 보상반차는 반차로 차감돼요. 그래도 연차를 신청할까요?';
export const COMP_LEAVE_FUTURE_NOTICE = '이번 주 보상반차는 연차가 승인되면 자동으로 취소돼요.';

export type CompLeaveNoticeKind = 'used' | 'future';

/**
 * 그 주 활성 보상반차가 연차 신청과 겹칠 때.
 * - 보상반차 날이 오늘 이전이거나 오늘이고, 신청일과 다른 날이면 used(승인 때 오전반차로 차감).
 * - 아직 쓰지 않았거나, 신청일과 같은 날이면 future(승인 때 기존처럼 자동 취소. 같은 날이면 그 연차가 차감이라 반차를 한 번 더 빼지 않음).
 */
export function compensatoryLeaveNotice(compDay: string, leaveDay: string, today: string): { kind: CompLeaveNoticeKind; message: string } | null {
  const comp = d(compDay);
  const leave = d(leaveDay);
  if (!isMonFri(comp) || weekMonday(comp).toString() !== weekMonday(leave).toString()) return null;
  if (compDay <= today && compDay !== leaveDay) return { kind: 'used', message: COMP_LEAVE_USED_NOTICE };
  return { kind: 'future', message: COMP_LEAVE_FUTURE_NOTICE };
}

export const COMP_REASON = {
  ineligible: '보상반차 대상 직원이 아닙니다.',
  notWeekday: '월~금요일만 지정할 수 있습니다.',
  holiday: '그 주에 공휴일이 있어 보상반차가 없습니다.',
  closure: '그 주에 치과 휴진일이 있어 보상반차가 없습니다.',
  ownLeave: '그 주에 본인 연차 또는 반차가 있어 보상반차가 없습니다.',
  already: '그 주에 보상반차를 이미 한 번 넣었습니다.',
} as const;

/** 그 날짜가 속한 주(ISO, 월요일). */
export function weekMonday(date: PlainDate): PlainDate {
  return addDays(date, -(date.dayOfWeek - 1));
}

/**
 * First date a non-owner may cancel or move a compensatory half-day.
 * Week is Monday–Sunday in Asia/Seoul containing `today`. This is the Monday after that week.
 * A date on this day or later is open. Anything earlier, including the current week, is owner-only.
 */
export function compensatoryOpenFrom(today: PlainDate): PlainDate {
  return addDays(weekMonday(today), 7);
}

/** Seoul calendar date of an instant, then the open-from Monday. 23:59 Sunday and 00:00 Monday differ. */
export function compensatoryOpenFromInstant(now: Temporal.Instant): PlainDate {
  return compensatoryOpenFrom(todayInSeoul(now));
}

/**
 * Non-owner cancel (`nextDay` null) or reschedule.
 * Locked when the current date, or the new date, is before the next Seoul Monday.
 */
export function compensatoryMutationLocked(currentDay: string, nextDay: string | null, today: string): boolean {
  const open = compensatoryOpenFrom(d(today));
  if (cmp(d(currentDay), open) < 0) return true;
  if (nextDay !== null && cmp(d(nextDay), open) < 0) return true;
  return false;
}

/** 월~금이면 true. */
export function isMonFri(date: PlainDate): boolean {
  return date.dayOfWeek >= 1 && date.dayOfWeek <= 5;
}

function inWeek(iso: string, monday: PlainDate): boolean {
  const day = d(iso);
  const end = addDays(monday, 4);
  return cmp(day, monday) >= 0 && cmp(day, end) <= 0;
}

export interface CompWeekFacts {
  /** 직원 플래그 compensatory_half_day_eligible */
  eligible: boolean;
  /** 지정일 YYYY-MM-DD */
  date: string;
  /** 공휴일(대체·임시·선거일 포함). 주말 공휴일은 월~금 주에 안 들어가면 막지 않는다 */
  holidays: readonly string[];
  /** 치과 휴진일 */
  closures: readonly string[];
  /** 승인된 본인 연차·반차 날짜 */
  approvedLeave: readonly string[];
  /** 같은 직원의 다른 활성 보상반차 날짜(수정 중인 행은 빼 둔다) */
  otherCompensatory: readonly string[];
}

export interface CompCheck {
  ok: boolean;
  reasons: string[];
  /** 그 주 월요일. 월~금이 아니면 null */
  weekStart: string | null;
}

/** 사후 충돌 문구(공휴일·휴진·승인 연차). 대상 여부·주 1회는 넣지 않는다. */
export function compensatoryConflictReasons(facts: Pick<CompWeekFacts, 'date' | 'holidays' | 'closures' | 'approvedLeave'>): string[] {
  const date = d(facts.date);
  if (!isMonFri(date)) return [];
  const monday = weekMonday(date);
  const reasons: string[] = [];
  if (facts.holidays.some((x) => inWeek(x, monday))) reasons.push(COMP_REASON.holiday);
  if (facts.closures.some((x) => inWeek(x, monday))) reasons.push(COMP_REASON.closure);
  if (facts.approvedLeave.some((x) => inWeek(x, monday))) reasons.push(COMP_REASON.ownLeave);
  return reasons;
}

/** 입력 자격. 통과해도 연차 잔여에서는 빼지 않는다. */
export function checkCompensatoryEligibility(facts: CompWeekFacts): CompCheck {
  const reasons: string[] = [];
  if (!facts.eligible) reasons.push(COMP_REASON.ineligible);
  const date = d(facts.date);
  if (!isMonFri(date)) {
    reasons.push(COMP_REASON.notWeekday);
    return { ok: false, reasons, weekStart: null };
  }
  const monday = weekMonday(date);
  reasons.push(...compensatoryConflictReasons(facts));
  if (facts.otherCompensatory.some((x) => inWeek(x, monday))) reasons.push(COMP_REASON.already);
  return { ok: reasons.length === 0, reasons, weekStart: monday.toString() };
}
