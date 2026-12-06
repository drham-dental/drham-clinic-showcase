// 접수 대기 → 체어 배정(원장님 2026-10-31 21:31 · 22:24 환자 누르고 체어). 환자 이름은 모두 가짜.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Rounds, UNDO_MS } from '../src/todo/TodoBoard';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stub(o: { available?: boolean; conflict?: boolean } = {}) {
  let waiting = [{ id: 'r1', patientName: '홍길동', note: '2차프렙 스캔', createdAt: '' }, { id: 'r2', patientName: '김철수', note: '', createdAt: '' }];
  let rounds: unknown[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const m = init?.method ?? 'GET';
    // 가짜 직원: 박보조(출근), 이쉬는(출근 전), 소독가짜(서버 설정으로 뺌)
    if (url === '/api/kiosk/board')
      return json({ staff: [
        { id: '00000000-0000-4000-8000-00000000b002', name: '이쉬는', clockIn: null, clockOut: null },
        { id: '00000000-0000-4000-8000-00000000b001', name: '박보조', clockIn: '08:50', clockOut: null },
        { id: '00000000-0000-4000-8000-00000000b003', name: '소독가짜', clockIn: '08:40', clockOut: null },
      ] });
    if (url.endsWith('/todo/assistants')) return json({ exclude: ['00000000-0000-4000-8000-00000000b003'], fixed: ['00000000-0000-4000-8000-00000000b003'], chosen: [], editable: false });
    if (url.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번', '3번', '수술실'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (url.endsWith('/todo/rounds')) return json({ items: rounds });
    if (url.endsWith('/todo/chips')) return json({ chips: [{ kind: 'chair', label: '1번', chair: '1번' }, { kind: 'chair', label: '3번', chair: '3번' }, { kind: 'chair', label: '수술실', chair: '수술실' }, { kind: 'word', label: '스캔', count: 3 }] });
    if (url.includes('/todo/chips/next')) return json({ level: 2, words: ['체크'] });
    if (url.endsWith('/reception') && m === 'GET') return json({ available: o.available ?? true, items: o.available === false ? [] : waiting });
    if (url.endsWith('/reception') && m === 'POST') {
      const b = JSON.parse(String(init?.body));
      waiting = [...waiting, { id: 'r3', patientName: b.patientName, note: b.note, createdAt: '' }];
      return json({ item: waiting.at(-1) }, 201);
    }
    if (url.endsWith('/assign') && m === 'POST') {
      if (o.conflict) return json({ error: { code: 'already_assigned', message: '이미 배정' } }, 409);
      const id = url.split('/').at(-2)!;
      const p = waiting.find((x) => x.id === id)!;
      waiting = waiting.filter((x) => x.id !== id);
      const b = JSON.parse(String(init?.body));
      rounds = [{ id: 'k1', chair: b.chair, text: p.note || '접수', done: false, createdAt: '', doctorStaffId: null, receptionId: id, patientName: p.patientName }];
      return json({ item: rounds[0] }, 201);
    }
    if (url.endsWith('/assign') && m === 'DELETE') {
      rounds = [];
      waiting = [{ id: 'r1', patientName: '홍길동', note: '2차프렙 스캔', createdAt: '' }, ...waiting];
      return json({ ok: true });
    }
    throw new Error(`${m} ${url}`);
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const calls = (f: ReturnType<typeof stub>, part: string, method = 'POST') => f.mock.calls.filter(([u, i]) => String(u).includes(part) && (i?.method ?? 'GET') === method);

describe('접수 대기', () => {
  it('카드는 이름 · 메모만(체어 버튼 없음), 환자 → 체어 2탭 배정, 동선에 이름 · 메모, 5초 되돌리기', async () => {
    const f = stub();
    render(<Rounds isOwner={false} kind="체어" />);
    const box = await screen.findByLabelText('접수 대기');
    await within(box).findByText('홍길동');
    expect(screen.queryByLabelText('원장 동선 메모')).toBeNull(); // 체어 PC 는 아래 입력칸 없음
    expect(within(box).queryByLabelText('배정할 체어')).toBeNull();
    expect(within(box).queryByLabelText('환자 이름')).toBeNull(); // 체어 PC 는 접수 입력 없음
    fireEvent.click(within(box).getByRole('button', { name: /홍길동/ })); // 1탭
    const chairs = within(box).getByLabelText('배정할 체어');
    fireEvent.click(within(chairs).getByRole('button', { name: '3번' })); // 2탭
    // 3탭: 오늘 출근한 진료실 직원 중 담당 어시(또는 건너뛰기)
    const staff = within(box).getByLabelText('담당 어시');
    const pak = await within(staff).findByRole('button', { name: '박보조' });
    // 재직자 전원: 출근한 사람 먼저, 출근 전은 흐리게, 뺀 사람은 없음
    const names = within(staff).getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['박보조', '이쉬는', '건너뛰기']);
    expect(within(staff).getByRole('button', { name: '이쉬는' }).className).toContain('chip--off');
    expect(pak.className).not.toContain('chip--off');
    fireEvent.click(pak);
    await waitFor(() => expect(calls(f, '/reception/r1/assign')).toHaveLength(1));
    expect(JSON.parse(String(calls(f, '/reception/r1/assign')[0]![1]?.body))).toEqual({ chair: '3번', doctorStaffId: null, assistant: { staffId: '00000000-0000-4000-8000-00000000b001', name: '박보조' } });
    const list = await screen.findByLabelText('원장 동선 순서');
    await within(list).findByText('홍길동');
    expect(list.textContent).toContain('홍길동 · 2차프렙 스캔');
    expect(within(box).queryByText('홍길동')).toBeNull();
    const toast = screen.getByRole('status');
    expect(toast.textContent).toContain('홍길동 → 3번 배정');
    fireEvent.click(within(toast).getByRole('button', { name: '되돌리기' }));
    await waitFor(() => expect(calls(f, '/reception/r1/assign', 'DELETE')).toHaveLength(1));
    await within(box).findByText('홍길동');
  });

  it('다시 누르거나 Esc 로 선택 취소', async () => {
    stub();
    render(<Rounds isOwner={false} kind="진료실" />);
    const box = await screen.findByLabelText('접수 대기');
    const card = await within(box).findByRole('button', { name: /김철수/ });
    fireEvent.click(card);
    expect(within(box).getByLabelText('배정할 체어')).toBeTruthy();
    fireEvent.click(card);
    expect(within(box).queryByLabelText('배정할 체어')).toBeNull();
    fireEvent.click(card);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(within(box).queryByLabelText('배정할 체어')).toBeNull();
  });

  it('동시에 누르면 409 → 알림 후 목록 새로 읽기', async () => {
    const f = stub({ conflict: true });
    render(<Rounds isOwner={false} kind="원장" />);
    const box = await screen.findByLabelText('접수 대기');
    fireEvent.click(await within(box).findByRole('button', { name: /홍길동/ }));
    fireEvent.click(within(within(box).getByLabelText('배정할 체어')).getByRole('button', { name: '1번' }));
    fireEvent.click(within(within(box).getByLabelText('담당 어시')).getByRole('button', { name: '건너뛰기' }));
    expect((await screen.findByRole('alert')).textContent).toContain('이미 다른 PC 에서 배정');
    expect(screen.queryByRole('status')).toBeNull();
    await waitFor(() => expect(calls(f, '/reception', 'GET').length).toBeGreaterThan(1));
  });

  it('데스크: 이름 + Tab + 메모(말 버튼) + Enter, 이름은 말 버튼·연관 문구에 넣지 않음', async () => {
    const f = stub();
    render(<Rounds isOwner={false} kind="데스크" />);
    const name = await screen.findByLabelText('환자 이름');
    fireEvent.change(name, { target: { value: '이몽룡' } });
    const note = screen.getByLabelText('접수 메모');
    fireEvent.focus(note);
    fireEvent.click(screen.getByRole('button', { name: '스캔' }));
    expect((note as HTMLInputElement).value).toBe('스캔');
    expect((screen.getByLabelText('원장 동선 메모') as HTMLInputElement).value).toBe('');
    fireEvent.submit(note.closest('form')!);
    await waitFor(() => expect(calls(f, '/reception')).toHaveLength(1));
    expect(JSON.parse(String(calls(f, '/reception')[0]![1]?.body))).toEqual({ patientName: '이몽룡', note: '스캔' });
    // 이름은 /reception 말고 어디에도 가지 않는다
    for (const [u, i] of f.mock.calls) if (!String(u).endsWith('/reception')) expect(`${u} ${i?.body ?? ''}`).not.toContain(encodeURIComponent('이몽룡'));
    for (const [u, i] of f.mock.calls) if (!String(u).endsWith('/reception')) expect(`${u} ${i?.body ?? ''}`).not.toContain('이몽룡');
    expect(calls(f, '/todo/rounds')).toHaveLength(0);
    await waitFor(() => expect((name as HTMLInputElement).value).toBe(''));
  });

  it('기공사 PC·표 없음(available=false)이면 접수 대기를 숨김', async () => {
    const f = stub();
    const { unmount } = render(<Rounds isOwner={false} kind="기공사" />);
    await screen.findByLabelText('원장 동선 순서');
    expect(screen.queryByLabelText('접수 대기')).toBeNull();
    expect(calls(f, '/reception', 'GET')).toHaveLength(0);
    unmount();
    stub({ available: false });
    render(<Rounds isOwner={false} kind="데스크" />);
    await screen.findByLabelText('원장 동선 순서');
    await act(async () => {});
    expect(screen.queryByLabelText('접수 대기')).toBeNull();
  });

  it('되돌리기 토스트는 5초 뒤 사라짐', async () => {
    stub();
    render(<Rounds isOwner={false} kind="체어" />);
    const box = await screen.findByLabelText('접수 대기');
    fireEvent.click(await within(box).findByRole('button', { name: /홍길동/ }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(within(within(box).getByLabelText('배정할 체어')).getByRole('button', { name: '수술실' }));
    fireEvent.click(within(within(box).getByLabelText('담당 어시')).getByRole('button', { name: '건너뛰기' }));
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    await act(async () => void vi.advanceTimersByTime(UNDO_MS + 10));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
