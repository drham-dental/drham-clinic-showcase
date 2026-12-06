// 화면은 열 때·다시 보일 때·자료가 바뀔 때만 읽는다. 고정 간격은 없다.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandSettled, followCommandResult } from '../src/lib/command-follow';
import { liveBackoff, subscribeLive, type LiveSocket } from '../src/lib/live';
import { useRefreshWhenVisible } from '../src/lib/refresh';
import { useOwnerHome } from '../src/screens/OwnerHome';
import { Display } from '../src/screens/Display';
import { useBoard } from '../src/screens/StaffLogin';

const fetches = vi.hoisted(() => [] as string[]);

vi.mock('../src/lib/api', () => ({
  get: vi.fn(async (url: string) => {
    fetches.push(url);
    if (url === '/api/owner/home') return { warnings: [], pending: { count: 0 }, backup: { ok: true, targets: [] } };
    if (url === '/api/display/queue') return { clinic: '가짜치과', numberMode: false, inTreatment: [], waiting: [] };
    if (url.startsWith('/api/kiosk/board')) return { serverTime: '2026-11-19T00:00:00Z', clinicName: '가짜', autoReturnSeconds: 5, cancelSeconds: 5, photoEnabled: false, staff: [] };
    return {};
  }),
}));

afterEach(() => {
  cleanup();
  fetches.length = 0;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

function clientWrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  return { client, view: render(<QueryClientProvider client={client}>{node}</QueryClientProvider>) };
}

describe('다시 읽기', () => {
  it('창이 앞으로 오거나 탭이 보일 때만 부른다', () => {
    const refresh = vi.fn();
    function Probe() {
      useRefreshWhenVisible(refresh);
      return null;
    }
    clientWrap(<Probe />);
    expect(refresh).not.toHaveBeenCalled();
    fireEvent(window, new Event('focus'));
    expect(refresh).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    fireEvent(document, new Event('visibilitychange'));
    expect(refresh).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    fireEvent(document, new Event('visibilitychange'));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('원장 홈은 열 때 한 번, 다시 보이면 한 번. 60초 간격은 없다', async () => {
    function Probe() {
      useOwnerHome();
      return null;
    }
    const { client } = clientWrap(<Probe />);
    await waitFor(() => expect(fetches.filter((u) => u === '/api/owner/home').length).toBe(1));
    const query = client.getQueryCache().find({ queryKey: ['owner-home'] });
    expect(intervalOf(query?.options)).toBeFalsy();
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(fetches.filter((u) => u === '/api/owner/home').length).toBe(2));
    const src = readFileSync(join(process.cwd(), 'src/screens/OwnerHome.tsx'), 'utf8');
    expect(src).toContain("invalidateQueries({ queryKey: ['owner-home'] })");
    expect(src).not.toContain('refetchInterval');
  });

  it('대기실 TV는 알림이 올 때 다시 읽고, 5초 간격은 없다', async () => {
    const opened: FakeSource[] = [];
    vi.stubGlobal('EventSource', class extends FakeSource {
      constructor(url: string) {
        super(url);
        opened.push(this);
      }
    });
    const { client } = clientWrap(<Display />);
    await waitFor(() => expect(fetches.filter((u) => u === '/api/display/queue')).toHaveLength(1));
    expect(intervalOf(client.getQueryCache().find({ queryKey: ['display-queue'] })?.options)).toBeFalsy();
    expect(opened[0]?.url).toBe('/api/display/events');
    opened[0]?.open();
    expect(fetches.filter((u) => u === '/api/display/queue')).toHaveLength(1);
    opened[0]?.emit('changed');
    await waitFor(() => expect(fetches.filter((u) => u === '/api/display/queue')).toHaveLength(2));
    vi.unstubAllGlobals();
  });

  it('출퇴근 태블릿 현황판은 간격 없이 열고, 다른 기기 알림 주소를 듣는다', async () => {
    function Probe() {
      useBoard();
      return null;
    }
    const { client } = clientWrap(<Probe />);
    await waitFor(() => expect(fetches.some((u) => u.startsWith('/api/kiosk/board'))).toBe(true));
    expect(intervalOf(client.getQueryCache().find({ queryKey: ['board', 'all'] })?.options)).toBeFalsy();
    const src = readFileSync(join(process.cwd(), 'src/screens/Kiosk.tsx'), 'utf8');
    expect(src).not.toContain('useBoard(30_000)');
    expect(src).toContain("useLiveRefetch('/api/kiosk/events'");
    expect(src).not.toContain('30초마다');
    const dash = readFileSync(join(process.cwd(), 'src/screens/Dashboard.tsx'), 'utf8');
    expect(dash).not.toContain('refetchInterval');
    expect(dash).toContain('followCommandResult');
  });
});

describe('알림 다시 연결', () => {
  it('첫 연결은 건너뛰고, 끊기면 간격을 늘리다 다시 붙을 때 한 번 읽는다', () => {
    expect(liveBackoff(0)).toBe(1000);
    expect(liveBackoff(1)).toBe(2000);
    expect(liveBackoff(20)).toBe(30_000);
    const sockets: FakeSource[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    let reconnects = 0;
    let changes = 0;
    const stop = subscribeLive('/api/display/events', {
      onReconnect: () => { reconnects += 1; },
      onChanged: () => { changes += 1; },
    }, {
      open: (url) => {
        const s = new FakeSource(url);
        sockets.push(s);
        return s;
      },
      setTimeout: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimeout: () => {},
    });
    sockets[0]?.open();
    sockets[0]?.emit('changed');
    expect(reconnects).toBe(0);
    expect(changes).toBe(1);
    sockets[0]?.fail();
    expect(timers.map((t) => t.ms)).toEqual([1000]);
    timers[0]?.fn();
    sockets[1]?.fail();
    expect(timers[1]?.ms).toBe(2000);
    timers[1]?.fn();
    sockets[2]?.open();
    expect(reconnects).toBe(1);
    sockets[2]?.fail();
    expect(timers[2]?.ms).toBe(1000);
    stop();
    const opened = sockets.length;
    timers[2]?.fn();
    expect(sockets).toHaveLength(opened);
  });
});

describe('명령 결과만 잠시 확인', () => {
  it('끝났으면 멈추고, 안 끝나면 네 번에서 멈춘다', async () => {
    expect(commandSettled([{ id: 'a', finished_at: null }], 'a')).toBe(false);
    expect(commandSettled([{ id: 'a', finished_at: '2026-11-19T01:00:00Z' }], 'a')).toBe(true);
    expect(commandSettled(undefined, 'a')).toBe(false);
    const gaps: number[] = [];
    const steps: Array<() => void> = [];
    let finished = false;
    let reads = 0;
    followCommandResult({
      read: async () => {
        reads += 1;
        return finished;
      },
      schedule: (fn, ms) => {
        gaps.push(ms);
        steps.push(fn);
        return steps.length;
      },
      cancel: () => {},
    });
    expect(gaps).toEqual([15_000]);
    steps[0]?.();
    await waitFor(() => expect(reads).toBe(1));
    expect(gaps).toHaveLength(2);
    finished = true;
    steps[1]?.();
    await waitFor(() => expect(reads).toBe(2));
    expect(gaps).toHaveLength(2);

    const open: number[] = [];
    const more: Array<() => void> = [];
    followCommandResult({
      tries: 4,
      read: async () => {
        open.push(1);
        return false;
      },
      schedule: (fn) => {
        more.push(fn);
        return more.length;
      },
      cancel: () => {},
    });
    for (let i = 0; i < 6; i++) {
      const fn = more[i];
      if (!fn) break;
      fn();
      await waitFor(() => expect(open.length).toBe(i + 1));
    }
    expect(open).toHaveLength(4);
    expect(more).toHaveLength(4);
  });
});

function intervalOf(options: object | undefined): unknown {
  return options && 'refetchInterval' in options ? options.refetchInterval : undefined;
}

class FakeSource implements LiveSocket {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  url: string;
  private listeners = new Map<string, Array<() => void>>();
  constructor(url: string) { this.url = url; }
  addEventListener(type: string, fn: () => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  close() {}
  open() { this.onopen?.(); }
  emit(type: string) { this.listeners.get(type)?.forEach((fn) => fn()); }
  fail() { this.onerror?.(); }
}
