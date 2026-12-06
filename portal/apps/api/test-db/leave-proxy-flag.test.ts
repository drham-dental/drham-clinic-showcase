// 다른 직원 연차 대리 신청 플래그(화면 이름 '중간관리자'). 가짜 이름만 사용한다.
// 2026-11-26 원장 결정 Q1(리뷰 수정 1차 PR-2): 개인 직원 로그인에서만, 데스크 공용 계정은 불가.
// 2026-12-01 원장님("컴퓨터 위치에 따라 권한을 주지 말고 … 어디 컴퓨터에서 로그인 하더라도"): 자리(기기 용도) 조건 없음 — 진료실 PC 에서도 된다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeLeave, d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { loadLeaveInput } from '../src/services/leave.ts';
import { addDaysIso, nextWeekdays, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
});
afterAll(async () => {
  await h?.close();
});

const today = () => seoulToday(h.clock());
async function remaining(staffId: string) {
  return inTx(h.appDb, { role: 'r_owner' }, async (trx) => computeLeave(await loadLeaveInput(trx, staffId), d(today())).remainingMinutes);
}
const weekday = () => nextWeekdays(today(), 1)[0]!;

async function setFlag(staffId: string, on: boolean) {
  const r = await h.call('PATCH', `/api/staff/${staffId}`, { cookie: ownerCookie, body: { canRequestLeaveForOthers: on } });
  expect(r.status).toBe(200);
}

describe('다른 직원 연차 대리 신청 플래그', () => {
  it('중간관리자는 어느 자리(진료실 PC·데스크 PC)에서든 대리 신청되고, 신청자 id·기기가 남으며 승인함에 이름이 보인다', async () => {
    const proxy = await h.addStaff('가짜대리인');
    const target = await h.addStaff('가짜대상');
    await setFlag(proxy.staffId, true);
    // 진료실 PC(station): 예전에는 403 이었지만 이제 메뉴·대리 신청 모두 된다(K-14·K-15)
    const station = await h.device('station');
    const onStation = await h.loginStaff(station.cookie, proxy.staffId);
    expect((await h.call('GET', '/api/auth/me', { cookie: onStation })).body.account.leaveManager).toBe(true);
    const stationDay = nextWeekdays(today(), 2)[1]!;
    const fromStation = await h.call('POST', '/api/leave/requests', { cookie: onStation, body: { staffId: target.staffId, date: stationDay, unit: 'half_am' } });
    expect(fromStation.status, JSON.stringify(fromStation.body)).toBe(200);
    expect(fromStation.body.request).toMatchObject({ channel: 'desk_proxy', status: 'pending' });
    expect((await h.m.query(`SELECT requested_by FROM leave.request WHERE id = $1`, [fromStation.body.request.id])).rows[0].requested_by).toBe(proxy.accountId);
    const stationLog = await h.m.query(`SELECT device_id, account_id, at FROM ops.access_log WHERE event = 'leave_proxy_requested' AND target = $1`, [`leave.request:${fromStation.body.request.id}`]);
    expect(stationLog.rows[0]).toMatchObject({ device_id: station.id, account_id: proxy.accountId });
    expect(stationLog.rows[0].at).toBeTruthy();
    const deskPc = await h.device('desk');
    const cookie = await h.loginStaff(deskPc.cookie, proxy.staffId);
    expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.leaveManager).toBe(true);
    const beforeTarget = await remaining(target.staffId);
    const beforeProxy = await remaining(proxy.staffId);
    const day = weekday();
    const r = await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: target.staffId, date: day, unit: 'full', memo: '가짜 대리 사유' } });
    expect(r.status).toBe(200);
    expect(r.body.request).toMatchObject({ channel: 'desk_proxy', channelLabel: '대리', status: 'pending' });
    // 중간관리자에게는 대상 직원의 잔여·내역을 돌려주지 않는다
    expect(r.body.leave).toBeUndefined();
    const log = await h.m.query(`SELECT detail, device_id FROM ops.access_log WHERE event = 'leave_proxy_requested' AND target = $1`, [`leave.request:${r.body.request.id}`]);
    expect(log.rows[0].detail).toMatchObject({ staff_id: target.staffId, date: day, unit: 'full', by: 'manager' });
    expect(log.rows[0].device_id).toBe(deskPc.id);
    const row = await h.m.query(`SELECT staff_id, requested_by, status FROM leave.request WHERE id = $1`, [r.body.request.id]);
    expect(row.rows[0]).toEqual({ staff_id: target.staffId, requested_by: proxy.accountId, status: 'pending' });
    const inbox = await h.call('GET', '/api/leave/inbox', { cookie: ownerCookie });
    const item = inbox.body.pending.find((p: { id: string }) => p.id === r.body.request.id);
    expect(item.proxyLabel).toBe('가짜대리인 대리 신청');
    const list = await h.call('GET', '/api/leave/requests?status=pending', { cookie: ownerCookie });
    expect(list.body.requests.find((p: { id: string }) => p.id === r.body.request.id).proxyLabel).toBe('가짜대리인 대리 신청');
    // 대리 신청자는 승인·원장 입력·대기함·다른 직원 상세를 열 수 없다
    expect((await h.call('POST', '/api/leave/approve', { cookie, body: { ids: [r.body.request.id] } })).status).toBe(403);
    expect((await h.call('POST', '/api/leave/past-entries', { cookie, body: { staffId: target.staffId, date: addDaysIso(today(), -1), unit: 'full' } })).status).toBe(403);
    expect((await h.call('POST', '/api/leave/owner-entries', { cookie, body: { staffId: target.staffId, date: day, unit: 'half_pm' } })).status).toBe(403);
    expect((await h.call('GET', '/api/leave/inbox', { cookie })).status).toBe(403);
    expect((await h.call('GET', `/api/leave/staff/${target.staffId}`, { cookie })).status).toBe(403);
    expect((await h.call('GET', `/api/staff/${target.staffId}`, { cookie })).status).toBe(404);
    // 직원 목록은 다섯 칸(본인 행만 보임, 3-e·10-e). 대상 고르기는 /api/leave/proxy/staff — 대상 고르기에 필요한 것만
    const names = await h.call('GET', '/api/staff?leave=1', { cookie });
    expect(names.body.staff.map((x: { id: string }) => x.id)).toEqual([proxy.staffId]);
    expect(Object.keys(names.body.staff[0]).sort()).toEqual(['id', 'job_title', 'name', 'phone', 'status']);
    const targets = await h.call('GET', '/api/leave/proxy/staff', { cookie });
    expect(targets.status).toBe(200);
    const colleague = targets.body.staff.find((s: { id: string }) => s.id === target.staffId);
    expect(Object.keys(colleague).sort()).toEqual(['compensatory_half_day_eligible', 'id', 'job_title', 'leave_target', 'name']);
    expect(colleague.leave_target).toBe(true);
    expect(JSON.stringify(targets.body)).not.toContain('010-');
    // 원장 승인 후 대상 잔여만 줄어든다
    const approved = await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids: [r.body.request.id] } });
    expect(approved.status).toBe(200);
    expect(beforeTarget - (await remaining(target.staffId))).toBe(r.body.request.minutes);
    expect(await remaining(proxy.staffId)).toBe(beforeProxy);
  });

  it('플래그가 없는 직원은 데스크 기기에서도 403이고, 끄면 다시 403이다', async () => {
    const who = await h.addStaff('가짜무권한');
    const target = await h.addStaff('가짜동료연차');
    const deskPc = await h.device('desk');
    const cookie = await h.loginStaff(deskPc.cookie, who.staffId);
    const day = weekday();
    const denied = await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: target.staffId, date: day, unit: 'full' } });
    expect(denied.status).toBe(403);
    expect(denied.body.message).toMatch(/다른 직원/);
    // 본인 신청은 그대로
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'half_am' } })).status).toBe(200);
    // 직원은 플래그를 스스로 못 켠다
    expect((await h.call('PATCH', `/api/staff/${who.staffId}`, { cookie, body: { canRequestLeaveForOthers: true } })).status).toBe(403);
    await setFlag(who.staffId, true);
    const onLog = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'can_request_leave_for_others_changed' AND target = $1 ORDER BY id DESC LIMIT 1`, [`core.staff:${who.staffId}`]);
    expect(onLog.rows[0].detail).toEqual({ can_request_leave_for_others: true });
    const again = nextWeekdays(today(), 2)[1]!;
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: target.staffId, date: again, unit: 'full' } })).status).toBe(200);
    await setFlag(who.staffId, false);
    const offLog = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'can_request_leave_for_others_changed' AND target = $1 ORDER BY id DESC LIMIT 1`, [`core.staff:${who.staffId}`]);
    expect(offLog.rows[0].detail).toEqual({ can_request_leave_for_others: false });
    const later = nextWeekdays(today(), 3)[2]!;
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: target.staffId, date: later, unit: 'full' } })).status).toBe(403);
  });

  it('퇴사자는 대리 신청 대상에서 빠진다', async () => {
    const proxy = await h.addStaff('가짜대리인2');
    const gone = await h.addStaff('가짜퇴사자');
    await h.m.query(`UPDATE core.staff SET status = 'retired', last_work_date = hire_date WHERE id = $1`, [gone.staffId]);
    await setFlag(proxy.staffId, true);
    const cookie = await h.loginStaff((await h.device('owner')).cookie, proxy.staffId);
    const list = await h.call('GET', '/api/leave/proxy/staff', { cookie });
    expect(list.body.staff.some((s: { name: string }) => s.name === '가짜퇴사자')).toBe(false);
    expect(list.body.staff.some((s: { name: string }) => s.name === '가짜대리인2')).toBe(true);
    const r = await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: gone.staffId, date: weekday(), unit: 'full' } });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/퇴사/);
  });
});
