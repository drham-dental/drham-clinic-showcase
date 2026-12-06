// 서버 조립 (ToDo 4장). 경로별 기능은 routes/ 아래에 있다.
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { EngineInputError } from '@dental/engine';
import { staffLogHash } from '@dental/security';
import { registerAuthHooks, type AppDeps } from './auth.ts';
import type { AppConfig } from './config.ts';
import type { Db } from './db/index.ts';
import { ApiError, fromDbError } from './errors.ts';
import { REDACT_PATHS, scrub } from './logging.ts';
import { LiveBus, startLiveListen } from './live.ts';
import { registerRoutes } from './routes/index.ts';
import { configureCookies } from './http.ts';
import { registerStatic } from './static.ts';

export interface ServerDeps {
  /** null이면 DB 없이 /health만(기동 시험용) */
  db: Db | null;
  clock?: () => Date;
  /** 로그 출력 대상(테스트에서 가로챔). 없으면 표준 출력 */
  logStream?: NodeJS.WritableStream;
}

export function buildServer(config: AppConfig, deps: ServerDeps): FastifyInstance {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: { paths: REDACT_PATHS, censor: '[가림]' },
      ...(deps.logStream ? { stream: deps.logStream } : {}),
    },
    bodyLimit: 256 * 1024,
    // 운영은 Caddy 뒤. X-Forwarded-For 는 Caddy 고정 주소(config.trustedProxies)에서 온 연결일 때만 믿는다.
    // 그 밖(업무망 PC·다른 컨테이너)이 보낸 헤더는 무시 → req.ip 는 실제 연결 주소(리뷰 수정 1차 PR-1).
    trustProxy: config.trustedProxies.length > 0 ? config.trustedProxies : false,
  });

  app.get('/health', async () => ({
    status: 'ok',
    mode: config.mode,
    // 미리보기 화면에서 운영 서버와 헷갈리지 않도록 항상 표시한다(P14).
    data: config.mode === 'preview' ? 'fake-only' : 'production',
    serverTime: (deps.clock ?? (() => new Date()))().toISOString(),
  }));

  // 내부 전용 경로(/internal/*, ADR 006 §7)는 이 공개 서버에 없다 — 내부 리스너(INTERNAL_PORT)에만.
  // 화면 경로 처리(index.html)로 빠지지 않게 모든 메서드를 404로 막는다(Caddy도 /internal/*는 404).
  const internalNotFound = async (_req: FastifyRequest, reply: FastifyReply) => reply.status(404).send({ code: 'not_found', message: '없는 기능입니다.' });
  app.all('/internal', internalNotFound);
  app.all('/internal/*', internalNotFound);

  configureCookies(config.cookieSecure);
  registerStatic(app, config.webDir);
  if (!deps.db) return app;
  const live = new LiveBus();
  const appDeps: AppDeps = { db: deps.db, config, clock: deps.clock ?? (() => new Date()), live };
  const liveListen = startLiveListen(config.databaseUrl, live, app.log);
  app.decorate('liveReady', liveListen.ready);
  app.addHook('onClose', async () => {
    await liveListen.stop();
  });
  registerAuthHooks(app, appDeps);
  registerRoutes(app, appDeps);

  /** 개인정보 없이 ops.error_log에 남긴다(직원은 해시로만, 숫자·날짜·이메일은 가림) */
  async function recordError(level: 'error' | 'warn', error: Error, req: Parameters<Parameters<typeof app.setErrorHandler>[0]>[1]) {
    try {
      await appDeps.db
        .insertInto('ops.error_log')
        .values({
          level,
          code: `${req.method} ${req.routeOptions.url ?? 'unknown'}`,
          message: scrub(`${error.name}: ${error.message}`),
          staff_hash: req.auth?.staffId ? staffLogHash(config.secrets.SESSION_SECRET, req.auth.staffId) : null,
          context: JSON.stringify({ role: req.auth?.role ?? null, device: req.device?.purpose ?? null }),
        })
        .execute();
    } catch {
      // 에러 기록 실패는 응답을 막지 않는다
    }
  }

  app.setErrorHandler(async (error, req, reply) => {
    const api = error instanceof ApiError ? error : fromDbError(error);
    if (api) {
      return reply.status(api.status).send({ code: api.code, message: api.message, ...(api.details ? { details: api.details } : {}) });
    }
    if (error instanceof EngineInputError) {
      // 근로조건 누락·겹침처럼 자료 문제: 원장이 고칠 수 있게 그대로 안내하고 경고로 기록
      await recordError('warn', error, req);
      return reply.status(409).send({ code: 'data_problem', message: `직원 자료에 문제가 있어 계산할 수 없습니다: ${error.message} (직원 명부에서 근로조건을 확인하세요)` });
    }
    const fe = error as { statusCode?: number; code?: string };
    if (fe.statusCode && fe.statusCode < 500) {
      return reply.status(fe.statusCode).send({ code: 'bad_request', message: '요청 형식이 올바르지 않습니다.' });
    }
    req.log.error({ err: { name: (error as Error).name, message: scrub(String((error as Error).message)) } }, '처리 중 오류');
    await recordError('error', error as Error, req);
    return reply.status(500).send({ code: 'server_error', message: '처리 중 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.' });
  });
  return app;
}
