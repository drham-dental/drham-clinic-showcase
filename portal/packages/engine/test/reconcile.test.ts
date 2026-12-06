// 리뷰 수정 1차 PR-3: 통장 대조(키·분). 정정 기록만 더하고 지우지 않는다, 두 번 돌려도 같다.
import { describe, expect, it } from 'vitest';
import { planLedgerReconcile, rootLedgerKey, type LedgerRowRef } from '../src/catchup.ts';
import { d } from '../src/dates.ts';
import type { LedgerEvent } from '../src/types.ts';

const ev = (key: string, minutes: number, kind: LedgerEvent['kind'] = 'grant_monthly'): LedgerEvent => ({
  key, employeeId: 'kim-hana', date: d('2026-04-02'), kind, minutes, legalRefs: [], explanation: '가짜', needsReview: false, reviewReasons: [],
});
const row = (id: number, entryKey: string, minutes: number, kind = 'grant_monthly', reversesId: number | null = null): LedgerRowRef => ({ id, entryKey, kind, minutes, reversesId });

/** 계획을 통장에 적용해 본다(시험용) */
function apply(rows: LedgerRowRef[], plan: ReturnType<typeof planLedgerReconcile>): LedgerRowRef[] {
  let id = Math.max(0, ...rows.map((r) => Number(r.id))) + 1;
  const out = [...rows];
  for (const r of plan.reverse) out.push(row(id++, `${r.entryKey}|fix`, -r.minutes, 'correction', Number(r.id)));
  for (const i of plan.insert) out.push(row(id++, i.entryKey, i.event.minutes, i.event.kind));
  return out;
}
const liveSum = (rows: LedgerRowRef[]) => rows.reduce((t, r) => t + r.minutes, 0);

describe('통장 대조 계획', () => {
  it('없는 키는 넣고, 같으면 그대로', () => {
    const plan = planLedgerReconcile([ev('a', 480), ev('b', 480)], [row(1, 'a', 480)]);
    expect(plan.reverse).toEqual([]);
    expect(plan.insert.map((i) => [i.entryKey, i.reissue])).toEqual([['b', false]]);
  });

  it('분이 다르면 되돌리고 새 판 키로 다시 넣는다. 통장 합계 = 엔진 합계', () => {
    const rows = [row(1, 'a', 480), row(2, 'u', -480, 'use')];
    const plan = planLedgerReconcile([ev('a', 240), ev('u', -480, 'use')], rows);
    expect(plan.reverse.map((r) => r.id)).toEqual([1]);
    expect(plan.insert.map((i) => i.entryKey)).toEqual(['a|v2']);
    const after = apply(rows, plan);
    expect(liveSum(after)).toBe(240 - 480);
  });

  it('엔진에서 사라진 키(소급 결근으로 없어진 월 개근)는 되돌린다', () => {
    const rows = [row(1, 'a', 480), row(2, 'gone', 480)];
    const plan = planLedgerReconcile([ev('a', 480)], rows);
    expect(plan.reverse.map((r) => r.entryKey)).toEqual(['gone']);
    expect(plan.insert).toEqual([]);
  });

  it('두 번 돌리면 두 번째는 아무것도 하지 않는다(멱등). 다시 바뀌면 v3', () => {
    let rows = [row(1, 'a', 480)];
    rows = apply(rows, planLedgerReconcile([ev('a', 240)], rows));
    expect(planLedgerReconcile([ev('a', 240)], rows)).toEqual({ insert: [], reverse: [] });
    rows = apply(rows, planLedgerReconcile([ev('a', 120)], rows));
    expect(rows.map((r) => r.entryKey)).toEqual(['a', 'a|fix', 'a|v2', 'a|v2|fix', 'a|v3']);
    expect(liveSum(rows)).toBe(120);
    expect(rootLedgerKey('a|v3')).toBe('a');
  });

  it('이미 되돌린 줄(원장 취소)과 정정 줄·처음 잔액은 대조하지 않는다', () => {
    const rows = [row(1, 'u', -480, 'use'), row(2, 'u|cancel', 480, 'correction', 1), row(3, 'op', 960, 'opening')];
    expect(planLedgerReconcile([], rows)).toEqual({ insert: [], reverse: [] });
    // 취소했다가 같은 키가 다시 필요해지면 새 판 키로
    const again = planLedgerReconcile([ev('u', -480, 'use')], rows);
    expect(again.insert.map((i) => i.entryKey)).toEqual(['u|v2']);
  });
});
