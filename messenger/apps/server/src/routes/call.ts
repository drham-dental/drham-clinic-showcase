// 빠른 호출(원장님 2026-11-06). 자리·체어를 두 번 누르면 대상 PC에 강한 알림.
// 포털 마이그레이션 없음 — 실시간만(서버 메모리 최근 목록 + WebSocket broadcast).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MessengerContext } from '../auth/context.js';
import type { ChatHub } from '../chat/hub.js';
import { ChatError } from '../chat/store.js';
import { isChairName } from '../todo/store.js';
import { parse } from './chat.js';
import { randomUUID } from 'node:crypto';

export type CallRing = {
  type: 'call.ring';
  id: string;
  from: string;
  fromDeviceId: string;
  text: string;
  /** 체어 이름이면 그 체어 PC(+진료실도 같이 봄) */
  chair: string | null;
  /** 특정 자리 device_id */
  toDeviceId: string | null;
  createdAt: string;
};

export type CallDeps = {
  hub: ChatHub;
  /** 원장 설정 체어 이름 */
  chairs: () => Promise<readonly string[]>;
  /** 자리 목록(deviceId·location) */
  places: () => Promise<{ deviceId: string; location: string }[]>;
  now?: () => number;
  keepMs?: number;
};

const TEXT_MAX = 40;
const KEEP_DEFAULT = 10 * 60_000;

export async function callRoutes(app: FastifyInstance, deps: CallDeps) {
  const recent: CallRing[] = [];
  const now = () => (deps.now ? deps.now() : Date.now());
  const keep = deps.keepMs ?? KEEP_DEFAULT;
  const ctxOf = (req: FastifyRequest) => req.messenger as MessengerContext;

  const purge = () => {
    const cut = now() - keep;
    while (recent.length && Date.parse(recent[recent.length - 1]!.createdAt) < cut) recent.pop();
  };

  app.get('/calls/recent', async (req) => {
    ctxOf(req);
    purge();
    return { items: recent.slice(0, 20) };
  });

  app.post('/calls', async (req, reply) => {
    const c = ctxOf(req);
    const b = parse(
      z.object({
        text: z.string().trim().min(1).max(TEXT_MAX),
        chair: z.string().nullable().optional(),
        toDeviceId: z.string().uuid().nullable().optional(),
      }),
      req.body,
    );
    const chair = b.chair?.trim() || null;
    const toDeviceId = b.toDeviceId ?? null;
    if (!chair && !toDeviceId) throw new ChatError(400, 'need_target', '체어나 자리를 골라 주세요.');
    if (chair) {
      if (!isChairName(chair)) throw new ChatError(400, 'bad_chair', '체어 이름이 올바르지 않습니다.');
      const allowed = await deps.chairs();
      if (!allowed.includes(chair)) throw new ChatError(400, 'unknown_chair', '없는 체어입니다.');
    }
    if (toDeviceId) {
      const places = await deps.places();
      if (!places.some((p) => p.deviceId === toDeviceId)) throw new ChatError(404, 'unknown_place', '보낼 자리를 찾을 수 없습니다.');
    }
    const ring: CallRing = {
      type: 'call.ring',
      id: randomUUID(),
      from: c.placeLabel,
      fromDeviceId: c.deviceId,
      text: b.text.trim(),
      chair,
      toDeviceId,
      createdAt: new Date(now()).toISOString(),
    };
    recent.unshift(ring);
    purge();
    deps.hub.broadcast(ring);
    return reply.code(201).send({ call: ring });
  });
}
