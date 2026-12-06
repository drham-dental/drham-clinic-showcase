// 근거 조항 표 (ToDo 2.11, Concept 부록 B2-13).
//
// 조항 번호를 코드 곳곳에 적지 않고, 날짜별로 유효한 문구를 이 표에서 찾는다.
// 2027.6.10.(법률 제21784호 시행)에 제60조 제5~7항이 제6~8항으로 바뀌는 것이 자동 반영된다.
// 출처는 docs/legal-check.md(국가법령정보센터 원문 대조)에 있다.
import { d, isBefore, type PlainDate } from './dates.ts';

/** 법률 제21784호 중 제60조·제61조 개정 시행일. */
export const ART60_RENUMBER_DATE = d('2027-06-10');
/** 법률 제21784호 중 제54조(휴게) 단서 시행일. */
export const ART54_PROVISO_DATE = d('2026-12-10');

export type LegalRefId =
  | 'ART18_1'
  | 'ART18_3'
  | 'ANNEX2'
  | 'ART36'
  | 'ART54_1'
  | 'ART54_1_PROVISO'
  | 'MOLEG_15_0847'
  | 'ART60_1'
  | 'ART60_2'
  | 'ART60_4'
  | 'ART60_SPLIT'
  | 'ART60_TIMING'
  | 'ART60_DEEMED'
  | 'ART60_EXPIRY'
  | 'ART60_NO_DISADVANTAGE'
  | 'ART61'
  | 'ART62'
  | 'CIVIL_160'
  | 'SC_2021DA227100'
  | 'MOEL_2861'
  | 'MOEL_1736'
  | 'MOEL_2018_GUIDE'
  | 'RETIREMENT_PAY_9';

interface Version {
  /** 이 날부터 유효(포함). 없으면 처음부터. */
  from?: PlainDate;
  /** 이 날 전까지 유효(미포함). 없으면 계속. */
  until?: PlainDate;
  citation: string;
}

interface LegalRefEntry {
  title: string;
  versions: Version[];
}

const R = ART60_RENUMBER_DATE;

export const LEGAL_REFS: Record<LegalRefId, LegalRefEntry> = {
  ART18_1: { title: '단시간근로자 근로조건은 통상 근로자와의 근로시간 비율로', versions: [{ citation: '근로기준법 제18조 제1항' }] },
  ART18_3: {
    title: '4주 평균 1주 소정근로시간 15시간 미만이면 연차·주휴 미적용',
    versions: [{ citation: '근로기준법 제18조 제3항' }],
  },
  ANNEX2: {
    title: '단시간근로자 연차는 시간 단위, 1시간 미만은 1시간으로 봄',
    versions: [{ citation: '근로기준법 시행령 제9조 및 별표2 제4호 나목' }],
  },
  ART36: { title: '퇴직 시 금품 14일 이내 청산', versions: [{ citation: '근로기준법 제36조' }] },
  ART54_1: { title: '휴게: 4시간 30분 이상, 8시간 1시간 이상', versions: [{ citation: '근로기준법 제54조 제1항' }] },
  ART54_1_PROVISO: {
    title: '근로시간 4시간이고 근로자가 명시적으로 요청하면 휴게 미부여 가능',
    versions: [{ from: ART54_PROVISO_DATE, citation: '근로기준법 제54조 제1항 단서' }],
  },
  MOLEG_15_0847: {
    title: '4시간 이상 8시간 미만 근로일도 30분 이상 휴게',
    versions: [{ citation: '법제처 법령해석 15-0847' }],
  },
  ART60_1: { title: '1년간 80% 이상 출근 시 15일', versions: [{ citation: '근로기준법 제60조 제1항' }] },
  ART60_2: {
    title: '1년 미만 또는 80% 미만 출근: 1개월 개근 시 1일',
    versions: [{ citation: '근로기준법 제60조 제2항' }],
  },
  ART60_4: { title: '3년 이상 근속 가산(2년마다 1일), 25일 한도', versions: [{ citation: '근로기준법 제60조 제4항' }] },
  ART60_SPLIT: {
    title: '대통령령 범위의 분할 청구 시 부여 의무',
    versions: [{ from: R, citation: '근로기준법 제60조 제5항' }],
  },
  ART60_TIMING: {
    title: '청구한 시기에 부여, 막대한 지장 시 시기 변경',
    versions: [
      { until: R, citation: '근로기준법 제60조 제5항' },
      { from: R, citation: '근로기준법 제60조 제6항' },
    ],
  },
  ART60_DEEMED: {
    title: '출근한 것으로 보는 기간(업무상 재해, 출산전후휴가, 육아휴직 등)',
    versions: [
      { until: R, citation: '근로기준법 제60조 제6항' },
      { from: R, citation: '근로기준법 제60조 제7항' },
    ],
  },
  ART60_EXPIRY: {
    title: '1년간(1년 미만분은 최초 1년 근로가 끝날 때까지) 미사용 시 소멸',
    versions: [
      { until: R, citation: '근로기준법 제60조 제7항' },
      { from: R, citation: '근로기준법 제60조 제8항' },
    ],
  },
  ART60_NO_DISADVANTAGE: {
    title: '연차 청구·사용을 이유로 한 불리한 처우 금지',
    versions: [{ from: R, citation: '근로기준법 제60조 제9항' }],
  },
  ART61: {
    title: '연차 사용 촉진(이행 시 미사용 수당 의무 면제)',
    versions: [
      { until: R, citation: '근로기준법 제61조(제60조 제7항 인용)' },
      { from: R, citation: '근로기준법 제61조(제60조 제8항 인용)' },
    ],
  },
  ART62: { title: '근로자대표 서면 합의로 연차 대체', versions: [{ citation: '근로기준법 제62조' }] },
  CIVIL_160: { title: '월·연 단위 기간 계산(해당일 없으면 그 달 말일)', versions: [{ citation: '민법 제160조' }] },
  SC_2021DA227100: {
    title: '연차는 1년 근로를 마친 다음 날 발생, 그 전에 퇴직하면 미발생',
    versions: [{ citation: '대법원 2021.10.14. 선고 2021다227100 판결' }],
  },
  MOEL_2861: {
    title: '1개월 개근 연차도 그 1개월을 마친 다음 날 재직해야 발생',
    versions: [{ citation: '고용노동부 임금근로시간과-2861(2021.12.15.)' }],
  },
  MOEL_1736: {
    title: '무급휴직 등은 소정근로일에서 제외, 남은 일수가 80% 미만이면 비례 감액',
    versions: [{ citation: '고용노동부 임금근로시간과-1736(2021.8.4.)' }],
  },
  MOEL_2018_GUIDE: {
    title: '입사 1년 출근율 80% 미만이면 2년차 연차 = 1년차 개근 월수 × 1일, 1년차에 받은 월 개근 연차와 별도',
    versions: [{ citation: '고용노동부 「1년 미만 근로자 등에 대한 연차휴가 보장 확대 관련 개정 근로기준법 설명자료」(2018.5.) 4~5쪽' }],
  },
  RETIREMENT_PAY_9: {
    title: '퇴직금 14일 이내 지급, 특별한 사정이 있으면 당사자 합의로 연장',
    versions: [{ citation: '근로자퇴직급여 보장법 제9조' }],
  },
};

/**
 * `onDate`에 유효한 조문 표기. 그날 아직 시행 전이거나 이미 없어진 규정이면 null.
 * 예) resolveLegalRef('ART60_EXPIRY', 2027-06-09) → '근로기준법 제60조 제7항'
 *     resolveLegalRef('ART60_EXPIRY', 2027-06-10) → '근로기준법 제60조 제8항'
 */
export function resolveLegalRef(id: LegalRefId, onDate: PlainDate): string | null {
  for (const v of LEGAL_REFS[id].versions) {
    if (v.from && isBefore(onDate, v.from)) continue;
    if (v.until && !isBefore(onDate, v.until)) continue;
    return v.citation;
  }
  return null;
}

/** 여러 근거를 그날 기준 문구로. 시행 전인 것은 뺀다. */
export function citations(ids: readonly LegalRefId[], onDate: PlainDate): string[] {
  return ids.map((id) => resolveLegalRef(id, onDate)).filter((c): c is string => c !== null);
}
