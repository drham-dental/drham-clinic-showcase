// 원장 연차 넣기·바꾸기(2026-11-04 원장님: "내가 당일 수정도 가능하게 해줘"): 가짜 직원·가짜 날짜만 사용
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeLeave, d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { loadLeaveInput } from '../src/services/leave.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  await h.addStaff('가짜데스크3', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
});
afterAll(async () => {
  await h?.close();
});

const today = () => seoulToday(h.clock());
async function remaining(staffId: string) {
  return inTx(h.appDb, { role: 'r_owner' }, async (trx) => computeLeave(await loadLeaveInput(trx, staffId), d(today())).remainingMinutes);
}
async function logCount(event: string, id: string) {
  return (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = $1 AND target = $2`, [event, `leave.request:${id}`])).rows[0].n;
}

describe('원장 연차 넣기', () => {
  it('오늘·앞날을 승인된 사용으로 넣고, 바꾸고, 취소한다. 접속 기록에 남는다', async () => {
    const s = await h.addStaff('가짜당일A', { hire: addDaysIso(today(), -800) });
    const before = await remaining(s.staffId);
    let id = '';
    let day = '';
    let unit: 'full' | 'half_pm' = 'half_pm';
    let last = '';
    for (let i = 0; i < 10 && !id; i++) {
      const x = addDaysIso(today(), i);
      const r = await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: x, unit } });
      last = `${r.status} ${JSON.stringify(r.body)}`;
      if (r.status === 200) {
        id = r.body.request.id;
        day = x;
        expect(r.body.request.status).toBe('approved');
      }
    }
    expect(id, last).not.toBe('');
    const afterAdd = await remaining(s.staffId);
    expect(afterAdd).toBeLessThan(before);
    expect(await logCount('leave_owner_entry', id)).toBe(1);

    unit = 'full';
    // 원장 변경은 사유를 묻지 않는다(2026-11-27 원장님). 접속 기록은 그대로(사유 빈 값)
    const ch = await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: day, unit, replaceId: id } });
    expect(ch.status).toBe(200);
    expect(await logCount('leave_owner_cancelled', id)).toBe(1);
    const newId = ch.body.request.id as string;
    expect(await remaining(s.staffId)).toBeLessThan(afterAdd);
    expect(await logCount('leave_owner_entry_changed', newId)).toBe(1);
    const old = await h.m.query(`SELECT status FROM leave.request WHERE id = $1`, [id]);
    expect(old.rows[0].status).toBe('cancelled_by_owner');

    const again = await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: day, unit, replaceId: id } });
    expect(again.status).toBe(409);

    const c = await h.call('POST', `/api/leave/requests/${newId}/cancel`, { cookie: ownerCookie });
    expect(c.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(before);
  });

  it('지난 날짜는 거부, 데스크는 쓸 수 없다', async () => {
    const s = await h.addStaff('가짜당일B', { hire: addDaysIso(today(), -800) });
    const past = await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: addDaysIso(today(), -1), unit: 'full' } });
    expect(past.status).toBe(400);
    const desk = await h.call('POST', '/api/leave/owner-entries', { cookie: deskCookie, body: { staffId: s.staffId, date: today(), unit: 'full' } });
    expect(desk.status).toBe(403);
  });
});
