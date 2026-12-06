// PWA scope(/messenger/) 밖 링크는 메신저 창을 옮기지 않는다. 이름은 가짜.
import { fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handlePortalNavClick, inMessengerScope, installPortalNavGuard, portalLoginUrl, replacesMessengerWindow } from '../src/home/portal-open';

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('scope', () => {
  it('메신저 경로만 scope 안이다', () => {
    expect(inMessengerScope('/messenger/', 'http://clinic.local')).toBe(true);
    expect(inMessengerScope('/messenger/c/1', 'http://clinic.local')).toBe(true);
    expect(inMessengerScope('/messenger', 'http://clinic.local')).toBe(true);
    expect(inMessengerScope('/calendar?show=pending', 'http://clinic.local')).toBe(false);
    expect(inMessengerScope('/admin/login', 'http://clinic.local')).toBe(false);
    expect(inMessengerScope('https://other.example/messenger/', 'http://clinic.local')).toBe(false);
  });

  it('메신저 창을 바꾸는 target 만 가로챈다', () => {
    expect(replacesMessengerWindow(null)).toBe(true);
    expect(replacesMessengerWindow('')).toBe(true);
    expect(replacesMessengerWindow('_self')).toBe(true);
    expect(replacesMessengerWindow('_top')).toBe(true);
    expect(replacesMessengerWindow('clinic-messenger')).toBe(true);
    expect(replacesMessengerWindow('clinic-portal')).toBe(false);
    expect(replacesMessengerWindow('_blank')).toBe(false);
  });
});

function mount(html: string) {
  const slot = document.createElement('div');
  slot.id = 'dental-nav';
  slot.innerHTML = html;
  document.body.appendChild(slot);
  return slot;
}

describe('포털 다시 로그인 next', () => {
  it('같은 출처 상대 경로만 인코딩하고, 그 밖은 /messenger/ 로 돌린다', () => {
    expect(portalLoginUrl('/reports/surgery')).toBe('/admin/login?next=%2Freports%2Fsurgery');
    expect(portalLoginUrl('/calendar?show=pending')).toBe('/admin/login?next=%2Fcalendar%3Fshow%3Dpending');
    expect(portalLoginUrl()).toBe('/admin/login?next=%2Fmessenger%2F');
    expect(portalLoginUrl(null)).toBe('/admin/login?next=%2Fmessenger%2F');
    expect(portalLoginUrl('https://evil.example/phish')).toBe('/admin/login?next=%2Fmessenger%2F');
    expect(portalLoginUrl('//evil.example/x')).toBe('/admin/login?next=%2Fmessenger%2F');
    expect(portalLoginUrl('/a\\b')).toBe('/admin/login?next=%2Fmessenger%2F');
  });
});

describe('#dental-nav 클릭', () => {
  it('scope 밖 <a> 는 clinic-portal 로 열고 메신저 창은 그대로 둔다', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const stop = installPortalNavGuard();
    const slot = mount('<a href="/calendar?show=pending">근태</a>');
    const a = slot.querySelector('a')!;
    fireEvent.click(a);
    expect(open).toHaveBeenCalledWith(new URL('/calendar?show=pending', location.origin).href, 'clinic-portal');
    expect(a).not.toHaveAttribute('data-followed');
    stop();
  });

  it('/messenger/ 링크와 버튼, 이미 clinic-portal 인 target, Ctrl·중클릭은 그대로 둔다', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const stop = installPortalNavGuard();
    const slot = mount(`
      <a href="/messenger/">메신저</a>
      <button type="button">재고</button>
      <a href="/reports/surgery" target="clinic-portal">수술</a>
      <a href="/owner" target="_self">경영</a>
      <a href="/settings" target="clinic-messenger">설정</a>
    `);
    fireEvent.click(slot.querySelector('a[href="/messenger/"]')!);
    fireEvent.click(slot.querySelector('button')!);
    fireEvent.click(slot.querySelector('a[target="clinic-portal"]')!);
    fireEvent.click(slot.querySelector('a[href="/owner"]')!, { ctrlKey: true });
    fireEvent.click(slot.querySelector('a[href="/owner"]')!, { button: 1 });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(slot.querySelector('a[href="/owner"]')!);
    fireEvent.click(slot.querySelector('a[href="/settings"]')!);
    expect(open).toHaveBeenNthCalledWith(1, new URL('/owner', location.origin).href, 'clinic-portal');
    expect(open).toHaveBeenNthCalledWith(2, new URL('/settings', location.origin).href, 'clinic-portal');
    stop();
  });

  it('핸들러는 버튼 클릭을 막지 않는다', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    const button = document.createElement('button');
    button.textContent = '기공';
    const slot = mount('');
    slot.appendChild(button);
    Object.defineProperty(ev, 'target', { value: button });
    handlePortalNavClick(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
