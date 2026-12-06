// ?portal=1 과 메신저에서 돌아온 경우는 랜딩(메신저)으로 다시 보내지 않는다.
import { describe, expect, it } from 'vitest';
import { explicitPortalVisit } from '../src/screens/Home';
import { accountEntryHref } from '../src/screens/nav-landing';

const ORIGIN = 'https://192.0.2.10';

describe('로그인 뒤 첫 화면은 메뉴 랜딩', () => {
  it('?portal=1 과 같은 주소의 메신저에서 돌아온 경우만 공통 첫 화면에 머문다', () => {
    expect(explicitPortalVisit('/?portal=1', '', ORIGIN)).toBe(true);
    expect(explicitPortalVisit('/', `${ORIGIN}/messenger/`, ORIGIN)).toBe(true);
    expect(explicitPortalVisit('/', `${ORIGIN}/messenger/room/1`, ORIGIN)).toBe(true);
    expect(explicitPortalVisit('/', 'https://evil.example/messenger/', ORIGIN)).toBe(false);
    expect(explicitPortalVisit('/', '', ORIGIN)).toBe(false);
    expect(accountEntryHref({
      role: 'owner',
      setupComplete: true,
      entry: '/',
      landing: { href: '/messenger', apply: true },
      origin: ORIGIN,
      stay: explicitPortalVisit('/', `${ORIGIN}/messenger/`, ORIGIN),
    })).toBe('/home');
    expect(accountEntryHref({
      role: 'desk',
      setupComplete: true,
      entry: '/',
      landing: { href: '/messenger', apply: true },
      origin: ORIGIN,
    })).toBe('/messenger');
    expect(accountEntryHref({
      role: 'owner',
      setupComplete: true,
      entry: '/?portal=1',
      landing: { href: '/messenger', apply: true },
      origin: ORIGIN,
    })).toBe('/home');
  });
});
