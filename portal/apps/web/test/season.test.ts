import { describe, expect, it } from 'vitest';
import { currentYearStart, displayStart, pastLeaveYears, visibleWhyEvents } from '../src/lib/season';

// 가짜 날짜만 쓴다. 표시 시작일은 '등록일'로 정해지고, 오늘 날짜와 무관(해가 바뀌어도 리셋되지 않음)
describe('잔여 연차 설명 표시 시작일(2026-10-28 원장님)', () => {
  it('입사 1년 미만으로 등록: 입사일부터', () => {
    expect(displayStart('2026-03-03', '2026-10-28')).toEqual({ start: '2026-03-03', trimmed: false });
    expect(displayStart('2025-10-29', '2026-10-28')).toEqual({ start: '2025-10-29', trimmed: false });
  });
  it('오래된 직원: 등록일이 속한 연차 연도 시작(입사 기념일)부터', () => {
    expect(displayStart('2019-01-25', '2026-10-28')).toEqual({ start: '2026-01-25', trimmed: true });
    expect(displayStart('2023-11-01', '2026-10-28')).toEqual({ start: '2025-11-01', trimmed: true });
    expect(displayStart('2025-10-28', '2026-10-28')).toEqual({ start: '2026-10-28', trimmed: true });
  });
  it('다음 연도로 넘어가도 시작 연도 기록이 남는다(시작일 고정)', () => {
    const s = displayStart('2019-01-25', '2026-10-28');
    const events = [
      { date: '2025-01-25', kind: 'grant' }, // 등록 전 연도: 숨김
      { date: '2026-01-25', kind: 'grant' }, // 시작 연도: 계속 보임
      { date: '2026-11-03', kind: 'use' },
      { date: '2027-01-25', kind: 'grant' }, // 다음 연도: 쌓임
    ];
    expect(events.filter((e) => e.date >= s.start).map((e) => e.date)).toEqual(['2026-01-25', '2026-11-03', '2027-01-25']);
  });
  it('등록일 모름: 입사일 기준(전부 보임), 2월 29일 입사는 평년 3월 1일', () => {
    expect(displayStart('2019-01-25', null)).toEqual({ start: '2019-01-25', trimmed: false });
    expect(displayStart('2024-02-29', '2026-10-28')).toEqual({ start: '2026-03-01', trimmed: true });
  });
});

describe('잔여 연차 설명: 기념일 전 날짜로 넣은 사용분(2026-10-29 원장님)', () => {
  // 가짜 데이터: 입사 2020-06-25, 이번 연차 연도 시작 2026-06-25
  const ev = [
    { key: 'a', date: '2026-04-03', deductOn: '2026-06-25' }, // 지난 연도 날짜, 올해에서 차감 → 보임
    { key: 'b', date: '2026-03-01', deductOn: null }, // 시작 전, 차감 없음 → 숨김
    { key: 'c', date: '2026-05-01', deductOn: '2025-06-25' }, // 지난 해에서 차감 → 숨김
    { key: 'd', date: '2026-07-01', deductOn: null }, // 시작 후 → 보임
  ];
  it('이번 연차 연도에서 차감된 기념일 전 사용분은 설명 화면에 남는다', () => {
    expect(visibleWhyEvents(ev, '2026-06-25').map((e) => e.key)).toEqual(['a', 'd']);
  });
  it('시작일이 없으면 모두 보인다', () => {
    expect(visibleWhyEvents(ev, null)).toHaveLength(4);
  });
});

describe('지난 연차 보기(2026-10-29 원장님, 가짜 데이터)', () => {
  // 입사 2020-06-25, 앱 등록 2026-07-01 → 표시 시작 2026-06-25. 오늘 2027-08-01(새 기념일 지남)
  const hire = '2020-06-25';
  const events = [
    { date: '2026-06-25', kind: 'grant_annual', minutes: 7200 },
    { date: '2026-06-25', kind: 'grant_bonus', minutes: 960 },
    { date: '2026-08-03', kind: 'use', minutes: -480 },
    { date: '2027-06-25', kind: 'expire', minutes: -3000 }, // 소멸 줄은 쓰지 않음
    { date: '2027-06-25', kind: 'grant_annual', minutes: 7200 },
  ];
  const req = (id: string, leave_date: string, unit: string, status: string, deduct_on: string | null = null) => ({ id, leave_date, unit, status, deduct_on });
  const requests = [
    req('a', '2026-04-03', 'full', 'approved', '2026-06-25'), // 기념일 전 날짜, 2026 연도에서 차감
    req('b', '2026-08-03', 'half_am', 'approved'),
    req('c', '2026-10-19', 'full', 'cancelled_by_owner'),
    req('d', '2026-09-01', 'full', 'pending'), // 대기는 빼기
    req('e', '2027-07-01', 'full', 'approved'), // 이번 연도
  ];
  it('이번 연차 연도 시작', () => {
    expect(currentYearStart(hire, '2027-08-01')).toBe('2027-06-25');
    expect(currentYearStart(hire, '2027-06-24')).toBe('2026-06-25');
    expect(currentYearStart('2026-03-03', '2026-10-29')).toBe('2026-03-03');
  });
  it('새 기념일이 지나면 지난 1년이 한 연도로 묶이고, 취소 건은 안 보임, 소멸 줄은 발생에 안 섞임', () => {
    const ys = pastLeaveYears(hire, '2026-06-25', '2027-08-01', events, requests);
    expect(ys).toHaveLength(1);
    expect(ys[0]).toMatchObject({ from: '2026-06-25', to: '2027-06-24', grantedMinutes: 8160 });
    expect(ys[0]!.entries.map((e) => e.id)).toEqual(['a', 'b']);
  });
  it('기념일 전이면 지난 연도 없음(앱 사용 전 연도는 안 만듦)', () => {
    expect(pastLeaveYears(hire, '2026-06-25', '2026-10-29', events, requests)).toEqual([]);
  });
});
