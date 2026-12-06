// GET /messenger/api/display/queue — 대기실 TV 전용: 가린 대기 현황(messenger.v_queue_display)만.
// 원래 이름·접수 정보는 내보내지 않는다. 화면 S11 은 M9 에서 만든다(지금은 데이터 길만).
import type { FastifyInstance } from 'fastify';

export type DisplayQueueItem = {
  masked_name: string | null;
  status: 'waiting' | 'in_treatment';
  department: string | null;
  sort_order: number;
  reception_no: string | null;
};

export type DisplayDeps = { readDisplayQueue: () => Promise<DisplayQueueItem[]> };

export async function displayRoutes(app: FastifyInstance, deps: DisplayDeps) {
  app.get('/display/queue', async (req, reply) => {
    if (req.messenger?.mode !== 'display') {
      return reply.code(403).send({ error: 'display_only', message: '대기실 TV 전용 화면입니다.' });
    }
    try {
      return { items: await deps.readDisplayQueue() };
    } catch (err) {
      req.log.error({ err }, '대기 현황 읽기 실패');
      return reply.code(503).send({ error: 'display_queue_unavailable', message: '대기 현황을 잠시 불러올 수 없습니다.' });
    }
  });
}
