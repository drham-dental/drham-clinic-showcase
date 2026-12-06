import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { call } from '../src/chat/api';
import { nav, pinChangeUrl, portalOrigin } from '../src/home/portal';
import { TodoBoard } from '../src/todo/TodoBoard';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

// 가짜 데이터만
const rounds = [
  { id: 'r1', chair: '3번', text: '마취', done: false, createdAt: '' },
  { id: 'r2', chair: '수술실', text: '체크', done: false, createdAt: '' },
  { id: 'r0', chair: '1번', text: '발치', done: true, createdAt: '' },
];
const task = (o: Record<string, unknown>) => ({ done: false, doneAt: null, doneBy: null, createdAt: '', from: '원장실', ...o });
const lists = {
  me: '데스크',
  all: [task({ id: 'a1', target: '전체', text: '소독기 점검' })],
  received: [task({ id: 't1', target: '데스크', text: '보철 환자 전화' })],
  sent: [task({ id: 't2', target: '원장', text: '진단서 서명', from: '데스크', done: true, doneBy: '원장실' })],
};

function stub() {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const m = init?.method ?? 'GET';
    if (url.endsWith('/todo/rounds') && m === 'POST') return json({ item: { id: 'r9' } }, 201);
    if (url.endsWith('/todo/rounds')) return json({ items: rounds });
    if (url.includes('/todo/chips/next')) {
      const after = decodeURIComponent(url.split('after=')[1] ?? '');
      return json(after === '2차프렙' ? { level: 2, words: ['스캔', '임프'] } : after === '2차프렙,스캔' ? { level: 3, words: ['확인'] } : { level: 1, words: [] });
    }
    if (url.endsWith('/todo/chips')) return json({ chips: [{ kind: 'chair', label: '4번', chair: '4번' }, { kind: 'word', label: '본뜨기', count: 3 }, { kind: 'word', label: '2차프렙', count: 0 }] });
    if (url.includes('/move') || url.includes('/done')) return json({ items: rounds, ok: true });
    if (url.endsWith('/todo/tasks') && m === 'POST') return json({ task: {} }, 201);
    if (url.endsWith('/todo/tasks')) return json(lists);
    if (url.includes('/notices')) return json({ notices: [{ id: 'n1', title: '전체 회의 11/3', pinned: true, archivedAt: null }], unacked: 0, canWrite: false });
    throw new Error(url);
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const posted = (f: ReturnType<typeof stub>, path: string) => {
  const c = f.mock.calls.find(([u, i]) => String(u).endsWith(path) && i?.method === 'POST');
  return c ? JSON.parse(String(c[1]?.body)) : undefined;
};

describe('M4 할 일 판 (한 화면)', () => {
  it('전체·공지, 내 자리(역할 이름), 원장 동선이 탭 없이 함께 보인다', async () => {
    stub();
    render(<TodoBoard isOwner={false} kind="데스크" />);
    expect(await screen.findByText('전체 회의 11/3')).toBeInTheDocument();
    expect(await screen.findByText('소독기 점검')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /데스크 할 일/ })).toBeInTheDocument();
    expect(screen.getByText('보철 환자 전화')).toBeInTheDocument();
    expect(screen.getByText('✓ 완료 · 원장실')).toBeInTheDocument();
    expect(screen.getByText('마취')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    // 새 항목 강조
    expect(screen.getByText('보철 환자 전화').closest('li')).toHaveClass('it--new');
    // 보내기 받을 곳에 자기 역할(데스크)은 없음
    const targets = within(screen.getByRole('radiogroup', { name: '받을 곳' })).getAllByRole('radio').map((b) => b.textContent);
    expect(targets).toEqual(['전체', '원장', '기공사', '진료실']);
  });

  it('동선 추가 = 체어 1번 + 말 1번 + Enter, 다음 할 일 강조', async () => {
    const f = stub();
    render(<TodoBoard isOwner kind="데스크" />);
    await screen.findByText('마취');
    expect(screen.getByText('마취').closest('li')).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByRole('button', { name: '4번' }));
    fireEvent.click(screen.getByRole('button', { name: '본뜨기' }));
    fireEvent.submit(screen.getByLabelText('원장 동선 메모'));
    await waitFor(() => expect(posted(f, '/todo/rounds')).toEqual({ chair: '4번', text: '본뜨기', doctorStaffId: null }));
    expect(screen.queryByRole('button', { name: '할 일 설정' })).not.toBeInTheDocument();
  });

  it('연관 문구: 2차프렙 → 스캔·임프만 → 확인, 처음으로', async () => {
    stub();
    render(<TodoBoard isOwner={false} kind="데스크" />);
    fireEvent.click(await screen.findByRole('button', { name: '2차프렙' }));
    expect(await screen.findByRole('button', { name: '스캔' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '임프' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '본뜨기' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '스캔' }));
    expect(await screen.findByRole('button', { name: '확인' })).toBeInTheDocument();
    expect(screen.getByLabelText('원장 동선 메모')).toHaveValue('2차프렙 스캔');
    fireEvent.click(screen.getByRole('button', { name: '↺ 처음으로' }));
    expect(await screen.findByRole('button', { name: '본뜨기' })).toBeInTheDocument();
    // 입력을 지워도 처음으로
    fireEvent.click(screen.getByRole('button', { name: '2차프렙' }));
    await screen.findByRole('button', { name: '스캔' });
    fireEvent.change(screen.getByLabelText('원장 동선 메모'), { target: { value: '' } });
    expect(await screen.findByRole('button', { name: '본뜨기' })).toBeInTheDocument();
  });

  it('할 일 보내기 = 받을 곳 1번 + 글 + Enter', async () => {
    const f = stub();
    render(<TodoBoard isOwner={false} kind="데스크" />);
    fireEvent.click(await screen.findByRole('radio', { name: '전체' }));
    fireEvent.change(screen.getByLabelText('보낼 할 일'), { target: { value: '택배 접수' } });
    fireEvent.submit(screen.getByLabelText('보낼 할 일'));
    await waitFor(() => expect(posted(f, '/todo/tasks')).toEqual({ target: '전체', text: '택배 접수' }));
  });
});

describe('M4 PIN', () => {
  it('409 pin_change_required → 포털 PIN 바꾸기', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'pin_change_required', message: 'PIN 변경 필요' }, 409)));
    const go = vi.spyOn(nav, 'go').mockImplementation(() => {});
    await expect(call('GET', '/todo/rounds')).rejects.toBeTruthy();
    expect(go).toHaveBeenCalledWith(pinChangeUrl(window.location.href));
    expect(pinChangeUrl('http://x/a?b=1')).toBe('/account/pin?next=http%3A%2F%2Fx%2Fa%3Fb%3D1');
  });

  it('포털 출처는 VITE_PORTAL_ORIGIN 설정값(끝 / 제거), 없으면 같은 출처', () => {
    expect(portalOrigin('https://portal.example/')).toBe('https://portal.example');
    expect(portalOrigin('  https://portal.example  ')).toBe('https://portal.example');
    expect(portalOrigin(undefined)).toBe('');
    expect(portalOrigin('')).toBe('');
  });
});
