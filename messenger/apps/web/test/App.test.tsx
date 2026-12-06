import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';

const okHealth = { status: 'ok', service: 'messenger', version: '0.2.3', checks: { db: 'ok' }, time: '2026-10-24T01:00:00.000Z' };

type Reply = { status: number; body: unknown; headers?: Record<string, string> } | Error;
/** 주소별 가짜 응답(가짜 데이터만) */
function stubApi(routes: { health: Reply; me?: Reply }) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    // 대화 화면(M2)의 목록 읽기는 빈 목록으로
    if (url.endsWith('/todo/rounds')) return new Response(JSON.stringify({ items: [] }), { status: 200 });
    if (url.endsWith('/todo/chips')) return new Response(JSON.stringify({ chips: [] }), { status: 200 });
    if (url.endsWith('/todo/tasks')) return new Response(JSON.stringify({ me: '데스크', all: [], received: [], sent: [] }), { status: 200 });
    if (url.endsWith('/conversations')) return new Response(JSON.stringify({ conversations: [] }), { status: 200 });
    const r = url.endsWith('/health') ? routes.health : routes.me;
    if (!r) throw new Error(`예상하지 못한 요청: ${url}`);
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers ?? {} });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const deskMe = {
  mode: 'person', place: { label: '데스크', purpose: 'desk' }, person: { name: '직원 A' }, role: 'desk', isAdmin: false,
  recheckAt: new Date(Date.now() + 10 * 60_000).toISOString(), deviceId: 'dev-test',
};
/** /me 요청들이 사람 조작 머리글을 달았는지 */
const interactionFlags = (f: ReturnType<typeof stubApi>) =>
  f.mock.calls.filter(([u]) => String(u).endsWith('/me')).map(([, init]) => new Headers(init?.headers).get('x-messenger-interaction') === 'user');

describe('M1 첫 화면', () => {
  it('데스크 근무자: 위쪽에 장소명과 "근무자: 이름", 대화 화면이 열린다', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 200, body: deskMe } });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '대화' }));
    expect(await screen.findByRole('heading', { name: '대화를 골라 주세요' })).toBeInTheDocument();
    expect(screen.getByText('근무자: 직원 A')).toBeInTheDocument();
    expect(screen.getAllByText('데스크').length).toBeGreaterThan(0);
    expect(screen.queryByText('관리자')).not.toBeInTheDocument();
  });

  it('체어 3 공용 상태: 장소 모드, 개인 이름 없음', async () => {
    stubApi({
      health: { status: 200, body: okHealth },
      me: { status: 200, body: { mode: 'place', place: { label: '체어 3', purpose: 'station' }, person: null, role: 'staff', isAdmin: false, deviceId: 'dev-test', recheckAt: null } },
    });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '대화' }));
    expect(await screen.findByRole('heading', { name: '대화를 골라 주세요' })).toBeInTheDocument();
    expect(screen.getByText('공용 상태')).toBeInTheDocument();
    expect(screen.getByText('직원 1:1 대화는 포털에서 개인 로그인(PIN)한 뒤에 보입니다.')).toBeInTheDocument();
    expect(screen.queryByText('1:1 대화')).not.toBeInTheDocument();
    expect(screen.queryByText(/근무자:/)).not.toBeInTheDocument();
  });

  it('원장실: 관리자 표시', async () => {
    stubApi({
      health: { status: 200, body: okHealth },
      me: { status: 200, body: { ...deskMe, place: { label: '원장실', purpose: 'owner' }, person: { name: '대표원장' }, role: 'owner', isAdmin: true } },
    });
    render(<App />);
    expect(await screen.findByText('관리자')).toBeInTheDocument();
  });

  it('세션이 없으면 포털 로그인 안내(메신저는 로그인 화면을 만들지 않음)', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 401, body: { error: 'login_required', loginUrl: '/' } } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: '포털에서 로그인해 주세요' })).toBeInTheDocument();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(screen.getByRole('button', { name: '포털 로그인으로 가기' }));
    expect(open).toHaveBeenCalledWith('/', 'clinic-portal');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('포털이 세션을 끝냈으면 "로그인이 끝났습니다"', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 401, body: { error: 'session_ended', loginUrl: '/' } } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: '로그인이 끝났습니다' })).toBeInTheDocument();
  });

  it('바깥 주소로 보내라는 loginUrl 은 쓰지 않는다', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 401, body: { error: 'login_required', loginUrl: 'https://evil.example/' } } });
    render(<App />);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(await screen.findByRole('button', { name: '포털 로그인으로 가기' }));
    expect(open).toHaveBeenCalledWith('/', 'clinic-portal');
    expect(open).not.toHaveBeenCalledWith('https://evil.example/', 'clinic-portal');
  });

  it('출퇴근 태블릿 등 쓸 수 없는 기기', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 403, body: { error: 'device_not_allowed', message: '이 기기(출퇴근 태블릿)에서는 메신저를 쓸 수 없습니다.' } } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: '이 기기에서는 쓸 수 없습니다' })).toBeInTheDocument();
  });

  it('포털 세션 확인 API 가 응답하지 않으면(503) "로그인 상태를 확인할 수 없습니다"', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 503, body: { error: 'session_check_unavailable' } } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: '로그인 상태를 확인할 수 없습니다' })).toBeInTheDocument();
    expect(screen.queryByText('서버에 연결할 수 없습니다')).not.toBeInTheDocument();
  });

  it('DB가 끊기면 확인 필요 안내(로그인은 묻지 않음)', async () => {
    const fetchMock = stubApi({ health: { status: 503, body: { ...okHealth, status: 'error', checks: { db: 'down' } } } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: '데이터베이스 연결 확인 필요' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('서버에 닿지 않으면 연결 불가 안내, 다시 확인으로 회복', async () => {
    stubApi({ health: new TypeError('Failed to fetch') });
    render(<App />);
    expect(await screen.findByRole('heading', { name: '서버에 연결할 수 없습니다' })).toBeInTheDocument();

    stubApi({ health: { status: 200, body: okHealth }, me: { status: 200, body: deskMe } });
    fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    fireEvent.click(await screen.findByRole('button', { name: '대화' }));
    expect(await screen.findByRole('heading', { name: '대화를 골라 주세요' })).toBeInTheDocument();
  });

  it('화면을 다시 보이면 세션을 확인하고, 끝나면 로그인 안내로 바뀐다', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 200, body: deskMe } });
    render(<App />);
    expect(await screen.findByText('근무자: 직원 A')).toBeInTheDocument();

    stubApi({ health: { status: 200, body: okHealth }, me: { status: 401, body: { error: 'session_ended', loginUrl: '/' } } });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByRole('heading', { name: '로그인이 끝났습니다' })).toBeInTheDocument();
    expect(screen.queryByText('근무자: 직원 A')).not.toBeInTheDocument();
  });

  it('화면을 열 때는 사람 조작(세션 연장)이고, 30초가 지나도 혼자 다시 묻지 않는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const f = stubApi({ health: { status: 200, body: okHealth }, me: { status: 200, body: deskMe } });
      render(<App />);
      expect(await screen.findByText('근무자: 직원 A')).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(interactionFlags(f)).toEqual([true]);
      const conv = f.mock.calls.find(([u]) => String(u).endsWith('/conversations'))!;
      expect(new Headers(conv[1]?.headers).get('x-messenger-interaction')).toBe('user');
    } finally {
      vi.useRealTimers();
    }
  });

  it('포털 세션의 만료 시각에 다시 확인한다(백그라운드)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const soon = { ...deskMe, recheckAt: new Date(Date.now() + 5_000).toISOString(), deviceId: 'dev-test'};
      const f = stubApi({ health: { status: 200, body: okHealth }, me: { status: 200, body: soon } });
      render(<App />);
      expect(await screen.findByText('근무자: 직원 A')).toBeInTheDocument();
      stubApi({ health: { status: 200, body: okHealth }, me: { status: 401, body: { error: 'session_ended', loginUrl: '/' } } });
      await vi.advanceTimersByTimeAsync(6_500);
      expect(await screen.findByRole('heading', { name: '로그인이 끝났습니다' })).toBeInTheDocument();
      expect(interactionFlags(f)).toEqual([true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('포털이 기다리라고 하면 그동안은 다시 보여도 확인하지 않는다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const f = stubApi({
        health: { status: 200, body: okHealth },
        me: { status: 503, body: { error: 'session_check_unavailable', retryAfterSeconds: 90 }, headers: { 'retry-after': '90' } },
      });
      render(<App />);
      expect(await screen.findByRole('heading', { name: '로그인 상태를 확인할 수 없습니다' })).toBeInTheDocument();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(f.mock.calls.filter(([u]) => String(u).endsWith('/me'))).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(91_000);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.waitFor(() => expect(f.mock.calls.filter(([u]) => String(u).endsWith('/me')).length).toBeGreaterThan(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('대기실 TV: 표시 전용으로 열리고 근무자·관리자 표시가 없다', async () => {
    stubApi({
      health: { status: 200, body: okHealth },
      me: { status: 200, body: { mode: 'display', place: { label: '대기실', purpose: 'display' }, person: null, role: null, isAdmin: false, recheckAt: null, deviceId: 'dev-test' } },
    });
    render(<App />);
    expect(await screen.findByText('표시 전용(대기실 TV)')).toBeInTheDocument();
    expect(screen.queryByText(/근무자:/)).not.toBeInTheDocument();
    expect(screen.queryByText('관리자')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '수술일정' })).not.toBeInTheDocument();
  });

  it('등록되지 않은 기기 안내', async () => {
    stubApi({ health: { status: 200, body: okHealth }, me: { status: 403, body: { error: 'unregistered_device', message: '등록되지 않은 기기입니다. 원장님께 기기 등록을 요청하세요.' } } });
    render(<App />);
    expect(await screen.findByText('등록되지 않은 기기입니다. 원장님께 기기 등록을 요청하세요.')).toBeInTheDocument();
  });
});

describe('개발 모드(StrictMode) 두 번 실행', () => {
  it('첫 확인이 취소되어도 화면이 "확인 중"에 멈추지 않는다', async () => {
    const { StrictMode } = await import('react');
    // 진짜 브라우저처럼 취소(abort)되면 실패하는 fetch
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      setTimeout(() => {
        if (init?.signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
        const body = url.endsWith('/health') ? okHealth : url.endsWith('/me') ? deskMe : { conversations: [] };
        resolve(new Response(JSON.stringify(body), { status: 200 }));
      }, 5);
    })));
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '대화' }));
    expect(await screen.findByRole('heading', { name: '대화를 골라 주세요' })).toBeInTheDocument();
  });
});
