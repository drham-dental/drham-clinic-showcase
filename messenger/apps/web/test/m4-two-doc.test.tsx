// 두 원장 동선(원장님 2026-10-31 21:04 요청, 21:19 출근만으로 결정). 사람·id 는 모두 가짜.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Rounds, UNDO_MS } from '../src/todo/TodoBoard';
import { addTarget, parseKioskBoard, twoDocState, type BoardStaff } from '../src/todo/twoDoc';

const KIM = '00000000-0000-4000-8000-00000000a002';
const NOW = Date.parse('2026-10-31T10:00:00+09:00');
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const item = (id: string, chair: string, doctorStaffId: string | null, done = false) => ({ id, chair, text: `가짜 ${chair}`, done, createdAt: '', doctorStaffId });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('twoDocState: 출근만으로 두 칸', () => {
  const kim = (o: Partial<BoardStaff>): BoardStaff[] => [{ id: KIM, name: '김보존', clockIn: null, clockOut: null, ...o }];
  const open2 = [item('a', '6번', KIM)];
  it('설정 없음·출근 없음이면 한 칸, 출근하면 두 칸', () => {
    expect(twoDocState({ secondId: null, board: kim({ clockIn: '08:50' }), items: [], now: NOW }).split).toBe(false);
    expect(twoDocState({ secondId: KIM, board: kim({}), items: [], now: NOW }).split).toBe(false);
    expect(twoDocState({ secondId: KIM, board: kim({ clockIn: '2026-10-30T08:50:00+09:00' }), items: [], now: NOW }).split).toBe(false);
    expect(twoDocState({ secondId: KIM, board: kim({ clockIn: '2026-10-31T08:50:00+09:00' }), items: [], now: NOW })).toMatchObject({ split: true, canAddSecond: true, clockedOut: null });
  });
  it('퇴근하면 남은 줄이 있는 동안만 칸이 남고 새로 넣지 못함', () => {
    const b = kim({ clockIn: '08:50', clockOut: '18:10' });
    expect(twoDocState({ secondId: KIM, board: b, items: open2, now: NOW })).toMatchObject({ split: true, canAddSecond: false, clockedOut: '18:10' });
    expect(twoDocState({ secondId: KIM, board: b, items: [item('a', '6번', KIM, true)], now: NOW }).split).toBe(false);
  });
  it('출퇴근판에 없는(퇴사) id 는 무시, 판을 못 읽으면 남은 줄만 보여 줌', () => {
    expect(twoDocState({ secondId: KIM, board: [], items: open2, now: NOW }).split).toBe(false);
    expect(twoDocState({ secondId: KIM, board: null, items: open2, now: NOW })).toMatchObject({ split: true, canAddSecond: false });
  });
  it('추가할 곳: 직접 고름 > 체어 기본 > 이 PC 기본, 받을 수 없으면 대표원장', () => {
    const two = twoDocState({ secondId: KIM, board: kim({ clockIn: '08:50' }), items: [], now: NOW });
    const base = { chair: null, chairDefault: { '6번': KIM, '1번': 'owner' }, myDoctor: null, two };
    expect(addTarget({ ...base, picked: undefined })).toBeNull();
    expect(addTarget({ ...base, picked: undefined, chair: '6번' })).toBe(KIM);
    expect(addTarget({ ...base, picked: undefined, chair: '1번', myDoctor: KIM })).toBeNull();
    expect(addTarget({ ...base, picked: null, chair: '6번' })).toBeNull();
    expect(addTarget({ ...base, picked: undefined, myDoctor: KIM })).toBe(KIM);
    expect(addTarget({ ...base, picked: KIM, two: { split: false } })).toBeNull();
  });
  it('출퇴근판 모양을 넉넉히 읽는다', () => {
    expect(parseKioskBoard({ staff: [{ id: KIM, name: '김보존', clockIn: '08:50' }, { staff_id: 2, display_name: '직원 B', clock_in: null }] })).toEqual([
      { id: KIM, name: '김보존', clockIn: '08:50', clockOut: null },
      { id: '2', name: '직원 B', clockIn: null, clockOut: null },
    ]);
  });
});

describe('Rounds 두 칸 화면', () => {
  function stub(clockOut: string | null = null) {
    let items = [item('p1', '3번', null), item('p2', '5번', null), item('s1', '6번', KIM)];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      const m = init?.method ?? 'GET';
      if (url === '/api/kiosk/board') return json({ staff: [{ id: KIM, name: '김보존', clockIn: '08:50', clockOut }] });
      if (url.endsWith('/todo/settings')) return json({ settings: { chairs: ['3번', '6번'], deviceKinds: {}, secondDoctorStaffId: KIM, chairDefaultDoctor: { '6번': KIM } }, canEdit: true, myDoctor: null });
      if (url.endsWith('/doctor')) {
        const b = JSON.parse(String(init?.body));
        const id = url.split('/').at(-2)!;
        items = items.map((i) => (i.id === id ? { ...i, doctorStaffId: b.doctorStaffId } : i));
        return json({ items });
      }
      if (url.endsWith('/todo/rounds') && m === 'POST') return json({ item: {} }, 201);
      if (url.endsWith('/todo/rounds')) return json({ items });
      if (url.endsWith('/todo/chips')) return json({ chips: [{ kind: 'chair', label: '6번', chair: '6번' }] });
      throw new Error(url);
    });
    vi.stubGlobal('fetch', f);
    return f;
  }
  const body = (f: ReturnType<typeof stub>, end: string) =>
    f.mock.calls.filter(([u, i]) => String(u).endsWith(end) && i?.method === 'POST').map(([, i]) => JSON.parse(String(i?.body)));

  it('출근한 날 두 칸, 각 칸 번호, → 다른 원장 1탭 + 5초 되돌리기(원래 원장·자리)', async () => {
    const f = stub();
    const onSplit = vi.fn();
    render(<Rounds isOwner={false} onSplit={onSplit} kind="데스크" />);
    const kimCol = await screen.findByLabelText('김원장 동선 순서');
    const primary = screen.getByLabelText('대표원장 동선 순서');
    expect(within(primary).getAllByRole('listitem')).toHaveLength(2);
    expect(within(kimCol).getByText('가짜 6번')).toBeInTheDocument();
    await waitFor(() => expect(onSplit).toHaveBeenLastCalledWith(true));
    fireEvent.click(screen.getByRole('button', { name: '5번 가짜 5번 → 김원장' }));
    await waitFor(() => expect(within(screen.getByLabelText('김원장 동선 순서')).getByText('가짜 5번').closest('li')).toHaveClass('moved'));
    expect(body(f, '/p2/doctor')).toEqual([{ doctorStaffId: KIM }]);
    expect(screen.getByRole('status')).toHaveTextContent('김원장 목록 맨 아래로 옮김');
    fireEvent.click(screen.getByRole('button', { name: '되돌리기' }));
    await waitFor(() => expect(body(f, '/p2/doctor')).toEqual([{ doctorStaffId: KIM }, { doctorStaffId: null, toIndex: 1 }]));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('되돌리기 토스트는 5초 뒤 사라짐', async () => {
    stub();
    render(<Rounds isOwner={false} kind="데스크" />);
    const btn = await screen.findByRole('button', { name: '3번 가짜 3번 → 김원장' });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(btn);
    await screen.findByRole('status');
    await act(async () => void vi.advanceTimersByTime(UNDO_MS + 10));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('추가할 곳: 체어 기본(6번 → 김원장), 한 번 추가하면 기본값으로', async () => {
    const f = stub();
    render(<Rounds isOwner={false} kind="데스크" />);
    await screen.findByLabelText('김원장 동선 순서');
    const sel = screen.getByLabelText('추가할 곳');
    expect(within(sel).getByRole('button', { name: '대표원장' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '6번' }));
    expect(within(sel).getByRole('button', { name: '김원장' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('원장 동선 메모'), { target: { value: '근관' } });
    fireEvent.submit(screen.getByLabelText('원장 동선 메모'));
    await waitFor(() => expect(body(f, '/todo/rounds')).toEqual([{ chair: '6번', text: '근관', doctorStaffId: KIM }]));
    await waitFor(() => expect(within(screen.getByLabelText('추가할 곳')).getByRole('button', { name: '대표원장' })).toHaveAttribute('aria-pressed', 'true'));
  });

  it('퇴근 후: 헤더에 퇴근 시각, 추가할 곳 칩 없음, 남은 줄은 보임', async () => {
    stub('18:10');
    render(<Rounds isOwner={false} kind="데스크" />);
    await screen.findByLabelText('김원장 동선 순서');
    expect(screen.getByText('퇴근 18:10')).toBeInTheDocument();
    expect(screen.queryByLabelText('추가할 곳')).not.toBeInTheDocument();
  });
});
