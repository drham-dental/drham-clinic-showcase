// 멱등 발생·따라잡기·통장 대조 (ToDo 2.12, Concept §5.1-4, 부록 B2-12, S15, 리뷰 수정 1차 PR-3).
//
// 매일 작업, 서버 기동, 그리고 모든 소급 입력(결근·근로조건·휴일·퇴사일·지난 연차 취소)이 같은 대조를 부른다.
// 엔진이 '오늘까지(+ 승인된 앞날 사용) 있어야 할 기록'을 계산하고 통장과 **키·분 단위**로 비교한다.
// - 통장에 없는 키 → 새로 넣는다(예전 '없는 키만 추가'와 같음).
// - 키는 있는데 분이 다름 → 살아 있는 기록을 정정 기록(reverses_id)으로 되돌리고, 맞는 값을 새 판 키(key|v2…)로 넣는다.
// - 통장에는 있는데 엔진에 없는 키(소급 결근으로 사라진 월 개근 발생 등) → 정정 기록으로 되돌린다.
// 기존 기록은 지우거나 고치지 않는다(추가 전용). 두 번 돌려도 같은 결과(멱등).
// 처음 잔액(opening)은 원장이 옮겨 적은 원본이라 대조하지 않는다(엔진도 그 값을 그대로 쓴다).
import { computeLeave } from './ledger.ts';
import type { PlainDate } from './dates.ts';
import type { LeaveInput, LedgerEvent } from './types.ts';

/** asOf까지 생겨야 할 기록 중 통장(existingKeys)에 아직 없는 것만, 날짜순으로. */
export function pendingLedgerEvents(input: LeaveInput, existingKeys: ReadonlySet<string>, asOf: PlainDate): LedgerEvent[] {
  return computeLeave(input, asOf).events.filter((e) => !existingKeys.has(e.key));
}

/** 하루 작업을 흉내 낸다: 통장(배열)에 새 기록을 덧붙이고 덧붙인 것을 돌려준다. */
export function runDailyJob(input: LeaveInput, ledger: LedgerEvent[], asOf: PlainDate): LedgerEvent[] {
  const keys = new Set(ledger.map((e) => e.key));
  const added = pendingLedgerEvents(input, keys, asOf);
  ledger.push(...added);
  return added;
}

/** 대조에 쓰는 통장 한 줄 */
export interface LedgerRowRef {
  id: number | string;
  entryKey: string;
  kind: string;
  minutes: number;
  /** 정정 기록이면 되돌린 기록 id */
  reversesId: number | string | null;
}

export interface ReconcilePlan {
  /** 새로 넣을 기록(entryKey 는 판이 바뀌면 'key|vN') */
  insert: { event: LedgerEvent; entryKey: string; reissue: boolean }[];
  /** 정정 기록으로 되돌릴 통장 줄 */
  reverse: LedgerRowRef[];
}

/** 다시 넣은 판 키('…|v2')에서 원래 엔진 키를 꺼낸다 */
export function rootLedgerKey(entryKey: string): string {
  return entryKey.replace(/\|v\d+$/, '');
}

/**
 * 엔진이 기대하는 기록(expected: events + 승인된 앞날 사용)과 통장(rows)을 키·분으로 맞춘다.
 * 살아 있는 줄 = 정정 기록이 아니고(reversesId 없음) 아직 아무도 되돌리지 않은 줄. 처음 잔액(opening)은 건드리지 않는다.
 */
export function planLedgerReconcile(expected: readonly LedgerEvent[], rows: readonly LedgerRowRef[]): ReconcilePlan {
  const reversed = new Set(rows.filter((r) => r.reversesId !== null).map((r) => String(r.reversesId)));
  const live = rows.filter((r) => r.reversesId === null && !reversed.has(String(r.id)) && r.kind !== 'opening');
  const usedKeys = new Set(rows.map((r) => r.entryKey));
  const byRoot = new Map<string, LedgerRowRef[]>();
  for (const r of live) {
    const k = rootLedgerKey(r.entryKey);
    byRoot.set(k, [...(byRoot.get(k) ?? []), r]);
  }
  const plan: ReconcilePlan = { insert: [], reverse: [] };
  const nextKey = (key: string) => {
    if (!usedKeys.has(key)) return key;
    for (let n = 2; ; n++) {
      const k = `${key}|v${n}`;
      if (!usedKeys.has(k)) return k;
    }
  };
  for (const e of expected) {
    if (e.kind === 'opening') continue;
    const have = byRoot.get(e.key) ?? [];
    byRoot.delete(e.key);
    const sum = have.reduce((t, r) => t + r.minutes, 0);
    if (have.length > 0 && sum === e.minutes) continue;
    plan.reverse.push(...have);
    const entryKey = nextKey(e.key);
    usedKeys.add(entryKey);
    plan.insert.push({ event: e, entryKey, reissue: have.length > 0 || entryKey !== e.key });
  }
  for (const stale of byRoot.values()) plan.reverse.push(...stale);
  return plan;
}
