// 메신저에서 오는 ?next= 돌아갈 주소: 같은 사이트 상대 경로만(열린 리다이렉트 막기)
import { afterEach, describe, expect, it } from 'vitest';
import {
  attendanceLoginIntent,
  guardBounce,
  leaveReturnHref,
  loginCarry,
  loginLanding,
  rememberLeaveNext,
  rememberLoginNext,
  safeNext,
  takeLeaveNext,
  takeLoginNext,
  withLoginNext,
} from '../src/lib/next';

describe('safeNext', () => {
  it('같은 사이트 상대 경로는 그대로', () => {
    expect(safeNext('/messenger/')).toBe('/messenger/');
    expect(safeNext('/me/request?x=1#a')).toBe('/me/request?x=1#a');
  });
  it.each([
    null, '', 'messenger', '//evil.example', '//evil.example/messenger/', '/\\evil.example', '\\\\evil.example',
    'https://evil.example/', 'http:/evil.example', 'javascript:alert(1)', 'data:text/html,x', '/\n/evil.example',
    '/\t/evil.example', ' /messenger/', '/account/pin?next=%2F', '/login?next=%2F', '/login',
  ])('거절: %j → 기본값', (v) => {
    expect(safeNext(v as string | null)).toBe('/');
    expect(safeNext(v as string | null, '')).toBe('');
  });
});

describe('next 보관(탭 하나, 한 번만)', () => {
  afterEach(() => sessionStorage.clear());
  it('보관 → 꺼내면 지워짐', () => {
    rememberLeaveNext('/messenger/');
    expect(takeLeaveNext()).toBe('/messenger/');
    expect(takeLeaveNext()).toBeNull();
  });
  it('next 없이 로그인하면 예전 값을 지움', () => {
    rememberLeaveNext('/messenger/');
    rememberLeaveNext(null);
    expect(takeLeaveNext()).toBeNull();
  });
  it('저장소에 끼워 넣은 외부 주소는 쓰지 않음', () => {
    sessionStorage.setItem('dental.leaveNext', '//evil.example');
    expect(takeLeaveNext()).toBeNull();
  });
});

describe('로그인 후 가려던 근태로', () => {
  afterEach(() => sessionStorage.clear());

  it('근태 주소는 연차 신청을 보관하고, 메신저 next는 그대로 로그인 주소에 남긴다', () => {
    // 2026-12-01: 직원 근태 주소는 바로 직원 로그인 화면(돌아갈 주소는 attendanceLoginIntent 규칙, 없으면 /calendar)
    expect(guardBounce('/calendar', '')).toEqual({ to: '/login?next=%2Fcalendar', intent: null });
    expect(guardBounce('/calendar', '?show=list')).toEqual({ to: '/login?next=%2Fcalendar%3Fshow%3Dlist', intent: null });
    expect(guardBounce('/calendar', '?show=pending')).toEqual({ to: '/login?next=%2Fcalendar%3Fshow%3Dpending', intent: null });
    expect(guardBounce('/me/request', '?show=1')).toEqual({ to: '/login?next=%2Fcalendar', intent: null });
    for (const p of ['/me', '/me/done', '/why', '/why/fake-0001', '/calendar/manage', '/compensatory', '/desk']) {
      expect(guardBounce(p, ''), p).toEqual({ to: '/login?next=%2Fcalendar', intent: null });
    }
    // 원장·데스크 전용 주소는 예전처럼 공통 첫 화면(관리자 로그인 입구)
    for (const p of ['/owner', '/owner/staff', '/hourly-work', '/attendance-days', '/lan-attendance', '/settings', '/settings/messenger', '/home', '/reports']) {
      expect(guardBounce(p, ''), p).toEqual({ to: '/', intent: null });
    }
    // 대기실 TV 는 예전처럼 '/'(거기서 /display)
    expect(guardBounce('/calendar', '', 'display')).toEqual({ to: '/', intent: '/calendar' });
    // 메신저가 붙인 staff·next 는 그대로
    expect(guardBounce('/calendar', '?staff=fake-0002&next=%2Fmessenger%2F', 'station')).toEqual({ to: '/login?staff=fake-0002&next=%2Fmessenger%2F', intent: null });
    expect(attendanceLoginIntent('/calendar', '?staff=fake-0001&next=%2Fmessenger%2F')).toBeNull();
    expect(guardBounce('/me/request', '?staff=fake-0001&next=%2Fmessenger%2F')).toEqual({
      to: '/login?staff=fake-0001&next=%2Fmessenger%2F',
      intent: null,
    });
  });

  it('로그인 직후 근태 화면으로 가고, 외부 주소는 거절한다', () => {
    expect(loginLanding('/me/request')).toBe('/me/request');
    expect(loginLanding('/messenger/')).toBe('/messenger/');
    expect(loginLanding('https://evil.example/calendar')).toBe('/');
    expect(loginLanding('//evil.example')).toBe('/');
    expect(withLoginNext('/login', '/me/request')).toBe('/login?next=%2Fme%2Frequest');
    expect(withLoginNext('/admin/login', null)).toBe('/admin/login');
    expect(withLoginNext('/login', '//evil.example')).toBe('/login');
  });

  it('근태로 들어간 next는 신청이 끝난 뒤 다시 쓰지 않고, 메신저 복귀만 남긴다', () => {
    expect(leaveReturnHref('/me/request')).toBeNull();
    expect(leaveReturnHref('/calendar?show=pending')).toBeNull();
    expect(leaveReturnHref('/messenger/')).toBe('/messenger/');
    expect(leaveReturnHref('//evil.example')).toBeNull();
    rememberLoginNext('/me/request');
    expect(takeLoginNext()).toBe('/me/request');
    expect(takeLoginNext()).toBeNull();
    rememberLoginNext('//evil.example');
    expect(takeLoginNext()).toBeNull();
  });
});

describe('로그인 화면으로 넘길 때 staff·next 유지', () => {
  it('staff·next만 넘김', () => {
    expect(loginCarry('?staff=fake-0001&next=%2Fmessenger%2F&x=1')).toBe('/login?staff=fake-0001&next=%2Fmessenger%2F');
  });
  it('없으면 null(예전처럼 첫 화면)', () => {
    expect(loginCarry('')).toBeNull();
    expect(loginCarry('?show=pending')).toBeNull();
  });
});
