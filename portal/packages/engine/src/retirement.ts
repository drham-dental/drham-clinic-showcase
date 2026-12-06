// 퇴직 정산 지급 기한 (Q14 결정 완료, 원장 확정 2026-10-21).
//
// 기본값: 퇴직일로부터 14일 이내 지급(근로기준법 제36조, 근로자퇴직급여 보장법 제9조).
// 특별한 사정이 있으면 당사자 합의로 기일을 연장할 수 있다(두 조문 단서) — 연장 합의는 원장이 따로 기록한다.
// 프로그램은 기한이 다가오면 원장 홈에 알림만 띄운다(지급 자체는 처리하지 않음).
import { addDays, daysInclusive, isBefore, type PlainDate } from './dates.ts';

/** 지급 기한 일수 */
export const SETTLEMENT_PAYMENT_DAYS = 14;
/** 기한 며칠 전부터 원장 홈에 알릴지 */
export const SETTLEMENT_ALERT_DAYS = 7;

/** 지급 기한: 퇴직일을 첫날로 세어 14일째(늦어도 이날까지 지급) */
export function settlementDueDate(retirementDate: PlainDate): PlainDate {
  return addDays(retirementDate, SETTLEMENT_PAYMENT_DAYS - 1);
}

/** 오늘 기준 기한까지 남은 날(0 = 오늘이 기한). 알림 기간이 아니면 null */
export function settlementAlertDays(retirementDate: PlainDate, today: PlainDate): number | null {
  const due = settlementDueDate(retirementDate);
  if (isBefore(due, today) || isBefore(today, retirementDate)) return null;
  const left = daysInclusive(today, due) - 1;
  return left <= SETTLEMENT_ALERT_DAYS ? left : null;
}
