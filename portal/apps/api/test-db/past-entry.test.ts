// 이미 쓴 연차 넣기(원장 전용, 2026-10-28 원장님): 가짜 직원·가짜 날짜만 사용
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeLeave, d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { loadLeaveInput } from '../src/services/leave.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;
let kiosk: { id: string; cookie: string };

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  await h.addStaff('가짜데스크2', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
  kiosk = await h.device('kiosk');
});
afterAll(async () => {
  await h?.close();
});

const today = () => seoulToday(h.clock());
async function remaining(staffId: string) {
  return inTx(h.appDb, { role: 'r_owner' }, async (trx) => computeLeave(await loadLeaveInput(trx, staffId), d(today())).remainingMinutes);
}
/** 지난 평일 몇 개(휴일이면 다음 후보) */
function pastWeekdays(): string[] {
  const out: string[] = [];
  for (let i = 3; out.length < 6; i++) {
    const x = addDaysIso(today(), -i);
    const w = new Date(`${x}T00:00:00Z`).getUTCDay();
    if (w >= 1 && w <= 5) out.push(x);
  }
  return out;
}

describe('이미 쓴 연차 넣기', () => {
  it('원장: 지난 날짜를 승인된 사용으로 넣고, 중복은 막고, 취소하면 되돌아온다. 접속 기록에 남는다', async () => {
    const s = await h.addStaff('가짜과거A', { hire: addDaysIso(today(), -800) });
    const before = await remaining(s.staffId);
    let used: string | null = null;
    let id = '';
    for (const day of pastWeekdays()) {
      const r = await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: day, unit: 'full' } });
      if (r.status === 200) {
        used = day;
        id = r.body.request.id;
        expect(r.body.request.status).toBe('approved');
        break;
      }
    }
    expect(used).not.toBeNull();
    expect(await remaining(s.staffId)).toBe(before - 480);
    const dup = await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: used, unit: 'half_am' } });
    expect(dup.status).toBe(409);
    const log = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'leave_past_entry' AND target = $1`, [`leave.request:${id}`]);
    expect(log.rows[0].n).toBe(1);
    const c = await h.call('POST', `/api/leave/requests/${id}/cancel`, { cookie: ownerCookie, body: { reason: '가짜 사유: 시험' } });
    expect(c.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(before);
    const log2 = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'leave_past_entry_cancelled'`);
    expect(log2.rows[0].n).toBe(1);
  });

  it('오늘·앞날, 이번 연차 연도 시작일 이전은 막는다', async () => {
    const s = await h.addStaff('가짜과거B', { hire: addDaysIso(today(), -800) });
    const t = await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: today(), unit: 'full' } });
    expect(t.status).toBe(400);
    const old = await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: addDaysIso(today(), -500), unit: 'full' } });
    expect(old.status).toBe(400);
  });

  it('지난 연차 연도(시작 전 1년 안) 날짜는 실제 날짜로 넣고 이번 연차 연도 잔액에서 뺀다', async () => {
    const s = await h.addStaff('가짜과거D', { hire: addDaysIso(today(), -800) });
    const before = await remaining(s.staffId);
    let ok = false;
    for (let i = 380; i < 390 && !ok; i++) {
      const day = addDaysIso(today(), -i);
      const w = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (w === 0) continue;
      const r = await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: day, unit: 'full' } });
      if (r.status !== 200) continue;
      ok = true;
      const row = await h.m.query(`SELECT leave_date::text, deduct_on::text FROM leave.request WHERE id = $1`, [r.body.request.id]);
      expect(row.rows[0].leave_date).toBe(day);
      expect(row.rows[0].deduct_on).not.toBeNull();
    }
    expect(ok).toBe(true);
    expect(await remaining(s.staffId)).toBe(before - 480);
  });

  it('앞당겨 쓴 연차: advance면 잔액이 없어도 넣는다(음수 잔액)', async () => {
    const s = await h.addStaff('가짜과거E', { hire: addDaysIso(today(), -10) });
    let day = '';
    for (let i = 2; i < 9; i++) {
      const x = addDaysIso(today(), -i);
      const w = new Date(`${x}T00:00:00Z`).getUTCDay();
      if (w >= 1 && w <= 5) { day = x; break; }
    }
    const no = await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: day, unit: 'full' } });
    expect(no.status).toBe(409);
    const yes = await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: day, unit: 'full', advance: true } });
    expect([200, 409]).toContain(yes.status); // 가짜 공휴일이면 409
    if (yes.status === 200) expect(await remaining(s.staffId)).toBe(-480);
  });

  it('연차 없음: 원장이 켜면 연차가 없고 접속 기록에 남는다', async () => {
    const s = await h.addStaff('가짜일당F', { hire: addDaysIso(today(), -800) });
    const r = await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: ownerCookie, body: { leaveExempt: true } });
    expect(r.status).toBe(200);
    const v = await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie: ownerCookie });
    expect(v.body.leave.leaveStatus).toBe('no_leave');
    const log = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'leave_exempt_changed' AND target = $1`, [`core.staff:${s.staffId}`]);
    expect(log.rows[0].n).toBe(1);
    const p = await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: deskCookie, body: { leaveExempt: false } });
    expect(p.status).toBe(403);
  });

  it('직원·데스크는 쓸 수 없다', async () => {
    const s = await h.addStaff('가짜과거C', { hire: addDaysIso(today(), -800) });
    const staffCookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const body = { staffId: s.staffId, date: pastWeekdays()[0], unit: 'full' };
    expect((await h.call('POST', '/api/leave/past-entries', { cookie: staffCookie, body })).status).toBe(403);
    expect((await h.call('POST', '/api/leave/past-entries', { cookie: deskCookie, body })).status).toBe(403);
  });
});
