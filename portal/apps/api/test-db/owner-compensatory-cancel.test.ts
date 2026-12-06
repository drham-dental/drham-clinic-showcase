// 원장 보상반차 취소(2026-12-01 원장님: 연차상세의 [취소]를 보상반차에도 — 원장만, 기한 없음, 사유 없음).
// 보상반차는 연차 통장·잔여와 무관하다: 취소해도 잔여 분·leave.ledger 는 그대로, 그 주 1회 자리만 다시 빈다.
// 날짜는 오늘에 묶지 않는다: 공휴일·휴진 없는 주의 월~금을 고른다(compensatory-half-day.test.ts 의 weekClean 방식). 가짜 이름만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compensatoryOpenFrom, computeLeave, d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { weekReport } from '../src/services/attendance.ts';
import { COMP_WEEK_LOCK_MESSAGE } from '../src/services/compensatory.ts';
import { loadLeaveInput } from '../src/services/leave.ts';
import { loadWindowMarks } from '../src/services/leaveSync.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
let holidays = new Set<string>();
let closed = new Set<string>();
const taken = new Set<string>();

const today = () => seoulToday(h.clock());
const dow = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).getUTCDay();
const mondayOf = (iso: string) => addDaysIso(iso, dow(iso) === 0 ? -6 : 1 - dow(iso));
function weekClean(monday: string): boolean {
  for (let k = 0; k < 5; k++) {
    const x = addDaysIso(monday, k);
    if (x.slice(5) === '12-25' || x.slice(5) === '01-01' || holidays.has(x) || closed.has(x)) return false;
  }
  return true;
}
/** from 에서 step(+1 미래 / -1 과거) 쪽으로, 공휴일·휴진 없는 주의 월요일(이 파일에서 아직 안 쓴 주) */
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

async function remaining(staffId: string) {
  return inTx(h.appDb, { role: 'r_owner' }, async (trx) => computeLeave(await loadLeaveInput(trx, staffId), d(today())).remainingMinutes);
}
async function ledger(staffId: string) {
  const r = await h.m.query(`SELECT count(*)::int AS n, COALESCE(sum(minutes), 0)::int AS sum FROM leave.ledger WHERE staff_id = $1`, [staffId]);
  return r.rows[0] as { n: number; sum: number };
}
async function row(id: string) {
  const r = await h.m.query(
    `SELECT status, cancel_reason, cancelled_by, cancelled_at IS NOT NULL AS has_at FROM leave.compensatory_half_day WHERE id = $1`,
    [id],
  );
  return r.rows[0] as { status: string; cancel_reason: string | null; cancelled_by: string | null; has_at: boolean };
}
async function eligibleStaff(name: string) {
  const s = await h.addStaff(name, { hire: '2020-03-02' });
  const r = await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: owner, body: { compensatoryHalfDayEligible: true } });
  expect(r.status).toBe(200);
  return s;
}
async function put(staffId: string, day: string, cookie = owner): Promise<string> {
  const r = await h.call('POST', '/api/compensatory', { cookie, body: { staffId, day } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.entry.id as string;
}
const cancel = (id: string, cookie = owner) => h.call('POST', `/api/compensatory/${id}/cancel`, { cookie });
const cancelLogs = async (id: string) =>
  (await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'compensatory_half_day_cancelled' AND target = $1`, [`leave.compensatory_half_day:${id}`])).rows;
const futureMarks = () =>
  inTx(h.appDb, { role: 'r_owner' }, (trx) => loadWindowMarks(trx, { start: today(), end: null }));

beforeAll(async () => {
  h = await setup();
  owner = await h.loginOwner((await h.device('owner')).cookie);
  const q = async (sql: string) => new Set((await h.m.query(sql)).rows.map((x: { day: string }) => String(x.day).slice(0, 10)));
  holidays = await q(`SELECT day::text AS day FROM core.kr_public_holiday UNION SELECT day::text FROM core.calendar_day WHERE kind = 'public_holiday'`);
  closed = await q(`SELECT day::text AS day FROM core.calendar_day WHERE kind <> 'public_holiday'`);
});
afterAll(async () => {
  await h?.close();
});

describe('원장 보상반차 취소 — 연차 잔여·통장 불변, 그 주 자리 복원', () => {
  it('지난 날짜(14일보다 오래전): 200, 잔여 분·통장 그대로, 행 cancelled/manual, 접속 기록 1줄, 같은 주에 다시 넣을 수 있다, 주간 근무시간 표시도 사라진다', async () => {
    const s = await eligibleStaff('김하나');
    const monday = cleanMonday(addDaysIso(today(), -21), -1);
    const day = addDaysIso(monday, 2); // 수요일
    expect(day < addDaysIso(today(), -14)).toBe(true);
    const id = await put(s.staffId, day);
    const before = { left: await remaining(s.staffId), ledger: await ledger(s.staffId) };
    const shown = await inTx(h.appDb, { role: 'r_owner' }, (trx) => weekReport(trx, s.staffId, d(day)));
    expect(shown.days.find((x) => x.date.toString() === day)?.compensatory).toBe(true);
    // 연차상세(원장)에 그 보상반차가 보인다(기한 없음)
    const detail = await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie: owner });
    expect(detail.body.compensatory).toEqual([{ id, day }]);

    const r = await cancel(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await remaining(s.staffId)).toBe(before.left);
    expect(await ledger(s.staffId)).toEqual(before.ledger);
    expect(await row(id)).toEqual({ status: 'cancelled', cancel_reason: 'manual', cancelled_by: (await h.m.query(`SELECT id FROM core.account WHERE role = 'owner'`)).rows[0].id, has_at: true });
    expect(await cancelLogs(id)).toEqual([{ detail: { staff_id: s.staffId, day } }]);
    const after = await inTx(h.appDb, { role: 'r_owner' }, (trx) => weekReport(trx, s.staffId, d(day)));
    expect(after.days.find((x) => x.date.toString() === day)?.compensatory).toBe(false);
    expect((await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie: owner })).body.compensatory).toEqual([]);

    // 그 주 1회 자리가 다시 빈다: 같은 주 다른 날에 넣을 수 있다
    const again = await put(s.staffId, addDaysIso(monday, 4));
    expect((await row(again)).status).toBe('active');
    expect(await remaining(s.staffId)).toBe(before.left);
  });

  it('오늘 이후: 200, 잔여·통장 그대로, 덴트웹 desired(오늘 이후 표시)에서 빠진다. 지난 날짜 취소는 desired 표시를 바꾸지 않는다', async () => {
    const s = await eligibleStaff('이두리');
    const future = addDaysIso(cleanMonday(addDaysIso(today(), 14), 1), 1);
    const past = addDaysIso(cleanMonday(addDaysIso(today(), -14), -1), 3);
    const futureId = await put(s.staffId, future);
    const pastId = await put(s.staffId, past);
    const left = await remaining(s.staffId);
    const book = await ledger(s.staffId);
    const mine = (marks: Awaited<ReturnType<typeof futureMarks>>) => marks.filter((m) => m.staff_name === '이두리');
    expect(mine(await futureMarks()).map((m) => m.date)).toEqual([future]);

    // 지난 날짜 취소: desired 창(오늘 이후) 밖이라 표시가 그대로
    const marksBefore = JSON.stringify(mine(await futureMarks()));
    expect((await cancel(pastId)).status).toBe(200);
    expect(JSON.stringify(mine(await futureMarks()))).toBe(marksBefore);

    expect((await cancel(futureId)).status).toBe(200);
    expect(mine(await futureMarks())).toEqual([]);
    expect(await remaining(s.staffId)).toBe(left);
    expect(await ledger(s.staffId)).toEqual(book);
    expect(await cancelLogs(futureId)).toHaveLength(1);
  });

  it('이미 취소한 건을 다시 취소하면 409(not_active), 기록은 한 줄 그대로', async () => {
    const s = await eligibleStaff('박세나');
    const id = await put(s.staffId, addDaysIso(cleanMonday(addDaysIso(today(), 7), 1), 0));
    expect((await cancel(id)).status).toBe(200);
    const twice = await cancel(id);
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('not_active');
    expect(twice.body.message).toMatch(/이미 취소된 보상반차/);
    expect(await cancelLogs(id)).toHaveLength(1);
    // 없는 id 는 예전처럼 404
    expect((await cancel('00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('연차로 바뀐(converted) 보상반차는 409 — 되돌리지 않는다', async () => {
    const s = await eligibleStaff('최가람');
    const id = await put(s.staffId, addDaysIso(cleanMonday(addDaysIso(today(), 7), 1), 1));
    await h.m.query(`UPDATE leave.compensatory_half_day SET status = 'cancelled', cancel_reason = 'converted', cancelled_at = now() WHERE id = $1`, [id]);
    const r = await cancel(id);
    expect(r.status).toBe(409);
    expect((await row(id)).cancel_reason).toBe('converted');
  });

  it('데스크 공용 계정·일반 직원은 403(주 잠금 문구가 아님). 행은 그대로', async () => {
    const s = await eligibleStaff('정나래');
    const id = await put(s.staffId, addDaysIso(cleanMonday(addDaysIso(today(), 7), 1), 2));
    const deskStaff = await h.addStaff('한별', { desk: true });
    expect(deskStaff.deskAccountId).toBeTruthy();
    const desk = await h.loginDesk((await h.device('desk')).cookie);
    const plain = await h.loginStaff((await h.device('station')).cookie, (await h.addStaff('윤하늘')).staffId);
    for (const cookie of [desk, plain]) {
      const r = await cancel(id, cookie);
      expect(r.status).toBe(403);
      expect(r.body.message).not.toBe(COMP_WEEK_LOCK_MESSAGE);
    }
    // 데스크·직원 달력·연차상세에는 보상반차 id 가 없다
    const cal = await h.call('GET', `/api/leave/calendar?from=${addDaysIso(today(), -1)}&to=${addDaysIso(today(), 120)}`, { cookie: plain });
    expect(cal.body.days.filter((x: { unit: string; compId?: string }) => x.unit === 'comp_am' && x.compId)).toEqual([]);
    expect((await h.call('GET', '/api/leave/me', { cookie: plain })).body.compensatory).toBeUndefined();
    expect((await row(id)).status).toBe('active');
    // 원장 달력에는 id 가 붙는다
    const ownerCal = await h.call('GET', `/api/leave/calendar?from=${addDaysIso(today(), -1)}&to=${addDaysIso(today(), 120)}`, { cookie: owner });
    expect(ownerCal.body.days.filter((x: { unit: string; staffId: string; compId?: string }) => x.unit === 'comp_am' && x.staffId === s.staffId).map((x: { compId?: string }) => x.compId)).toEqual([id]);
  });

  it('중간관리자: 이번 주·그 전은 403(주 잠금), 다음 주 월요일 이후는 200 — 기존 규칙 그대로', async () => {
    const s = await eligibleStaff('강모래');
    const who = await h.addStaff('서구름');
    await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [who.staffId]);
    const proxy = await h.loginStaff((await h.device('desk')).cookie, who.staffId);
    const jsOpen = compensatoryOpenFrom(d(today())).toString();
    const sqlOpen = String((await h.m.query(`SELECT leave.compensatory_open_from(now())::text AS d`)).rows[0].d).slice(0, 10);
    const lockedBefore = jsOpen < sqlOpen ? jsOpen : sqlOpen;
    const openFrom = jsOpen > sqlOpen ? jsOpen : sqlOpen;
    const lockedId = await put(s.staffId, addDaysIso(cleanMonday(addDaysIso(lockedBefore, -7), -1), 1), proxy);
    const locked = await cancel(lockedId, proxy);
    expect(locked.status).toBe(403);
    expect(locked.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    const openId = await put(s.staffId, cleanMonday(openFrom, 1), proxy);
    expect((await cancel(openId, proxy)).status).toBe(200);
    // 잠긴 건은 원장이 취소한다(기한 없음)
    expect((await cancel(lockedId)).status).toBe(200);
  });
});
