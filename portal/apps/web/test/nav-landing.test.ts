import { describe, expect, it } from 'vitest';
import { accountEntryHref, landingPath } from '../src/screens/nav-landing';

describe('로그인 뒤 첫 화면', () => {
  it('저장된 첫 화면은 apply 일 때만 쓰고, ?portal=1 은 공통 홈이다', () => {
    expect(accountEntryHref({
      role: 'staff',
      setupComplete: true,
      entry: '/',
      landing: { href: 'http://portal.test/reports/surgery', apply: true },
      origin: 'http://portal.test',
    })).toBe('/reports/surgery');
    expect(accountEntryHref({
      role: 'staff',
      setupComplete: true,
      entry: '/',
      landing: { href: '/home', apply: false },
    })).toBe('/me');
    expect(accountEntryHref({
      role: 'owner',
      setupComplete: true,
      entry: '/?portal=1',
      landing: { href: '/reports/', apply: true },
    })).toBe('/home');
    expect(accountEntryHref({
      role: 'desk',
      setupComplete: false,
      entry: '/',
      landing: { href: '/reports/surgery', apply: true },
    })).toBe('/account/password');
    expect(landingPath('https://evil.example/owner', 'http://portal.test')).toBeNull();
    expect(landingPath('/calendar?show=pending')).toBe('/calendar?show=pending');
  });
});