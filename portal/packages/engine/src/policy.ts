// 잠정 규칙과 확인 질문.
//
// 법령 해석이 확정되지 않은 곳은 엔진이 '추측으로 확정'하지 않는다.
// - 계산은 해야 하므로, 근로자에게 불리하지 않은 쪽(법 위반 위험이 없는 쪽)을 잠정값으로 쓰고
// - 그 결과에는 needsReview(원장 확인 필요)와 질문 번호를 붙인다.
// 질문 원문과 선택지는 docs/questions.md에 있다. 답이 정해지면 이 파일만 고친다.

export type QuestionId =
  | 'Q1'
  | 'Q2'
  | 'Q3'
  | 'Q4'
  | 'Q5'
  | 'Q6'
  | 'Q7'
  | 'Q8'
  | 'Q9'
  | 'Q10'
  | 'Q11'
  | 'Q12'
  | 'Q13'
  | 'Q14'
  | 'Q15'
  | 'Q16'
  | 'Q17'
  | 'Q18'
  | 'Q19';

export const QUESTIONS: Record<QuestionId, string> = {
  Q1: '단시간근로자 월 개근분의 "1시간 미만은 1시간" 적용 단위(설정값)',
  Q2: '휴게 기본값 공제의 경계 구간(결정: 근로자 유리 + 원장 확인 유지)',
  Q3: '휴게 미사용 요청한 날 실근로가 4시간을 넘은 경우(해결: 정확히 240분)',
  Q4: '요일별 근무시간이 다른 알바의 1일 기준(결정 K)',
  Q5: '무급휴직 비례 감액의 가산 포함 여부와 소수점(결정 H)',
  Q6: '월말(29~31일) 입사자의 기간 계산',
  Q7: '소정근로일에서 제외되는 휴직이 낀 달의 개근 판정',
  Q8: '연차 사용일 출근 간주, 지각·조퇴 비결근',
  Q9: '출근율 80% 미만인 해의 월 개근 연차 발생 시점',
  Q10: '1년 중간에 근로조건이 바뀐 경우의 비례 계산',
  Q11: '아직 발생하지 않은 연차를 미리 쓰는 신청',
  Q12: '2024.10.22. 이전에 시작한 육아기·임신기 근로시간 단축',
  Q13: '제62조로 연차 대체한 휴무일의 출근율 처리',
  Q14: '퇴직 정산 지급 기한 — 결정 완료(2026-10-21): 퇴직일로부터 14일 이내, 합의 시 연장 가능, 기한 임박 알림만',
  Q15: '반차 차감 시 1일 소정근로시간이 홀수 분인 경우',
  Q16: "알바 연차: 화면만 숨기고 계산은 계속할지(Design v4) — 판단 기준은 확정: 계약상 주 40시간 미만",
  Q17: '하루에 세 번째 출퇴근 스캔',
  Q18: 'QR 카드 다시 인쇄 = 재발급(기존 카드 무효)',
  Q19: 'PIN 출퇴근 — 결정 완료(2026-10-21): 이유와 관계없이 모두 원장 확인 대기',
};

/** 화면·결과표에 붙이는 '원장 확인 필요' 사유 문구. */
export function reviewReason(q: QuestionId, detail?: string): string {
  return detail ? `${q} ${QUESTIONS[q]} — ${detail}` : `${q} ${QUESTIONS[q]}`;
}

/** 엔진이 쓰는 잠정 규칙. 원장 결정이 나면 여기 값을 바꾼다. */
export const PROVISIONAL = {
  /**
   * Q4. 요일별 시간이 다른 직원의 연차 차감: 그날의 소정근로시간만큼(Concept 권고안, legal-check 추가 확인 Q1-4).
   * 화면의 '1일' 환산은 주 소정근로시간 ÷ 근무일 수(평균)로 하고 원장 확인 표시.
   */
  dayDeduction: 'scheduled-that-day' as const,
};

/**
 * 1년 미만 1개월 개근분의 '1시간 미만은 1시간' 적용 방식 (legal-check 추가 확인 Q1, docs/questions.md Q1).
 * - per_grant: 발생할 때마다 올림 (기본, 예: 3.6 → 4시간 × 11회 = 44시간)
 * - cumulative: 누적 합계로 올림 (예: 3.6 × 11 = 39.6 → 40시간). 각 달 발생분 = 올림(누적) − 올림(직전 누적)
 * 1년 발생분(15일 + 가산)은 어느 쪽이든 그 합계 일수에 대해 한 번 올린다.
 */
export type MonthlyRounding = 'per_grant' | 'cumulative';

/** 엔진 설정. 설정 화면·DB의 키 이름은 SETTING_KEYS. */
export interface EngineSettings {
  /** 통상 근로자 주 소정근로시간(분). 기본 40시간. */
  normalWeeklyMinutes: number;
  /** 통상 근로자 1일 소정근로시간(분). 기본 8시간. */
  normalDailyMinutes: number;
  /** 주 시작 요일. 1=월 … 7=일. 기본 월요일. */
  weekStartsOn: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  /**
   * 알바(단시간 근로자) 연차 계산을 켤지 (ToDo 맨 위 결정 2026-10-19).
   * 1차 버전은 false: 알바는 출퇴근·주간 근무시간 집계만 하고 연차는 계산·표시하지 않는다.
   * 비례 연차 로직은 엔진에 그대로 있고, true로 바꾸면 입사일부터 다시 계산된다(따라잡기).
   */
  parttimeLeaveEnabled: boolean;
  /** 1년 미만 월 개근분의 올림 방식. 기본 per_grant. */
  parttimeMonthlyRounding: MonthlyRounding;
}

export const DEFAULT_SETTINGS: EngineSettings = {
  normalWeeklyMinutes: 40 * 60,
  normalDailyMinutes: 8 * 60,
  weekStartsOn: 1,
  parttimeLeaveEnabled: false,
  parttimeMonthlyRounding: 'per_grant',
};

/** 설정 화면·DB(core 설정 표)에서 쓰는 키 이름. */
export const SETTING_KEYS: Record<keyof EngineSettings, string> = {
  normalWeeklyMinutes: 'normal_weekly_minutes',
  normalDailyMinutes: 'normal_daily_minutes',
  weekStartsOn: 'week_starts_on',
  parttimeLeaveEnabled: 'parttime_leave_enabled',
  parttimeMonthlyRounding: 'parttime_monthly_rounding',
};

/** 주 15시간(분). 이 미만이면 연차 미적용 (제18조 제3항). */
export const FIFTEEN_HOURS = 15 * 60;
/** 단시간 비례식의 '× 8시간' (령 별표2). 설정과 무관한 법정 상수. */
export const ANNEX2_DAY_MINUTES = 8 * 60;
