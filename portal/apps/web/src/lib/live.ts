// 서버가 자료가 바뀌었다고 알릴 때만 다시 읽는다. 끊기면 점점 길게 기다렸다 다시 붙고, 그때 한 번 읽는다.
import { useEffect } from 'react';

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16_000, 30_000] as const;

export function liveBackoff(attempt: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempt, 0), BACKOFF_MS.length - 1)]!;
}

export interface LiveSocket {
  close(): void;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  addEventListener(type: string, fn: () => void): void;
}

export function subscribeLive(
  url: string,
  handlers: { onReconnect: () => void; onChanged: () => void },
  env: {
    open: (url: string) => LiveSocket;
    setTimeout: (fn: () => void, ms: number) => number;
    clearTimeout: (id: number) => void;
  } = browserLive(),
): () => void {
  let stopped = false;
  let attempt = 0;
  let failed = false;
  let socket: LiveSocket | null = null;
  let timer: number | null = null;

  const connect = () => {
    if (stopped) return;
    const current = env.open(url);
    socket = current;
    current.onopen = () => {
      if (failed) handlers.onReconnect();
      failed = false;
      attempt = 0;
    };
    current.addEventListener('changed', () => handlers.onChanged());
    current.onerror = () => {
      current.close();
      if (stopped) return;
      failed = true;
      const wait = liveBackoff(attempt);
      attempt += 1;
      timer = env.setTimeout(connect, wait);
    };
  };
  connect();
  return () => {
    stopped = true;
    if (timer !== null) env.clearTimeout(timer);
    socket?.close();
  };
}

function browserLive() {
  return {
    open: (url: string) => new EventSource(url) as LiveSocket,
    setTimeout: (fn: () => void, ms: number) => window.setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => window.clearTimeout(id),
  };
}

/** 알림이 오거나, 끊겼다가 다시 붙으면 refetch 한 번. 첫 연결은 useQuery 가 이미 읽는다. */
export function useLiveRefetch(url: string, refetch: () => void): void {
  useEffect(() => subscribeLive(url, { onReconnect: refetch, onChanged: refetch }), [url, refetch]);
}
