// M4 할 일 API (/messenger/api/todo/…, Concept 19.5). 모든 경로는 세션 확인 훅을 지난다. 대기실 TV 는 못 씀(훅 허용 목록 밖).
//   GET    /todo/rounds              원장 동선(끝나지 않은 줄 순서대로, 끝난 줄은 아래)
//   POST   /todo/rounds              {chair?, text, doctorStaffId?(null=대표원장)}
//   POST   /todo/rounds/:id/text     {text} — 줄 내용 고치기(모든 PC). 접수 환자 줄은 비우면 '접수'
//   POST   /todo/rounds/:id/move     {toIndex} — 같은 원장 목록 안에서
//   POST   /todo/rounds/:id/doctor   {doctorStaffId(null=대표원장), toIndex?} — 다른 원장 목록 맨 아래로(toIndex 는 되돌리기용)
//   POST   /todo/rounds/:id/done     {done}
//   DELETE /todo/rounds/:id
//   POST   /todo/rounds/:id/wait      {waiting, reason?} — 대기중 + 사유(직접 적은 사유는 목록에 배움) (원장님 2026-11-03)
//   POST   /todo/rounds/:id/assistant {assistant: {staffId, name} | null} — 담당 어시
//   POST   /todo/rounds/:id/home      {home} — 귀가: 끝난 줄을 오늘 목록에서 숨김(줄은 남김). home=false 는 되돌리기
//   GET    /todo/today-leave          {items, line} — 오늘 연차 한 줄(포털 출퇴근판 leaveUnit·compensatoryHalfDay). 없으면 line=null
//   GET    /todo/export/today         오늘 동선 엑셀(원장만). 19:00 이후 대표원장 동선이 모두 귀가하면 만들어 둠
//   GET    /todo/wait-reasons         {reasons, defaults}   DELETE /todo/wait-reasons/:reason (배운 사유만)
//   GET    /todo/assistants           {exclude, fixed, editable} — 담당 어시 목록에서 뺄 staff_id(화면이 출퇴근판 재직자 전원에서 뺌, 2026-11-03 17:06)
//   PUT    /todo/assistants/exclude   {staffIds} — 원장만. 포털 키 'rounds.assistant_exclude' 가 있어야 저장(없으면 409 needs_portal)
//   GET    /todo/chips               '자주 쓰는 말' 버튼(체어 번호 + 자주 쓴 낱말)
//   GET    /todo/chips/next?after=a,b 연관 문구(앞에 누른 말 다음에 자주 온 말)
//   DELETE /todo/chips/:word
//   GET    /todo/kind                {kind} 이 기기 PC 종류(체어/진료실/데스크/기공사/원장)
//   GET    /todo/settings            {settings:{chairs, deviceKinds, secondDoctorStaffId, chairDefaultDoctor}, canEdit, myDoctor}
//   GET    /todo/settings/devices    등록 기기 목록(원장만)
//   PUT    /todo/settings            원장만
//   GET    /todo/tasks               {me, received(내 역할 것만), sent} — 각 줄 canManage(보낸 기기·원장)
//   POST   /todo/tasks               {target, text}
//   POST   /todo/tasks/:id/done      {done} — 받은 역할의 기기만
//   POST   /todo/tasks/:id/text      {text} — 보낸 기기 또는 원장
//   DELETE /todo/tasks/:id           보낸 기기 또는 원장(하드 삭제)
// 바뀌면 실시간 연결에 {type:'todo.changed'} (화면은 그 이벤트로 다시 읽음).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MessengerContext } from '../auth/context.js';
import { OWNER_DEFAULT_NAME } from '../auth/context.js';
import type { ChatHub } from '../chat/hub.js';
import { ChatError } from '../chat/store.js';
import { CHAIR_LABEL_MAX, PHRASE_LEVELS, TARGETS, PC_KINDS, TODO_TEXT_MAX, type PcKind, type Target, type TodoRepo, type TodoSettings, isChairName, cleanChairs, OWNER_DOCTOR, UUID_RE } from '../todo/store.js';
import { msUntilSeoul } from '../schedule.js';
import { apiErrorHandler, parse } from './chat.js';
import { DEFAULT_WAIT_REASONS, type RoundMetaStore, WAIT_REASON_MAX } from '../todo/round-meta.js';
import type { RoundItem } from '../todo/store.js';
import { formatTodayLeave, parseTodayLeave } from '../todo/today-leave.js';
import { RoundsExporter, SECOND_DOCTOR_FALLBACK } from '../todo/rounds-export.js';

export type DeviceOption = { deviceId: string; location: string; purpose: string };
export type TodoDeps = { store: TodoRepo; hub?: ChatHub; purgeEveryMs?: number; /** 등록 기기 목록(messenger.v_place_directory) */ places?: () => Promise<DeviceOption[]>;
  /** 동선 줄 그날 상태(대기중·담당 어시·귀가) — 메모리 */ meta: RoundMetaStore;
  /** 담당 어시 목록에서 뺄 사람: env(운영자) + 포털 설정(원장 편집) */ exclude?: AssistantExclude;
  /** 포털 출퇴근판(오늘 연차). 없으면 줄을 숨김 */ fetchBoard?: (cookie?: string) => Promise<unknown>;
  /** 오늘 동선 엑셀 폴더. 없으면 파일을 만들지 않음(시험) */ exportDir?: string;
  now?: () => number;
};
export type AssistantExclude = { env: string[]; load?: () => Promise<string[] | null>; save?: (ids: string[]) => Promise<boolean>
};

export type RoundView = RoundItem & { waiting: boolean; waitReason: string | null; assistant: { staffId: string; name: string } | null };
/** 줄에 그날 상태를 붙이고 귀가한 줄은 뺀다 */
export function withMeta(items: RoundItem[], meta: RoundMetaStore): RoundView[] {
  const out: RoundView[] = [];
  for (const it of items) {
    const m = meta.get(it.id);
    if (it.homeAt || m.homeAt) continue;
    out.push({ ...it, waiting: !it.done && m.waiting, waitReason: !it.done && m.waiting ? m.waitReason : null, assistant: m.assistant });
  }
  return out;
}
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/u;
/** 사유·이름 짧은 글: 앞뒤 공백·겹친 공백 정리, 제어 문자 없음 */
export const shortLabel = (max: number) =>
  z.string().refine((s) => !CONTROL.test(s)).transform((s) => s.trim().replace(/\s+/g, ' ')).refine((s) => chars(s) >= 1 && chars(s) <= max);
export const assistantSchema = z.object({ staffId: z.string().trim().toLowerCase().regex(UUID_RE), name: shortLabel(20) });

const chars = (s: string) => Array.from(s).length;

/**
 * 이 기기의 PC 종류(원장님 2026-10-31 20:55). 원장 개인 로그인 = 원장 → 원장 설정 deviceKinds → 포털 용도 기본값(owner→원장, desk→데스크, 그 밖→진료실).
 * 자리 이름 글자로 판단하지 않는다.
 */
type KindSettings = { deviceKinds: Readonly<Record<string, PcKind>>; chairs?: readonly string[] };

/** station 기기 위치가 원장 설정 체어 이름(예 '1번')과 같으면 그 체어(원장님 2026-11-02 19:18) */
export const locationChair = (ctx: MessengerContext, chairs: readonly string[] = []): string | null =>
  ctx.devicePurpose === 'station' && ctx.location && chairs.includes(ctx.location) ? ctx.location : null;

/** 원장 로그인 > 원장 설정(deviceKinds) > 위치가 체어 이름인 station → 체어 > 포털 용도 기본값 */
export function kindOf(ctx: MessengerContext, s: KindSettings): PcKind {
  if (ctx.session?.role === 'owner') return '원장';
  const set = s.deviceKinds[ctx.deviceId];
  if (set) return set;
  if (ctx.devicePurpose === 'owner') return '원장';
  if (ctx.devicePurpose === 'desk') return '데스크';
  if (locationChair(ctx, s.chairs)) return '체어';
  return '진료실';
}

/** 이 체어 PC 의 체어(체어 PC 이고 위치가 체어 이름일 때만, 아니면 null — 화면에서 한 번 고름) */
export const myChairOf = (ctx: MessengerContext, s: KindSettings): string | null => (kindOf(ctx, s) === '체어' ? locationChair(ctx, s.chairs) : null);

/** 받는 '할 일' 역할. 체어 PC 는 할 일 칸이 없다(null). */
export function targetOf(ctx: MessengerContext, s: KindSettings): Target | null {
  const k = kindOf(ctx, s);
  return k === '체어' ? null : k;
}

/** 원장 설정을 바꿀 수 있는 곳: 원장실 기기 또는 원장(관리자) 개인 로그인 */
export function isOwnerCtx(ctx: MessengerContext): boolean {
  return ctx.devicePurpose === 'owner' || ctx.session?.role === 'owner';
}

/**
 * 이 PC 의 '추가할 곳' 기본 원장(null = 대표원장). 2번째 원장 본인 로그인 → 2번째 원장, 그 밖 → 대표원장.
 * 체어를 고르면 화면이 rounds.chair_default_doctor({체어: staff uuid|'owner'})로 바꾼다.
 */
export function myDoctorOf(ctx: MessengerContext, s: TodoSettings): string | null {
  const second = s.secondDoctorStaffId;
  if (second && ctx.session?.staffId === second) return second;
  return null;
}

const uuid = z.string().trim().toLowerCase().regex(UUID_RE);
const doctorId = uuid.nullable();
/** 원장 칸에 쓸 수 있는 값: null(대표원장) 또는 지금 설정된 2번째 원장 */
async function checkDoctor(store: TodoRepo, d: string | null | undefined): Promise<string | null> {
  if (!d) return null;
  if ((await store.getSettings()).secondDoctorStaffId !== d) throw new ChatError(400, 'bad_doctor', '설정된 원장이 아닙니다.');
  return d;
}

const fromOf = (ctx: MessengerContext) => ctx.placeLabel;
const byOf = (ctx: MessengerContext) =>
  ctx.mode === 'person' && ctx.session ? ctx.session.name?.trim() || (ctx.session.role === 'owner' ? OWNER_DEFAULT_NAME : ctx.placeLabel) : ctx.placeLabel;

function ctxOf(req: FastifyRequest): MessengerContext {
  const c = req.messenger;
  if (!c || c.mode === 'display') throw new ChatError(403, 'todo_not_allowed', '이 기기에서는 할 일을 쓸 수 없습니다.');
  return c;
}

function cleanText(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ');
  if (!t) throw new ChatError(400, 'empty_text', '내용을 적어 주세요.');
  if (chars(t) > TODO_TEXT_MAX) throw new ChatError(400, 'too_long', `${TODO_TEXT_MAX}자까지 쓸 수 있습니다.`, { max: TODO_TEXT_MAX });
  return t;
}

export async function todoRoutes(app: FastifyInstance, { store, hub, places, meta, exclude = { env: [] }, fetchBoard, exportDir, now }: TodoDeps) {
  const rounds = async () => withMeta(await store.listRounds(), meta);
  app.setErrorHandler(apiErrorHandler('할 일을 바꿀 수 없습니다.', '할 일 API 오류'));
  const changed = () => hub?.broadcast({ type: 'todo.changed' });
  const exporter = exportDir ? new RoundsExporter({ dir: exportDir, ...(now ? { now } : {}) }) : null;
  const tryExport = async () => {
    if (!exporter) return;
    const items = await store.listRounds();
    const secondId = (await store.getSettings()).secondDoctorStaffId;
    const secondLabel = secondId ? ((await store.staffDisplayName(secondId)) ?? SECOND_DOCTOR_FALLBACK) : SECOND_DOCTOR_FALLBACK;
    await exporter.maybeWrite({ items, secondId, secondLabel });
  };

  // 자정 00:05(서울)에 하루치를 지운다. 기동 때 한 번 날짜를 보고, 19:00에 귀가 엑셀을 만든다(귀가 처리 때도).
  const clock = () => now?.() ?? Date.now();
  const runDaily = async () => {
    await store.purgeOld();
    meta.purgeIfNewDay();
    const n = await store.purgeIfNewDay();
    if (n > 0) {
      app.log.info({ purged: n }, '원장 동선: 날짜가 바뀌어 지움');
      changed();
    }
    try {
      await exporter?.purgeOld();
    } catch (err) {
      app.log.warn({ err }, '동선 엑셀을 지우지 못했습니다');
    }
  };
  const runExport = async () => {
    try {
      await tryExport();
    } catch (err) {
      app.log.warn({ err }, '동선 엑셀을 만들지 못했습니다');
    }
  };
  let dailyTimer: ReturnType<typeof setTimeout> | undefined;
  let exportTimer: ReturnType<typeof setTimeout> | undefined;
  const armDaily = () => {
    dailyTimer = setTimeout(() => {
      void runDaily().catch((err) => app.log.warn({ err }, '할 일 지우기 실패')).finally(armDaily);
    }, msUntilSeoul(0, 5, clock()));
    dailyTimer.unref();
  };
  const armExport = () => {
    exportTimer = setTimeout(() => {
      void runExport().finally(armExport);
    }, msUntilSeoul(19, 0, clock()));
    exportTimer.unref();
  };
  void runDaily().catch((err) => app.log.warn({ err }, '할 일 지우기 실패'));
  void runExport();
  armDaily();
  armExport();
  app.addHook('onClose', async () => {
    if (dailyTimer) clearTimeout(dailyTimer);
    if (exportTimer) clearTimeout(exportTimer);
  });

  app.get('/todo/rounds', async (req) => {
    ctxOf(req);
    return { items: await rounds() };
  });

  app.post('/todo/rounds', async (req, reply) => {
    ctxOf(req);
    const b = parse(z.object({ chair: z.string().trim().min(1).max(CHAIR_LABEL_MAX).refine(isChairName).nullable().optional(), text: z.string(), doctorStaffId: doctorId.optional() }), req.body);
    const doctorStaffId = await checkDoctor(store, b.doctorStaffId);
    const item = await store.addRound({ chair: b.chair ?? null, text: cleanText(b.text), doctorStaffId });
    changed();
    return reply.code(201).send({ item });
  });

  app.post<{ Params: { id: string } }>('/todo/rounds/:id/move', async (req) => {
    ctxOf(req);
    const b = parse(z.object({ toIndex: z.number().int().min(0) }), req.body);
    if (!(await store.moveRound(req.params.id, b.toIndex))) throw new ChatError(404, 'not_found', '없는 항목입니다.');
    changed();
    return { items: await rounds() };
  });

  app.post<{ Params: { id: string } }>('/todo/rounds/:id/doctor', async (req) => {
    ctxOf(req);
    const b = parse(z.object({ doctorStaffId: doctorId, toIndex: z.number().int().min(0).optional() }), req.body);
    const d = await checkDoctor(store, b.doctorStaffId);
    if (!(await store.moveRoundToDoctor(req.params.id, d, b.toIndex))) throw new ChatError(404, 'not_found', '없는 항목입니다.');
    changed();
    return { items: await rounds() };
  });

  app.post<{ Params: { id: string } }>('/todo/rounds/:id/done', async (req) => {
    ctxOf(req);
    const b = parse(z.object({ done: z.boolean() }), req.body);
    if (!(await store.setRoundDone(req.params.id, b.done))) throw new ChatError(404, 'not_found', '없는 항목입니다.');
    if (!b.done) meta.setHome(req.params.id, false);
    changed();
    return { items: await rounds() };
  });

  app.post<{ Params: { id: string } }>('/todo/rounds/:id/text', async (req) => {
    ctxOf(req);
    const b = parse(z.object({ text: z.string().max(TODO_TEXT_MAX * 4) }), req.body);
    const it = (await rounds()).find((x) => x.id === req.params.id);
    if (!it) throw new ChatError(404, 'not_found', '없는 항목입니다.');
    const text = it.patientName && !b.text.trim() ? '접수' : cleanText(b.text);
    if (!(await store.setRoundText(it.id, text))) throw new ChatError(404, 'not_found', '없는 항목입니다.');
    changed();
    return { items: await rounds() };
  });

  app.delete<{ Params: { id: string } }>('/todo/rounds/:id', async (req) => {
    ctxOf(req);
    if (!(await store.removeRound(req.params.id))) throw new ChatError(404, 'not_found', '없는 항목입니다.');
    meta.forget(req.params.id);
    changed();
    return { items: await rounds() };
  });

  const findRound = async (id: string) => {
    const it = (await store.listRounds()).find((x) => x.id === id);
    if (!it) throw new ChatError(404, 'not_found', '없는 항목입니다.');
    return it;
  };

  app.post<{ Params: { id: string } }>('/todo/rounds/:id/wait', async (req) => {
    ctxOf(req);
    const b = parse(z.object({ waiting: z.boolean(), reason: shortLabel(WAIT_REASON_MAX).nullable().optional() }), req.body);
    const it = await findRound(req.params.id);
    if (b.waiting && it.done) throw new ChatError(409, 'already_done', '끝난 환자는 대기로 바꿀 수 없습니다.');
    const reason = b.waiting ? (b.reason ?? null) : null;
    meta.setWaiting(it.id, b.waiting, reason);
    if (reason) await meta.learnReason(reason);
    changed();
    return { items: await rounds() };
  });

  app.post<{ Params: { id: string } }>('/todo/rounds/:id/assistant', async (req) => {
    ctxOf(req);
    const b = parse(z.object({ assistant: assistantSchema.nullable() }), req.body);
    const it = await findRound(req.params.id);
    meta.setAssistant(it.id, b.assistant);
    changed();
    return { items: await rounds() };
  });

  app.post<{ Params: { id: string } }>('/todo/rounds/:id/home', async (req) => {
    ctxOf(req);
    const b = parse(z.object({ home: z.boolean() }), req.body);
    const it = await findRound(req.params.id);
    if (b.home && !it.done) throw new ChatError(409, 'not_done', '끝난(V) 환자만 귀가로 넘길 수 있습니다.');
    await store.setRoundHome(it.id, b.home);
    meta.setHome(it.id, b.home);
    try {
      await tryExport();
    } catch (err) {
      app.log.warn({ err }, '동선 엑셀을 만들지 못했습니다');
    }
    changed();
    return { items: await rounds() };
  });

  app.get('/todo/today-leave', async (req) => {
    ctxOf(req);
    if (!fetchBoard) return { items: [], line: null };
    try {
      const items = parseTodayLeave(await fetchBoard(req.headers.cookie));
      return { items, line: formatTodayLeave(items) };
    } catch {
      return { items: [], line: null };
    }
  });

  app.get('/todo/export/today', async (req, reply) => {
    if (!isOwnerCtx(ctxOf(req))) throw new ChatError(403, 'owner_only', '원장님만 받을 수 있습니다.');
    if (!exporter) throw new ChatError(404, 'not_ready', '아직 파일이 없습니다. 저녁 7시 이후 대표원장 동선이 모두 귀가하면 만들어집니다.');
    try {
      await tryExport();
    } catch (err) {
      app.log.warn({ err }, '동선 엑셀을 만들지 못했습니다');
    }
    const file = await exporter.readToday();
    if (!file) throw new ChatError(404, 'not_ready', '아직 파일이 없습니다. 저녁 7시 이후 대표원장 동선이 모두 귀가하면 만들어집니다.');
    return reply
      .header('content-disposition', `attachment; filename="${file.name}"`)
      .header('cache-control', 'no-store')
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(file.buf);
  });

  app.get('/todo/wait-reasons', async (req) => {
    ctxOf(req);
    return { reasons: await meta.reasons(), defaults: [...DEFAULT_WAIT_REASONS] };
  });

  app.delete<{ Params: { reason: string } }>('/todo/wait-reasons/:reason', async (req) => {
    ctxOf(req);
    await meta.removeReason(req.params.reason);
    return { reasons: await meta.reasons(), defaults: [...DEFAULT_WAIT_REASONS] };
  });

  // 원장이 고른 목록: 포털 키가 있으면 거기, 없으면 서버 메모리(메모리 저장소일 때만 — db 인데 키가 없으면 저장 안 됨)
  let memExclude: string[] = [];
  const excludeState = async () => {
    const saved = exclude.load ? await exclude.load().catch(() => null) : memExclude;
    return { fixed: exclude.env, chosen: saved ?? [], editable: !exclude.load || saved !== null };
  };
  app.get('/todo/assistants', async (req) => {
    ctxOf(req);
    const s = await excludeState();
    return { exclude: [...new Set([...s.fixed, ...s.chosen])], fixed: s.fixed, chosen: s.chosen, editable: s.editable };
  });
  app.put('/todo/assistants/exclude', async (req) => {
    if (!isOwnerCtx(ctxOf(req))) throw new ChatError(403, 'owner_only', '원장님만 바꿀 수 있습니다.');
    const b = parse(z.object({ staffIds: z.array(z.string().trim().toLowerCase().regex(UUID_RE)).max(100) }), req.body);
    const ids = [...new Set(b.staffIds)];
    if (exclude.save) {
      if (!(await exclude.save(ids).catch(() => false))) throw new ChatError(409, 'needs_portal', '포털 업데이트 전이라 저장할 수 없습니다. 서버 설정으로 빼 주세요.');
    } else memExclude = ids;
    changed();
    const s = await excludeState();
    return { exclude: [...new Set([...s.fixed, ...s.chosen])], fixed: s.fixed, chosen: s.chosen, editable: s.editable };
  });

  app.get('/todo/chips', async (req) => {
    ctxOf(req);
    return { chips: await store.chips() };
  });

  // 연관 문구: ?after=2차프렙,스캔 (최대 2개) → 다음에 올 말
  app.get<{ Querystring: { after?: string } }>('/todo/chips/next', async (req) => {
    ctxOf(req);
    const after = (req.query.after ?? '').split(',').map((w) => w.trim()).filter(Boolean).slice(0, PHRASE_LEVELS);
    return await store.nextWords(after);
  });

  app.delete<{ Params: { word: string } }>('/todo/chips/:word', async (req) => {
    ctxOf(req);
    await store.removeChip(req.params.word);
    return { chips: await store.chips() };
  });

  // 원장 설정: 체어 이름 목록, 기공실 PC(기기 선택)
  app.get('/todo/kind', async (req) => ({ kind: kindOf(ctxOf(req), (await store.getSettings())) }));

  app.get('/todo/settings', async (req) => {
    const c = ctxOf(req);
    const settings = await store.getSettings();
    return { settings, canEdit: isOwnerCtx(c), myDoctor: myDoctorOf(c, settings) };
  });

  app.get('/todo/settings/devices', async (req) => {
    if (!isOwnerCtx(ctxOf(req))) throw new ChatError(403, 'owner_only', '원장님만 볼 수 있습니다.');
    return { devices: places ? await places() : [] };
  });

  app.put('/todo/settings', async (req) => {
    if (!isOwnerCtx(ctxOf(req))) throw new ChatError(403, 'owner_only', '원장님만 바꿀 수 있습니다.');
    const b = parse(
      z.object({
        chairs: z.array(z.string().trim().min(1).max(CHAIR_LABEL_MAX).refine(isChairName)).min(1).max(30).refine((c) => cleanChairs(c) !== null).optional(),
        deviceKinds: z.record(z.string().min(1).max(100), z.enum(PC_KINDS)).refine((r) => Object.keys(r).length <= 100).optional(),
        secondDoctorStaffId: doctorId.optional(),
        chairDefaultDoctor: z
          .record(z.string().refine(isChairName), z.union([z.literal(OWNER_DOCTOR), uuid]))
          .refine((r) => Object.keys(r).length <= 30)
          .optional(),
      }),
      req.body,
    );
    const settings = await store.setSettings(b);
    changed();
    return { settings };
  });

  app.get('/todo/tasks', async (req) => {
    const c = ctxOf(req);
    const me = targetOf(c, (await store.getSettings()));
    if (!me) throw new ChatError(403, 'no_tasks_here', '체어 PC 에서는 할 일 칸을 쓰지 않습니다.');
    return { me, ...await store.listTasks({ target: me, from: fromOf(c), deviceId: c.deviceId, owner: isOwnerCtx(c) }) };
  });

  app.get('/todo/workflows', async (req) => {
    const c = ctxOf(req);
    if (!targetOf(c, (await store.getSettings()))) throw new ChatError(403, 'no_tasks_here', '체어 PC 에서는 할 일 칸을 쓰지 않습니다.');
    return store.workflows();
  });

  app.post('/todo/tasks', async (req, reply) => {
    const c = ctxOf(req);
    const seat = targetOf(c, (await store.getSettings()));
    if (!seat) throw new ChatError(403, 'no_tasks_here', '체어 PC 에서는 할 일을 보낼 수 없습니다.');
    const b = parse(z.object({ target: z.enum(TARGETS), text: z.string(), workflowKey: z.string().trim().min(1).max(40).optional() }), req.body);
    const base = { target: b.target, from: fromOf(c), fromDeviceId: c.deviceId, requesterTarget: seat };
    const task = b.workflowKey
      ? await store.sendTask({ ...base, text: b.text.trim().replace(/\s+/g, ' ').slice(0, TODO_TEXT_MAX), workflowKey: b.workflowKey })
      : await store.sendTask({ ...base, text: cleanText(b.text) });
    if (task === 'workflow_off') throw new ChatError(503, 'workflow_off', '연결 할 일 표가 아직 없습니다.');
    if (task === 'unknown_workflow') throw new ChatError(404, 'unknown_workflow', '없는 연결 할 일입니다.');
    changed();
    return reply.code(201).send({ task });
  });

  app.post<{ Params: { id: string } }>('/todo/tasks/:id/done', async (req) => {
    const c = ctxOf(req);
    const b = parse(z.object({
      done: z.boolean(),
      next: z.union([z.object({ title: z.string(), target: z.enum(TARGETS) }), z.null()]).optional(),
      note: z.string().max(60).optional(),
    }), req.body);
    const me = targetOf(c, (await store.getSettings()));
    if (!me) throw new ChatError(403, 'not_target', '받은 곳에서만 완료할 수 있습니다.');
    const next = b.next === undefined ? undefined : b.next === null ? null : { title: cleanText(b.next.title), target: b.next.target };
    const r = await store.setTaskDone(req.params.id, b.done, byOf(c), me, next, b.note ?? '');
    if (r === 'not_found') throw new ChatError(404, 'not_found', '없는 할 일입니다.');
    if (r === 'not_target') throw new ChatError(403, 'not_target', '받은 곳에서만 완료할 수 있습니다.');
    if (r === 'next_done') throw new ChatError(409, 'next_done', '다음 할 일이 이미 끝나서 되돌릴 수 없습니다.');
    changed();
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/todo/tasks/:id/text', async (req) => {
    const c = ctxOf(req);
    const b = parse(z.object({ text: z.string() }), req.body);
    const r = await store.setTaskText(req.params.id, cleanText(b.text), { deviceId: c.deviceId, owner: isOwnerCtx(c) });
    if (r === 'not_found') throw new ChatError(404, 'not_found', '없는 할 일입니다.');
    if (r === 'forbidden') throw new ChatError(403, 'forbidden', '보낸 자리 또는 원장만 고칠 수 있습니다.');
    changed();
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/todo/tasks/:id', async (req) => {
    const c = ctxOf(req);
    const r = await store.removeTask(req.params.id, { deviceId: c.deviceId, owner: isOwnerCtx(c) });
    if (r === 'not_found') throw new ChatError(404, 'not_found', '없는 할 일입니다.');
    if (r === 'forbidden') throw new ChatError(403, 'forbidden', '보낸 자리 또는 원장만 지울 수 있습니다.');
    changed();
    return { ok: true };
  });
}
