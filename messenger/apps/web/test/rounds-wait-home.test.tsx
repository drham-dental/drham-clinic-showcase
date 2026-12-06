// 동선 대기중 배지·사유, 담당 어시 표시, 귀가, 진료실 PC 아래 입력칸 없음(원장님 2026-11-03). 이름은 모두 가짜.
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Rounds } from '../src/todo/TodoBoard';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const base = { createdAt: '', doctorStaffId: null, receptionId: null, patientName: null, waiting: false, waitReason: null, assistant: null };

function stub() {
  let rounds: Record<string, unknown>[] = [
    { ...base, id: 'a', chair: '1번', text: '체크', done: false, patientName: '홍길동', assistant: { staffId: 's1', name: '박보조' } },
    { ...base, id: 'b', chair: '3번', text: '스캔', done: true, patientName: '김철수' },
  ];
  let learned: string[] = [];
  const DEF = ['컨택 애딩', '약국 다녀오시는 중', '대기실', '보철물 연마/세척중'];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const m = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url === '/api/kiosk/board') return json({ staff: [] });
    if (url.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번', '3번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (url.endsWith('/todo/rounds')) return json({ items: rounds.filter((r) => !r.home) });
    if (url.endsWith('/todo/chips')) return json({ chips: [{ kind: 'chair', label: '1번', chair: '1번' }] });
    if (url.endsWith('/todo/wait-reasons')) return json({ reasons: [...DEF, ...learned], defaults: DEF });
    if (url.endsWith('/reception')) return json({ available: true, items: [] });
    const [, id, act] = url.match(/\/todo\/rounds\/([^/]+)\/(\w+)$/) ?? [];
    if (id && act === 'wait') {
      if (body.reason && !DEF.includes(body.reason)) learned = [...learned, body.reason];
      rounds = rounds.map((r) => (r.id === id ? { ...r, waiting: body.waiting, waitReason: body.waiting ? body.reason : null } : r));
      return json({ items: rounds });
    }
    if (id && act === 'text') {
      rounds = rounds.map((r) => (r.id === id ? { ...r, text: body.text.trim() || '접수' } : r));
      return json({ items: rounds.filter((r) => !r.home) });
    }
    if (id && act === 'home') {
      rounds = rounds.map((r) => (r.id === id ? { ...r, home: body.home } : r));
      return json({ items: rounds.filter((r) => !r.home) });
    }
    throw new Error(`${m} ${url}`);
  });
  vi.stubGlobal('fetch', f);
  return f;
}
const calls = (f: ReturnType<typeof stub>, part: string) => f.mock.calls.filter(([u, i]) => String(u).includes(part) && i?.method === 'POST');

describe('동선 대기중·귀가', () => {
  it('대기 → 사유 버튼 → 대기중 배지 옆에 사유, 직접 적은 사유도', async () => {
    const f = stub();
    render(<Rounds isOwner={false} kind="원장" />);
    const list = await screen.findByLabelText('원장 동선 순서');
    await within(list).findByText('홍길동');
    expect(list.textContent).toContain('어시 박보조'); // 담당 어시(아이콘 없이 글자만)
    expect(list.textContent).not.toContain('👤');
    fireEvent.click(within(list).getByRole('button', { name: '대기: 1번 홍길동 · 체크' }));
    const picker = await within(list).findByRole('group', { name: '대기 사유' });
    fireEvent.click(await within(picker).findByRole('button', { name: '약국 다녀오시는 중' }));
    await within(list).findByText('대기중');
    expect(list.textContent).toContain('대기중 · 약국 다녀오시는 중');
    expect(JSON.parse(String(calls(f, '/rounds/a/wait')[0]![1]?.body))).toEqual({ waiting: true, reason: '약국 다녀오시는 중' });
    // 풀기
    fireEvent.click(within(list).getByRole('button', { name: /대기 풀기/ }));
    await waitFor(() => expect(within(list).queryByText('대기중')).toBeNull());
    // 직접 적기
    fireEvent.click(within(list).getByRole('button', { name: /^대기:/ }));
    const p2 = await within(list).findByRole('group', { name: '대기 사유' });
    fireEvent.change(within(p2).getByLabelText('대기 사유 직접 적기'), { target: { value: '사진 촬영' } });
    fireEvent.click(within(p2).getByRole('button', { name: '대기 ↵' }));
    await waitFor(() => expect(list.textContent).toContain('대기중 · 사진 촬영'));
  });

  it('귀가는 끝난 줄에만, 누르면 목록에서 빠지고 되돌리기', async () => {
    const f = stub();
    render(<Rounds isOwner={false} kind="원장" />);
    const list = await screen.findByLabelText('원장 동선 순서');
    await within(list).findByText('김철수');
    expect(within(list).getAllByRole('button', { name: /^귀가/ })).toHaveLength(1);
    fireEvent.click(within(list).getByRole('button', { name: '귀가: 3번 김철수 · 스캔' }));
    await waitFor(() => expect(within(list).queryByText('김철수')).toBeNull());
    const toast = screen.getByRole('status');
    expect(toast.textContent).toContain('김철수 · 스캔 귀가');
    fireEvent.click(within(toast).getByRole('button', { name: '되돌리기' }));
    await within(list).findByText('김철수');
    expect(JSON.parse(String(calls(f, '/rounds/b/home').at(-1)![1]?.body))).toEqual({ home: false });
  });

  it.each(['진료실', '체어', '원장', '기공사'] as const)('%s PC 는 아래 체어 버튼·진료내용 입력칸이 없다', async (kind) => {
    stub();
    render(<Rounds isOwner={false} kind={kind} />);
    await screen.findByText('홍길동');
    expect(screen.queryByLabelText('원장 동선 메모')).toBeNull();
    expect(screen.queryByRole('button', { name: '1번' })).toBeNull();
  });

  it('데스크 PC 에만 아래 입력칸이 있다', async () => {
    stub();
    render(<Rounds isOwner={false} kind="데스크" />);
    expect(await screen.findByLabelText('원장 동선 메모')).toBeTruthy();
  });

  it('진료실 PC 에서도 줄 내용을 눌러 고침: Enter 저장, Esc 취소', async () => {
    const f = stub();
    render(<Rounds isOwner={false} kind="진료실" />);
    const list = await screen.findByLabelText('원장 동선 순서');
    fireEvent.click(within(list).getAllByRole('button', { name: '내용 고치기: 홍길동' })[0]!);
    const box = screen.getByLabelText('내용 고치기: 홍길동');
    expect((box as HTMLInputElement).value).toBe('체크');
    fireEvent.change(box, { target: { value: '임시 접착' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(f.mock.calls.some(([u]) => String(u).endsWith('/text'))).toBe(false);
    fireEvent.click(within(list).getByRole('button', { name: '내용 고치기: 홍길동' }));
    const box2 = screen.getByLabelText('내용 고치기: 홍길동');
    fireEvent.change(box2, { target: { value: '임시 접착' } });
    fireEvent.keyDown(box2, { key: 'Enter' });
    await within(list).findByText(/임시 접착/);
    const call = f.mock.calls.find(([u]) => String(u).endsWith('/todo/rounds/a/text'))!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({ text: '임시 접착' });
    expect(screen.queryByLabelText('원장 동선 메모')).toBeNull(); // 아래 입력칸은 여전히 데스크만
  });
});
