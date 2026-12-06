// 중간관리자 보상반차 취소·날짜 바꾸기(2026-12-01 원장님: "중간관리자 메뉴에서 보상반차 넣고 수정이랑 취소 기능이 빠졌어"). 서버 규칙은 그대로:
// (같은 날 18:38 원장님: "컴퓨터 위치에 따라 권한을 주지 말고 … 어디 컴퓨터에서 로그인 하더라도" — 중간관리자는 자리 조건 없음)
// 원장이 아니면 다음 주 월요일(서울) 이후만(2026-11-24 #68), 데스크 공용 계정·일반 직원은 403(2026-11-26 PR-2).
// 화면은 달력 칩 id 를 기존 GET /api/compensatory(입력 권한자 전체 목록)로 맞춘다 — 달력 API 의 compId 는 여전히 원장만.
// 날짜는 오늘에 묶지 않는다(공휴일·휴진 없는 주의 월~금). 가짜 이름만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compensatoryOpenFrom, d } from '@dental/engine';
import { COMP_WEEK_LOCK_MESSAGE } from '../src/services/compensatory.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
let manager: string;
let staff: string;
let desk: string;
let holidays = new Set<string>();
const taken = new Set<string>();

const today = () => seoulToday(h.clock());
const dow = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).getUTCDay();
const mondayOf = (iso: string) => addDaysIso(iso, dow(iso) === 0 ? -6 : 1 - dow(iso));
const weekClean = (monday: string) => {
  for (let k = 0; k < 5; k++) {
    const x = addDaysIso(monday, k);
    if (x.slice(5) === '12-25' || x.slice(5) === '01-01' || holidays.has(x)) return false;
  }
  return true;
};
function cleanMonday(from: string, step: 1 | -1): string {
  let monday = mondayOf(from);
  for (let i = 0; i < 80; i++, monday = addDaysIso(monday, 7 * step)) {
    if (weekClean(monday) && !taken.has(monday)) {
      taken.add(monday);
      return monday;
    }
  }
  throw new Error('깨끗한 주를 찾지 못했습니다');
}
/** 서버(SQL)·엔진 중 늦은 쪽의 '다음 주 월요일'(자정 근처에도 흔들리지 않게) */
async function openFrom(): Promise<{ lockedBefore: string; openFrom: string }> {
  const js = compensatoryOpenFrom(d(today())).toString();
  const sq = String((await h.m.query(`SELECT leave.compensatory_open_from(now())::text AS d`)).rows[0].d).slice(0, 10);
  return { lockedBefore: js < sq ? js : sq, openFrom: js > sq ? js : sq };
}
async function eligible(name: string) {
  const s = await h.addStaff(name, { hire: '2020-03-02' });
  expect((await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: owner, body: { compensatoryHalfDayEligible: true } })).status).toBe(200);
  return s;
}
async function put(staffId: string, day: string, cookie = owner): Promise<string> {
  const r = await h.call('POST', '/api/compensatory', { cookie, body: { staffId, day } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.entry.id as string;
}
const dayOf = async (id: string) => String((await h.m.query(`SELECT day::text AS day, status FROM leave.compensatory_half_day WHERE id = $1`, [id])).rows[0].day).slice(0, 10);
const statusOf = async (id: string) => (await h.m.query(`SELECT status, cancel_reason FROM leave.compensatory_half_day WHERE id = $1`, [id])).rows[0];

beforeAll(async () => {
  h = await setup();
  owner = await h.loginOwner((await h.device('owner')).cookie);
  holidays = new Set((await h.m.query(`SELECT day::text AS day FROM core.closed_day`)).rows.map((x: { day: string }) => String(x.day).slice(0, 10)));
  const who = await h.addStaff('강노을가짜');
  await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [who.staffId]);
  manager = await h.loginStaff((await h.device('desk')).cookie, who.staffId);
  staff = await h.loginStaff((await h.device('station')).cookie, (await h.addStaff('이바다가짜')).staffId);
  await h.addStaff('윤달가짜', { desk: true });
  desk = await h.loginDesk((await h.device('desk')).cookie);
});
afterAll(async () => {
  await h?.close();
});

describe('중간관리자 보상반차 취소·날짜 바꾸기(다음 주 월요일 이후만)', () => {
  it('다음 주 이후 건: 날짜 바꾸기 200, 취소 200(사유 없음, cancelled/manual). 화면이 쓰는 목록 API 는 id 를 준다', async () => {
    const s = await eligible('최별가짜');
    const { openFrom: open } = await openFrom();
    const a = addDaysIso(cleanMonday(open, 1), 1);
    const b = addDaysIso(cleanMonday(addDaysIso(a, 7), 1), 2);
    const id = await put(s.staffId, a, manager);
    const list = await h.call('GET', `/api/compensatory?from=${a}&to=${b}`, { cookie: manager });
    expect(list.body.canEdit).toBe(true);
    expect(list.body.entries.filter((e: { staffId: string }) => e.staffId === s.staffId)).toEqual([expect.objectContaining({ id, staffId: s.staffId, day: a })]);
    const moved = await h.call('PATCH', `/api/compensatory/${id}`, { cookie: manager, body: { day: b } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await dayOf(id)).toBe(b);
    const cancelled = await h.call('POST', `/api/compensatory/${id}/cancel`, { cookie: manager });
    expect(cancelled.status).toBe(200);
    expect(await statusOf(id)).toEqual({ status: 'cancelled', cancel_reason: 'manual' });
  });

  it('K-5: 이번 주·그 전 건은 API 로 직접 취소·변경해도 403(주 잠금 문구)', async () => {
    const s = await eligible('김하나가짜');
    const { lockedBefore, openFrom: open } = await openFrom();
    const lockedDay = addDaysIso(cleanMonday(addDaysIso(lockedBefore, -7), -1), 2);
    const id = await put(s.staffId, lockedDay); // 원장이 넣은 지난 주 건
    const cancel = await h.call('POST', `/api/compensatory/${id}/cancel`, { cookie: manager });
    expect(cancel.status).toBe(403);
    expect(cancel.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    const move = await h.call('PATCH', `/api/compensatory/${id}`, { cookie: manager, body: { day: addDaysIso(cleanMonday(open, 1), 0) } });
    expect(move.status).toBe(403);
    expect(move.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    expect(await dayOf(id)).toBe(lockedDay);
    expect((await statusOf(id)).status).toBe('active');
  });

  it('K-6: 다음 주 건을 이번 주(또는 그 전) 날짜로 바꾸면 403', async () => {
    const s = await eligible('이두리가짜');
    const { lockedBefore, openFrom: open } = await openFrom();
    const from = addDaysIso(cleanMonday(open, 1), 3);
    const id = await put(s.staffId, from, manager);
    // 이번 주 날짜(잠긴 쪽 끝 바로 전 평일)
    let thisWeek = addDaysIso(lockedBefore, -1);
    while (dow(thisWeek) === 0 || dow(thisWeek) === 6) thisWeek = addDaysIso(thisWeek, -1);
    const r = await h.call('PATCH', `/api/compensatory/${id}`, { cookie: manager, body: { day: thisWeek } });
    expect(r.status).toBe(403);
    expect(r.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    expect(await dayOf(id)).toBe(from);
  });

  it('K-14~K-16·K-21: 진료실 PC(station)에서 로그인한 중간관리자 — 메뉴 true, 대리 신청·보상반차 넣기·바꾸기·취소 200(이번 주 건은 403), 기록에 계정·기기·시각', async () => {
    const who = await h.addStaff('서구름가짜');
    await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [who.staffId]);
    const station = await h.device('station');
    const cookie = await h.loginStaff(station.cookie, who.staffId);
    expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.leaveManager).toBe(true);
    const s = await eligible('한별가짜');
    const { lockedBefore, openFrom: open } = await openFrom();
    // 대리 연차(원장 승인 대기, requested_by = 본인 계정)
    const leaveDay = addDaysIso(cleanMonday(open, 1), 0);
    const req = await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: s.staffId, date: leaveDay, unit: 'half_pm' } });
    expect(req.status, JSON.stringify(req.body)).toBe(200);
    expect(req.body.request).toMatchObject({ channel: 'desk_proxy', status: 'pending' });
    expect((await h.m.query(`SELECT requested_by FROM leave.request WHERE id = $1`, [req.body.request.id])).rows[0].requested_by).toBe(who.accountId);
    // 보상반차 넣기 → 날짜 바꾸기 → 취소(다음 주 이후)
    const a = addDaysIso(cleanMonday(addDaysIso(leaveDay, 7), 1), 1);
    const b = addDaysIso(cleanMonday(addDaysIso(a, 7), 1), 3);
    const id = await put(s.staffId, a, cookie);
    expect((await h.call('PATCH', `/api/compensatory/${id}`, { cookie, body: { day: b } })).status).toBe(200);
    expect((await h.call('POST', `/api/compensatory/${id}/cancel`, { cookie })).status).toBe(200);
    // 이번 주·그 전 건은 기한 그대로 403
    const lockedId = await put(s.staffId, addDaysIso(cleanMonday(addDaysIso(lockedBefore, -7), -1), 2));
    const locked = await h.call('POST', `/api/compensatory/${lockedId}/cancel`, { cookie });
    expect(locked.status).toBe(403);
    expect(locked.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    // 접속 기록: 계정·기기(진료실 PC)·시각
    const logs = await h.m.query(
      `SELECT event, account_id, device_id, at FROM ops.access_log
        WHERE (event = 'leave_proxy_requested' AND target = $1) OR target = $2 ORDER BY id`,
      [`leave.request:${req.body.request.id}`, `leave.compensatory_half_day:${id}`],
    );
    expect(logs.rows.map((r: { event: string }) => r.event)).toEqual([
      'leave_proxy_requested', 'compensatory_half_day_entered', 'compensatory_half_day_changed', 'compensatory_half_day_cancelled',
    ]);
    for (const r of logs.rows) {
      expect(r.account_id).toBe(who.accountId);
      expect(r.device_id).toBe(station.id);
      expect(r.at).toBeTruthy();
    }
  });

  it('K-18: 플래그 없는 일반 직원은 데스크 PC·진료실 PC 모두 메뉴 없음, 대리 신청·보상반차 403', async () => {
    const plain = await h.addStaff('윤바람가짜');
    const s = await eligible('정솔가짜');
    const { openFrom: open } = await openFrom();
    const day = addDaysIso(cleanMonday(open, 1), 2);
    for (const purpose of ['desk', 'station'] as const) {
      const cookie = await h.loginStaff((await h.device(purpose)).cookie, plain.staffId);
      expect((await h.call('GET', '/api/auth/me', { cookie })).body.account.leaveManager).toBe(false);
      expect((await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: s.staffId, date: day, unit: 'full' } })).status).toBe(403);
      expect((await h.call('GET', '/api/leave/proxy/staff', { cookie })).status).toBe(403);
      expect((await h.call('POST', '/api/compensatory', { cookie, body: { staffId: s.staffId, day } })).status).toBe(403);
    }
  });

  it('K-7·K-8: 일반 직원·데스크 공용 계정은 다음 주 건도 취소·변경 403(주 잠금 문구 아님), 목록 API 는 남의 건을 주지 않는다', async () => {
    const s = await eligible('박세나가짜');
    const { openFrom: open } = await openFrom();
    const day = addDaysIso(cleanMonday(open, 1), 4);
    const id = await put(s.staffId, day, manager);
    const to = addDaysIso(cleanMonday(addDaysIso(day, 7), 1), 0);
    for (const cookie of [staff, desk]) {
      const c = await h.call('POST', `/api/compensatory/${id}/cancel`, { cookie });
      expect(c.status).toBe(403);
      expect(c.body.message).not.toBe(COMP_WEEK_LOCK_MESSAGE);
      const p = await h.call('PATCH', `/api/compensatory/${id}`, { cookie, body: { day: to } });
      expect(p.status).toBe(403);
      expect(p.body.message).not.toBe(COMP_WEEK_LOCK_MESSAGE);
    }
    expect((await statusOf(id)).status).toBe('active');
    const staffList = await h.call('GET', `/api/compensatory?from=${day}&to=${day}`, { cookie: staff });
    expect(staffList.body.canEdit).toBe(false);
    expect(staffList.body.entries).toEqual([]);
    // 달력 API 의 보상반차 id 는 원장만(중간관리자·직원·데스크에는 없음 — 이번 화면은 목록 API 로 맞춘다)
    for (const cookie of [manager, staff, desk]) {
      const cal = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie });
      expect(cal.status).toBe(200);
      expect(cal.body.days.filter((x: { unit: string; compId?: string }) => x.unit === 'comp_am' && x.compId)).toEqual([]);
    }
  });
});
