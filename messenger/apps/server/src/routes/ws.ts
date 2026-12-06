// GET /messenger/api/ws — 실시간 알림 연결(WebSocket). 연결할 때 세션 확인 훅을 지나고(쿠키),
// 사람 세션은 만료 시각에 한 번 포털에 다시 묻는다(touch:false). 만료 시각이 없는 공용 기기는 기존 간격.
// 세션이 끝나면 4401 로 닫고, 개인 로그인 ↔ 공용 상태가 바뀌면 viewer 를 갈아 끼우고 session.changed 를 알린다.
import type { FastifyInstance } from 'fastify';
import { toContext } from '../auth/context.js';
import { PORTAL_DEVICE_COOKIE, PORTAL_SESSION_COOKIE, readCookie } from '../auth/cookies.js';
import { earliestExpiry, type PortalSession, type SessionVerifier } from '../auth/session-verifier.js';
import type { ChatHub, Subscriber } from '../chat/hub.js';
import { toViewer, type Viewer } from '../chat/identity.js';
import type { ChatStore } from '../chat/store.js';

export type WsDeps = { store: ChatStore; hub: ChatHub; verifier: SessionVerifier; recheckMs?: number };

/**
 * 사람 세션은 만료 시각에 한 번만 확인한다. 만료 시각이 없으면(공용 기기) 기존 간격 그대로.
 * 포털이 답하지 않으면 그 간격으로 다시 예약하고, 간격을 늘리지는 않는다.
 */
export function sessionRecheckDelay(session: Pick<PortalSession, 'expiresAt' | 'idleExpiresAt'> | null, now: number, fallbackMs: number): number {
  if (!session) return fallbackMs;
  const at = earliestExpiry(session);
  if (!Number.isFinite(at)) return fallbackMs;
  return Math.max(0, at - now + 1_000);
}

const sameViewer = (a: Viewer, b: Viewer) =>
  a.mode === b.mode && a.deviceId === b.deviceId && a.placeLabel === b.placeLabel && a.person?.personId === b.person?.personId;

export async function wsRoutes(app: FastifyInstance, { store, hub, verifier, recheckMs = 30_000 }: WsDeps) {
  app.get('/ws', { websocket: true }, async (socket, req) => {
    const first = req.messenger ? toViewer(req.messenger) : null;
    if (!first) {
      socket.close(4403, 'chat_not_allowed');
      return;
    }
    const sub: Subscriber = {
      viewer: first,
      channelIds: await store.channelIdsOf(first.deviceId),
      send: (data) => socket.send(JSON.stringify(data)),
    };
    const remove = hub.add(sub);
    socket.send(JSON.stringify({ type: 'hello', mode: first.mode }));

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      if (stopped) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void tick(), ms);
      timer.unref();
    };
    const tick = async () => {
      if (stopped) return;
      try {
        const deviceToken = readCookie(req, PORTAL_DEVICE_COOKIE);
        if (!deviceToken) return socket.close(4401, 'session_ended');
        const result = await verifier.verify({ token: readCookie(req, PORTAL_SESSION_COOKIE), deviceToken, touch: false });
        const ctx = result.kind === 'inactive' ? null : toContext(result);
        const next = ctx ? toViewer(ctx) : null;
        if (!next) return socket.close(4401, 'session_ended');
        if (!sameViewer(sub.viewer, next)) {
          sub.viewer = next;
          sub.channelIds = await store.channelIdsOf(next.deviceId);
          socket.send(JSON.stringify({ type: 'session.changed', mode: next.mode }));
        }
        arm(sessionRecheckDelay(result.kind === 'person' ? result.session : null, Date.now(), recheckMs));
      } catch {
        // 포털이 잠깐 답하지 않으면 만료 시각을 다시 못 읽는다. 간격은 늘리지 않는다.
        arm(recheckMs);
      }
    };
    arm(sessionRecheckDelay(req.messenger?.session ?? null, Date.now(), recheckMs));

    socket.on('close', () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      remove();
    });
  });
}
