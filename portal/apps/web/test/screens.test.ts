// 화면 안의 순수 계산(달력 칸, 비밀번호 규칙, 직원 상태, 파트타임 구분) 단위 시험
import { describe, expect, it } from 'vitest';
import { monthCells, shiftMonth } from '../src/screens/LeaveCalendar';
import { passwordRules } from '../src/screens/Setup';
import { staffState, type BoardStaff } from '../src/screens/StaffLogin';
import { isPartTime } from '../src/screens/Roster';
import { koreanClock } from '../src/screens/Home';
import { groupEvents } from '../src/screens/StaffHome';
import { hoursToMinutes, messengerDisplay } from '../src/screens/StaffDetail';
import { cellText, mondayOf } from '../src/screens/WeekHours';
import { mb, minutesText } from '../src/screens/Dashboard';
import { idleLabel, minutesToSeconds, retentionLabel, sessionLabel } from '../src/screens/Settings';

describe('달력', () => {
  it('2026년 10월은 목요일 시작: 9월 27일부터 채우고, 31일 토요일 뒤에는 없다', () => {
    const cells = monthCells(2026, 10);
    expect(cells.slice(0, 5)).toEqual(['2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01']);
    expect(cells.at(-1)).toBe('2026-10-31');
    expect(cells.filter((d) => d.startsWith('2026-10-'))).toHaveLength(31);
  });
  it('2월 윤년', () => {
    expect(monthCells(2028, 2).filter((d) => d.startsWith('2028-02-'))).toHaveLength(29);
  });
  it('달 넘기기는 해를 넘는다', () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ y: 2027, m: 1 });
    expect(shiftMonth(2026, 1, -1)).toEqual({ y: 2025, m: 12 });
  });
});

describe('첫 로그인 비밀번호 규칙', () => {
  it('초기 비밀번호·짧은 값은 통과하지 않는다', () => {
    expect(passwordRules('12345', '12345').every((r) => r.ok)).toBe(false);
    expect(passwordRules('admin12345678', 'admin12345678').every((r) => r.ok)).toBe(false);
    expect(passwordRules('short1', 'short1')[0]!.ok).toBe(false);
  });
  it('12자 이상 영문+숫자, 두 번 같게 입력하면 통과', () => {
    expect(passwordRules('Strong-owner-2026', 'Strong-owner-2026').every((r) => r.ok)).toBe(true);
    expect(passwordRules('Strong-owner-2026', 'Strong-owner-2025').at(-1)!.ok).toBe(false);
  });
});

describe('직원 타일 상태', () => {
  const base: BoardStaff = { staffId: 'x', name: '가짜', pinLocked: false, leaveUnit: null, clockIn: null, clockOut: null };
  it('잠김 > 연차 > 퇴근 > 근무 중 > 출근 전 순서', () => {
    expect(staffState({ ...base, pinLocked: true, leaveUnit: 'full' }).text).toBe('PIN 잠김');
    expect(staffState({ ...base, leaveUnit: 'full' }).text).toBe('오늘 연차');
    expect(staffState({ ...base, compensatoryHalfDay: true }).text).toBe('보상반차');
    expect(staffState({ ...base, leaveUnit: 'full', compensatoryHalfDay: true }).text).toBe('오늘 연차 · 보상반차');
    expect(staffState({ ...base, clockIn: '2026-10-21T00:00:00Z', clockOut: '2026-10-21T09:00:00Z' }).text).toBe('퇴근 18:00');
    expect(staffState({ ...base, clockIn: '2026-10-21T00:05:00Z' }).text).toBe('근무 중 · 09:05 출근');
    expect(staffState(base).text).toBe('출근 전');
  });
});

describe('파트타임 구분·시계', () => {
  it('주 40시간 미만이면 파트타임(연차 숨김, 근무시간만)', () => {
    expect(isPartTime({ weekly_minutes: 24 * 60 })).toBe(true);
    expect(isPartTime({ weekly_minutes: 40 * 60 })).toBe(false);
    expect(isPartTime({ weekly_minutes: null })).toBe(false);
  });
  it('오전·오후 12시간제', () => {
    expect(koreanClock(new Date('2026-10-21T03:05:00Z'))).toBe('오후 12:05');
    expect(koreanClock(new Date('2026-10-20T15:30:00Z'))).toBe('오전 12:30');
  });
});

describe('잔여 연차 설명 묶기', () => {
  const ev = (key: string, date: string, kind: string, minutes: number, explanation = '같은 설명') =>
    ({ key, date, kind, label: kind, minutes, text: '', explanation, legalRefs: [], scheduled: false });
  it('같은 날 같은 소멸이 이어지면 한 줄(×건수, 합계)', () => {
    const g = groupEvents([ev('a', '2025-10-21', 'expire', -480), ev('b', '2025-10-21', 'expire', -480), ev('c', '2025-10-21', 'grant', 7200), ev('d', '2025-10-21', 'expire', -480)]);
    expect(g.map((e) => [e.kind, e.count, e.minutes])).toEqual([['expire', 2, -960], ['grant', 1, 7200], ['expire', 1, -480]]);
  });
  it('설명이 다르면 묶지 않는다', () => {
    expect(groupEvents([ev('a', '2026-01-01', 'use', -480, '가'), ev('b', '2026-01-01', 'use', -480, '나')]).length).toBe(2);
  });
});

describe('근로조건 요일별 시간 입력', () => {
  it('시간 → 분, 빈칸은 0, 0.5시간 단위', () => {
    expect(hoursToMinutes(['8', '8', '8', '8', '7.5', '', ''])).toEqual([480, 480, 480, 480, 450, 0, 0]);
  });
  it('모두 0이거나 16시간 넘거나 숫자가 아니면 거부', () => {
    expect(hoursToMinutes(['', '', '', '', '', '', ''])).toBeNull();
    expect(hoursToMinutes(['17', '', '', '', '', '', ''])).toBeNull();
    expect(hoursToMinutes(['8.', '8', 'x', '', '', '', ''])).toBeNull();
  });
});

describe('⑦ 주간 근무시간 칸', () => {
  const base = { netMinutes: 0, breakMinutes: 0, breakSource: 'none', scheduledMinutes: 480, clockIn: null, clockOut: null, corrected: false, warnings: [], leave: null };
  const today = '2026-10-21';
  it('기록 → 실근무 시간, 휴게 경고·수정 표시', () => {
    expect(cellText({ ...base, date: '2026-10-19', clockIn: '2026-10-19T00:00:00Z', clockOut: '2026-10-19T09:00:00Z', netMinutes: 480 }, today)).toEqual({ text: '8:00', sub: undefined, tone: 'normal' });
    expect(cellText({ ...base, date: '2026-10-19', clockIn: 'x', clockOut: 'y', netMinutes: 450, corrected: true }, today).sub).toBe('수정됨');
    expect(cellText({ ...base, date: '2026-10-19', clockIn: 'x', clockOut: 'y', netMinutes: 400, warnings: [{ code: 'insufficient_break', message: '' }] }, today)).toMatchObject({ sub: '휴게 확인', tone: 'amber' });
  });
  it('미기록·예정·비근무일·근무 중', () => {
    expect(cellText({ ...base, date: '2026-10-19' }, today)).toEqual({ text: '–', sub: '미기록', tone: 'amber' });
    expect(cellText({ ...base, date: '2026-10-19', clockIn: 'x' }, today).sub).toBe('퇴근 미기록');
    expect(cellText({ ...base, date: '2026-10-23' }, today)).toEqual({ text: '8:00', sub: '예정', tone: 'muted' });
    expect(cellText({ ...base, date: '2026-10-24', scheduledMinutes: 0 }, today)).toEqual({ text: '–', tone: 'muted' });
    expect(cellText({ ...base, date: today, clockIn: '2026-10-21T00:05:00Z' }, today)).toEqual({ text: '근무 중', sub: '09:05~', tone: 'normal' });
  });
  it('연차는 "연차 · 유급", 반차는 시간 + 반차', () => {
    expect(cellText({ ...base, date: '2026-10-20', leave: { unit: 'full', minutes: 480 } }, today)).toEqual({ text: '연차', sub: '유급', tone: 'navy' });
    expect(cellText({ ...base, date: '2026-10-20', leave: { unit: 'half_am', minutes: 240 }, clockIn: 'x', clockOut: 'y', netMinutes: 240 }, today)).toMatchObject({ text: '4:00', sub: '오전 반차' });
  });
  it('그 주 월요일', () => {
    expect(mondayOf('2026-10-21')).toBe('2026-10-19');
    expect(mondayOf('2026-10-25')).toBe('2026-10-19'); // 일요일
    expect(mondayOf('2026-10-19')).toBe('2026-10-19');
  });
});

describe('대시보드 표시', () => {
  it('백업 크기 MB, 걸린 시간', () => {
    expect(mb('42000000')).toBe('40MB');
    expect(mb(null)).toBe('–');
    expect(minutesText(180)).toBe('3분');
    expect(minutesText(45)).toBe('45초');
    expect(minutesText(null)).toBe('–');
  });
});

describe('설정: 자동 로그아웃(분 입력 → 초, 2026-10-24 원장 결정)', () => {
  it('0분 = 안 함, 정수 분만, 최대 720분(12시간)', () => {
    expect(minutesToSeconds('0')).toBe(0);
    expect(minutesToSeconds(' 1 ')).toBe(60);
    expect(minutesToSeconds('720')).toBe(43200);
    for (const bad of ['', '721', '-1', '1.5', 'abc', '10분']) expect(minutesToSeconds(bad)).toBeNull();
  });
  it('문구', () => {
    expect(idleLabel(0)).toBe('자동 로그아웃 안 함');
    expect(idleLabel(60)).toBe('1분 동안 조작이 없으면 로그아웃');
    expect(idleLabel(90)).toBe('90초 동안 조작이 없으면 로그아웃');
  });
  it('원장 로그인 기기 한 줄: 자리 종류 · 기기 이름 · 마지막 사용(서울 시각)', () => {
    const line = sessionLabel({ current: false, deviceName: '데스크 1', purpose: 'desk', createdAt: '2026-11-26T00:00:00Z', lastSeenAt: '2026-11-26T05:05:00Z' });
    expect(line).toMatch(/^데스크 PC · 데스크 1 · 마지막 사용 /);
    expect(line).toContain('2:05');
  });
});

describe('메신저 설정·표시(0022)', () => {
  it('보관 설정 문구', () => {
    expect(retentionLabel(90)).toBe('90일 보관 후 지움');
    expect(retentionLabel(null)).toBe('영구 보관(지우지 않음)');
  });
  it('표시 미리 보기는 DB 뷰 규칙과 같다: 표시 이름 > 접두어 + 이름 > 이름', () => {
    expect(messengerDisplay('강노을', '팀장', '')).toBe('팀장 강노을');
    expect(messengerDisplay('윤달', ' 데스크 ', ' ')).toBe('데스크 윤달');
    expect(messengerDisplay('오솔', '원장', '보존과 원장')).toBe('보존과 원장');
    expect(messengerDisplay('김하늘', '', '')).toBe('김하늘');
  });
});

describe('PIN 바꾸기 화면 미리 검사(PR-4, 서버와 같은 pin-rules)', async () => {
  const { pinProblem } = await import('../src/screens/PinChange');
  it('고른 종류와 다른 형식이면 형식 안내, 쉬운 PIN·같은 PIN 거부, 괜찮으면 null', () => {
    expect(pinProblem('730159', null, 'digit4')).toMatch(/숫자 4자리/);
    expect(pinProblem('7301', null, 'digit6')).toMatch(/숫자 6자리/);
    expect(pinProblem('abcdefg', null, 'alnum')).toMatch(/영문\+숫자/);
    expect(pinProblem('1234', null, 'digit4')).toMatch(/이어지는 숫자/);
    expect(pinProblem('qwer1234', null, 'alnum')).toMatch(/qwer1234/);
    expect(pinProblem('7301', '7301', 'digit4')).toMatch(/지금 PIN과 다른/);
    expect(pinProblem('7301', null, 'digit4')).toBeNull();
    expect(pinProblem('730159', null, 'digit6')).toBeNull();
    expect(pinProblem('Hana2026', null, 'alnum')).toBeNull();
  });
});

describe('자리별 메뉴·첫 화면 저장이 서로 덮어쓰지 않는다(PR-2)', async () => {
  const { seatSavePayload } = await import('../src/screens/NavSettings');
  const server = {
    items: [
      { id: 'messenger', visible: true, locked: false },
      { id: 'attendance', visible: false, locked: false },
    ],
    landingId: 'messenger',
  };
  it('메뉴 저장은 화면의 항목 + 서버의 첫 화면, 첫 화면 저장은 서버의 항목 + 화면의 첫 화면', () => {
    const local = {
      items: [
        { id: 'messenger', visible: true, locked: false },
        { id: 'attendance', visible: true, locked: false },
      ],
      landingId: 'attendance',
    };
    expect(seatSavePayload('menu', local, server)).toEqual({
      items: [{ id: 'messenger', visible: true }, { id: 'attendance', visible: true }],
      landingId: 'messenger',
    });
    expect(seatSavePayload('landing', local, server)).toEqual({
      items: [{ id: 'messenger', visible: true }, { id: 'attendance', visible: false }],
      landingId: 'attendance',
    });
  });
  it('잠긴 항목은 켜서 보내지 않는다', () => {
    const local = { items: [{ id: 'management', visible: true, locked: true }], landingId: 'messenger' };
    expect(seatSavePayload('menu', local, server).items).toEqual([{ id: 'management', visible: false }]);
  });
});
