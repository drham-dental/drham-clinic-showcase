// 원장 '지난 연차 취소'·'확정·지난 변경' (2026-11-27 원장님: "취소버튼 없어 / 다시 확인 후 만들어줘", 권한표 B).
// 원장은 사유 없이 취소·변경한다(2026-11-27 원장님 "원장이 취소하는 경우 사유 묻지말아줘"). 적으면 접속 기록에 그 값.
// (a) 확정·지난 (b) 확정·미래 (c) 미확정·지난 (d) 미확정·미래 — 원장 취소, 통장 정정, 잔여 변화, 접속 기록, 이미 취소 409,
// 직원·중간관리자는 같은 경로로 막힘. 확정·지난 건 날짜·종류 바꾸기(owner-entries + replaceId). 가짜 이름만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, nextWeekdays, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
let staffCookie: string;
let managerCookie: string;
let self: { staffId: string; accountId: string };
let manager: { staffId: string; accountId: string };

const today = () => seoulToday(h.clock());
const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
let blocked = new Set<string>();
const used = new Set<string>();
/** 공휴일·휴진·주말이 아닌 날(from 부터 step 방향으로). 같은 날을 두 번 쓰지 않는다 */
function workday(from: string, step: 1 | -1): string {
  for (let i = 0; i < 400; i++) {
    const d = addDaysIso(from, i * step);
    if (dow(d) === 0 || dow(d) === 6 || blocked.has(d) || used.has(d)) continue;
    used.add(d);
    return d;
  }
  throw new Error('평일이 없습니다');
}
const cancel = (cookie: string, id: string, reason?: string) => h.call('POST', `/api/leave/requests/${id}/cancel`, { cookie, body: reason ? { reason } : {} });
const remaining = async (staffId: string) => ((await h.call('GET', `/api/leave/staff/${staffId}`, { cookie: owner })).body as { leave: { remaining: { minutes: number } } }).leave.remaining.minutes;
const statusOf = async (id: string) => (await h.m.query(`SELECT status FROM leave.request WHERE id = $1`, [id])).rows[0].status as string;
/** 그 신청의 통장 합(사용 − + 정정 +). 취소 뒤 0 이면 정정 완료 */
async function ledgerSum(id: string) {
  const r = await h.m.query(
    `SELECT coalesce(sum(minutes), 0)::int AS n, count(*) FILTER (WHERE kind = 'correction')::int AS corrections
       FROM leave.ledger WHERE request_id = $1 OR reverses_id IN (SELECT id FROM leave.ledger WHERE request_id = $1)`,
    [id],
  );
  return r.rows[0] as { n: number; corrections: number };
}
async function seedPending(staffId: string, accountId: string, day: string) {
  const r = await h.m.query(
    `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by, memo) VALUES ($1, $2, 'full', 480, 'self', $3, '가짜 사유') RETURNING id`,
    [staffId, day, accountId],
  );
  return r.rows[0].id as string;
}

beforeAll(async () => {
  h = await setup();
  owner = await h.loginOwner((await h.device('owner')).cookie);
  self = await h.addStaff('김하나', { hire: '2024-03-04' });
  manager = await h.addStaff('이두리');
  await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [manager.staffId]);
  staffCookie = await h.loginStaff((await h.device('station')).cookie, self.staffId);
  managerCookie = await h.loginStaff((await h.device('desk')).cookie, manager.staffId);
  const rows = await h.m.query(`SELECT day::text AS day FROM core.kr_public_holiday UNION SELECT day::text FROM core.calendar_day`);
  blocked = new Set(rows.rows.map((r: { day: string }) => r.day.slice(0, 10)));
});
afterAll(async () => {
  await h?.close();
});

describe('원장 취소 (a)~(d)', () => {
  it('(a) 확정·지난: 사유 없이 200 · 통장 정정(+) 1줄 · 잔여 복구 · 접속 기록(past·was, 사유 빈 값) · 다시 취소 409', async () => {
    const day = workday(addDaysIso(today(), -5), -1);
    const made = await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: self.staffId, date: day, unit: 'full' } });
    expect(made.status).toBe(200);
    const id = made.body.request.id as string;
    expect((await ledgerSum(id)).n).toBe(-480);
    const before = await remaining(self.staffId);
    // 직원·중간관리자는 같은 경로로 막힌다
    expect((await cancel(staffCookie, id, '가짜')).status).toBe(409);
    expect((await cancel(managerCookie, id, '가짜')).status).toBe(403);
    const ok = await cancel(owner, id);
    expect(ok.status).toBe(200);
    expect(ok.body.ledgerCorrections).toBe(1);
    expect(await statusOf(id)).toBe('cancelled_by_owner');
    expect(await ledgerSum(id)).toEqual({ n: 0, corrections: 1 });
    expect(await remaining(self.staffId)).toBe(before + 480);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_owner_cancelled' AND target = $1`, [`leave.request:${id}`]);
    expect(log.rows[0].detail).toMatchObject({ staff_id: self.staffId, date: day, past: true, was: 'approved', reason: '' });
    const again = await cancel(owner, id);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('not_active');
  });

  it('(b) 확정·미래: 사유 없이 200 · 통장 정정 · 잔여 복구. 사유를 적으면 접속 기록에 그 값', async () => {
    const day = workday(addDaysIso(today(), 30), 1);
    const made = await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: self.staffId, date: day, unit: 'half_am' } });
    expect(made.status).toBe(200);
    const id = made.body.request.id as string;
    const before = await remaining(self.staffId);
    expect((await cancel(staffCookie, id)).status).toBe(409);
    expect((await cancel(managerCookie, id)).status).toBe(403);
    const ok = await cancel(owner, id, '가짜 사유: 직원 요청');
    expect(ok.status).toBe(200);
    expect(await ledgerSum(id)).toMatchObject({ n: 0 });
    expect(await remaining(self.staffId)).toBe(before + 240);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_owner_cancelled' AND target = $1`, [`leave.request:${id}`]);
    expect(log.rows[0].detail).toMatchObject({ past: false, was: 'approved', reason: '가짜 사유: 직원 요청' });
  });

  it('(c) 미확정·지난: 직원·중간관리자 409, 원장은 사유 없이 200(통장 변화 없음)', async () => {
    const id = await seedPending(self.staffId, self.accountId, workday(addDaysIso(today(), -3), -1));
    expect((await cancel(staffCookie, id)).status).toBe(409);
    const ok = await cancel(owner, id);
    expect(ok.status).toBe(200);
    expect(ok.body.ledgerCorrections).toBe(0);
    expect(await statusOf(id)).toBe('cancelled_by_owner');
  });

  it('(d) 미확정·미래: 원장은 사유 없이 200(확인 한 번), 이미 취소된 건 409', async () => {
    const id = await seedPending(self.staffId, self.accountId, workday(addDaysIso(today(), 60), 1));
    const ok = await cancel(owner, id);
    expect(ok.status).toBe(200);
    expect(await statusOf(id)).toBe('cancelled_by_owner');
    expect((await cancel(owner, id)).status).toBe(409);
    // 이 경우는 사유 없는 단순 정리라 leave_owner_cancelled 를 남기지 않는다(예전과 같음)
    expect((await h.m.query(`SELECT 1 FROM ops.access_log WHERE event = 'leave_owner_cancelled' AND target = $1`, [`leave.request:${id}`])).rowCount).toBe(0);
  });

  it('직원 본인은 확정 전·오늘 이후 건만 본인 취소(권한 그대로)', async () => {
    const id = await seedPending(self.staffId, self.accountId, workday(addDaysIso(today(), 70), 1));
    expect((await cancel(staffCookie, id)).status).toBe(200);
    expect(await statusOf(id)).toBe('cancelled_by_staff');
  });
});

describe('확정·지난 변경(C-8): owner-entries + replaceId (사유 없이)', () => {
  it('지난 확정 건을 다른 지난 날짜·종류로: 사유 없이 원장 취소 + 통장 정정 + 새 승인 사용(이미 쓴 연차 표시)', async () => {
    const day = workday(addDaysIso(today(), -8), -1);
    const made = await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: self.staffId, date: day, unit: 'full' } });
    const oldId = made.body.request.id as string;
    const before = await remaining(self.staffId);
    const next = workday(addDaysIso(today(), -12), -1);
    const body = { staffId: self.staffId, date: next, unit: 'half_pm', replaceId: oldId };
    // 직원·중간관리자 403
    for (const cookie of [staffCookie, managerCookie]) expect((await h.call('POST', '/api/leave/owner-entries', { cookie, body })).status).toBe(403);
    expect(await statusOf(oldId)).toBe('approved'); // 거부되면 아무것도 바뀌지 않는다
    const ok = await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body });
    expect(ok.status).toBe(200);
    const newId = ok.body.request.id as string;
    expect(await statusOf(oldId)).toBe('cancelled_by_owner');
    expect(await ledgerSum(oldId)).toMatchObject({ n: 0, corrections: 1 });
    expect((await ledgerSum(newId)).n).toBe(-240);
    const row = (await h.m.query(`SELECT status, unit, leave_date::text AS d, memo FROM leave.request WHERE id = $1`, [newId])).rows[0];
    expect(row).toEqual({ status: 'approved', unit: 'half_pm', d: next, memo: '이미 쓴 연차 넣기' });
    expect(await remaining(self.staffId)).toBe(before + 240); // 종일 → 오후반차
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_owner_cancelled' AND target = $1`, [`leave.request:${oldId}`]);
    expect(log.rows[0].detail).toMatchObject({ past: true, was: 'approved', reason: '', replaced_by_date: next, replaced_by_unit: 'half_pm' });
    // 같은 건을 다시 바꾸려 하면 409(이미 취소)
    expect((await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { ...body, date: workday(addDaysIso(today(), -15), -1) } })).status).toBe(409);
  });

  it('지난 확정 건을 오늘 이후 날짜로도 바꿀 수 있다. 지난 날짜 새로 넣기(replaceId 없음)는 여전히 이미 쓴 연차 넣기로만', async () => {
    const day = workday(addDaysIso(today(), -20), -1);
    const oldId = (await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: self.staffId, date: day, unit: 'half_am' } })).body.request.id as string;
    const future = workday(addDaysIso(today(), 90), 1);
    const ok = await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: self.staffId, date: future, unit: 'half_am', replaceId: oldId } });
    expect(ok.status).toBe(200);
    const memo = (await h.m.query(`SELECT memo FROM leave.request WHERE id = $1`, [ok.body.request.id])).rows[0].memo;
    expect(memo).toBeNull();
    const plain = await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: self.staffId, date: workday(addDaysIso(today(), -25), -1), unit: 'full' } });
    expect(plain.status).toBe(400);
  });
});

describe('원장 달력: 칩에서 바로 취소하려면 신청 id', () => {
  it('원장 응답에만 requestId(직원 응답에는 없음)', async () => {
    const day = workday(addDaysIso(today(), 100), 1);
    const id = (await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: self.staffId, date: day, unit: 'full' } })).body.request.id;
    const o = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: owner });
    expect(o.body.days.find((x: { staffId: string }) => x.staffId === self.staffId)).toMatchObject({ requestId: id, status: 'approved' });
    const s = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: staffCookie });
    expect(s.body.days.every((x: Record<string, unknown>) => !('requestId' in x))).toBe(true);
    void nextWeekdays;
  });
});
