// M3 공지 API (/messenger/api/…, 화면 S6). 모든 경로는 세션 확인 훅을 지난다(기본 막힘). 대기실 TV 는 쓰지 못한다(훅 허용 목록 밖).
//   GET  /notices                 ?archived=1 게시 중 공지(고정 먼저) 또는 최근 내린 공지 + 이 기기 미확인 수 + 쓰기 권한
//   POST /notices                 {title, body, pinned?, clientId?, confirmSensitive?, replacesId?} — 원장·데스크 개인 로그인만.
//                                 고치기 대신 replacesId 로 새로 올리면서 옛 공지를 내린다. 전화·주민번호 형태면 422 로 먼저 확인
//   POST /notices/:id/ack         이 기기에서 확인(기기 단위, 한 번만 기록)
//   POST /notices/:id/pin         {pinned} 상단 고정 켜기·끄기 — 원장·데스크 개인 로그인만
//   POST /notices/:id/archive     내리기(되돌리지 않음) — 원장·데스크 개인 로그인만
//   GET  /notices/:id/acks        기기별 확인 표(자리 목록 전체, 확인 시각 또는 null)
// 바뀌면 모든 실시간 연결에 {type:'notice.changed', noticeId} 를 보낸다(화면이 다시 읽음).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ChatHub } from '../chat/hub.js';
import { findSensitive } from '../chat/sensitive.js';
import { ChatError } from '../chat/store.js';
import { NOTICE_BODY_MAX, TITLE_MAX, type NoticeStore } from '../notice/store.js';
import { apiErrorHandler, parse, viewerOf } from './chat.js';

export type NoticeDeps = { store: NoticeStore; hub: ChatHub };

const uuid = z.string().uuid();
const postBody = z.object({
  title: z.string(),
  body: z.string(),
  pinned: z.boolean().optional(),
  clientId: uuid.optional(),
  confirmSensitive: z.boolean().optional(),
  replacesId: uuid.optional(),
});
const chars = (s: string) => Array.from(s).length;

export async function noticeRoutes(app: FastifyInstance, { store, hub }: NoticeDeps) {
  // DB 가 거절한 고치기(포털 0023 트리거 notice_guard·CHECK 제약) → 409
  app.setErrorHandler(apiErrorHandler('공지는 고칠 수 없습니다. 새 공지를 올리고 옛 공지를 내려 주세요.', '공지 API 오류'));
  const changed = (noticeId: string) => hub.broadcast({ type: 'notice.changed', noticeId });

  app.get<{ Querystring: { archived?: string } }>('/notices', async (req) => {
    const archived = req.query.archived === '1' || req.query.archived === 'true';
    return store.list(viewerOf(req), { archived });
  });

  app.post('/notices', async (req, reply) => {
    const v = viewerOf(req);
    const b = parse(postBody, req.body);
    const title = b.title.trim();
    if (!title) throw new ChatError(400, 'empty_title', '제목을 적어 주세요.');
    if (chars(title) > TITLE_MAX) throw new ChatError(400, 'title_too_long', `제목은 ${TITLE_MAX}자까지 쓸 수 있습니다.`, { max: TITLE_MAX, length: chars(title) });
    if (!b.body.trim()) throw new ChatError(400, 'empty_body', '내용을 적어 주세요.');
    if (chars(b.body) > NOTICE_BODY_MAX) {
      throw new ChatError(400, 'too_long', `공지 내용은 ${NOTICE_BODY_MAX}자까지 쓸 수 있습니다.`, { max: NOTICE_BODY_MAX, length: chars(b.body) });
    }
    const kinds = findSensitive(`${title}\n${b.body}`);
    if (kinds.length && !b.confirmSensitive) {
      throw new ChatError(422, 'sensitive_pattern', '전화번호나 주민등록번호처럼 보이는 내용이 있습니다. 꼭 필요한지 확인해 주세요.', { kinds });
    }
    const { notice, created, replaced } = await store.post(v, {
      title,
      body: b.body,
      pinned: b.pinned ?? false,
      sensitiveConfirmed: kinds.length > 0,
      ...(b.clientId ? { clientId: b.clientId } : {}),
      ...(b.replacesId ? { replacesId: b.replacesId } : {}),
    });
    if (created) {
      changed(notice.id);
      if (replaced) changed(replaced);
    }
    return reply.code(created ? 201 : 200).send({ notice });
  });

  app.post<{ Params: { id: string } }>('/notices/:id/ack', async (req) => {
    const { notice, created } = await store.ack(viewerOf(req), parse(uuid, req.params.id));
    if (created) changed(notice.id);
    return { notice };
  });

  app.post<{ Params: { id: string } }>('/notices/:id/pin', async (req) => {
    const b = parse(z.object({ pinned: z.boolean() }), req.body);
    const notice = await store.setPinned(viewerOf(req), parse(uuid, req.params.id), b.pinned);
    changed(notice.id);
    return { notice };
  });

  app.post<{ Params: { id: string } }>('/notices/:id/archive', async (req) => {
    const { notice, changed: did } = await store.archive(viewerOf(req), parse(uuid, req.params.id));
    if (did) changed(notice.id);
    return { notice };
  });

  app.get<{ Params: { id: string } }>('/notices/:id/acks', async (req) => store.acks(viewerOf(req), parse(uuid, req.params.id)));
}
