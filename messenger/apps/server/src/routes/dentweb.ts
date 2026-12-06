// 덴트웹 원장 전용 보고.
//   POST /internal/dentweb/reports  토큰. 세션 쿠키로 열리지 않는다. 토큰이 없으면 이 경로는 없다(404).
//   GET  /dentweb/reports           원장 개인 로그인만. 전문(이름·전화)은 여기로만 나간다.
//   GET  /dentweb/reports/:id       같음. 원장이 아니면 없는 번호도 403(있는지 알려 주지 않음).
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { assertOwnerDelivery } from '../dentweb/access.js';
import {
  bearerMatches,
  DENTWEB_BODY_LIMIT,
  DENTWEB_RATE_LIMIT,
  DENTWEB_RATE_WINDOW_MS,
  parseDentwebPayload,
  toNotice,
  tokenInQuery,
} from '../dentweb/contract.js';
import type { DentwebNotice } from '../dentweb/contract.js';
import type { DentwebStore } from '../dentweb/store.js';
import { SlidingThrottle } from '../dentweb/throttle.js';
import { ChatError } from '../chat/store.js';
import { parse, viewerOf } from './chat.js';

export type DentwebDeps = {
  store: DentwebStore;
  /** null 이면 수신 경로를 열지 않는다 */
  token: string | null;
  notify?: (event: DentwebNotice) => void;
  throttle?: SlidingThrottle;
};

const idParam = z.string().regex(/^\d{1,20}$/);

function pgInfo(err: unknown): { code: string | undefined; constraint: string | undefined } {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  return { code: e.code ?? e.cause?.code, constraint: e.constraint ?? e.cause?.constraint };
}

function send(reply: FastifyReply, status: number, body: unknown) {
  return reply.code(status).header('cache-control', 'no-store').send(body);
}

export async function dentwebRoutes(app: FastifyInstance, deps: DentwebDeps) {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ChatError) return send(reply, err.status, { error: err.code, message: err.message, ...err.extra });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) return send(reply, 413, { error: 'payload_too_large', message: '내용이 너무 깁니다.' });
    if (status && status >= 400 && status < 500) return send(reply, status, { error: 'bad_request', message: '요청 모양이 맞지 않습니다.' });
    const info = pgInfo(err);
    req.log.error({ code: info.code, constraint: info.constraint }, '덴트웹 보고 오류');
    return send(reply, 500, { error: 'server_error', message: '잠시 후 다시 시도해 주세요.' });
  });
  const throttle = deps.throttle ?? new SlidingThrottle(DENTWEB_RATE_LIMIT, DENTWEB_RATE_WINDOW_MS);

  if (deps.token) {
    const token = deps.token;
    app.post('/internal/dentweb/reports', { bodyLimit: DENTWEB_BODY_LIMIT }, async (req, reply) => {
      if (tokenInQuery(req.url)) return send(reply, 400, { error: 'token_in_url', message: '토큰은 주소에 넣을 수 없습니다.' });
      const gate = throttle.take();
      if (!gate.ok) {
        return reply.code(429).header('cache-control', 'no-store').header('retry-after', String(gate.retryAfterSeconds)).send({
          error: 'rate_limited',
          message: '잠시 후 다시 보내 주세요.',
          retryAfterSeconds: gate.retryAfterSeconds,
        });
      }
      const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
      if (!bearerMatches(header, token)) return send(reply, 401, { error: 'unauthorized', message: '인증에 실패했습니다.' });
      const parsed = parseDentwebPayload(req.body);
      if (!parsed.ok) return send(reply, parsed.status, { error: parsed.error, message: parsed.message });
      let result;
      try {
        result = await deps.store.accept(parsed.input);
      } catch (err) {
        const info = pgInfo(err);
        req.log.error({ code: info.code, constraint: info.constraint }, '덴트웹 저장 실패');
        return send(reply, 500, { error: 'dentweb_store', message: '보고서를 저장하지 못했습니다.' });
      }
      if (!result.ok) return send(reply, 409, { error: result.code, message: '같은 번호로 다른 내용이 이미 있습니다.' });
      if (result.created) {
        try {
          deps.notify?.(toNotice(result.report));
        } catch {
          // 알림 실패가 저장을 되돌리지는 않는다. 원장 화면은 목록을 다시 읽는다.
        }
      }
      req.log.info({ kind: result.report.kind, duplicate: !result.created }, '덴트웹 보고 수신');
      return send(reply, result.created ? 201 : 200, { id: result.report.id, duplicate: !result.created });
    });
  }

  app.get('/dentweb/reports', async (req) => {
    assertOwnerDelivery(viewerOf(req));
    const reports = await deps.store.list();
    return { reports: reports.map(publicReport) };
  });

  app.get<{ Params: { id: string } }>('/dentweb/reports/:id', async (req) => {
    assertOwnerDelivery(viewerOf(req));
    const id = parse(idParam, req.params.id);
    const report = await deps.store.get(id);
    if (!report) throw new ChatError(404, 'not_found', '보고서를 찾을 수 없습니다.');
    return { report: publicReport(report) };
  });
}

function publicReport(r: { id: string; kind: string; title: string; text: string; link: string; createdAt: string }) {
  return { id: r.id, kind: r.kind, title: r.title, text: r.text, link: r.link, createdAt: r.createdAt };
}
