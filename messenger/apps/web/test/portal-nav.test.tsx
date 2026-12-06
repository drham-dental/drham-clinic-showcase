// 공통 메뉴줄·연차에서 보기. 이름은 가짜.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { AlertProvider, useAlerts } from '../src/alert/AlertCenter';
import type { Me } from '../src/api';
import { isLeaveApplication, leaveAlert, leaveCalendarHref, LeaveMessageLink } from '../src/home/leave-link';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const text = (body: string, status = 200, type = 'text/plain') => new Response(body, { status, headers: { 'content-type': type } });

const health = { status: 'ok', service: 'messenger', version: '0.2.14', checks: { db: 'ok' }, time: '2026-11-15T00:00:00.000Z' };
const desk: Me = {
  mode: 'person', place: { label: '데스크', purpose: 'desk' }, person: { name: '김테스트' }, role: 'desk', isAdmin: false,
  recheckAt: new Date(Date.now() + 10 * 60_000).toISOString(), deviceId: 'dev-test',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.querySelectorAll('style[data-portal-nav]').forEach((n) => n.remove());
  document.body.querySelectorAll('script[data-portal-nav]').forEach((n) => n.remove());
});

function stubApp(me: unknown, nav: { js?: Response; css?: Response } = {}) {
  const errors: unknown[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith('/health')) return json(health);
    if (u.endsWith('/me')) return json(me);
    if (u.endsWith('/portal/nav.js')) return nav.js ?? text('', 404);
    if (u.endsWith('/portal/nav.css')) return nav.css ?? text('', 404);
    if (u.endsWith('/todo/kind')) return json({ kind: '데스크' });
    if (u.endsWith('/todo/today-leave')) return json({ items: [], line: null });
    if (u.endsWith('/todo/rounds')) return json({ items: [] });
    if (u.endsWith('/todo/chips')) return json({ chips: [] });
    if (u.endsWith('/todo/tasks')) return json({ me: '데스크', all: [], received: [], sent: [] });
    if (u.endsWith('/todo/settings')) return json({ settings: { chairs: [], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (u.endsWith('/todo/wait-reasons')) return json({ reasons: [], defaults: [] });
    if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: false });
    if (u.endsWith('/reception')) return json({ available: false, items: [] });
    if (u.endsWith('/conversations')) return json({ conversations: [] });
    if (u.includes('/notices')) return json({ notices: [], unacked: 0, canWrite: false });
    if (u.includes('/holds')) return json({ holds: [] });
    return json({});
  }));
  return errors;
}

describe('공통 메뉴줄', () => {
  it('메신저 창 이름은 clinic-messenger', () => {
    expect(window.name).toBe('clinic-messenger');
  });

  it('nav.js 가 없어도 화면은 그대로이고 자리는 접히며 콘솔 에러가 없다', async () => {
    const errors = stubApp(desk);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '대화' }));
    expect(await screen.findByRole('heading', { name: '대화를 골라 주세요' })).toBeInTheDocument();
    await waitFor(() => expect(document.getElementById('dental-nav')?.hidden).toBe(true));
    expect(document.getElementById('dental-nav')?.childElementCount ?? 0).toBe(0);
    expect(errors).toEqual([]);
  });

  it('nav.js 가 있으면 그 자리에 그린다', async () => {
    stubApp(desk, { js: text('document.getElementById("dental-nav").textContent = "가짜메뉴";', 200, 'text/javascript') });
    render(<App />);
    expect(await screen.findByText('가짜메뉴')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '대화' }));
    expect(await screen.findByRole('heading', { name: '대화를 골라 주세요' })).toBeInTheDocument();
  });

  it('대기실 TV 와 키오스크에는 메뉴 자리가 없다', async () => {
    stubApp({ mode: 'display', place: { label: '대기실', purpose: 'display' }, person: null, role: null, isAdmin: false, recheckAt: null, deviceId: 'dev-tv' });
    const tv = render(<App />);
    expect(await screen.findByText('표시 전용(대기실 TV)')).toBeInTheDocument();
    expect(document.getElementById('dental-nav')).toBeNull();
    tv.unmount();

    stubApp({ ...desk, mode: 'place', place: { label: '출퇴근', purpose: 'kiosk' }, person: null, role: null });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '대화' }));
    expect(await screen.findByRole('heading', { name: '대화를 골라 주세요' })).toBeInTheDocument();
    expect(document.getElementById('dental-nav')).toBeNull();
  });
});

describe('연차에서 보기', () => {
  it('원장만 승인 대기, 그 외는 달력. 다른 알림 종류에는 없다', () => {
    expect(leaveCalendarHref('owner')).toBe('/calendar?show=pending');
    expect(leaveCalendarHref('desk')).toBe('/calendar');
    expect(leaveCalendarHref('staff')).toBe('/calendar');
    expect(leaveCalendarHref(null)).toBe('/calendar');
    expect(isLeaveApplication({ source: 'office', kind: 'leave_request' })).toBe(true);
    expect(isLeaveApplication({ source: 'office', kind: 'memo' })).toBe(false);
    expect(isLeaveApplication({ source: 'inventory', kind: 'stock_low' })).toBe(false);
    expect(isLeaveApplication({ source: 'dentweb', kind: 'recall' })).toBe(false);
    expect(isLeaveApplication(null)).toBe(false);

    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { rerender } = render(<LeaveMessageLink role="owner" notice={{ source: 'office', kind: 'leave_request' }} />);
    fireEvent.click(screen.getByRole('button', { name: '연차에서 보기' }));
    expect(open).toHaveBeenCalledWith('/calendar?show=pending', 'clinic-portal');
    rerender(<LeaveMessageLink role="desk" notice={{ source: 'office', kind: 'leave_request' }} />);
    fireEvent.click(screen.getByRole('button', { name: '연차에서 보기' }));
    expect(open).toHaveBeenLastCalledWith('/calendar', 'clinic-portal');
    rerender(<LeaveMessageLink role="owner" notice={{ source: 'inventory', kind: 'stock_low' }} />);
    expect(screen.queryByRole('button', { name: '연차에서 보기' })).toBeNull();
  });

  it('토스트에는 신청 본문·이름을 넣지 않고 링크만 붙인다', () => {
    const body = '김테스트 연차 신청. 11월 20일';
    const alert = leaveAlert('n1', 'staff');
    expect(alert.title).toBe('연차 신청');
    expect(alert.body).toBe('');
    expect(`${alert.title}${alert.body}`).not.toContain('김테스트');
    expect(alert.link?.href).toBe('/calendar');

    function Open() {
      const { push } = useAlerts();
      return <button type="button" onClick={() => push(alert)}>열기</button>;
    }
    render(
      <AlertProvider kind="데스크">
        <Open />
      </AlertProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '열기' }));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(screen.getByRole('button', { name: '연차에서 보기' }));
    expect(open).toHaveBeenCalledWith('/calendar', 'clinic-portal');
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(body);
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('김테스트');
  });
});
