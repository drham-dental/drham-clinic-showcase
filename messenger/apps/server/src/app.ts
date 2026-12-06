// Fastify 앱 조립. 주소 체계(ToDo M0):
//   /messenger/        화면(React 빌드 결과, 없으면 안내 문구)
//   /messenger/api/*   API — /health 말고는 모두 포털 세션 확인을 거친다(auth/hook.ts)
//   /messenger/dev/*   [개발 전용] 가짜 포털 세션 쿠키 넣기(DEV_TOOLS=true 일 때만)
import { existsSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyServerOptions } from 'fastify';

type LoggerOptions = Exclude<FastifyServerOptions['logger'], boolean | undefined>;
import { registerAuthHook } from './auth/hook.js';
import { registerPathGuard } from './auth/path-guard.js';
import type { SessionVerifier } from './auth/session-verifier.js';
import type { Config } from './config.js';
import { devRoutes } from './routes/dev.js';
import { healthRoutes, type HealthDeps } from './routes/health.js';
import websocket from '@fastify/websocket';
import { chatRoutes, type ChatDeps } from './routes/chat.js';
import { displayRoutes, type DisplayDeps } from './routes/display.js';
import { meRoutes } from './routes/me.js';
import { noticeRoutes } from './routes/notice.js';
import type { NoticeStore } from './notice/store.js';
import { wsRoutes } from './routes/ws.js';
import { todoRoutes } from './routes/todo.js';
import type { ReceptionRepo, TodoRepo } from './todo/store.js';
import { receptionRoutes } from './routes/reception.js';
import { holdRoutes } from './routes/hold.js';
import { callRoutes } from './routes/call.js';
import { dentwebRoutes, type DentwebDeps } from './routes/dentweb.js';
import { ChairHoldStore } from './hold/store.js';
import { type ReasonPersist, RoundMetaStore } from './todo/round-meta.js';
import { boardUrlFromIntrospect, cookieBoardFetcher } from './todo/today-leave.js';

export const BASE_PATH = '/messenger';
export const API_PREFIX = `${BASE_PATH}/api`;

type AppOptions = HealthDeps &
  DisplayDeps & {
    verifier: SessionVerifier;
    /** M2 대화(채널·메시지). 없으면 대화 경로를 열지 않는다(DB 없는 시험용) */
    chat?: ChatDeps & { wsRecheckMs?: number; /** M3 공지(같은 실시간 연결로 알림) */ notices?: NoticeStore };
    /** 시험용: 로그를 이 스트림으로(로그에 비밀값이 없는지 확인할 때) */
    logStream?: NodeJS.WritableStream;
    /** M4 할 일(원장 동선·할 일 보내기). 없으면 경로를 열지 않는다 */
    todo?: TodoRepo & ReceptionRepo;
    /** 체어 '진료 중 · 정리 금지' 표시(메모리). 없으면 새로 만든다(할 일이 있을 때만 경로를 연다) */
    holds?: ChairHoldStore;
    roundMeta?: RoundMetaStore;
    /** 오늘 동선 엑셀 폴더(시험용 임시 폴더). 없으면 config.exportDir */
    exportDir?: string;
    now?: () => number;
    fetchBoard?: (cookie?: string) => Promise<unknown>;
    /** 덴트웹 원장 보고. token 이 null 이면 수신 경로는 열리지 않고, 원장 조회만 열린다 */
    dentweb?: DentwebDeps;
    config: Pick<Config, 'env' | 'logLevel' | 'webDistDir' | 'devTools' | 'assistantExclude'> & {
      session: Pick<Config['session'], 'loginUrl'> & { introspectUrl?: string };
      exportDir?: string;
    };
  };

export function loggerOptions(config: Pick<Config, 'env' | 'logLevel'>): LoggerOptions {
  return {
    level: config.logLevel,
    // 비밀값·세션이 로그에 남지 않게 가린다.
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-signature"]',
        'res.headers["set-cookie"]',
      ],
      censor: '[가림]',
    },
    // 요청 로그에는 경로만 남긴다(주소 뒤 ?… 는 지움 — 개발 도구의 토큰 같은 값이 로그에 남지 않게)
    serializers: {
      req: (req) => ({ method: req.method, url: req.url.split('?')[0] ?? '', remoteAddress: req.ip }),
    },
    ...(config.env === 'development'
      ? { transport: { target: 'pino-pretty', options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' } } }
      : {}),
  };
}

export async function buildApp({ config, checkDb, verifier, readDisplayQueue, logStream, chat, todo, holds, roundMeta, exportDir, now, fetchBoard, dentweb }: AppOptions) {
  const logger = logStream ? { ...loggerOptions({ ...config, env: 'test' }), stream: logStream } : loggerOptions(config);
  const app = Fastify({ logger, trustProxy: 'loopback,uniquelocal' });

  registerPathGuard(app); // 세션 확인보다 먼저: 인코딩 속임수 경로는 404
  registerAuthHook(app, { apiPrefix: API_PREFIX, verifier, loginUrl: config.session.loginUrl });
  await app.register(healthRoutes, { prefix: API_PREFIX, checkDb });
  await app.register(meRoutes, { prefix: API_PREFIX });
  await app.register(displayRoutes, { prefix: API_PREFIX, readDisplayQueue });
  if (chat) {
    await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
    await app.register(chatRoutes, { prefix: API_PREFIX, store: chat.store, hub: chat.hub });
    if (chat.notices) await app.register(noticeRoutes, { prefix: API_PREFIX, store: chat.notices, hub: chat.hub });
    await app.register(wsRoutes, {
      prefix: API_PREFIX,
      store: chat.store,
      hub: chat.hub,
      verifier,
      ...(chat.wsRecheckMs ? { recheckMs: chat.wsRecheckMs } : {}),
    });
  }
  if (dentweb) await app.register(dentwebRoutes, { prefix: API_PREFIX, ...dentweb });
  if (todo) {
    // 동선 줄 그날 상태(메모리). DB 저장소면 대기 사유 목록·진료실 출근 직원을 포털에서 읽어 본다(없으면 조용히 대신함)
    const ext = todo as Partial<ReasonPersist & { loadAssistantExclude(): Promise<string[] | null>; saveAssistantExclude(ids: string[]): Promise<boolean> }>;
    const meta = roundMeta ?? new RoundMetaStore({ persist: ext.loadWaitReasons && ext.saveWaitReasons ? (ext as ReasonPersist) : null });
    const exclude = { env: config.assistantExclude ?? [], ...(ext.loadAssistantExclude && ext.saveAssistantExclude ? { load: () => ext.loadAssistantExclude!.call(todo), save: (ids: string[]) => ext.saveAssistantExclude!.call(todo, ids) } : {}) };
    const board = fetchBoard ?? (config.session.introspectUrl ? cookieBoardFetcher(boardUrlFromIntrospect(config.session.introspectUrl)) : undefined);
    await app.register(todoRoutes, {
      prefix: API_PREFIX, store: todo, meta, exclude,
      ...(board ? { fetchBoard: board } : {}),
      ...(exportDir ?? config.exportDir ? { exportDir: exportDir ?? config.exportDir } : {}),
      ...(now ? { now } : {}),
      ...(chat ? { hub: chat.hub, places: () => chat.store.places() } : {}),
    });
    await app.register(receptionRoutes, { prefix: API_PREFIX, store: todo, meta, ...(chat ? { hub: chat.hub } : {}) });
    await app.register(holdRoutes, { prefix: API_PREFIX, holds: holds ?? new ChairHoldStore(), store: todo, ...(chat ? { hub: chat.hub } : {}) });
    if (chat) {
      await app.register(callRoutes, {
        prefix: API_PREFIX,
        hub: chat.hub,
        chairs: async () => (await todo.getSettings()).chairs,
        places: async () => (await chat.store.places()).map((p) => ({ deviceId: p.deviceId, location: p.location })),
      });
    }
  }
  if (config.devTools && config.env !== 'production') {
    await app.register(devRoutes, { prefix: `${BASE_PATH}/dev`, basePath: BASE_PATH });
    app.log.warn('개발 도구(/messenger/dev)가 켜져 있습니다. 운영에서는 DEV_TOOLS=false');
  }

  app.get('/', (_req, reply) => reply.redirect(`${BASE_PATH}/`));
  app.get(BASE_PATH, (_req, reply) => reply.redirect(`${BASE_PATH}/`));

  const indexHtml = path.join(config.webDistDir, 'index.html');
  const hasWeb = existsSync(indexHtml);
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: config.webDistDir,
      prefix: `${BASE_PATH}/`,
      wildcard: false,
      // .webmanifest 는 scope "/" 여도 매니페스트 URL·start_url 과 같은 출처면 된다. Service-Worker-Allowed 는 넓히지 않는다.
      setHeaders(reply, filePath) {
        if (filePath.endsWith('.webmanifest')) reply.type('application/manifest+json; charset=utf-8');
      },
    });
  } else {
    app.log.warn({ webDistDir: config.webDistDir }, '화면 빌드 결과가 없습니다. npm run build 또는 npm run dev:web 을 쓰세요.');
    app.get(`${BASE_PATH}/`, (_req, reply) =>
      reply
        .type('text/plain; charset=utf-8')
        .send('메신저 서버는 동작 중입니다. 화면은 아직 빌드되지 않았습니다 (npm run build).'),
    );
  }

  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split('?')[0] ?? '';
    // 화면 안의 주소(/messenger/어딘가)는 index.html 로 보내 React가 처리한다. API는 JSON 404.
    if (hasWeb && req.method === 'GET' && url.startsWith(`${BASE_PATH}/`) && !url.startsWith(`${API_PREFIX}/`)) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not_found', message: '없는 주소입니다.' });
  });

  return app;
}
