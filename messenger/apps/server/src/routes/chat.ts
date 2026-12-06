// M2 채널·메시지 API (/messenger/api/…). 모든 경로는 세션 확인 훅을 지난다(기본 막힘). 대기실 TV 는 쓰지 못한다(훅 허용 목록 밖).
//   GET    /places                       자리 목록(messenger.v_place_directory — 받는 쪽 키는 device_id)
//   GET    /people                       직원 1:1 상대(개인 로그인만)
//   GET    /unread-count                 지금 자리·세션이 보는 대화의 안 읽은 합 {"count":N}. 이름·본문 없음
//   GET    /conversations                내가 볼 수 있는 대화방(채널·자리·1:1) + 안 읽은 수
//   POST   /conversations/place          {toDeviceId, as?} 자리로 보낼 대화방 열기(없으면 만듦)
//   POST   /conversations/direct         {toPersonId} 직원 1:1(개인 로그인만)
//   GET    /conversations/:id/messages   ?before=<메시지 id>&limit=
//   POST   /conversations/:id/messages   {body, clientId?, confirmSensitive?} — 전화·주민번호 형태면 422 로 먼저 확인
//   POST   /conversations/:id/read       읽음 표시
//   GET    /messages/:id                 메시지 하나(할 일 출처 링크용, M7)
//   DELETE /messages/:id                 작성 기기에서 5분 안 삭제(본문만 지움)
//   GET    /search?q=                     보낸 사람·본문 검색(보이는 대화)
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ChatHub } from '../chat/hub.js';
import { toViewer, type Viewer } from '../chat/identity.js';
import { findSensitive } from '../chat/sensitive.js';
import { BODY_MAX, ChatError, toMessageView, type ChatStore } from '../chat/store.js';

export type ChatDeps = { store: ChatStore; hub: ChatHub };

const uuid = z.string().uuid();
const postBody = z.object({
  body: z.string(),
  clientId: uuid.optional(),
  confirmSensitive: z.boolean().optional(),
});

/**
 * 대화·공지 API 공통 오류 처리. ChatError 는 그대로, DB 가 거절한 고치기(트리거·CHECK = check_violation 23514)는
 * 서버 오류가 아니라 409(DB 메시지는 내보내지 않음), 형식 오류는 400, 나머지는 500.
 */
export function apiErrorHandler(conflictMessage: string, logLabel: string) {
  return (err: unknown, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof ChatError) return reply.code(err.status).send({ error: err.code, message: err.message, ...err.extra });
    if ((err as { code?: unknown }).code === '23514') {
      req.log.warn({ code: '23514' }, 'DB 제약이 요청을 거절함');
      return reply.code(409).send({ error: 'conflict', message: conflictMessage });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: 'bad_request', message: '요청 모양이 맞지 않습니다.' });
    req.log.error({ err }, logLabel);
    return reply.code(500).send({ error: 'server_error', message: '잠시 후 다시 시도해 주세요.' });
  };
}

/** 대화 목록 배지의 unread 를 더한 값. 목록과 같은 수다. */
export function unreadTotal(items: readonly { unread: number }[]): number {
  return items.reduce((n, c) => n + c.unread, 0);
}

export function viewerOf(req: FastifyRequest): Viewer {
  const v = req.messenger ? toViewer(req.messenger) : null;
  if (!v) throw new ChatError(403, 'chat_not_allowed', '이 기기에서는 대화를 쓸 수 없습니다.');
  return v;
}

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new ChatError(400, 'bad_request', '요청 모양이 맞지 않습니다.');
  return r.data;
}

export async function chatRoutes(app: FastifyInstance, { store, hub }: ChatDeps) {
  // DB 가 거절한 고치기(포털 0021/0022 트리거 message_soft_delete_only·CHECK 제약) → 409
  app.setErrorHandler(apiErrorHandler('이 메시지는 고칠 수 없습니다(지우기만 됩니다).', '대화 API 오류'));

  app.get('/places', async (req) => {
    const v = viewerOf(req);
    return { places: (await store.places()).map((p) => ({ ...p, isSelf: p.deviceId === v.deviceId })) };
  });

  app.get('/people', async (req) => {
    const v = viewerOf(req);
    if (!v.person) throw new ChatError(403, 'person_only', '직원 목록은 개인 로그인 때만 볼 수 있습니다.');
    return { people: (await store.people()).filter((p) => p.personId !== v.person!.personId) };
  });

  app.get('/conversations', async (req) => ({ conversations: await store.list(viewerOf(req)) }));

  // 포털 Caddy 는 /messenger/* 를 경로를 깎지 않고 그대로 넘긴다. 바깥 주소는 GET /messenger/api/unread-count.
  app.get('/unread-count', async (req, reply) => {
    const count = unreadTotal(await store.list(viewerOf(req)));
    return reply.header('cache-control', 'no-store').send({ count });
  });

  app.post('/conversations/place', async (req, reply) => {
    const v = viewerOf(req);
    const b = parse(z.object({ toDeviceId: uuid, as: z.enum(['person', 'place']).optional() }), req.body);
    return reply.code(201).send({ conversationId: await store.openPlace(v, b.toDeviceId, b.as) });
  });

  app.post('/conversations/direct', async (req, reply) => {
    const v = viewerOf(req);
    const b = parse(z.object({ toPersonId: uuid }), req.body);
    return reply.code(201).send({ conversationId: await store.openDirect(v, b.toPersonId) });
  });

  app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>('/conversations/:id/messages', async (req) => {
    const v = viewerOf(req);
    const id = parse(uuid, req.params.id);
    const before = req.query.before === undefined ? undefined : parse(uuid, req.query.before);
    const limit = req.query.limit === undefined ? undefined : Number(req.query.limit);
    return { messages: await store.messages(v, id, { ...(before ? { before } : {}), ...(limit ? { limit } : {}) }) };
  });

  app.post<{ Params: { id: string } }>('/conversations/:id/messages', async (req, reply) => {
    const v = viewerOf(req);
    const id = parse(uuid, req.params.id);
    const b = parse(postBody, req.body);
    const length = Array.from(b.body).length;
    if (b.body.trim() === '') throw new ChatError(400, 'empty_body', '내용을 적어 주세요.');
    if (length > BODY_MAX) throw new ChatError(400, 'too_long', `메시지는 ${BODY_MAX}자까지 보낼 수 있습니다.`, { max: BODY_MAX, length });
    const kinds = findSensitive(b.body);
    if (kinds.length && !b.confirmSensitive) {
      throw new ChatError(422, 'sensitive_pattern', '전화번호나 주민등록번호처럼 보이는 내용이 있습니다. 꼭 필요한지 확인해 주세요.', { kinds });
    }
    const { row, conversation, created } = await store.post(v, id, {
      body: b.body,
      sensitiveConfirmed: kinds.length > 0,
      ...(b.clientId ? { clientId: b.clientId } : {}),
    });
    if (created) hub.publish({ type: 'message.new', conversation, row });
    return reply.code(created ? 201 : 200).send({ message: toMessageView(v, row) });
  });

  app.post<{ Params: { id: string } }>('/conversations/:id/read', async (req, reply) => {
    await store.markRead(viewerOf(req), parse(uuid, req.params.id));
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>('/messages/:id', async (req) => {
    const v = viewerOf(req);
    const { message, conversation } = await store.message(v, parse(uuid, req.params.id));
    // 할 일(M7)·Inbox 한 줄이 가리킬 메신저 안 주소
    return { message, conversationId: conversation.id, link: `/messenger/c/${conversation.id}?m=${message.id}` };
  });

  app.delete<{ Params: { id: string } }>('/messages/:id', async (req) => {
    const v = viewerOf(req);
    const { row, conversation } = await store.remove(v, parse(uuid, req.params.id));
    hub.publish({ type: 'message.deleted', conversation, row });
    return { message: toMessageView(v, row) };
  });
  app.get<{ Querystring: { q?: string } }>('/search', async (req) => {
    const q = String(req.query.q ?? '').trim();
    if (!q) return { items: [] };
    if (Array.from(q).length > 40) throw new ChatError(400, 'query_too_long', '검색어는 40자 이하로 적어 주세요.');
    return { items: await store.searchMessages(viewerOf(req), q) };
  });

}
