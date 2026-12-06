// M4 접수 → 원장 동선 API (/messenger/api/reception…, 원장님 2026-10-31 21:31 흐름 · 22:24 전체 이름 · 환자 누르고 체어).
//   GET    /reception               {available, items} — 대기 중(배정 안 된) 접수. 기공사 PC 는 403. available=false 면 기능 숨김(DB 에 표 없음)
//   POST   /reception               {patientName 1~20자, note ≤60자} — 데스크 PC 만
//   POST   /reception/:id/assign    {chair, doctorStaffId?(null=대표원장), assistant?{staffId,name}(담당 어시, 2026-11-03)} — 한 트랜잭션: 동선 맨 아래 줄 + 배정. 이미 배정 409
//   DELETE /reception/:id/assign    되돌리기(동선 줄 지우고 다시 대기)
//   DELETE /reception/:id           대기 카드 지우기(데스크)
// 환자 이름은 서버 로그에 남기지 않는다: 이 플러그인의 오류 처리는 오류 코드만 적는다(DB 오류 detail 에 값이 들어갈 수 있음).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MessengerContext } from '../auth/context.js';
import type { ChatHub } from '../chat/hub.js';
import { ChatError } from '../chat/store.js';
import { CHAIR_LABEL_MAX, isChairName, PATIENT_NAME_MAX, type PcKind, RECEPTION_NOTE_MAX, type ReceptionRepo, type TodoRepo, UUID_RE } from '../todo/store.js';
import { parse } from './chat.js';
import { assistantSchema, kindOf, withMeta } from './todo.js';
import type { RoundMetaStore } from '../todo/round-meta.js';

/** 대기 목록을 보고 배정할 수 있는 PC 종류(기공사 제외) */
export const RECEPTION_KINDS: readonly PcKind[] = ['진료실', '체어', '원장', '데스크'];
/** 접수(이름 + 메모)를 넣는 PC 종류 */
export const RECEPTION_ADD_KINDS: readonly PcKind[] = ['데스크'];

const chars = (s: string) => Array.from(s).length;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/u;
const name = z.string().refine((s) => !CONTROL.test(s)).transform((s) => s.trim().replace(/\s+/g, ' ')).refine((s) => chars(s) >= 1 && chars(s) <= PATIENT_NAME_MAX && !CONTROL.test(s));
const note = z.string().refine((s) => !CONTROL.test(s)).transform((s) => s.trim().replace(/\s+/g, ' ')).refine((s) => chars(s) <= RECEPTION_NOTE_MAX && !CONTROL.test(s));

export type ReceptionDeps = { store: TodoRepo & ReceptionRepo; hub?: ChatHub; meta: RoundMetaStore };

function errorHandler(err: unknown, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof ChatError) return reply.code(err.status).send({ error: err.code, message: err.message, ...err.extra });
  const status = (err as { statusCode?: number }).statusCode;
  if (status && status >= 400 && status < 500) return reply.code(status).send({ error: 'bad_request', message: '요청 모양이 맞지 않습니다.' });
  // err 전체(메시지·detail)를 남기지 않는다 — 환자 이름이 들어 있을 수 있음
  req.log.error({ code: (err as { code?: unknown }).code ?? 'unknown' }, '접수 API 오류');
  return reply.code(500).send({ error: 'server_error', message: '잠시 후 다시 시도해 주세요.' });
}

export async function receptionRoutes(app: FastifyInstance, { store, hub, meta }: ReceptionDeps) {
  app.setErrorHandler(errorHandler);
  const changed = () => hub?.broadcast({ type: 'todo.changed' });

  const ctxOf = async (req: FastifyRequest, kinds: readonly PcKind[] = RECEPTION_KINDS): Promise<MessengerContext> => {
    const c = req.messenger;
    if (!c || c.mode === 'display') throw new ChatError(403, 'reception_not_allowed', '이 기기에서는 접수를 볼 수 없습니다.');
    if (!kinds.includes(kindOf(c, (await store.getSettings())))) throw new ChatError(403, 'reception_not_allowed', '이 PC 에서는 접수를 쓸 수 없습니다.');
    return c;
  };
  const needTable = async () => {
    if (!(await store.receptionAvailable())) throw new ChatError(404, 'reception_unavailable', '접수 기능이 아직 준비되지 않았습니다.');
  };
  const dev = (c: MessengerContext) => (UUID_RE.test(c.deviceId) ? c.deviceId : null);
  const idOk = (id: string) => {
    if (!UUID_RE.test(id)) throw new ChatError(404, 'not_found', '없는 접수입니다.');
  };

  app.get('/reception', async (req) => {
    await ctxOf(req);
    if (!(await store.receptionAvailable())) return { available: false, items: [] };
    return { available: true, items: await store.listReception() };
  });

  app.post('/reception', async (req, reply) => {
    const c = await ctxOf(req, RECEPTION_ADD_KINDS);
    await needTable();
    const b = parse(z.object({ patientName: name, note: note.default('') }), req.body);
    const item = await store.addReception({ patientName: b.patientName, note: b.note, deviceId: dev(c) });
    changed();
    return reply.code(201).send({ item });
  });

  app.post<{ Params: { id: string } }>('/reception/:id/assign', async (req, reply) => {
    const c = await ctxOf(req);
    await needTable();
    idOk(req.params.id);
    const b = parse(z.object({ chair: z.string().trim().min(1).max(CHAIR_LABEL_MAX).refine(isChairName), doctorStaffId: z.string().trim().toLowerCase().regex(UUID_RE).nullable().optional(), assistant: assistantSchema.nullable().optional() }), req.body);
    const s = await store.getSettings();
    if (!s.chairs.includes(b.chair)) throw new ChatError(400, 'bad_chair', '설정에 없는 체어입니다.');
    const doctor = b.doctorStaffId ?? null;
    if (doctor && s.secondDoctorStaffId !== doctor) throw new ChatError(400, 'bad_doctor', '설정된 원장이 아닙니다.');
    const r = await store.assignReception(req.params.id, { chair: b.chair, doctorStaffId: doctor, deviceId: dev(c) });
    if (!r.ok) {
      if (r.reason === 'already_assigned') throw new ChatError(409, 'already_assigned', '이미 다른 자리에서 배정했습니다.');
      throw new ChatError(404, 'not_found', '없는 접수입니다.');
    }
    if (b.assistant) meta.setAssistant(r.item.id, b.assistant);
    changed();
    return reply.code(201).send({ item: withMeta([r.item], meta)[0] ?? r.item });
  });

  app.delete<{ Params: { id: string } }>('/reception/:id/assign', async (req) => {
    await ctxOf(req);
    await needTable();
    idOk(req.params.id);
    if (!(await store.unassignReception(req.params.id))) throw new ChatError(404, 'not_found', '되돌릴 배정이 없습니다.');
    changed();
    return { items: await store.listReception() };
  });

  app.delete<{ Params: { id: string } }>('/reception/:id', async (req) => {
    await ctxOf(req, RECEPTION_ADD_KINDS);
    await needTable();
    idOk(req.params.id);
    if (!(await store.removeReception(req.params.id))) throw new ChatError(404, 'not_found', '없는 접수입니다.');
    changed();
    return { items: await store.listReception() };
  });
}
