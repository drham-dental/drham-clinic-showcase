// 수술일정 바로가기는 포털 공통 메뉴로 옮겼다. 메신저 상단에는 없다.
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { Me } from '../src/api';
import { Home } from '../src/home/Home';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const station: Me = { mode: 'place', place: { label: '진료실', purpose: 'station' }, person: null, role: 'staff', isAdmin: false, recheckAt: null, deviceId: 'dev-test' };

function stub(kind: string) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith('/todo/kind')) return json({ kind });
    if (u.endsWith('/todo/today-leave')) return json({ items: [], line: null });
    if (u.endsWith('/todo/rounds')) return json({ items: [] });
    if (u.endsWith('/todo/chips')) return json({ chips: [] });
    if (u.endsWith('/todo/tasks')) return json({ me: '데스크', all: [], received: [], sent: [] });
    if (u.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (u.endsWith('/todo/wait-reasons')) return json({ reasons: [], defaults: [] });
    if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: false });
    if (u.endsWith('/reception')) return json({ available: false, items: [] });
    if (u.endsWith('/conversations')) return json({ conversations: [] });
    if (u.includes('/notices')) return json({ notices: [], unacked: 0, canWrite: false });
    if (u.includes('/holds')) return json({ holds: [] });
    return json({});
  }));
}

async function settle(kind: string) {
  await waitFor(() => expect(document.querySelector('.home__mid')?.getAttribute('data-kind')).toBe(kind));
}

describe('수술일정 바로가기', () => {
  it.each(['데스크', '진료실', '기공사', '원장'] as const)('%s PC 상단에 수술일정 버튼이 없다', async (kind) => {
    stub(kind);
    const me: Me = kind === '원장'
      ? { ...station, place: { label: '원장실', purpose: 'owner' }, role: 'owner', isAdmin: true }
      : kind === '데스크'
        ? { ...station, place: { label: '데스크', purpose: 'desk' }, role: 'desk' }
        : station;
    render(<Home me={me} onSessionChange={() => {}} />);
    await settle(kind);
    expect(screen.queryByRole('link', { name: '수술일정' })).toBeNull();
    expect(screen.queryByRole('button', { name: '연차' })).toBeNull();
    expect(screen.queryByRole('button', { name: '재고' })).toBeNull();
    expect(screen.getByRole('button', { name: '알림' })).toBeInTheDocument();
  });

  it('체어 PC 에는 보이지 않는다', async () => {
    stub('체어');
    render(<Home me={{ ...station, place: { label: '체어 1', purpose: 'station' } }} onSessionChange={() => {}} />);
    await settle('체어');
    expect(screen.queryByRole('link', { name: '수술일정' })).toBeNull();
    expect(screen.queryByText('수술일정')).toBeNull();
  });

  it('대기실 TV 화면에는 없다', async () => {
    const health = { status: 'ok', service: 'messenger', version: '0.2.13', checks: { db: 'ok' }, time: '2026-11-15T00:00:00.000Z' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('/health')) return json(health);
      if (String(url).endsWith('/me')) {
        return json({ mode: 'display', place: { label: '대기실', purpose: 'display' }, person: null, role: null, isAdmin: false, recheckAt: null, deviceId: 'dev-tv' });
      }
      return json({});
    }));
    render(<App />);
    expect(await screen.findByText('표시 전용(대기실 TV)')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '수술일정' })).toBeNull();
    expect(screen.queryByText('수술일정')).toBeNull();
  });
});
