// 화면이 켜져 있는 동안, 자료가 바뀔 때만 알린다. 주기적으로 다시 읽지 않는다.
// 메신저는 대기 순번을 포털 API가 아니라 DB에 직접 넣으므로, 표 트리거(0047)가 NOTIFY 하고 여기서 받아 SSE로 넘긴다.
// 알림 본문에는 이름·번호를 넣지 않는다. 화면은 기존 GET으로 한 번 다시 읽는다.
import type { FastifyReply, FastifyRequest } from 'fastify';
import pg from 'pg';

export const QUEUE_CHANNEL = 'dental_queue';
export const ATTENDANCE_CHANNEL = 'dental_attendance';

/** 연결이 프록시에 잘리지 않게 주석만 보낸다. 자료를 읽지 않는다. */
export const SSE_KEEPALIVE_MS = 25_000;

export type LiveTopic = 'queue' | 'attendance';

const TOPIC_OF: Record<string, LiveTopic> = {
  [QUEUE_CHANNEL]: 'queue',
  [ATTENDANCE_CHANNEL]: 'attendance',
};

type Log = { error: (o: object, m: string) => void };

export class LiveBus {
  private readonly subs = new Map<LiveTopic, Set<() => void>>();

  on(topic: LiveTopic, fn: () => void): () => void {
    let set = this.subs.get(topic);
    if (!set) {
      set = new Set();
      this.subs.set(topic, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  emit(topic: LiveTopic): void {
    for (const fn of this.subs.get(topic) ?? []) {
      try {
        fn();
      } catch {
        // 끊긴 화면은 연결이 닫힐 때 빠진다
      }
    }
  }
}

/** LISTEN 연결. 끊기면 점점 길게 기다렸다 다시 붙는다. 자료를 주기적으로 읽지 않는다. */
export function startLiveListen(databaseUrl: string, bus: LiveBus, log: Log): { ready: Promise<void>; stop: () => Promise<void> } {
  let stopped = false;
  let client: pg.Client | null = null;
  let delay = 1000;
  let timer: NodeJS.Timeout | null = null;
  let readyDone = false;
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const markReady = () => {
    if (readyDone) return;
    readyDone = true;
    resolveReady();
  };
  const schedule = () => {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void connect();
    }, delay);
    timer.unref();
    delay = Math.min(delay * 2, 30_000);
  };
  const connect = async () => {
    if (stopped) return;
    const next = new pg.Client({ connectionString: databaseUrl });
    client = next;
    next.on('error', (err: Error) => {
      if (client !== next) return;
      client = null;
      log.error({ err: err.message }, '실시간 알림 연결이 끊겼습니다');
      void next.end().catch(() => {});
      schedule();
    });
    next.on('notification', (msg) => {
      const topic = TOPIC_OF[msg.channel];
      if (topic) bus.emit(topic);
    });
    try {
      await next.connect();
      if (stopped || client !== next) {
        await next.end().catch(() => {});
        markReady();
        return;
      }
      await next.query(`LISTEN ${QUEUE_CHANNEL}`);
      await next.query(`LISTEN ${ATTENDANCE_CHANNEL}`);
      delay = 1000;
      markReady();
    } catch (error) {
      log.error({ err: (error as Error).message }, '실시간 알림을 구독하지 못했습니다');
      if (client === next) client = null;
      await next.end().catch(() => {});
      markReady();
      schedule();
    }
  };
  void connect();
  return {
    ready,
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      const current = client;
      client = null;
      if (current) await current.end().catch(() => {});
      markReady();
    },
  };
}

/** text/event-stream. 본문은 빈 객체. 이름은 GET 응답에만 있다. */
export function openEventStream(req: FastifyRequest, reply: FastifyReply, bus: LiveBus, topic: LiveTopic): void {
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const write = (chunk: string) => {
    if (raw.writableEnded || raw.destroyed) return;
    try {
      raw.write(chunk);
    } catch {
      // 화면이 이미 닫힘
    }
  };
  write(':\n\n');
  const off = bus.on(topic, () => write('event: changed\ndata: {}\n\n'));
  const ping = setInterval(() => write(':\n\n'), SSE_KEEPALIVE_MS);
  ping.unref();
  let closed = false;
  const done = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    off();
    if (!raw.writableEnded) raw.end();
  };
  req.raw.on('close', done);
  req.raw.on('error', done);
}

declare module 'fastify' {
  interface FastifyInstance {
    liveReady?: Promise<void>;
  }
}
