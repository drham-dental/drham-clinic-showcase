// 체어 '진료 중 · 정리 금지' API (/messenger/api/holds…, 원장님 2026-11-02 14:43).
//   GET    /holds          {holds:[{chair, since, patientName?, note?}], canSet, myChair}(myChair = 위치가 체어 이름인 체어 PC 의 체어, 아니면 null) — 대화를 쓰는 모든 PC(대기실 TV 제외)
//   PUT    /holds/:chair   켜기(이미 켜져 있으면 처음 시각 그대로) — 체어·진료실·원장 PC
//   DELETE /holds/:chair   끄기 — 체어·진료실·원장 PC
// 체어 이름은 원장 설정(chairs)에 있는 것만. 바뀌면 실시간 연결에 {type:'hold.changed'}(화면은 다시 읽음).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { MessengerContext } from '../auth/context.js';
import type { ChatHub } from '../chat/hub.js';
import { ChatError } from '../chat/store.js';
import type { ChairHoldStore, HoldPatient } from '../hold/store.js';
import { type PcKind, type RoundItem, roundTextOf, type TodoRepo } from '../todo/store.js';
import { msUntilSeoul } from '../schedule.js';
import { apiErrorHandler } from './chat.js';
import { kindOf, myChairOf } from './todo.js';

/** 켜고 끌 수 있는 PC 종류 */
export const HOLD_KINDS: readonly PcKind[] = ['체어', '진료실', '원장'];

/**
 * 이 체어에 지금 있는 환자(원장님 2026-11-02 18:30): 원장 동선에서 이 체어의 끝나지 않은 줄 중
 * 접수에서 배정한(이름 있는) 첫 줄 — 동선 순서가 곧 진료 순서. 메모는 그 줄의 진료 내용(빈 메모면 '접수' → 빈 칸).
 */
export function currentPatient(rounds: RoundItem[], chair: string): HoldPatient | null {
  const r = rounds.find((x) => x.chair === chair && !x.done && x.receptionId && x.patientName);
  if (!r?.patientName) return null;
  return { patientName: r.patientName, note: r.text === roundTextOf('') ? '' : r.text };
}

export type HoldDeps = { holds: ChairHoldStore; store: TodoRepo; hub?: ChatHub; purgeEveryMs?: number };

export async function holdRoutes(app: FastifyInstance, { holds, store, hub }: HoldDeps) {
  app.setErrorHandler(apiErrorHandler('정리 금지 표시를 바꿀 수 없습니다.', '정리 금지 API 오류'));
  const changed = () => hub?.broadcast({ type: 'hold.changed' });

  if (holds.purgeIfNewDay() > 0) changed();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    timer = setTimeout(() => {
      if (holds.purgeIfNewDay() > 0) changed();
      arm();
    }, msUntilSeoul(0, 5));
    timer.unref();
  };
  arm();
  app.addHook('onClose', async () => {
    if (timer) clearTimeout(timer);
  });

  const ctxOf = (req: FastifyRequest): MessengerContext => {
    const c = req.messenger;
    if (!c || c.mode === 'display') throw new ChatError(403, 'hold_not_allowed', '이 기기에서는 볼 수 없습니다.');
    return c;
  };
  const canSet = async (c: MessengerContext) => HOLD_KINDS.includes(kindOf(c, await store.getSettings()));
  const writable = async (req: FastifyRequest<{ Params: { chair: string } }>) => {
    const c = ctxOf(req);
    if (!(await canSet(c))) throw new ChatError(403, 'hold_not_allowed', '이 PC 에서는 정리 금지 표시를 바꿀 수 없습니다.');
    const chair = req.params.chair;
    const settings = await store.getSettings();
    if (!settings.chairs.includes(chair)) throw new ChatError(400, 'bad_chair', '설정에 없는 체어입니다.');
    // 위치가 체어 이름인 체어 PC 는 자기 체어만(원장님 2026-11-02 19:18). 진료실·원장 PC 는 그대로 아무 체어나
    const mine = myChairOf(c, settings);
    if (mine && mine !== chair) throw new ChatError(403, 'hold_other_chair', '이 PC 의 체어만 바꿀 수 있습니다.');
    return chair;
  };

  app.get('/holds', async (req) => {
    const c = ctxOf(req);
    return { holds: holds.list(), canSet: await canSet(c), myChair: myChairOf(c, await store.getSettings()) };
  });

  app.put<{ Params: { chair: string } }>('/holds/:chair', async (req) => {
    const chair = await writable(req);
    const { hold, changed: did } = holds.set(chair, currentPatient(await store.listRounds(), chair));
    if (did) changed();
    return { hold };
  });

  app.delete<{ Params: { chair: string } }>('/holds/:chair', async (req) => {
    if (holds.clear(await writable(req))) changed();
    return { holds: holds.list() };
  });
}
