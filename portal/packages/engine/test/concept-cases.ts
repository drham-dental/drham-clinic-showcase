// Concept.md §11.1 T1~T17 (+ 계산 부분이 엔진에 있는 S11~S13, S15) 정답 목록.
// 자동 테스트(concept-cases.test.ts)와 결과표 생성(scripts/report.ts)이 이 파일 하나를 같이 쓴다.
// 모든 직원은 가짜다(직원 ID만 있고 이름 없음).
import { checkRequest, computeLeave } from '../src/ledger.ts';
import { checkFifteenHours, computeWorkDay, isRestWaiverEligible } from '../src/hours.ts';
import { runDailyJob } from '../src/catchup.ts';
import { addDays, d, dt, eachDay, type PlainDate } from '../src/dates.ts';
import { daysText } from '../src/format.ts';
import { KIND_LABEL, type LeaveResult, type LedgerEvent, type LedgerKind } from '../src/types.ts';
import {
  calendarWithScheduledDays,
  countScheduled,
  exception,
  makeInput,
  partTime,
  rangeCoveringScheduledDays,
  regular,
  use,
} from './helpers.ts';
import { yearPeriod } from '../src/accrual.ts';
import { makeCalendar } from '../src/schedule.ts';

export interface CaseResult {
  /** 결과표에 쓰는 사람용 실제값 */
  actual: string;
  /** 기계 비교용 기대값·실제값 (같으면 통과) */
  expectedValue: unknown;
  actualValue: unknown;
  notes?: string[];
}

export interface ConceptCase {
  id: string;
  group: 'T' | 'S';
  title: string;
  /** Concept §11의 기대 결과 문구 그대로 */
  expected: string;
  basis: string;
  evaluate: () => CaseResult;
}

const DAY = 480;
const days = (m: number) => m / DAY;
const ofKind = (r: LeaveResult, ...kinds: LedgerKind[]) => r.events.filter((e) => kinds.includes(e.kind));
const dates = (es: LedgerEvent[]) => es.map((e) => e.date.toString());
const sum = (es: LedgerEvent[]) => es.reduce((s, e) => s + e.minutes, 0);
const labels = (es: LedgerEvent[]) => [...new Set(es.map((e) => KIND_LABEL[e.kind]))].join('+');
const reviewNotes = (es: LedgerEvent[]) => [...new Set(es.flatMap((e) => e.reviewReasons))];

const HIRE = '2025-03-02';
/** T3에서 1년 미만 연차 8일을 쓴 날(모두 수요일, 각 발생 이후) */
const T3_USES = ['2025-05-07', '2025-06-11', '2025-07-09', '2025-08-13', '2025-09-10', '2025-10-15', '2025-11-12', '2025-12-10'];

/** 주 3일 × 6시간 알바(월·수·금). */
const pt18 = () => partTime(HIRE, [1, 3, 5], 360);

export const CONCEPT_CASES: ConceptCase[] = [
  {
    id: 'T1',
    group: 'T',
    title: '정규직, 2025/3/2 입사, 결근 없음',
    expected: '2025/4/2부터 매월 2일에 1일씩, 2026/2/2까지 누적 11일. 12번째는 없음',
    basis: '제60조 제2항',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE }), d('2026-03-02'));
      const monthly = ofKind(r, 'grant_monthly');
      const expectedDates = Array.from({ length: 11 }, (_, i) => d('2025-04-02').add({ months: i }).toString());
      return {
        actual: `${dates(monthly)[0]} ~ ${dates(monthly).at(-1)} 매월 2일, ${monthly.length}회 누적 ${days(sum(monthly))}일. 2026/3/2에는 월 발생 없음(1년 발생만)`,
        expectedValue: { dates: expectedDates, total: 11 },
        actualValue: { dates: dates(monthly), total: days(sum(monthly)) },
      };
    },
  },
  {
    id: 'T2',
    group: 'T',
    title: 'T1과 같고 2025/6/2~7/1 사이 결근 1일',
    expected: '2025/7/2 발생분 없음 → 1년 미만 연차 최대 10일',
    basis: '제60조 제2항',
    evaluate: () => {
      const r = computeLeave(
        makeInput({ hire: HIRE, exceptions: [exception('2025-06-10', '2025-06-10', 'absence')] }),
        d('2026-03-01'),
      );
      const monthly = ofKind(r, 'grant_monthly');
      const has0702 = dates(monthly).includes('2025-07-02');
      return {
        actual: `2025/6/10 결근 → 7/2 발생 ${has0702 ? '있음' : '없음'}, 1년 미만 누적 ${days(sum(monthly))}일`,
        expectedValue: { has0702: false, total: 10 },
        actualValue: { has0702, total: days(sum(monthly)) },
      };
    },
  },
  {
    id: 'T3',
    group: 'T',
    title: 'T1 직원이 1년 미만 연차 3일을 쓰지 않음',
    expected: '2026/3/1 종료로 사용권 소멸. 촉진 기록이 없으면 "소멸(수당 대상) 3일"',
    basis: '제60조 제7항(→제8항), 제61조',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE, usages: T3_USES.map((x) => use(x)) }), d('2026-03-02'));
      const lastUsable = [...new Set(ofKind(r, 'grant_monthly').map((e) => e.expiresOn!.toString()))];
      const expired = ofKind(r, 'expire_payable', 'expire_promoted');
      const kinds = [...new Set(expired.map((e) => e.kind))];
      return {
        actual: `8일 사용, 사용 가능 마지막 날 ${lastUsable.join(',')}, ${expired[0]?.date}에 '${labels(expired)}' ${days(-sum(expired))}일`,
        expectedValue: { lastUsable: ['2026-03-01'], kinds: ['expire_payable'], days: 3 },
        actualValue: { lastUsable, kinds, days: days(-sum(expired)) },
        notes: ['촉진 완료로 표시하면 "소멸(촉진 완료)"로 바뀌고 수당 대상에서 빠짐(별도 테스트)'],
      };
    },
  },
  {
    id: 'T4',
    group: 'T',
    title: 'T1 직원의 근속 진행',
    expected: '2026/3/2 15일, 2027/3/2 15일, 2028/3/2 16일, 2030/3/2 17일, 2046/3/2 25일(이후 고정)',
    basis: '제60조 제1·4항',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE }), d('2050-03-02'));
      const byDate = new Map<string, number>();
      for (const e of ofKind(r, 'grant_annual', 'grant_bonus')) byDate.set(e.date.toString(), (byDate.get(e.date.toString()) ?? 0) + days(e.minutes));
      const pick = ['2026-03-02', '2027-03-02', '2028-03-02', '2030-03-02', '2046-03-02', '2047-03-02', '2050-03-02'];
      const actualValue = Object.fromEntries(pick.map((x) => [x, byDate.get(x) ?? 0]));
      return {
        actual: pick.map((x) => `${x.slice(0, 4)}/3/2 ${byDate.get(x)}일`).join(', '),
        expectedValue: {
          '2026-03-02': 15,
          '2027-03-02': 15,
          '2028-03-02': 16,
          '2030-03-02': 17,
          '2046-03-02': 25,
          '2047-03-02': 25,
          '2050-03-02': 25,
        },
        actualValue,
      };
    },
  },
  {
    id: 'T5',
    group: 'T',
    title: '2025/3/2 입사, 마지막 근무일 2026/3/1',
    expected: '15일 미발생, 정산 대상은 1년 미만분(최대 11일)만',
    basis: '2021다227100, 임금근로시간과-2861',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE, last: '2026-03-01' }), d('2026-03-15'));
      const annual = ofKind(r, 'grant_annual');
      const payable = r.payable.expiredMinutes + r.payable.settlementMinutes;
      return {
        actual: `1년 발생 ${annual.length}건(${r.nonGrants.find((n) => n.basis === 'annual')?.reason ?? ''}), 수당 대상 ${days(payable)}일`,
        expectedValue: { annual: 0, payableDays: 11 },
        actualValue: { annual: annual.length, payableDays: days(payable) },
      };
    },
  },
  {
    id: 'T6',
    group: 'T',
    title: '2025/3/2 입사, 마지막 근무일 2026/3/2',
    expected: '2026/3/2에 15일 발생 → 미사용분 수당 정산 대상',
    basis: '2021다227100, 임금근로시간과-2861',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE, last: '2026-03-02' }), d('2026-03-15'));
      const annual = ofKind(r, 'grant_annual');
      return {
        actual:
          `${annual[0]?.date ?? '-'} ${days(sum(annual))}일 발생 → 퇴직 정산(수당 대상) ${days(r.payable.settlementMinutes)}일` +
          ` (1년 미만분 소멸 수당 ${days(r.payable.expiredMinutes)}일 포함 총 ${days(r.payable.settlementMinutes + r.payable.expiredMinutes)}일)`,
        expectedValue: { date: '2026-03-02', granted: 15, settled: 15 },
        actualValue: { date: annual[0]?.date.toString(), granted: days(sum(annual)), settled: days(r.payable.settlementMinutes) },
      };
    },
  },
  {
    id: 'T7',
    group: 'T',
    title: '입사 2025/3/2, 마지막 근무일 2025/4/1',
    expected: '1개월 개근했지만 다음 날 재직하지 않으므로 0일',
    basis: '임금근로시간과-2861',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE, last: '2025-04-01' }), d('2025-05-01'));
      const granted = r.events.filter((e) => e.minutes > 0);
      return {
        actual: `발생 ${days(sum(granted))}일 — ${r.nonGrants[0]?.reason ?? ''}`,
        expectedValue: 0,
        actualValue: days(sum(granted)),
      };
    },
  },
  {
    id: 'T8',
    group: 'T',
    title: '정규직, 근속 2년차 1년간 출근율 79%',
    expected: '다음 해 15일이 아니라 그 1년 중 개근한 달 수만큼 1일씩',
    basis: '제60조 제2항',
    evaluate: () => {
      const terms = [regular(HIRE)];
      const cal = makeCalendar();
      const year2 = yearPeriod(d(HIRE), 2).range;
      const scheduled = countScheduled(terms, cal, year2);
      const absent = Math.floor(scheduled * 0.21); // 출근율 79.x%
      const ab = rangeCoveringScheduledDays(terms, cal, year2.start, absent);
      const r = computeLeave(makeInput({ hire: HIRE, exceptions: [exception(ab.start, ab.end, 'absence')] }), d('2027-03-02'));
      const low = ofKind(r, 'grant_low_attendance');
      const annual = ofKind(r, 'grant_annual').filter((e) => e.date.toString() === '2027-03-02');
      const rate = Math.floor(((scheduled - absent) / scheduled) * 1000) / 10;
      return {
        actual: `2년차 출근율 ${rate}%(${scheduled - absent}/${scheduled}일, 결근 ${ab.start}~${ab.end}) → 15일 ${annual.length ? '발생' : '없음'}, 개근 ${days(sum(low))}개월 × 1일 = ${days(sum(low))}일`,
        expectedValue: { annual15: 0, days: 9, below80: true },
        actualValue: { annual15: annual.length, days: days(sum(low)), below80: rate < 80 && rate >= 79 },
        notes: reviewNotes(low),
      };
    },
  },
  {
    id: 'T9',
    group: 'T',
    title: '정규직, 연간 소정근로일 250일 중 무급휴직 100일, 나머지 출근율 80% 이상',
    expected: "남은 150일(60%) < 80% → 15 × 150 ÷ 250 = 9일, '원장 확인 필요' 표시",
    basis: '임금근로시간과-1736',
    evaluate: () => unpaidLeaveCase(100),
  },
  {
    id: 'T10',
    group: 'T',
    title: '정규직, 연간 소정근로일 250일 중 무급휴직 30일, 나머지 출근율 80% 이상',
    expected: '남은 220일(88%) ≥ 80% → 15일 그대로',
    basis: '임금근로시간과-1736',
    evaluate: () => unpaidLeaveCase(30),
  },
  {
    id: 'T11',
    group: 'T',
    title: '육아휴직 6개월 사용한 해',
    expected: '출근으로 보고 계산 → 80% 이상이면 15일 이상 정상 발생',
    basis: '제60조 제6항(→제7항) 제3호',
    evaluate: () => {
      const r = computeLeave(
        makeInput({ hire: HIRE, exceptions: [exception('2026-03-02', '2026-09-01', 'parental_leave')] }),
        d('2027-03-02'),
      );
      const g = r.events.filter((e) => e.date.toString() === '2027-03-02' && e.minutes > 0);
      return {
        actual: `2026/3/2~9/1 육아휴직(출근 간주) → 2027/3/2 '${labels(g)}' ${days(sum(g))}일`,
        expectedValue: { kinds: ['grant_annual'], days: 15 },
        actualValue: { kinds: g.map((e) => e.kind), days: days(sum(g)) },
      };
    },
  },
  {
    id: 'T12',
    group: 'T',
    title: '알바 주 3일 × 6시간(주 18시간), 1년 80% 이상',
    expected: '15 × 18/40 × 8 = 54시간(그 직원 기준 9일)',
    basis: '제18조, 령 별표2',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE, terms: [pt18()] }), d('2026-03-02'));
      const g = ofKind(r, 'grant_annual');
      const text = daysText(sum(g), r.dayBasis!.minutes).text;
      return {
        actual: `${g[0]?.date} ${text} — ${g[0]?.explanation.split('→ 기본 ')[1] ?? ''}`,
        expectedValue: { minutes: 54 * 60, text: '9일(54시간)' },
        actualValue: { minutes: sum(g), text },
      };
    },
  },
  {
    id: 'T13',
    group: 'T',
    title: 'T12 알바의 입사 1년 미만 1개월 개근',
    expected: '1 × 18/40 × 8 = 3.6 → 4시간(1시간 미만은 1시간)',
    basis: '령 별표2',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE, terms: [pt18()] }), d('2025-04-02'));
      const g = ofKind(r, 'grant_monthly')[0];
      return {
        actual: `${g?.date} ${(g?.minutes ?? 0) / 60}시간 — ${g?.explanation.split('개근 → ')[1] ?? ''}`,
        expectedValue: 240,
        actualValue: g?.minutes,
        notes: ['월 개근분 올림 방식은 설정 parttime_monthly_rounding(기본: 발생할 때마다, legal-check 추가 확인 Q1 권장). 합계 올림으로 바꾸면 11개월 44시간 → 40시간'],
      };
    },
  },
  {
    id: 'T14',
    group: 'T',
    title: 'T13의 4시간 잔여로 신청',
    expected: '종일(6시간)은 불가, 반차(3시간)는 가능 → 잔여 1시간 누적',
    basis: 'Concept §4.6',
    evaluate: () => {
      const input = makeInput({ hire: HIRE, terms: [pt18()] });
      const today = d('2025-04-02');
      const full = checkRequest(input, today, [use('2025-04-07', 'full', 'req-full')]);
      const half = checkRequest(input, today, [use('2025-04-07', 'half_am', 'req-half')]);
      return {
        actual: `종일 ${full.ok ? '가능' : '불가'}(${full.reasons[0] ?? ''}) / 반차 ${half.ok ? '가능' : '불가'} → 신청 후 잔여 ${half.availableAfterMinutes / 60}시간`,
        expectedValue: { full: false, half: true, left: 60 },
        actualValue: { full: full.ok, half: half.ok, left: half.availableAfterMinutes },
      };
    },
  },
  {
    id: 'T15',
    group: 'T',
    title: '알바 주 2일 × 7시간(주 14시간)',
    expected: '연차 0. 실근로 4주 평균이 15시간 이상이면 "계약 재검토" 경고',
    basis: '제18조 제3항',
    evaluate: () => {
      const term = partTime(HIRE, [2, 4], 420);
      const r = computeLeave(makeInput({ hire: HIRE, terms: [term] }), d('2026-03-02'));
      const granted = sum(r.events.filter((e) => e.minutes > 0));
      const mapOf = (perDay: number) => {
        const m = new Map<string, number>();
        for (const x of eachDay(d('2026-02-02'), d('2026-03-01'))) if (x.dayOfWeek === 2 || x.dayOfWeek === 4) m.set(x.toString(), perDay);
        return m;
      };
      const over = checkFifteenHours(term, mapOf(480), d('2026-03-01'));
      const under = checkFifteenHours(term, mapOf(420), d('2026-03-01'));
      return {
        actual: `연차 ${granted}분, 실근로 평균 주 ${over.actualAverageMinutes / 60}시간 → 경고 ${over.contractReviewWarning ? '표시' : '없음'} / 주 ${under.actualAverageMinutes / 60}시간 → 경고 ${under.contractReviewWarning ? '표시' : '없음'}`,
        expectedValue: { granted: 0, warnOver: true, warnUnder: false },
        actualValue: { granted, warnOver: over.contractReviewWarning, warnUnder: under.contractReviewWarning },
      };
    },
  },
  {
    id: 'T16',
    group: 'T',
    title: '정규직 반차 1회',
    expected: '4시간 차감, 잔여 0.5일 감소',
    basis: '병원 규칙',
    evaluate: () => {
      const asOf = d('2025-04-30');
      const before = computeLeave(makeInput({ hire: HIRE }), asOf);
      const after = computeLeave(makeInput({ hire: HIRE, usages: [use('2025-04-07', 'half_pm')] }), asOf);
      const used = -sum(ofKind(after, 'use'));
      return {
        actual: `${used / 60}시간 차감, 잔여 ${days(before.remainingMinutes)}일 → ${days(after.remainingMinutes)}일(${days(before.remainingMinutes - after.remainingMinutes)}일 감소)`,
        expectedValue: { used: 240, drop: 0.5 },
        actualValue: { used, drop: days(before.remainingMinutes - after.remainingMinutes) },
      };
    },
  },
  {
    id: 'T17',
    group: 'T',
    title: '1일 6시간 알바 반차 1회',
    expected: '3시간 차감',
    basis: '결정 ④',
    evaluate: () => {
      const r = computeLeave(makeInput({ hire: HIRE, terms: [pt18()], usages: [use('2025-04-07', 'half_am')] }), d('2025-04-30'));
      const used = -sum(ofKind(r, 'use'));
      return { actual: `${used / 60}시간 차감`, expectedValue: 180, actualValue: used };
    },
  },
  // ── S: 신청·근태 중 엔진이 계산하는 부분 ──
  {
    id: 'S11',
    group: 'S',
    title: '2026/12/10 이후, 그날 소정 4시간 알바가 출근 시 휴게 미사용 요청 선택',
    expected: '요청 기록 저장. 4시간 근무·휴게 0이어도 경고 없음',
    basis: '제54조 제1항 단서',
    evaluate: () => {
      const day = computeWorkDay(
        { date: d('2026-12-10'), clockIn: dt('2026-12-10T13:00'), clockOut: dt('2026-12-10T17:00'), breakMinutes: null, restWaiver: { requestedAt: dt('2026-12-10T13:00'), confirmedBy: 'self_pin' } },
        240,
      );
      return {
        actual: `선택지 ${day.waiverEligible ? '표시' : '없음'}, 요청 ${day.waiverValid ? '유효' : '무효'}, 실근로 ${day.netMinutes / 60}시간·휴게 ${day.breakMinutes}분, 경고 ${day.warnings.length}건`,
        expectedValue: { eligible: true, valid: true, net: 240, warnings: 0 },
        actualValue: { eligible: day.waiverEligible, valid: day.waiverValid, net: day.netMinutes, warnings: day.warnings.length },
      };
    },
  },
  {
    id: 'S12',
    group: 'S',
    title: '2026/12/9 날짜에 같은 상황 / 2026/12/10 이후 6시간 근무일',
    expected: '선택지 표시 안 됨, 휴게 30분 미만이면 경고',
    basis: '제54조 제1항, 법제처 15-0847',
    evaluate: () => {
      const before = isRestWaiverEligible(d('2026-12-09'), 240);
      const sixHourDay = isRestWaiverEligible(d('2026-12-11'), 360);
      const w = computeWorkDay(
        { date: d('2026-12-11'), clockIn: dt('2026-12-11T09:00'), clockOut: dt('2026-12-11T15:15'), breakMinutes: 15, restWaiver: null },
        360,
      );
      const warned = w.warnings.some((x) => x.code === 'insufficient_break');
      return {
        actual: `12/9 4시간일 선택지 ${before ? '표시' : '없음'}, 12/11 6시간일 선택지 ${sixHourDay ? '표시' : '없음'}, 실근로 6시간·휴게 15분 → 경고 ${warned ? '표시' : '없음'}`,
        expectedValue: { before: false, sixHourDay: false, warned: true },
        actualValue: { before, sixHourDay, warned },
      };
    },
  },
  {
    id: 'S13',
    group: 'S',
    title: '2026/12/10 이후 4시간 근무, 휴게 0, 요청 기록 없음',
    expected: '휴게 미부여 경고',
    basis: '제54조 제1항',
    evaluate: () => {
      const w = computeWorkDay(
        { date: d('2026-12-14'), clockIn: dt('2026-12-14T09:00'), clockOut: dt('2026-12-14T13:00'), breakMinutes: 0, restWaiver: null },
        240,
      );
      const warned = w.warnings.some((x) => x.code === 'insufficient_break');
      return {
        actual: `실근로 ${w.netMinutes / 60}시간·휴게 ${w.breakMinutes}분 → 경고 ${warned ? '표시' : '없음'}`,
        expectedValue: true,
        actualValue: warned,
        notes: ['휴게 공제 순서: 실제 기록 → 근무표 휴게 → 법정 최소(legal-check 추가 확인 Q2). 휴게 기록·근무표가 짧으면(0분 포함) 경고, 아무 기록도 없으면 법정 최소를 공제하고 "기본값 공제"로 표시'],
      };
    },
  },
  {
    id: 'S15',
    group: 'S',
    title: '서버가 사흘 꺼졌다 켜짐',
    expected: '그동안 발생할 연차가 빠짐없이, 중복 없이 기록됨',
    basis: 'Concept §5.1-4',
    evaluate: () => {
      const input = makeInput({ hire: HIRE });
      const daily: LedgerEvent[] = [];
      const gap: LedgerEvent[] = [];
      const off = new Set(['2025-05-01', '2025-05-02', '2025-05-03']); // 5/2 발생일이 꺼진 기간에 낌
      for (const x of eachDay(d(HIRE), d('2025-06-30'))) {
        runDailyJob(input, daily, x);
        if (!off.has(x.toString())) runDailyJob(input, gap, x);
      }
      runDailyJob(input, gap, d('2025-06-30')); // 같은 날 두 번 실행
      const keys = (es: LedgerEvent[]) => es.map((e) => e.key);
      const dup = keys(gap).length - new Set(keys(gap)).size;
      const recovered = gap.find((e) => e.date.toString() === '2025-05-02');
      return {
        actual: `꺼짐 5/1~5/3 → 5/4 기동 시 ${recovered ? `${recovered.date} 발생분 보충` : '보충 없음'}, 총 ${gap.length}건(매일 실행 ${daily.length}건과 ${JSON.stringify(keys(gap)) === JSON.stringify(keys(daily)) ? '동일' : '다름'}), 중복 ${dup}건`,
        expectedValue: { same: true, dup: 0, recovered: true },
        actualValue: { same: JSON.stringify(keys(gap).sort()) === JSON.stringify(keys(daily).sort()), dup, recovered: !!recovered },
      };
    },
  },
];

function unpaidLeaveCase(unpaid: number): CaseResult {
  const terms = [regular(HIRE)];
  const year2 = yearPeriod(d(HIRE), 2).range;
  const cal = calendarWithScheduledDays(terms, year2, 250);
  const scheduled = countScheduled(terms, cal, year2);
  const leave = rangeCoveringScheduledDays(terms, cal, year2.start, unpaid);
  const r = computeLeave(
    makeInput({ hire: HIRE, terms, calendar: cal, exceptions: [exception(leave.start, leave.end, 'unpaid_leave')] }),
    addDays(year2.end, 1) as PlainDate,
  );
  const g = r.events.filter((e) => e.date.toString() === '2027-03-02' && e.minutes > 0);
  const review = g.some((e) => e.needsReview);
  return {
    actual: `소정근로일 ${scheduled}일 중 무급휴직 ${unpaid}일 → '${labels(g)}' ${days(sum(g))}일, 원장 확인 ${review ? '표시' : '없음'}`,
    expectedValue: unpaid === 100 ? { days: 9, review: true, scheduled: 250 } : { days: 15, review: false, scheduled: 250 },
    actualValue: { days: days(sum(g)), review, scheduled },
    notes: reviewNotes(g),
  };
}
