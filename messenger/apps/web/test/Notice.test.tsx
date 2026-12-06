// S6 공지(M3) — 가짜 API·가짜 WebSocket 으로. 모든 데이터는 가짜.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/api';
import { ChatScreen } from '../src/chat/ChatScreen';
import type { Notice } from '../src/notice/api';
import { FakeWebSocket } from './setup';

const N1 = '01900000-0000-7000-8000-0000000000f1';
const N2 = '01900000-0000-7000-8000-0000000000f2';
const now = new Date().toISOString();
const base = (over: Partial<Notice>): Notice => ({
  id: N1, title: '11/3(월) 오후 휴진 안내', body: '오후는 원내 교육으로 휴진합니다.', pinned: true, authorLabel: '대표원장', createdAt: now,
  archivedAt: null, replacesId: null, ackedHereAt: null, acks: { acked: 1, total: 14 }, ...over,
});

type Call = { url: string; method: string; body: Record<string, unknown> | undefined; interaction: boolean };

function stub(opts: { canWrite: boolean }) {
  const calls: Call[] = [];
  let notices: Notice[] = [base({}), base({ id: N2, title: '재료 주문 마감', body: '금요일 15시까지', pinned: false, authorLabel: '데스크 직원 A', acks: { acked: 3, total: 14 }, ackedHereAt: now })];
  const archived: Notice[] = [base({ id: '01900000-0000-7000-8000-0000000000f0', title: '옛 주차 안내', pinned: false, archivedAt: now })];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body, interaction: new Headers(init?.headers).get('x-messenger-interaction') === 'user' });
    const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const unacked = () => notices.filter((n) => !n.ackedHereAt).length;
    if (url.endsWith('/conversations')) return ok({ conversations: [] });
    if (url.endsWith('/notices?archived=1')) return ok({ notices: archived, unacked: unacked(), canWrite: opts.canWrite });
    if (url.endsWith('/notices') && method === 'GET') return ok({ notices, unacked: unacked(), canWrite: opts.canWrite });
    if (url.endsWith('/notices') && method === 'POST') {
      if (/010-\d{4}-\d{4}/.test(String(body.body)) && !body.confirmSensitive) return ok({ error: 'sensitive_pattern', message: '확인', kinds: ['phone'] }, 422);
      const created = base({ id: '01900000-0000-7000-8000-0000000000f9', title: body.title, body: body.body, pinned: body.pinned, authorLabel: '데스크 직원 A', ackedHereAt: now, replacesId: body.replacesId ?? null });
      notices = [created, ...notices.filter((n) => n.id !== body.replacesId)];
      return ok({ notice: created }, 201);
    }
    const ack = /\/notices\/([^/]+)\/ack$/.exec(url);
    if (ack) {
      notices = notices.map((n) => (n.id === ack[1] ? { ...n, ackedHereAt: now, acks: { ...n.acks, acked: n.acks.acked + 1 } } : n));
      return ok({ notice: notices.find((n) => n.id === ack[1]) });
    }
    const acks = /\/notices\/([^/]+)\/acks$/.exec(url);
    if (acks) return ok({ notice: notices[0], places: [
      { deviceId: 'd1', location: '원장실', purpose: 'owner', ackedAt: now },
      { deviceId: 'd2', location: '체어 3', purpose: 'station', ackedAt: null },
    ] });
    const pin = /\/notices\/([^/]+)\/pin$/.exec(url);
    if (pin) {
      notices = notices.map((n) => (n.id === pin[1] ? { ...n, pinned: body.pinned } : n));
      return ok({ notice: notices.find((n) => n.id === pin[1]) });
    }
    const arch = /\/notices\/([^/]+)\/archive$/.exec(url);
    if (arch) {
      notices = notices.filter((n) => n.id !== arch[1]);
      return ok({ notice: base({ id: arch[1]!, archivedAt: now }) });
    }
    return new Response('{}', { status: 404 });
  }));
  return calls;
}

const placeMe: Me = { mode: 'place', place: { label: '체어 3', purpose: 'station' }, person: null, role: null, isAdmin: false, recheckAt: null, deviceId: 'dev-test' };
const deskMe: Me = { mode: 'person', place: { label: '데스크', purpose: 'desk' }, person: { name: '직원 A' }, role: 'desk', isAdmin: false, recheckAt: new Date(Date.now() + 60_000).toISOString() , deviceId: 'dev-test'};

const openNotices = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^공지\s*확인할 공지/ }));
  return screen.findByRole('heading', { name: '공지', level: 1 });
};

describe('왼쪽 목록의 공지', () => {
  it('맨 위에 공지와 이 기기의 미확인 수(뱃지)', async () => {
    stub({ canWrite: false });
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    expect(await screen.findByLabelText('확인하지 않은 공지 1건')).toHaveTextContent('1');
    expect(screen.getByText('확인할 공지 1건')).toBeInTheDocument();
  });
});

describe('공지 화면(S6)', () => {
  it('고정 표시·작성자·"14대 중 n대 확인", 확인했습니다 → 이 기기 확인함, 뱃지 사라짐', async () => {
    const calls = stub({ canWrite: false });
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    await openNotices();
    expect(calls.filter((c) => c.url.endsWith('/notices') && c.method === 'GET').at(-1)!.interaction).toBe(true); // 사람이 연 화면
    const card = screen.getByRole('article', { name: '11/3(월) 오후 휴진 안내' });
    expect(within(card).getByText('고정')).toBeInTheDocument();
    expect(within(card).getByText('14대 중 1대 확인')).toBeInTheDocument();
    expect(within(card).getByText(/대표원장/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: '확인했습니다' }));
    expect(await within(card).findByText(/이 기기 확인함/)).toBeInTheDocument();
    expect(within(card).getByText('14대 중 2대 확인')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith(`/notices/${N1}/ack`))).toBe(true);
    await waitFor(() => expect(screen.queryByLabelText(/확인하지 않은 공지/)).not.toBeInTheDocument());
    expect(screen.getByText('모두 확인함')).toBeInTheDocument();
  });

  it('공용 상태(쓰기 권한 없음): 새 공지·고정·내리기 버튼이 없다', async () => {
    stub({ canWrite: false });
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    await openNotices();
    expect(screen.queryByRole('button', { name: '+ 새 공지' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '내리기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '상단 고정' })).not.toBeInTheDocument();
  });

  it('기기별 보기: 자리마다 확인 시각 또는 "아직"', async () => {
    stub({ canWrite: false });
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    await openNotices();
    const card = screen.getByRole('article', { name: '11/3(월) 오후 휴진 안내' });
    fireEvent.click(within(card).getByRole('button', { name: '기기별 보기' }));
    const grid = await within(card).findByRole('list', { name: '기기별 확인' });
    expect(await within(grid).findByText('원장실')).toBeInTheDocument();
    expect(within(grid).getByText('아직')).toBeInTheDocument();
  });

  it('데스크: 새 공지 올리기(제목·내용·상단 고정) — clientId 와 함께, 목록 맨 위에', async () => {
    const calls = stub({ canWrite: true });
    render(<ChatScreen kind="진료실" me={deskMe} onSessionChange={() => {}} />);
    await openNotices();
    fireEvent.click(screen.getByRole('button', { name: '+ 새 공지' }));
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '점심시간 변경' } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '오늘 점심은 13:30부터' } });
    fireEvent.click(screen.getByLabelText('상단 고정'));
    fireEvent.click(screen.getByRole('button', { name: '게시' }));
    expect(await screen.findByRole('article', { name: '점심시간 변경' })).toBeInTheDocument();
    const p = calls.find((c) => c.method === 'POST' && c.url.endsWith('/notices'))!;
    expect(p.body).toMatchObject({ title: '점심시간 변경', body: '오늘 점심은 13:30부터', pinned: true, confirmSensitive: false });
    expect(p.body).toHaveProperty('clientId');
    expect(screen.queryByRole('form', { name: '새 공지' })).not.toBeInTheDocument();
  });

  it('제목 41자·빈 내용이면 게시 버튼이 꺼지고, 전화번호 형태는 먼저 경고 → "그래도 올리기"', async () => {
    const calls = stub({ canWrite: true });
    render(<ChatScreen kind="진료실" me={deskMe} onSessionChange={() => {}} />);
    await openNotices();
    fireEvent.click(screen.getByRole('button', { name: '+ 새 공지' }));
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '가'.repeat(41) } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '내용' } });
    expect(screen.getByText('41/40')).toHaveClass('composer__count--over');
    expect(screen.getByRole('button', { name: '게시' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('제목'), { target: { value: '보호자 연락' } });
    fireEvent.change(screen.getByLabelText('내용'), { target: { value: '보호자 010-1234-5678' } });
    fireEvent.click(screen.getByRole('button', { name: '게시' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('전화번호처럼 보이는 내용이 있습니다');
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/notices'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '그래도 올리기' }));
    expect(await screen.findByRole('article', { name: '보호자 연락' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/notices'))!.body).toMatchObject({ confirmSensitive: true });
  });

  it('바꿔 올리기: 내용이 채워진 쓰기 → 그대로면 못 올림, 고치면 replacesId 로 올리고 옛 공지는 목록에서 빠짐', async () => {
    const calls = stub({ canWrite: true });
    render(<ChatScreen kind="진료실" me={deskMe} onSessionChange={() => {}} />);
    await openNotices();
    const card = screen.getByRole('article', { name: '재료 주문 마감' });
    fireEvent.click(within(card).getByRole('button', { name: '바꿔 올리기' }));
    const form = screen.getByRole('form', { name: '바꿔 올리기' });
    expect(within(form).getByText(/옛 공지/)).toHaveTextContent('재료 주문 마감');
    expect(within(form).getByLabelText('제목')).toHaveValue('재료 주문 마감');
    expect(within(form).getByRole('button', { name: '바꿔 올리기' })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('내용'), { target: { value: '목요일 15시까지로 앞당김' } });
    fireEvent.click(within(form).getByRole('button', { name: '바꿔 올리기' }));
    await waitFor(() => expect(screen.getAllByRole('article', { name: '재료 주문 마감' })).toHaveLength(1));
    expect(screen.getByText('목요일 15시까지로 앞당김')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/notices'))!.body).toMatchObject({ replacesId: N2 });
  });

  it('고정 풀기, 내리기는 두 번 눌러야(정말 내리기)', async () => {
    const calls = stub({ canWrite: true });
    render(<ChatScreen kind="진료실" me={deskMe} onSessionChange={() => {}} />);
    await openNotices();
    const card = screen.getByRole('article', { name: '11/3(월) 오후 휴진 안내' });
    fireEvent.click(within(card).getByRole('button', { name: '고정 풀기' }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith(`/notices/${N1}/pin`))?.body).toEqual({ pinned: false }));
    fireEvent.click(within(card).getByRole('button', { name: '내리기' }));
    expect(calls.some((c) => c.url.endsWith('/archive'))).toBe(false);
    fireEvent.click(within(card).getByRole('button', { name: '정말 내리기' }));
    await waitFor(() => expect(screen.queryByRole('article', { name: '11/3(월) 오후 휴진 안내' })).not.toBeInTheDocument());
  });

  it('내린 공지 보기: 읽기만(확인·관리 버튼 없음), 다시 게시 중 공지로', async () => {
    stub({ canWrite: true });
    render(<ChatScreen kind="진료실" me={deskMe} onSessionChange={() => {}} />);
    await openNotices();
    fireEvent.click(screen.getByRole('button', { name: '내린 공지 보기' }));
    const card = await screen.findByRole('article', { name: '옛 주차 안내' });
    expect(within(card).getByText(/내림/)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: '확인했습니다' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: '내리기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ 새 공지' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '게시 중인 공지 보기' }));
    expect(await screen.findByRole('article', { name: '재료 주문 마감' })).toBeInTheDocument();
  });

  it('실시간 notice.changed 가 오면 목록을 다시 읽는다(백그라운드 — 세션 연장 없음)', async () => {
    const calls = stub({ canWrite: false });
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    await screen.findByLabelText('확인하지 않은 공지 1건');
    const before = calls.filter((c) => c.url.endsWith('/notices')).length;
    await act(async () => FakeWebSocket.last!.emit({ type: 'notice.changed', noticeId: N1 }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/notices')).length).toBe(before + 1));
    expect(calls.filter((c) => c.url.endsWith('/notices')).at(-1)!.interaction).toBe(false);
  });
});
