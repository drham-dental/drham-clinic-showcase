import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TodoBoard } from '../src/todo/TodoBoard';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
afterEach(() => vi.unstubAllGlobals());

const step = (position: number, title: string, who: string, state: 'done' | 'now' | 'wait') => ({
  position, title, who, state, at: null, by: null, note: '',
});

describe('연결 할 일 카드', () => {
  it('내 차례와 다른 사람 차례로 나누고, 다른 차례는 체크할 수 없다', async () => {
    const task = (o: Record<string, unknown>) => ({ done: false, doneAt: null, doneBy: null, createdAt: '2026-11-17T00:40:00.000Z', from: '기공실', ...o });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith('/todo/tasks')) return json({
        me: '원장',
        all: [],
        received: [task({
          id: 'mine', target: '원장', text: '임플란트 픽스처',
          chain: { key: 'supply-order', name: '재료 주문', steps: [step(0, '요청', '기공사', 'done'), step(1, '주문하기', '원장', 'now'), step(2, '수령확인하기', '기공사', 'wait')] },
        })],
        sent: [task({
          id: 'other', target: '기공사', text: '임시치아 레진',
          chain: { key: 'lab-order', name: '기공 의뢰', steps: [step(0, '요청', '기공사', 'done'), step(1, '기공물 준비', '기공사', 'done'), step(2, '도착, 장착 준비', '기공사', 'now')] },
        })],
      });
      if (u.endsWith('/todo/rounds')) return json({ items: [] });
      if (u.endsWith('/todo/chips')) return json({ chips: [] });
      if (u.endsWith('/todo/workflows')) return json({ available: true, items: [] });
      if (u.includes('/notices')) return json({ notices: [], unacked: 0, canWrite: false });
      if (u.includes('/holds')) return json({ holds: [] });
      if (u.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
      if (u.endsWith('/todo/settings/devices')) return json({ devices: [] });
      if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: false });
      if (u.endsWith('/reception')) return json({ available: false, items: [] });
      return json({});
    }));
    render(<TodoBoard isOwner kind="원장" />);
    expect(await screen.findByRole('heading', { name: '내 차례 1' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '다른 사람 차례 1' })).toBeInTheDocument();
    expect(screen.getByText('내 차례 · 주문하기')).toBeInTheDocument();
    expect(screen.getAllByText('요청 ✓').length).toBeGreaterThan(0);
    const other = screen.getByText('임시치아 레진').closest('li');
    expect(other).toHaveClass('chain-card--dim');
    expect(within(other as HTMLElement).getByRole('button', { name: /완료/ })).toBeDisabled();
    fireEvent.click(screen.getByText('임플란트 픽스처'));
    expect(await screen.findByRole('button', { name: '✓ 주문하기 완료' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '메모 남기기' })).toBeInTheDocument();
    expect(screen.getByText('대기')).toBeInTheDocument();
  });
});
