// S1 대화 화면(M2) — 가짜 API·가짜 WebSocket 으로. 모든 데이터는 가짜.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/api';
import { ChatScreen } from '../src/chat/ChatScreen';
import { FakeWebSocket } from './setup';

const C_DESK = '01900000-0000-7000-8000-0000000000c1';
const C_NOTICE = '01900000-0000-7000-8000-0000000000c0';
const C_PLACE = '01900000-0000-7000-8000-0000000000p1'.replace('p', 'a');
const C_DIRECT = '01900000-0000-7000-8000-0000000000d1';

// 사람 이름은 서버가 포털 0022 사람 목록의 display_name 을 그대로 준다 — 실명 '직원 A' + 데스크 계정 자동 접두어 = '데스크 직원 A'
const conversations = [
  { id: C_NOTICE, kind: 'channel', title: '# 공지', channel: { key: 'notice', name: '공지', canPost: false }, peer: null, lastMessage: null, unread: 0 },
  { id: C_DESK, kind: 'channel', title: '# 데스크', channel: { key: 'desk', name: '데스크', canPost: true }, peer: null, lastMessage: null, unread: 0 },
  { id: C_PLACE, kind: 'place', title: '데스크', channel: null, peer: { kind: 'place', id: 'dev-desk', label: '데스크' },
    lastMessage: { senderLabel: '데스크 직원 A', preview: '네, 바로 안내하겠습니다.', createdAt: '2026-10-24T01:00:00.000Z', deleted: false }, unread: 2 },
  { id: C_DIRECT, kind: 'direct', title: '데스크 직원 A', channel: null, peer: { kind: 'person', id: 'p-a', label: '데스크 직원 A' }, lastMessage: null, unread: 0 },
];
const messagesOf: Record<string, unknown[]> = {
  [C_PLACE]: [
    { id: 'm1', conversationId: C_PLACE, senderKind: 'place', senderLabel: '체어 3', mine: true, body: '진료 끝났습니다.', deleted: false, createdAt: new Date().toISOString(), deletable: true },
    { id: 'm2', conversationId: C_PLACE, senderKind: 'person', senderLabel: '데스크 직원 A', mine: false, body: '네, 바로 안내하겠습니다.', deleted: false, createdAt: new Date().toISOString(), deletable: false },
  ],
};

/** 포털 0022 사람 목록 모양. 직종(jobTitle)은 포털 설정으로 켰을 때만 값 — 기본 null */
const peopleOf = (showJobTitle: boolean) => [
  { personId: 'p-o', name: '대표원장', displayPrefix: null, displayName: '대표원장', jobTitle: null },
  { personId: 'p-a', name: '직원 A', displayPrefix: '데스크', displayName: '데스크 직원 A', jobTitle: showJobTitle ? '데스크' : null },
  { personId: 'p-b', name: '진료 스탭 B', displayPrefix: '팀장', displayName: '팀장 진료 스탭 B', jobTitle: showJobTitle ? '치과위생사' : null },
];

type Call = { url: string; method: string; body: unknown; interaction: boolean };
function stubChat(mode: 'place' | 'person', opts: { showJobTitle?: boolean } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body, interaction: new Headers(init?.headers).get('x-messenger-interaction') === 'user' });
    const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.endsWith('/conversations') && method === 'GET') return ok({ conversations: mode === 'place' ? conversations.filter((c) => c.kind !== 'direct') : conversations });
    const m = /\/conversations\/([^/]+)\/messages$/.exec(url);
    if (m && method === 'GET') return ok({ messages: messagesOf[m[1]!] ?? [] });
    if (m && method === 'POST') {
      return ok({ message: { id: `new-${calls.length}`, conversationId: m[1], senderKind: mode, senderLabel: mode === 'place' ? '체어 3' : '진료 스탭 A', mine: true, body: body.body, deleted: false, createdAt: new Date().toISOString(), deletable: true } }, 201);
    }
    if (/\/read$/.test(url)) return new Response(null, { status: 204 });
    if (url.endsWith('/places')) return ok({ places: [
      { deviceId: 'dev-c3', location: '체어 3', purpose: 'station', isSelf: true },
      { deviceId: 'dev-desk', location: '데스크', purpose: 'desk', isSelf: false },
      { deviceId: 'dev-owner', location: '원장실', purpose: 'owner', isSelf: false },
    ] });
    if (url.endsWith('/people')) return ok({ people: peopleOf(opts.showJobTitle ?? false) });
    if (url.endsWith('/conversations/place')) return ok({ conversationId: C_PLACE }, 201);
    if (url.endsWith('/conversations/direct')) return ok({ conversationId: C_DIRECT }, 201);
    if (/\/messages\/[^/]+$/.test(url) && method === 'DELETE') return ok({ message: { ...(messagesOf[C_PLACE]![0] as object), body: null, deleted: true, deletable: false } });
    return new Response('{}', { status: 404 });
  }));
  return calls;
}

const placeMe: Me = { mode: 'place', place: { label: '체어 3', purpose: 'station' }, person: null, role: null, isAdmin: false, recheckAt: null, deviceId: 'dev-test' };
const personMe: Me = { mode: 'person', place: { label: '체어 3', purpose: 'station' }, person: { name: '진료 스탭 A' }, role: 'staff', isAdmin: false, recheckAt: new Date(Date.now() + 60_000).toISOString() , deviceId: 'dev-test'};

describe('대화 목록', () => {
  it('안 읽은 합이 바뀌면 clinic:unread 를 보낸다', async () => {
    stubChat('place');
    const counts: number[] = [];
    const onUnread = (e: Event) => counts.push((e as CustomEvent<{ count: number }>).detail.count);
    window.addEventListener('clinic:unread', onUnread);
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    await screen.findByText('# 데스크');
    expect(counts).toContain(2);
    window.removeEventListener('clinic:unread', onUnread);
  });

  it('공용 상태: 채널·자리 대화만, 1:1 칸 없음, 안 읽은 수', async () => {
    stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    expect(await screen.findByText('# 데스크')).toBeInTheDocument();
    expect(screen.queryByText('1:1 대화')).not.toBeInTheDocument();
    expect(screen.getByLabelText('안 읽은 메시지 2개')).toHaveTextContent('2');
  });

  it('개인 로그인: 1:1 대화 칸이 있다', async () => {
    stubChat('person');
    render(<ChatScreen kind="진료실" me={personMe} onSessionChange={() => {}} />);
    const direct = (await screen.findByText('1:1 대화')).parentElement as HTMLElement;
    // 1:1 대화 제목 = 상대의 display_name(실명 '직원 A' + 접두어 '데스크')
    expect(within(direct).getByRole('button', { name: /^데스크 직원 A/ })).toBeInTheDocument();
  });
});

describe('대화 열기·보내기', () => {
  it('대화를 열면(사람 조작 머리글) 메시지가 보이고 읽음 표시를 보낸다', async () => {
    const calls = stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^데스크\s*데스크 직원 A/ }));
    expect(await screen.findByText('진료 끝났습니다.')).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith(`/conversations/${C_PLACE}/messages`))!.interaction).toBe(true);
    expect(calls.some((c) => c.url.endsWith(`/conversations/${C_PLACE}/read`) && c.method === 'POST')).toBe(true);
  });

  it('보내기: 본문과 clientId 를 보내고 목록에 붙인다', async () => {
    const calls = stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^데스크\s*데스크 직원 A/ }));
    await screen.findByText('진료 끝났습니다.');
    fireEvent.change(screen.getByLabelText('메시지'), { target: { value: '수납 안내 부탁드려요' } });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    expect(await screen.findByText('수납 안내 부탁드려요')).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/messages'))!;
    expect(post.body).toMatchObject({ body: '수납 안내 부탁드려요', confirmSensitive: false });
    expect(post.body as { clientId: string }).toHaveProperty('clientId');
  });

  it('전화번호 형태면 보내기 전에 경고, "그래도 보내기"를 눌러야 보낸다(모달 아님)', async () => {
    const calls = stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^데스크\s*데스크 직원 A/ }));
    await screen.findByText('진료 끝났습니다.');
    fireEvent.change(screen.getByLabelText('메시지'), { target: { value: '보호자 010-1234-5678' } });
    fireEvent.click(screen.getByRole('button', { name: '보내기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('전화번호처럼 보이는 내용이 있습니다');
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/messages'))).toBe(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '그래도 보내기' }));
    await screen.findByText('보호자 010-1234-5678');
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/messages'))!.body).toMatchObject({ confirmSensitive: true });
  });

  it('500자를 넘으면 보낼 수 없고 글자 수가 강조된다', async () => {
    stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^데스크\s*데스크 직원 A/ }));
    await screen.findByText('진료 끝났습니다.');
    fireEvent.change(screen.getByLabelText('메시지'), { target: { value: '가'.repeat(501) } });
    expect(screen.getByText('501/500')).toHaveClass('composer__count--over');
    expect(screen.getByRole('button', { name: '보내기' })).toBeDisabled();
  });

  it('공지 채널은 원장·데스크만 — 입력칸 대신 안내', async () => {
    stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^# 공지/ }));
    expect(await screen.findByText('이 채널에는 원장님·데스크 근무자만 쓸 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByLabelText('메시지')).not.toBeInTheDocument();
  });

  it('내가 보낸 메시지는 한 번에 지운다', async () => {
    const calls = stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /^데스크\s*데스크 직원 A/ }));
    await screen.findByText('진료 끝났습니다.');
    expect(screen.queryByRole('button', { name: '정말 지우기' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '지우기' }));
    expect(await screen.findByText('지운 메시지입니다.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith('/messages/m1'))).toBe(true);
  });
});

describe('새 메시지(자리·직원 고르기)', () => {
  it('공용 상태: 자기 자리를 뺀 자리만, 직원 칸 없음 → 자리를 고르면 그 대화가 열린다', async () => {
    const calls = stubChat('place');
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: '새 메시지' }));
    const picker = await screen.findByRole('heading', { name: '새 메시지' });
    const pane = picker.closest('.picker') as HTMLElement;
    expect(within(pane).queryByRole('button', { name: '체어 3' })).not.toBeInTheDocument();
    expect(within(pane).queryByText('직원에게 1:1')).not.toBeInTheDocument();
    fireEvent.click(within(pane).getByRole('button', { name: '원장실' }));
    expect(await screen.findByText('진료 끝났습니다.')).toBeInTheDocument();
    expect(calls.find((c) => c.url.endsWith('/conversations/place'))!.body).toEqual({ toDeviceId: 'dev-owner' });
  });

  it('개인 로그인: 직원에게 1:1 칸 — display_name 그대로, 직종은 기본 숨김(부제 없음)', async () => {
    stubChat('person');
    render(<ChatScreen kind="진료실" me={personMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: '새 메시지' }));
    const section = (await screen.findByText('직원에게 1:1')).nextElementSibling as HTMLElement;
    const names = within(section).getAllByRole('button').map((b) => b.textContent);
    expect(names).toEqual(['대표원장', '데스크 직원 A', '팀장 진료 스탭 B']);
    expect(section.querySelector('.picker__sub')).toBeNull();
  });

  it('포털에서 직종 보이기를 켜면 이름 아래 부제로 직종이 보인다(원장 줄은 직종 없음)', async () => {
    stubChat('person', { showJobTitle: true });
    render(<ChatScreen kind="진료실" me={personMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: '새 메시지' }));
    const section = (await screen.findByText('직원에게 1:1')).nextElementSibling as HTMLElement;
    expect(within(section).getByRole('button', { name: /^팀장 진료 스탭 B/ })).toHaveTextContent('팀장 진료 스탭 B치과위생사');
    expect([...section.querySelectorAll('.picker__sub')].map((e) => e.textContent)).toEqual(['데스크', '치과위생사']);
    expect(within(section).getByRole('button', { name: '대표원장' }).querySelector('.picker__sub')).toBeNull();
  });

  it('직원을 고르면 그 사람과 1:1 대화를 연다', async () => {
    const calls = stubChat('person');
    render(<ChatScreen kind="진료실" me={personMe} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: '새 메시지' }));
    const section = (await screen.findByText('직원에게 1:1')).nextElementSibling as HTMLElement;
    fireEvent.click(within(section).getByRole('button', { name: '팀장 진료 스탭 B' }));
    await vi.waitFor(() => expect(calls.find((c) => c.url.endsWith('/conversations/direct'))?.body).toEqual({ toPersonId: 'p-b' }));
  });
});

describe('실시간', () => {
  it('열어 둔 대화에 새 메시지가 오면 붙이고, 세션이 바뀌면 알린다', async () => {
    stubChat('place');
    const onSessionChange = vi.fn();
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={onSessionChange} />);
    fireEvent.click(await screen.findByRole('button', { name: /^데스크\s*데스크 직원 A/ }));
    await screen.findByText('진료 끝났습니다.');
    await act(async () => {
      FakeWebSocket.last!.emit({
        type: 'message.new',
        conversationId: C_PLACE,
        message: { id: 'm9', conversationId: C_PLACE, senderKind: 'person', senderLabel: '데스크 직원 A', mine: false, body: '3분 뒤 입실합니다', deleted: false, createdAt: new Date().toISOString(), deletable: false },
      });
    });
    expect(await screen.findByText('3분 뒤 입실합니다')).toBeInTheDocument();
    await act(async () => FakeWebSocket.last!.emit({ type: 'session.changed', mode: 'place' }));
    expect(onSessionChange).toHaveBeenCalled();
  });

  it('서버가 4401 로 닫으면 로그인 상태를 다시 확인한다', async () => {
    stubChat('place');
    const onSessionChange = vi.fn();
    render(<ChatScreen kind="진료실" me={placeMe} onSessionChange={onSessionChange} />);
    await screen.findByText('# 데스크');
    await act(async () => FakeWebSocket.last!.onclose?.({ code: 4401 }));
    expect(onSessionChange).toHaveBeenCalled();
  });
});

describe('clientId', () => {
  it('randomUUID 가 없어도 UUID 모양(서버가 받는 형식)', async () => {
    const { newClientId } = await import('../src/chat/ChatScreen');
    const orig = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      expect(newClientId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: orig, configurable: true });
    }
  });
});
