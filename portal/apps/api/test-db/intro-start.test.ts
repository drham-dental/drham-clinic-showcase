// 도입 전 연차 소진(2026-10-28 원장님 결정): 오래 다닌 가짜 직원의 지난해분 잔여·소멸·수당 대상이 0이고
// 올해 발생분(15일·16일)만 남는다. 1년 미만 직원은 그대로.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeLeave, d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { loadLeaveInput } from '../src/services/leave.ts';
import { setup, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(async () => {
  await h?.close();
});

async function calc(name: string, hire: string) {
  const s = await h.addStaff(name, { hire });
  await h.m.query(`UPDATE core.staff SET created_at = '2026-10-28 10:00:00+09' WHERE id = $1`, [s.staffId]);
  return inTx(h.appDb, { role: 'r_owner' }, async (trx) => computeLeave(await loadLeaveInput(trx, s.staffId, { includePending: false }), d('2026-10-28')));
}

describe('도입 전 연차 소진', () => {
  it('입사 2년(2024-03-04): 지난해분 0, 소멸·수당 0, 올해 15일', async () => {
    const r = await calc('가짜오래A', '2024-03-04');
    expect(r.events.every((e) => e.date.toString() >= '2026-03-04')).toBe(true);
    expect(r.payable.expiredMinutes).toBe(0);
    expect(r.payable.settlementMinutes).toBe(0);
    expect(r.remainingMinutes).toBe(15 * 480);
  });
  it('입사 3년(2023-03-04): 올해 16일', async () => {
    const r = await calc('가짜오래B', '2023-03-04');
    expect(r.payable.expiredMinutes).toBe(0);
    expect(r.remainingMinutes).toBe(16 * 480);
  });
  it('1년 미만(2026-03-03): 입사일부터 법 규칙 그대로(월 1일씩)', async () => {
    const r = await calc('가짜신입', '2026-03-03');
    expect(r.events.some((e) => e.date.toString() < '2026-10-01')).toBe(true);
    expect(r.remainingMinutes).toBeGreaterThan(0);
  });
});
