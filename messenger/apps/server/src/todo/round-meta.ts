// 원장 동선 줄의 '그날 상태'(원장님 2026-11-03): 대기중(+사유) · 담당 어시 · 귀가(오늘 목록에서 숨김).
// 대기·담당 어시는 포털 표에 칸이 없어 메신저 서버 메모리에 둔다(메신저 서버는 DDL 을 돌리지 않는다).
//   - 열쇠 = round_item id. 줄 자체(환자 이름·메모·체어)는 그대로 DB 에 남고, 귀가는 '오늘 목록에서 숨김'일 뿐 지우지 않는다.
//   - 매일 자정(Asia/Seoul)이 지나면 메모리 상태를 지운다. 귀가·마무리 시각은 포털 0034(round_item.home_at·done_at)가 있으면 DB 에 남아 재시작 후에도 귀가 상태가 유지된다.
//   - 대기 사유 목록: 기본 4개 + 직접 적은 사유(다음에 버튼으로). 포털 todo_setting 'rounds.wait_reasons' 키가 있으면 거기에 저장,
//     없으면(키 CHECK 위반) 메모리에만. 포털 요청: docs/requests/rounds-wait-assist.md
import { clinicDay } from './store.js';

export type Assistant = { staffId: string; name: string };
export type RoundMeta = { waiting: boolean; waitReason: string | null; assistant: Assistant | null; homeAt: string | null };
export const DEFAULT_WAIT_REASONS = ['컨택 애딩', '약국 다녀오시는 중', '대기실', '보철물 연마/세척중'] as const;
export const WAIT_REASON_MAX = 20;
export const WAIT_REASONS_MAX = 30;

/** 사유 목록 저장소(포털 todo_setting). load 가 null 이면 저장 안 됨(메모리만) */
export type ReasonPersist = { loadWaitReasons(): Promise<string[] | null>; saveWaitReasons(list: string[]): Promise<boolean> };

type Entry = RoundMeta & { day: string };
const EMPTY: RoundMeta = { waiting: false, waitReason: null, assistant: null, homeAt: null };

export class RoundMetaStore {
  private meta = new Map<string, Entry>();
  private learned: string[] = [];
  private loaded = false;
  private day: string;
  constructor(private readonly opts: { now?: () => number; persist?: ReasonPersist | null } = {}) {
    this.day = clinicDay(this.now());
  }
  private now() {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  purgeIfNewDay(): number {
    const today = clinicDay(this.now());
    if (today === this.day) return 0;
    this.day = today;
    const n = this.meta.size;
    this.meta.clear();
    return n;
  }

  get(id: string): RoundMeta {
    this.purgeIfNewDay();
    const e = this.meta.get(id);
    if (!e) return { ...EMPTY };
    const { day: _d, ...m } = e;
    return { ...m, assistant: m.assistant ? { ...m.assistant } : null };
  }

  private edit(id: string, f: (e: Entry) => void) {
    this.purgeIfNewDay();
    const e = this.meta.get(id) ?? { ...EMPTY, day: this.day };
    f(e);
    if (!e.waiting && !e.assistant && !e.homeAt) this.meta.delete(id);
    else this.meta.set(id, e);
  }

  setWaiting(id: string, waiting: boolean, reason: string | null = null) {
    this.edit(id, (e) => {
      e.waiting = waiting;
      e.waitReason = waiting ? reason : null;
    });
  }
  setAssistant(id: string, a: Assistant | null) {
    this.edit(id, (e) => (e.assistant = a ? { ...a } : null));
  }
  setHome(id: string, home: boolean) {
    this.edit(id, (e) => {
      e.homeAt = home ? new Date(this.now()).toISOString() : null;
      if (home) {
        e.waiting = false;
        e.waitReason = null;
      }
    });
  }
  forget(id: string) {
    this.meta.delete(id);
  }

  /** 기본 사유 + 배운 사유(최근 것 앞, 겹침 없음) */
  async reasons(): Promise<string[]> {
    if (!this.loaded && this.opts.persist) {
      this.loaded = true;
      const saved = await this.opts.persist.loadWaitReasons().catch(() => null);
      if (saved) this.learned = saved.filter((r) => !(DEFAULT_WAIT_REASONS as readonly string[]).includes(r));
    }
    return [...DEFAULT_WAIT_REASONS, ...this.learned];
  }

  /** 직접 적은 사유를 목록에 넣는다(이미 있으면 그대로). 저장 실패해도 메모리에는 남는다 */
  async learnReason(reason: string): Promise<void> {
    const all = await this.reasons();
    if (all.includes(reason)) return;
    this.learned = [reason, ...this.learned].slice(0, WAIT_REASONS_MAX);
    await this.opts.persist?.saveWaitReasons(this.learned).catch(() => false);
  }

  async removeReason(reason: string): Promise<void> {
    await this.reasons();
    const n = this.learned.length;
    this.learned = this.learned.filter((r) => r !== reason);
    if (this.learned.length !== n) await this.opts.persist?.saveWaitReasons(this.learned).catch(() => false);
  }
}
