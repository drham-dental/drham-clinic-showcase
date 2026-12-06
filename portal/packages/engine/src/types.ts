// 엔진 입력·출력 타입 (Concept 부록 B2-10).
// 입력: 직원, 근로조건 이력, 예외, 신청·사용, 기준일 → 출력: 발생·사용·소멸 기록 + 근거 설명 + needsReview.
import type { AttendanceException } from './attendance.ts';
import type { DateRange, PlainDate } from './dates.ts';
import type { LegalRefId } from './legalRefs.ts';
import type { EngineSettings } from './policy.ts';
import type { WorkCalendar, WorkTerm } from './schedule.ts';

export interface Employee {
  /** 내부 식별자. 이름 같은 개인정보를 넣지 않는다. */
  id: string;
  hireDate: PlainDate;
  /** 마지막 근무일(퇴사 시). 재직 중이면 null. */
  lastWorkDate: PlainDate | null;
}

/** 종일 / 오전 반차 / 오후 반차 (결정 ④). 오전·오후는 표시용이고 차감 시간은 같다. */
export type LeaveUnit = 'full' | 'half_am' | 'half_pm';

/** 연차 사용(승인됨) 또는 신청(대기) 1건 = 하루. */
export interface LeaveUsage {
  id: string;
  date: PlainDate;
  unit: LeaveUnit;
  /** 병원 휴무일 일괄 차감이면 연결된 제62조 합의서 번호 */
  agreementId?: string;
  /**
   * 잔액에서 빼는 기준 날짜(실제 사용일 date는 그대로 둔다). 지난 연차 연도 날짜를 이번 연차 연도 잔액에서
   * 빼기로 한 경우(2026-10-28 원장님 결정, 종이 연차표와 같게) 이번 연차 연도 시작일을 넣는다.
   */
  deductOn?: PlainDate;
  /** 앞당겨 쓴 연차: 잔액이 모자라도 기록하고, 다음에 생기는 연차에서 먼저 뺀다(2026-10-28 원장님 결정) */
  advance?: boolean;
}

/** 도입 시 기초 잔액 (Concept 부록 A). */
export interface OpeningBalance {
  id: string;
  date: PlainDate;
  minutes: number;
  /** 사용 가능한 마지막 날 */
  expiresOn: PlainDate;
}

export interface LeaveInput {
  employee: Employee;
  terms: readonly WorkTerm[];
  calendar: WorkCalendar;
  exceptions?: readonly AttendanceException[];
  /** 승인된 사용(미래 날짜 포함) */
  usages?: readonly LeaveUsage[];
  /** 승인 대기 중인 신청 — 가용 잔액에서 예약 차감 */
  pending?: readonly LeaveUsage[];
  /** 제61조 사용 촉진을 법대로 마친 발생 건의 key → 소멸 시 수당 대상 아님 */
  promotedGrantKeys?: readonly string[];
  opening?: readonly OpeningBalance[];
  /**
   * 도입 기준일(결정 ⑨). 이 날 이전의 발생·사용은 다시 계산하지 않고 기초 잔액(opening)으로 대신한다.
   * 없으면 입사일부터 모두 계산한다.
   */
  ledgerStartDate?: PlainDate;
  /** 연차 없음 직원(예: 일당 페이닥터, 2026-10-28 원장님). 연차를 계산·표시하지 않는다 */
  leaveExempt?: boolean;
  settings?: Partial<EngineSettings>;
}

export type GrantKind =
  | 'opening' // 기초 잔액
  | 'grant_monthly' // 1개월 개근 발생(1년 미만)
  | 'grant_annual' // 1년 발생(기본 15일)
  | 'grant_bonus' // 근속 가산
  | 'grant_low_attendance' // 출근율 80% 미만인 해: 개근한 달마다 1일
  | 'grant_prorated'; // 무급휴직 등으로 비례 감액

export type LedgerKind =
  | GrantKind
  | 'use' // 사용
  | 'expire_payable' // 소멸(수당 대상)
  | 'expire_promoted' // 소멸(촉진 완료, 수당 없음)
  | 'settle_payable'; // 퇴직 정산(수당 대상)

export const KIND_LABEL: Record<LedgerKind, string> = {
  opening: '기초 잔액',
  grant_monthly: '1개월 개근 발생',
  grant_annual: '1년 발생',
  grant_bonus: '근속 가산',
  grant_low_attendance: '출근율 80% 미만: 개근 월 발생',
  grant_prorated: '무급휴직 비례 발생',
  use: '사용',
  expire_payable: '소멸(수당 대상)',
  expire_promoted: '소멸(촉진 완료)',
  settle_payable: '퇴직 정산(수당 대상)',
};

export interface LedgerEvent {
  /** 멱등 키. 같은 키는 통장에 한 번만 기록한다(직원·종류·기준기간). */
  key: string;
  employeeId: string;
  /** 효력 발생일 */
  date: PlainDate;
  kind: LedgerKind;
  /** + 발생, − 사용·소멸·정산 (분) */
  minutes: number;
  /** 발생 건: 사용할 수 있는 마지막 날 */
  expiresOn?: PlainDate;
  /** 발생의 기준 기간(개근한 달, 근속 1년 등) */
  period?: DateRange;
  /** 사용·소멸·정산이 어느 발생 건에서 빠졌는지 */
  allocations?: { grantKey: string; minutes: number }[];
  /** 사용 건 */
  usage?: LeaveUsage;
  legalRefs: LegalRefId[];
  /** '왜 이 숫자인지' 설명 */
  explanation: string;
  needsReview: boolean;
  reviewReasons: string[];
}

/** 발생하지 않은 이유 (화면의 '왜?' 설명용). */
export interface NonGrant {
  period: DateRange;
  /** 발생했을 날짜 */
  date: PlainDate;
  basis: 'monthly' | 'annual';
  reason: string;
  legalRefs: LegalRefId[];
  reviewReasons: string[];
}

export type IssueCode =
  | 'usage_on_non_working_day'
  | 'usage_after_last_work_day'
  | 'usage_exceeds_balance'
  | 'duplicate_usage_date';

export interface EngineIssue {
  code: IssueCode;
  usageId: string;
  message: string;
  /** 잔액이 모자란 분 */
  shortfallMinutes?: number;
}

export interface GrantSnapshot {
  key: string;
  kind: GrantKind;
  date: PlainDate;
  expiresOn: PlainDate;
  minutes: number;
  remainingMinutes: number;
  promoted: boolean;
}

export interface LeaveResult {
  employeeId: string;
  asOf: PlainDate;
  /**
   * active = 연차 계산함. parttime_disabled = 기준일 근로조건이 단시간(주 40시간 미만)이고
   * no_leave = 연차 없음 직원(leaveExempt). parttime_disabled = …
   * 설정 parttime_leave_enabled=false라 연차를 계산·표시하지 않음(ToDo 결정 2026-10-19). 이때 기록·잔액은 모두 비어 있다.
   */
  leaveStatus: 'active' | 'parttime_disabled' | 'no_leave';
  /** 기준일까지의 통장 기록(날짜순) */
  events: LedgerEvent[];
  /** 기준일 이후 날짜의 승인된 사용(예정) */
  scheduledUses: LedgerEvent[];
  nonGrants: NonGrant[];
  grants: GrantSnapshot[];
  /** 통장 잔액 = 기준일까지 기록의 합 */
  balanceMinutes: number;
  /** 승인된 미래 사용 합계 */
  approvedFutureMinutes: number;
  /** 잔여 = 통장 잔액 − 승인된 미래 사용 (Design ②: 대기분은 빼지 않음) */
  remainingMinutes: number;
  /** 승인 대기 합계 */
  pendingMinutes: number;
  /** 신청 가능 = 잔여 − 대기 (Concept §4.1) */
  availableMinutes: number;
  /** 사용하지 않으면 소멸 예정인 것 */
  upcomingExpiries: { grantKey: string; expiresOn: PlainDate; remainingMinutes: number }[];
  /** 다음 발생 예정(앞으로 개근한다고 가정한 추정) */
  nextAccrual: { date: PlainDate; minutes: number; kind: GrantKind } | null;
  /** 수당 대상: 소멸분과 퇴직 정산분 */
  payable: { expiredMinutes: number; settlementMinutes: number };
  /** 기준일 근로조건의 1일 기준(분) — 화면에서 '일'로 바꿀 때 */
  dayBasis: { minutes: number; uniform: boolean } | null;
  needsReview: boolean;
  reviewReasons: string[];
  issues: EngineIssue[];
}
