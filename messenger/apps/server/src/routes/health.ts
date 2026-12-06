// GET /messenger/api/health — 서버와 DB가 살아 있는지 알려 준다(관리자 대시보드·Docker 상태 확인용).
// 개인정보·설정값은 내보내지 않는다.
import type { FastifyInstance } from 'fastify';
import { VERSION } from '../version.js';

export type HealthDeps = { checkDb: () => Promise<void> };

export async function healthRoutes(app: FastifyInstance, deps: HealthDeps) {
  app.get('/health', async (req, reply) => {
    let db: 'ok' | 'down' = 'ok';
    try {
      await deps.checkDb();
    } catch (err) {
      db = 'down';
      req.log.warn({ err }, 'health: DB 확인 실패');
    }
    const ok = db === 'ok';
    reply.header('cache-control', 'no-store');
    return reply.code(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'error',
      service: 'messenger',
      version: VERSION,
      checks: { db },
      time: new Date().toISOString(),
    });
  });
}
