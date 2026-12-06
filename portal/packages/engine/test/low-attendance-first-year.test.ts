// 리뷰 수정 1차 PR-5: 입사 첫해 출근율 80% 미만 — 계산은 그대로, 고용노동부 해석과 같은지 시험으로 못 박는다.
// 근거: 근로기준법 제60조 제1·2·4·7항(시행 2026.10.8. 법률 제21533호),
//       고용노동부 「1년 미만 근로자 등에 대한 연차휴가 보장 확대 관련 개정 근로기준법 설명자료」(2018.5.) 4~5쪽:
//       입사 1년 출근율 80% 미만 → 2년차 휴가 = 1년차 개근 월수 × 1일, 1년차 월 개근 휴가도 별도(예: 1~5월 개근 → 5일 + 5일 = 10일).
// 가짜 직원(김하나·이두리)만. 기존 시험은 바꾸지 않는다.
import { describe, expect, it } from 'vitest';
import { monthPeriod, promotionClause } from '../src/accrual.ts';
import { addDays, d } from '../src/dates.ts';
import { citations, LEGAL_REFS } from '../src/legalRefs.ts';
import { computeLeave } from '../src/ledger.ts';
import { exception, makeInput } from './helpers.ts';

const HIRE = '2025-03-02';
const DAY = 480; // 정규직 하루 8시간(분)

describe('노동부 예시: 1~5월 개근, 나머지 달 결근 → 5일 + 5일 = 10일', () => {
  // 6번째 달 첫날(2025-08-02)부터 1년이 끝나는 날(2026-03-01)까지 결근
  const input = makeInput({ id: 'kim-hana', hire: HIRE, exceptions: [exception('2025-08-02', '2026-03-01', 'absence')] });
  const r = computeLeave(input, d('2026-03-02'));
  const monthly = r.events.filter((e) => e.kind === 'grant_monthly');
  const low = r.events.filter((e) => e.kind === 'grant_low_attendance');

  it('1년차 월 개근 5건(개근한 1~5개월째 다음 날마다 1일)', () => {
    expect(monthly.map((e) => e.date.toString())).toEqual(['2025-04-02', '2025-05-02', '2025-06-02', '2025-07-02', '2025-08-02']);
    expect(monthly.every((e) => e.minutes === DAY)).toBe(true);
  });

  it('1년 시점(2026-03-02) 출근율 80% 미만 → grant_low_attendance 5일. 1년차 월 개근분과 별도', () => {
    expect(low).toHaveLength(1);
    expect(low[0]!.date.toString()).toBe('2026-03-02');
    expect(low[0]!.minutes).toBe(5 * DAY);
    expect(r.events.some((e) => e.kind === 'grant_annual')).toBe(false);
    // 발생 합계 10일
    const granted = [...monthly, ...low].reduce((n, e) => n + e.minutes, 0);
    expect(granted).toBe(10 * DAY);
  });

  it('설명 문구와 근거에 "1년차 월 개근 연차와 별도"·노동부 설명자료가 보인다', () => {
    const g = low[0]!;
    expect(g.explanation).toContain('1년차에 받은 월 개근 연차와 별도');
    expect(g.legalRefs).toContain('MOEL_2018_GUIDE');
    expect(g.legalRefs).toContain('ART60_2');
    const cites = citations(g.legalRefs, g.date);
    expect(cites).toContain('근로기준법 제60조 제2항');
    expect(cites.join()).toContain('1년 미만 근로자 등에 대한 연차휴가 보장 확대 관련 개정 근로기준법 설명자료');
    expect(cites.join()).toContain('4~5쪽');
    expect(LEGAL_REFS.MOEL_2018_GUIDE.title).toContain('별도');
  });

  it('이 몫의 만료는 발생일 + 1년(2027-03-01까지 쓸 수 있음), 제61조 제1항 촉진 대상', () => {
    const g = low[0]!;
    // 마지막 사용 가능일 = 발생일 + 1년 − 1일(2027-03-01), 그다음 날 소멸
    expect(g.expiresOn!.toString()).toBe('2027-03-01');
    expect(addDays(g.expiresOn!, 1).toString()).toBe('2027-03-02');
    expect(computeLeave(input, d('2027-03-01')).events.some((e) => e.key === `${g.key}|expire`)).toBe(false);
    const exp = computeLeave(input, d('2027-03-02')).events.find((e) => e.key === `${g.key}|expire`)!;
    expect(exp).toMatchObject({ kind: 'expire_payable', minutes: -5 * DAY });
    expect(exp.date.toString()).toBe('2027-03-02');
    expect(exp.allocations).toEqual([{ grantKey: g.key, minutes: 5 * DAY }]);
    expect(promotionClause('grant_low_attendance')).toBe('ART61_1');
    expect(promotionClause('grant_monthly')).toBe('ART61_2');
    expect(promotionClause('grant_annual')).toBe('ART61_1');
  });

  it('촉진을 마친 이 몫은 소멸 때 수당 대상이 아니다(expire_promoted), 안 마쳤으면 수당 대상(expire_payable)', () => {
    const key = low[0]!.key;
    expect(key).toBe('kim-hana|grant_low_attendance|2025-03-02');
    const promoted = computeLeave(makeInput({ id: 'kim-hana', hire: HIRE, exceptions: input.exceptions as never, promoted: [key] }), d('2027-03-02'));
    const pm = promoted.events.find((e) => e.key === `${key}|expire`)!;
    expect(pm).toMatchObject({ kind: 'expire_promoted', minutes: -5 * DAY });
    expect(pm.explanation).toContain('사용 촉진을 마쳐 수당 대상 아님');
  });
});

describe('12번째 달 개근 포함: 1~11개월 중 7개월 개근 + 12번째 달 개근 → 1년 시점 8일', () => {
  // 2·4·6·8번째 달 전체 결근(출근율 80% 미만), 나머지 개근
  const absent = [2, 4, 6, 8].map((m) => monthPeriod(d(HIRE), m).range);
  const input = makeInput({ id: 'lee-duri', hire: HIRE, exceptions: absent.map((rg) => exception(rg.start, rg.end, 'absence')) });
  const r = computeLeave(input, d('2026-03-02'));

  it('1년차 월 개근은 11개월 중 개근한 7개월만(12번째 달은 월 개근 연차가 생기지 않음)', () => {
    const monthly = r.events.filter((e) => e.kind === 'grant_monthly');
    expect(monthly).toHaveLength(7);
    expect(monthly.reduce((n, e) => n + e.minutes, 0)).toBe(7 * DAY);
  });

  it('1년 시점 개근 월수는 12번째 달까지 세어 8일', () => {
    const low = r.events.filter((e) => e.kind === 'grant_low_attendance');
    expect(low).toHaveLength(1);
    expect(low[0]!.minutes).toBe(8 * DAY);
    expect(low[0]!.explanation).toMatch(/개근한 8개월 × 1일/);
    expect(low[0]!.explanation).toContain('별도');
  });
});
