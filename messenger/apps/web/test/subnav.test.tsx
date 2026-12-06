// 2차 메뉴 탭·뱃지·빈 알림 줄. 이름은 가짜.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/api';
import { Home } from '../src/home/Home';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const staff: Me = { mode: 'place', place: { label: '진료실', purpose: 'station' }, person: null, role: 'staff', isAdmin: false, recheckAt: null, deviceId: 'dev-test' };

function stub(opts: { tasks?: number; unread?: number; unacked?: number; subnav?: number } = {}) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith('/portal/subnav.css') || u.endsWith('/portal/subnav.js')) return json({}, opts.subnav ?? 404);
    if (u.endsWith('/todo/kind')) return json({ kind: '진료실' });
    if (u.endsWith('/todo/today-leave')) return json({ items: [], line: null });
    if (u.endsWith('/todo/rounds')) return json({ items: [] });
    if (u.endsWith('/todo/chips')) return json({ chips: [] });
    if (u.endsWith('/todo/tasks')) {
      const received = Array.from({ length: opts.tasks ?? 0 }, (_, i) => ({ id: `t${i}`, text: '가짜 할 일', done: false, target: '진료실' }));
      return json({ me: '진료실', all: [], received, sent: [] });
    }
    if (u.endsWith('/todo/workflows')) return json({ available: false, items: [] });
    if (u.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (u.endsWith('/todo/wait-reasons')) return json({ reasons: [], defaults: [] });
    if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: false });
    if (u.endsWith('/reception')) return json({ available: false, items: [] });
    if (u.endsWith('/conversations')) {
      const unread = opts.unread ?? 0;
      return json({ conversations: unread ? [{ id: 'c1', kind: 'channel', title: '진료실', unread, channel: null, peer: null, lastMessage: null }] : [] });
    }
    if (u.includes('/notices')) return json({ notices: [], unacked: opts.unacked ?? 0, canWrite: false });
    if (u.includes('/holds')) return json({ holds: [] });
    return json({});
  }));
}

describe('2차 메뉴', () => {
  it('할 일 뱃지는 회색, 대화 뱃지는 주황, 0인 공지는 뱃지가 없다', async () => {
    stub({ tasks: 1, unread: 3, unacked: 0 });
    render(<Home me={staff} onSessionChange={() => {}} />);
    const nav = await screen.findByRole('navigation', { name: '2차 메뉴' });
    const tasks = await within(nav).findByRole('button', { name: /할 일/ });
    const chat = within(nav).getByRole('button', { name: /대화/ });
    const notices = within(nav).getByRole('button', { name: '공지' });
    expect(tasks.querySelector('.tab-badge')).toHaveClass('is-mute');
    expect(chat.querySelector('.tab-badge')).not.toHaveClass('is-mute');
    expect(notices.querySelector('.tab-badge')).toBeNull();
    expect(tasks).toHaveClass('is-on');
  });

  it('알릴 것이 없으면 알림 줄을 그리지 않고, 탭을 누르면 그 화면만 연다', async () => {
    stub();
    render(<Home me={staff} onSessionChange={() => {}} />);
    await screen.findByRole('navigation', { name: '2차 메뉴' });
    expect(document.querySelector('.subwell')).toBeNull();
    expect(screen.queryByRole('navigation', { name: '3차 메뉴' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '대화' }));
    expect(await screen.findByRole('navigation', { name: '대화 목록' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '공지' }));
    expect(await screen.findByRole('region', { name: '공지' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '대화 목록' })).toBeNull();
  });

  it('공통 메뉴 파일이 없어도 탭은 남는다', async () => {
    stub({ subnav: 404 });
    render(<Home me={staff} onSessionChange={() => {}} />);
    expect(await screen.findByRole('button', { name: '할 일' })).toBeInTheDocument();
    expect(document.querySelector('script[data-subnav="js"]')).toBeNull();
  });
});
