// 오늘 예약 클릭으로 접수 칸 채우기. 이름은 모두 가짜.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Rounds } from '../src/todo/TodoBoard';
import { TODAY_APPOINTMENTS_URL } from '../src/todo/today-appointments';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const sample = {
  ok: true,
  dbUnreachable: false,
  date: '2026-11-17',
  items: [
    { apptId: 8801, chartNo: 'S8801', name: '예시환자 가', time: '10:00', memo: '레진 충전', doctor: '원장' },
    { apptId: 8803, chartNo: 'S8802', name: '예시환자 나', time: '14:30', memo: '정기검진', doctor: null },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stub(appt: () => Response, extra: { waiting?: { id: string; patientName: string; note: string; createdAt: string; chartNo?: string }[] } = {}) {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const m = init?.method ?? 'GET';
    if (u === TODAY_APPOINTMENTS_URL || u.startsWith(`${TODAY_APPOINTMENTS_URL}?`)) return appt();
    if (u.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (u.endsWith('/todo/rounds')) return json({ items: [] });
    if (u.endsWith('/todo/chips')) return json({ chips: [] });
    if (u.endsWith('/holds')) return json({ holds: [], canSet: false, myChair: null });
    if (u.endsWith('/reception') && m === 'GET') return json({ available: true, items: extra.waiting ?? [] });
    if (u.endsWith('/reception') && m === 'POST') return json({ item: { id: 'n1', patientName: '예시환자 나', note: '정기검진', createdAt: '' } }, 201);
    if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: false });
    return json({});
  });
  vi.stubGlobal('fetch', f);
  return f;
}

describe('오늘 예약으로 접수 칸 채우기', () => {
  it('200이면 시간·이름·차트를 보여주고, 클릭하면 칸을 채운다', async () => {
    const f = stub(() => json(sample));
    render(<Rounds isOwner={false} kind="데스크" />);
    const list = await screen.findByLabelText('오늘 예약');
    expect(list.textContent).toContain('10:00');
    expect(list.textContent).toContain('예시환자 가');
    expect(list.textContent).toContain('S8801');
    expect(list.textContent).toContain('레진 충전');
    fireEvent.click(screen.getByRole('button', { name: /예시환자 가/ }));
    expect((screen.getByLabelText('환자 이름') as HTMLInputElement).value).toBe('예시환자 가');
    expect((screen.getByLabelText('차트번호') as HTMLInputElement).value).toBe('S8801');
    expect((screen.getByLabelText('접수 메모') as HTMLInputElement).value).toBe('레진 충전');
    fireEvent.change(screen.getByLabelText('접수 메모'), { target: { value: '레진 충전 확인' } });
    fireEvent.submit(screen.getByLabelText('접수 메모').closest('form')!);
    await waitFor(() => expect(f.mock.calls.some(([u, i]) => String(u).endsWith('/reception') && i?.method === 'POST')).toBe(true));
    const post = f.mock.calls.find(([u, i]) => String(u).endsWith('/reception') && i?.method === 'POST')!;
    expect(JSON.parse(String(post[1]?.body))).toEqual({ patientName: '예시환자 가', note: '레진 충전 확인' });
    expect(String(post[1]?.body)).not.toContain('S8801');
  });

  it('이미 접수된 차트번호는 흐리고 접수됨', async () => {
    stub(() => json(sample), { waiting: [{ id: 'w1', patientName: '다른이름', note: '', createdAt: '', chartNo: 'S8801' }] });
    render(<Rounds isOwner={false} kind="데스크" />);
    const row = await screen.findByRole('button', { name: /예시환자 가/ });
    expect(row).toBeDisabled();
    expect(row.className).toContain('appt__row--done');
    expect(row.textContent).toContain('접수됨');
    expect(screen.getByRole('button', { name: /예시환자 나/ })).toBeEnabled();
  });

  it('503과 dbUnreachable 은 덴트웹 서버 꺼짐, 타이핑 접수는 그대로', async () => {
    stub(() => json({ ok: false, dbUnreachable: true }, 503));
    const { unmount } = render(<Rounds isOwner={false} kind="데스크" />);
    expect(await screen.findByText('덴트웹 서버 꺼짐')).toBeInTheDocument();
    expect(screen.queryByLabelText('오늘 예약')).toBeNull();
    expect(screen.getByLabelText('환자 이름')).toBeInTheDocument();
    unmount();
    stub(() => json({ ok: true, dbUnreachable: true, items: sample.items }));
    render(<Rounds isOwner={false} kind="데스크" />);
    expect(await screen.findByText('덴트웹 서버 꺼짐')).toBeInTheDocument();
    expect(screen.queryByText('예시환자 가')).toBeNull();
  });

  it('403과 빈 목록은 예약 칸만 숨긴다', async () => {
    stub(() => json({ error: 'forbidden' }, 403));
    const { unmount } = render(<Rounds isOwner={false} kind="데스크" />);
    await screen.findByLabelText('환자 이름');
    await waitFor(() => expect(screen.queryByText('덴트웹 서버 꺼짐')).toBeNull());
    expect(screen.queryByLabelText('오늘 예약')).toBeNull();
    unmount();
    stub(() => json({ ok: true, dbUnreachable: false, date: '2026-11-17', items: [] }));
    render(<Rounds isOwner={false} kind="데스크" />);
    await screen.findByLabelText('환자 이름');
    await waitFor(() => expect(screen.queryByLabelText('오늘 예약')).toBeNull());
    expect(screen.queryByText('덴트웹 서버 꺼짐')).toBeNull();
  });

  it('기공사 화면은 예약 목록을 부르지 않는다', async () => {
    const f = stub(() => json(sample));
    render(<Rounds isOwner={false} kind="기공사" />);
    await screen.findByLabelText('원장 동선 순서');
    expect(f.mock.calls.some(([u]) => String(u).includes('today-appointments'))).toBe(false);
    expect(screen.queryByLabelText('오늘 예약')).toBeNull();
  });
});
