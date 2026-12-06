// 원장 설정 페이지. 이름은 가짜.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from '../src/settings/SettingsPage';
import { isMessengerSettingsPath } from '../src/settings/path';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
afterEach(() => vi.unstubAllGlobals());

const settings = {
  chairs: ['1번', '수술실'],
  deviceKinds: {},
  secondDoctorStaffId: null,
  chairDefaultDoctor: {},
};

function stub() {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const m = init?.method ?? 'GET';
    if (u.endsWith('/todo/settings') && m === 'PUT') return json({ settings: { ...settings, chairs: ['1번'] } });
    if (u.endsWith('/todo/settings')) return json({ settings, canEdit: true, myDoctor: null });
    if (u.endsWith('/todo/settings/devices')) return json({ devices: [{ deviceId: 'd1', location: '데스크1', purpose: 'desk' }] });
    if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: true });
    if (u.endsWith('/todo/wait-reasons')) return json({ reasons: ['대기실', '사진 촬영'], defaults: ['대기실'] });
    if (u.endsWith('/todo/workflows')) return json({ available: true, items: [{ key: 'supply-order', name: '재료 주문', steps: [{ position: 1, title: '주문하기', assignee: '원장' }, { position: 2, title: '수령확인하기', assignee: 'requester' }] }] });
    if (u === '/api/kiosk/board') return json({ staff: [{ id: '00000000-0000-4000-8000-0000000000aa', name: '이샘플', clockIn: '09:00', clockOut: null }] });
    return json({});
  });
  vi.stubGlobal('fetch', f);
  return f;
}

describe('메신저 설정', () => {
  it('주소는 /messenger/settings 만', () => {
    expect(isMessengerSettingsPath('/messenger/settings')).toBe(true);
    expect(isMessengerSettingsPath('/messenger/settings/')).toBe(true);
    expect(isMessengerSettingsPath('/messenger/')).toBe(false);
    expect(isMessengerSettingsPath('/messenger/settings/extra')).toBe(false);
  });

  it('원장은 동선·PC·업무 흐름을 보고 저장한다', async () => {
    const f = stub();
    render(<SettingsPage owner />);
    expect(await screen.findByRole('heading', { name: '메신저 설정' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '동선' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'PC' })).toBeInTheDocument();
    expect(await screen.findByText('재료 주문')).toBeInTheDocument();
    expect(screen.getByText('주문하기 › 수령확인하기')).toBeInTheDocument();
    expect(screen.getByText('사진 촬영')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '할 일 설정' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('체어 이름'), { target: { value: '1번' } });
    fireEvent.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(f.mock.calls.some(([u, i]) => String(u).endsWith('/todo/settings') && i?.method === 'PUT')).toBe(true));
    expect(await screen.findByText('저장됨')).toBeInTheDocument();
  });

  it('원장이 아니면 403이고 설정을 읽지 않는다', async () => {
    const f = stub();
    render(<SettingsPage owner={false} />);
    expect(screen.getByRole('alert', { name: '403' })).toHaveTextContent('원장님만 볼 수 있습니다.');
    expect(screen.queryByLabelText('체어 이름')).not.toBeInTheDocument();
    expect(f).not.toHaveBeenCalled();
  });
});
