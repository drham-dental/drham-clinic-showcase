// 리뷰 수정 1차 PR-2: 권한표 B를 표 그대로 시험한다. 3주체(직원 본인 / 중간관리자 / 원장) × 6경우 × {신청, 취소, 변경}.
// 중간관리자 = 개인 직원 로그인 + can_request_leave_for_others(2026-11-26 Q1), 어느 자리든(2026-12-01 원장님). 가짜 이름만(김하나·이두리·박세나 등).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { inTx } from '../src/db/index.ts';
import { addDaysIso, nextWeekdays, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
let staffCookie: string;
let managerCookie: string;
let self: { staffId: string; accountId: string };
let manager: { staffId: string; accountId: string };
let target: { staffId: string; accountId: string };

const today = () => seoulToday(h.clock());

function dow(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}
function mondayOf(iso: string): string {
  const d0 = dow(iso);
  return addDaysIso(iso, d0 === 0 ? -6 : 1 - d0);
}
/** 다음 주 월요일 이후, 그 주에 공휴일·휴진이 없는 평일(보상반차용) */
async function cleanWeekdayFrom(start: string): Promise<string> {
  const rows = await h.m.query(`SELECT day::text AS day FROM core.kr_public_holiday UNION SELECT day::text FROM core.calendar_day`);
  const blocked = new Set(rows.rows.map((r: { day: string }) => r.day.slice(0, 10)));
  for (let i = 0; i < 400; i++) {
    const day = addDaysIso(start, i);
    if (dow(day) === 0 || dow(day) === 6) continue;
    const mon = mondayOf(day);
    if ([0, 1, 2, 3, 4].some((k) => blocked.has(addDaysIso(mon, k)))) continue;
    return day;
  }
  throw new Error('깨끗한 주가 없습니다');
}

/** DB에 직접 신청 행을 만든다(지난 날짜·확정 상태 준비용) */
async function seedRequest(staff: { staffId: string; accountId: string }, day: string, status: 'pending' | 'approved', by = staff.accountId, channel = 'self') {
  const r = await h.m.query(
    `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by, memo) VALUES ($1, $2, 'full', 480, $3, $4, '가짜 개인 사유') RETURNING id`,
    [staff.staffId, day, channel, by],
  );
  const id: string = r.rows[0].id;
  if (status === 'approved') await h.m.query(`UPDATE leave.request SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [id, h.ownerId]);
  return id;
}
const statusOf = async (id: string) => (await h.m.query(`SELECT status FROM leave.request WHERE id = $1`, [id])).rows[0].status as string;
const cancel = (cookie: string, id: string, reason?: string) =>
  h.call('POST', `/api/leave/requests/${id}/cancel`, { cookie, body: reason ? { reason } : {} });

beforeAll(async () => {
  h = await setup();
  owner = await h.loginOwner((await h.device('owner')).cookie);
  self = await h.addStaff('김하나');
  manager = await h.addStaff('이두리');
  target = await h.addStaff('박세나');
  await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [manager.staffId]);
  await h.m.query(`UPDATE core.staff SET compensatory_half_day_eligible = true WHERE id IN ($1, $2)`, [target.staffId, self.staffId]);
  staffCookie = await h.loginStaff((await h.device('station')).cookie, self.staffId);
  managerCookie = await h.loginStaff((await h.device('desk')).cookie, manager.staffId);
});
afterAll(async () => {
  await h?.close();
});

describe('권한표 B — 신청', () => {
  it('미확정·미래 새 신청: 본인 200, 중간관리자 대리 200, 원장 대리 200 / 일반 직원 대리 403', async () => {
    const [d1, d2, d3, d4] = nextWeekdays(today(), 4) as [string, string, string, string];
    expect((await h.call('POST', '/api/leave/requests', { cookie: staffCookie, body: { date: d1, unit: 'half_am' } })).status).toBe(200);
    expect((await h.call('POST', '/api/leave/requests', { cookie: managerCookie, body: { staffId: target.staffId, date: d2, unit: 'half_am' } })).status).toBe(200);
    expect((await h.call('POST', '/api/leave/requests', { cookie: owner, body: { staffId: target.staffId, date: d3, unit: 'half_pm' } })).status).toBe(200);
    expect((await h.call('POST', '/api/leave/requests', { cookie: staffCookie, body: { staffId: target.staffId, date: d4, unit: 'full' } })).status).toBe(403);
  });

  it('지난 날짜 새로 넣기: 본인 400, 중간관리자 400(대리도 오늘부터), 원장은 이미 쓴 연차 넣기로만 200', async () => {
    const yesterday = addDaysIso(today(), -1);
    expect((await h.call('POST', '/api/leave/requests', { cookie: staffCookie, body: { date: yesterday, unit: 'full' } })).status).toBe(400);
    expect((await h.call('POST', '/api/leave/requests', { cookie: managerCookie, body: { staffId: target.staffId, date: yesterday, unit: 'full' } })).status).toBe(400);
    expect((await h.call('POST', '/api/leave/past-entries', { cookie: managerCookie, body: { staffId: target.staffId, date: yesterday, unit: 'full' } })).status).toBe(403);
    expect((await h.call('POST', '/api/leave/past-entries', { cookie: staffCookie, body: { staffId: self.staffId, date: yesterday, unit: 'full' } })).status).toBe(403);
    const lastWeekday = [1, 2, 3, 4, 5, 6, 7].map((n) => addDaysIso(today(), -n)).find((d) => dow(d) >= 1 && dow(d) <= 5)!;
    const r = await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: target.staffId, date: lastWeekday, unit: 'half_pm' } });
    expect([200, 409], JSON.stringify(r.body)).toContain(r.status); // 휴일이면 409(규칙 그대로), 권한은 통과
    expect(r.status).not.toBe(403);
  });

  it('보상반차 넣기: 본인(일반 직원) 403, 중간관리자 200, 원장 200', async () => {
    const day1 = await cleanWeekdayFrom(addDaysIso(mondayOf(today()), 14));
    const day2 = await cleanWeekdayFrom(addDaysIso(mondayOf(day1), 7));
    expect((await h.call('POST', '/api/compensatory', { cookie: staffCookie, body: { staffId: self.staffId, day: day1 } })).status).toBe(403);
    expect((await h.call('POST', '/api/compensatory', { cookie: managerCookie, body: { staffId: target.staffId, day: day1 } })).status).toBe(200);
    expect((await h.call('POST', '/api/compensatory', { cookie: owner, body: { staffId: self.staffId, day: day2 } })).status).toBe(200);
  });
});

describe('권한표 B — 취소', () => {
  it('미확정·미래: 본인 200, 중간관리자는 본인이 넣은 대리 건만 200(동료 본인 신청 403), 원장 200(사유 없이)', async () => {
    // 대리 신청(b)은 실제 API를 거치므로 공휴일·휴진이 아닌 날이어야 한다(예: 오늘+20 이후 평일이 12-25면 409)
    const closed = new Set(
      (
        await h.m.query(
          `SELECT day::text AS day FROM core.kr_public_holiday UNION SELECT day::text FROM core.calendar_day WHERE kind IN ('public_holiday', 'clinic_closed')`,
        )
      ).rows.map((r: { day: string }) => r.day.slice(0, 10)),
    );
    const [a, b, c, d] = nextWeekdays(addDaysIso(today(), 20), 12).filter((day) => !closed.has(day)) as [string, string, string, string];
    const own = await seedRequest(self, a, 'pending');
    expect((await cancel(staffCookie, own)).status).toBe(200);
    expect(await statusOf(own)).toBe('cancelled_by_staff');
    const proxied = (await h.call('POST', '/api/leave/requests', { cookie: managerCookie, body: { staffId: target.staffId, date: b, unit: 'full' } })).body.request.id;
    const r = await cancel(managerCookie, proxied);
    expect(r.status).toBe(200);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_proxy_cancelled' AND target = $1`, [`leave.request:${proxied}`]);
    expect(log.rows[0].detail).toMatchObject({ staff_id: target.staffId, date: b, unit: 'full' });
    const colleagueOwn = await seedRequest(target, c, 'pending');
    expect((await cancel(managerCookie, colleagueOwn)).status).toBe(403);
    const ownerPending = await seedRequest(target, d, 'pending');
    expect((await cancel(owner, ownerPending)).status).toBe(200);
  });

  it('미확정·지난: 본인 409, 중간관리자 409, 원장은 사유 없이 200(접속 기록, 사유 빈 값)', async () => {
    const past = addDaysIso(today(), -3);
    const own = await seedRequest(self, past, 'pending');
    const r = await cancel(staffCookie, own);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('past_owner_only');
    const proxiedPast = await seedRequest(target, addDaysIso(today(), -4), 'pending', manager.accountId, 'desk_proxy');
    expect((await cancel(managerCookie, proxiedPast)).status).toBe(409);
    // 원장 취소는 사유를 묻지 않는다(2026-11-27 원장님)
    expect((await cancel(owner, own)).status).toBe(200);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_owner_cancelled' AND target = $1`, [`leave.request:${own}`]);
    expect(log.rows[0].detail).toMatchObject({ staff_id: self.staffId, date: past, past: true, was: 'pending', reason: '' });
  });

  it('확정·미래: 본인 409(취소 요청 200 → 원장 대기함에 보이고 상태 그대로), 중간관리자 403, 원장은 사유 없이 → 통장 정정', async () => {
    const day = nextWeekdays(addDaysIso(today(), 40), 1)[0]!;
    const own = await seedRequest(self, day, 'approved');
    const denied = await cancel(staffCookie, own);
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe('approved_owner_only');
    expect((await h.call('POST', `/api/leave/requests/${own}/cancel-request`, { cookie: staffCookie })).body).toMatchObject({ ok: true, alreadyRequested: false });
    expect((await h.call('POST', `/api/leave/requests/${own}/cancel-request`, { cookie: staffCookie })).body.alreadyRequested).toBe(true);
    expect(await statusOf(own)).toBe('approved');
    const inbox = await h.call('GET', '/api/leave/inbox', { cookie: owner });
    expect(inbox.body.cancelRequests.find((x: { id: string }) => x.id === own)).toMatchObject({ name: '김하나', leave_date: day });
    expect((await cancel(managerCookie, own)).status).toBe(403);
    // 원장: 통장 사용 기록이 있는 확정 건 → 사유 없이 취소·정정
    await h.m.query(
      `INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, explanation, request_id) VALUES ($1, $2, 'use', $3, -480, '가짜 사용', $4)`,
      [self.staffId, `perm-test|use|${own}`, day, own],
    );
    const ok = await cancel(owner, own);
    expect(ok.status).toBe(200);
    expect(ok.body.ledgerCorrections).toBe(1);
    // 다른 직원 확정 건의 취소 요청은 못 한다
    const other = await seedRequest(target, day, 'approved');
    expect((await h.call('POST', `/api/leave/requests/${other}/cancel-request`, { cookie: staffCookie })).status).toBe(403);
    // 원장은 취소 요청을 그대로 두기(확정 유지)도 할 수 있다
    const keep = await seedRequest(self, nextWeekdays(addDaysIso(today(), 50), 1)[0]!, 'approved');
    await h.call('POST', `/api/leave/requests/${keep}/cancel-request`, { cookie: staffCookie });
    expect((await h.call('POST', `/api/leave/requests/${keep}/cancel-request/dismiss`, { cookie: owner })).status).toBe(200);
    expect((await h.call('POST', `/api/leave/requests/${keep}/cancel-request/dismiss`, { cookie: staffCookie })).status).toBe(403);
    expect(await statusOf(keep)).toBe('approved');
  });

  it('확정·지난: 본인 409(취소 요청도 거부), 중간관리자 403, 원장은 사유 없이 200(적으면 접속 기록에 그 값)', async () => {
    const past = addDaysIso(today(), -10);
    const own = await seedRequest(self, past, 'approved');
    expect((await cancel(staffCookie, own)).status).toBe(409);
    expect((await h.call('POST', `/api/leave/requests/${own}/cancel-request`, { cookie: staffCookie })).status).toBeGreaterThanOrEqual(400);
    expect((await cancel(managerCookie, own)).status).toBe(403);
    expect((await cancel(owner, own, '가짜 사유: 지난 확정 정정')).status).toBe(200);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_owner_cancelled' AND target = $1`, [`leave.request:${own}`]);
    expect(log.rows[0].detail).toMatchObject({ past: true, was: 'approved', reason: '가짜 사유: 지난 확정 정정' });
  });

  it('보상반차 취소: 본인 403, 중간관리자(다음 주 이후) 200, 원장 200', async () => {
    const fresh = await h.addStaff('정가람');
    await h.m.query(`UPDATE core.staff SET compensatory_half_day_eligible = true WHERE id = $1`, [fresh.staffId]);
    const d1 = await cleanWeekdayFrom(addDaysIso(mondayOf(today()), 35));
    const d2 = await cleanWeekdayFrom(addDaysIso(mondayOf(d1), 7));
    const a = (await h.call('POST', '/api/compensatory', { cookie: owner, body: { staffId: fresh.staffId, day: d1 } })).body.entry.id;
    const b = (await h.call('POST', '/api/compensatory', { cookie: owner, body: { staffId: fresh.staffId, day: d2 } })).body.entry.id;
    expect((await h.call('POST', `/api/compensatory/${a}/cancel`, { cookie: staffCookie })).status).toBe(403);
    expect((await h.call('POST', `/api/compensatory/${a}/cancel`, { cookie: managerCookie })).status).toBe(200);
    expect((await h.call('POST', `/api/compensatory/${b}/cancel`, { cookie: owner })).status).toBe(200);
  });

  it('이미 취소된 건은 덮어쓰지 않는다: 원장이 취소한 건을 직원이 취소 → 409, 상태는 cancelled_by_owner 그대로', async () => {
    const day = nextWeekdays(addDaysIso(today(), 60), 1)[0]!;
    const id = await seedRequest(self, day, 'pending');
    expect((await cancel(owner, id)).status).toBe(200);
    const r = await cancel(staffCookie, id);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('not_active');
    expect(await statusOf(id)).toBe('cancelled_by_owner');
  });

  it('직원이 어제 날짜의 대기 건 취소 → 거부(DB 트리거도 같은 규칙)', async () => {
    const id = await seedRequest(self, addDaysIso(today(), -1), 'pending');
    expect((await cancel(staffCookie, id)).status).toBe(409);
    expect(await statusOf(id)).toBe('pending');
  });
});

describe('권한표 B — 변경', () => {
  it('시기변경 요청: 원장만, 대기 건에만(확정·취소 건 409). 직원·중간관리자 403', async () => {
    const [a, b] = nextWeekdays(addDaysIso(today(), 70), 2) as [string, string];
    const p = await seedRequest(target, a, 'pending');
    const ap = await seedRequest(target, b, 'approved');
    expect((await h.call('POST', `/api/leave/requests/${p}/reschedule`, { cookie: staffCookie, body: { reason: '가짜' } })).status).toBe(403);
    expect((await h.call('POST', `/api/leave/requests/${p}/reschedule`, { cookie: managerCookie, body: { reason: '가짜' } })).status).toBe(403);
    expect((await h.call('POST', `/api/leave/requests/${ap}/reschedule`, { cookie: owner, body: { reason: '가짜' } })).status).toBe(409);
    expect((await h.call('POST', `/api/leave/requests/${p}/reschedule`, { cookie: owner, body: { reason: '가짜 사유' } })).status).toBe(200);
    expect((await h.call('POST', `/api/leave/requests/${p}/reschedule`, { cookie: owner, body: { reason: '가짜 사유' } })).status).toBe(409);
    // 시기변경 요청 건은 직원이 확정 전 취소할 수 있다
    expect((await cancel(await h.loginStaff((await h.device('station')).cookie, target.staffId), p)).status).toBe(200);
  });

  it('원장 바꾸기(owner-entries): 확정 건도 사유 없이. 직원·중간관리자는 403', async () => {
    const [a, b] = nextWeekdays(addDaysIso(today(), 80), 2) as [string, string];
    const made = await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: target.staffId, date: a, unit: 'half_am' } });
    expect(made.status).toBe(200);
    const id = made.body.request.id;
    for (const cookie of [staffCookie, managerCookie]) {
      expect((await h.call('POST', '/api/leave/owner-entries', { cookie, body: { staffId: target.staffId, date: b, unit: 'full', replaceId: id } })).status).toBe(403);
    }
    expect((await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: target.staffId, date: b, unit: 'full', replaceId: id } })).status).toBe(200);
  });

  it('보상반차 날짜 바꾸기: 본인 403, 중간관리자(다음 주 이후) 200, 원장 200', async () => {
    const fresh = await h.addStaff('한바다');
    await h.m.query(`UPDATE core.staff SET compensatory_half_day_eligible = true WHERE id = $1`, [fresh.staffId]);
    const d1 = await cleanWeekdayFrom(addDaysIso(mondayOf(today()), 91));
    const d2 = await cleanWeekdayFrom(addDaysIso(mondayOf(d1), 7));
    const d3 = await cleanWeekdayFrom(addDaysIso(mondayOf(d2), 7));
    const id = (await h.call('POST', '/api/compensatory', { cookie: owner, body: { staffId: fresh.staffId, day: d1 } })).body.entry.id;
    expect((await h.call('PATCH', `/api/compensatory/${id}`, { cookie: staffCookie, body: { day: d2 } })).status).toBe(403);
    expect((await h.call('PATCH', `/api/compensatory/${id}`, { cookie: managerCookie, body: { day: d2 } })).status).toBe(200);
    expect((await h.call('PATCH', `/api/compensatory/${id}`, { cookie: owner, body: { day: d3 } })).status).toBe(200);
  });
});

describe('데스크 공용 계정·중간관리자 응답 범위', () => {
  it('데스크 공용 계정: 다른 직원 연차상세 403, 대리 신청 403, 보상반차 403(500 아님)', async () => {
    await h.addStaff('최다온', { desk: true });
    const desk = await h.loginDesk((await h.device('desk')).cookie);
    const day = nextWeekdays(today(), 1)[0]!;
    expect((await h.call('GET', `/api/leave/staff/${target.staffId}`, { cookie: desk })).status).toBe(403);
    expect((await h.call('POST', '/api/leave/requests', { cookie: desk, body: { staffId: target.staffId, date: day, unit: 'full' } })).status).toBe(403);
    expect((await h.call('POST', '/api/compensatory', { cookie: desk, body: { staffId: target.staffId, day } })).status).toBe(403);
  });

  it('3-e·10-e: 데스크 공용 계정·중간관리자의 /api/staff 는 id·name·job_title·phone·status 다섯 칸만', async () => {
    const FIVE = ['id', 'job_title', 'name', 'phone', 'status'];
    // 데스크 공용 계정(로그인 아이디 하나). 앞 시험이 만들었으면 그 계정, 없으면 가짜 직원에 연결해 만든다
    const existing = (await h.m.query(`SELECT staff_id FROM core.account WHERE role = 'desk' AND staff_id IS NOT NULL`)).rows[0] as { staff_id: string } | undefined;
    const deskLinked = existing ? { staffId: existing.staff_id } : await h.addStaff('정새봄', { desk: true });
    const desk = await h.loginDesk((await h.device('desk')).cookie);
    for (const [who, cookie] of [['데스크', desk], ['중간관리자', managerCookie]] as const) {
      for (const q of ['', '?status=active', '?status=all', '?leave=1']) {
        const r = await h.call('GET', `/api/staff${q}`, { cookie });
        expect(r.status, `${who} ${q}`).toBe(200);
        expect(r.body.staff.length, `${who} ${q}`).toBeGreaterThan(0);
        for (const row of r.body.staff) expect(Object.keys(row).sort(), `${who} ${q}`).toEqual(FIVE);
      }
    }
    // 데스크: 동료 목록에 연락처는 있고(결정 ⑥) 입사일·근로조건 값은 응답 어디에도 없다
    const list = (await h.call('GET', '/api/staff', { cookie: desk })).body.staff as { id: string; phone: string | null }[];
    expect(list.some((x) => x.id === target.staffId)).toBe(true);
    const raw = JSON.stringify(list);
    for (const k of ['hire_date', 'employment_type', 'weekly_minutes', 'leave_exempt', 'daily_attendance', 'leave_overlap_exempt', 'hourly_hours_sum', 'compensatory_half_day_eligible', 'can_request_leave_for_others', 'last_work_date']) {
      expect(raw).not.toContain(k);
    }
    // 데스크: 다른 직원 상세도 다섯 칸 + 근로조건 없음. 데스크 계정 본인 상세는 그대로(본인 행은 정의자 함수로)
    const other = await h.call('GET', `/api/staff/${target.staffId}`, { cookie: desk });
    expect(other.status).toBe(200);
    expect(Object.keys(other.body.staff).sort()).toEqual(FIVE);
    expect(other.body.terms).toEqual([]);
    const mine = await h.call('GET', `/api/staff/${deskLinked.staffId}`, { cookie: desk });
    expect(mine.status).toBe(200);
    expect(mine.body.staff.hire_date).toBeTruthy();
    expect(mine.body.terms.length).toBeGreaterThan(0);
    // 데스크 계정 본인 연차는 그대로 계산된다(core.own_staff_row)
    const me = await h.call('GET', '/api/leave/me', { cookie: desk });
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(me.body.registeredOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('3-e·10-e: DB 도 데스크에게 직원 표의 입사일·표시 칸을 주지 않는다(화면 숨김에만 기대지 않음)', async () => {
    const deskRole = { role: 'r_desk' as const, accountId: null, staffId: null, deviceId: null };
    // 허용 칸은 읽힘
    const ok = await inTx(h.appDb, deskRole, (trx) => trx.selectFrom('core.staff').select(['id', 'name', 'job_title', 'phone', 'status']).execute());
    expect(ok.length).toBeGreaterThan(0);
    for (const col of ['hire_date', 'leave_exempt', 'leave_overlap_exempt', 'compensatory_half_day_eligible', 'can_request_leave_for_others', 'last_work_date', 'created_at']) {
      await expect(inTx(h.appDb, deskRole, (trx) => sql`SELECT ${sql.ref(col)} FROM core.staff`.execute(trx)), col).rejects.toThrow(/permission denied/);
    }
    await expect(inTx(h.appDb, deskRole, (trx) => sql`SELECT * FROM core.staff`.execute(trx))).rejects.toThrow(/permission denied/);
    // 본인 행 함수는 계정에 연결된 본인 한 줄만(연결 없으면 0줄)
    const none = await inTx(h.appDb, deskRole, (trx) => sql`SELECT id FROM core.own_staff_row()`.execute(trx));
    expect(none.rows).toEqual([]);
    const one = await inTx(h.appDb, { ...deskRole, staffId: target.staffId }, (trx) => sql<{ id: string }>`SELECT id FROM core.own_staff_row()`.execute(trx));
    expect(one.rows.map((r) => r.id)).toEqual([target.staffId]);
    // 직원 역할은 이 함수를 쓸 수 없다(직원은 행 수준 보안으로 본인 행을 이미 읽음)
    await expect(inTx(h.appDb, { role: 'r_staff', staffId: target.staffId }, (trx) => sql`SELECT id FROM core.own_staff_row()`.execute(trx))).rejects.toThrow(/permission denied/);
  });

  it('중간관리자 화면 응답에는 memo·reschedule_reason·잔여 상세가 없다(신청 가능 여부·부족분만)', async () => {
    const [day, other] = nextWeekdays(addDaysIso(today(), 100), 2) as [string, string];
    await seedRequest(target, other, 'pending');
    const avail = await h.call('GET', `/api/leave/proxy/availability?staffId=${target.staffId}&dates=${day}&unit=full`, { cookie: managerCookie });
    expect(avail.status, JSON.stringify(avail.body)).toBe(200);
    expect(Object.keys(avail.body).sort()).toEqual(['ok', 'reasons', 'shortfall']);
    expect(avail.body.ok, JSON.stringify(avail.body)).toBe(true);
    // 너무 많은 날을 고르면 부족분만 알려 준다
    const many = nextWeekdays(addDaysIso(today(), 110), 31);
    const short = await h.call('GET', `/api/leave/proxy/availability?staffId=${target.staffId}&dates=${many.join(',')}&unit=full`, { cookie: managerCookie });
    expect(short.body.ok).toBe(false);
    expect(short.body.shortfall.minutes).toBeGreaterThan(0);
    expect(short.body.shortfall.text).toMatch(/일|시간/);
    const made = await h.call('POST', '/api/leave/requests', { cookie: managerCookie, body: { staffId: target.staffId, date: day, unit: 'full', memo: '가짜 대리 메모' } });
    expect(made.status).toBe(200);
    expect(made.body.leave).toBeUndefined();
    const mine = await h.call('GET', '/api/leave/proxy/requests', { cookie: managerCookie });
    expect(mine.status).toBe(200);
    const row = mine.body.requests.find((x: { id: string }) => x.id === made.body.request.id);
    expect(row).toMatchObject({ name: '박세나', leave_date: day, unit: 'full' });
    for (const body of [avail.body, short.body, made.body, mine.body]) {
      const text = JSON.stringify(body);
      for (const banned of ['memo', 'reschedule_reason', 'remaining', 'balance', 'events', '가짜 개인 사유', '가짜 대리 메모']) expect(text).not.toContain(banned);
    }
    // 일반 직원은 중간관리자 경로를 못 쓴다. 중간관리자는 진료실 자리에서도 쓴다(2026-12-01: 자리 조건 없음)
    expect((await h.call('GET', `/api/leave/proxy/availability?staffId=${target.staffId}&dates=${day}&unit=full`, { cookie: staffCookie })).status).toBe(403);
    expect((await h.call('GET', '/api/leave/proxy/staff', { cookie: staffCookie })).status).toBe(403);
    const onStation = await h.loginStaff((await h.device('station')).cookie, manager.staffId);
    expect((await h.call('GET', '/api/leave/proxy/staff', { cookie: onStation })).status).toBe(200);
  });

  it('본인 연차상세·달력에 대리 건은 "대리 신청(신청자 이름)"', async () => {
    const day = nextWeekdays(addDaysIso(today(), 120), 1)[0]!;
    const made = await h.call('POST', '/api/leave/requests', { cookie: managerCookie, body: { staffId: self.staffId, date: day, unit: 'half_pm' } });
    expect(made.status).toBe(200);
    const me = await h.call('GET', '/api/leave/me', { cookie: staffCookie });
    expect(me.body.requests.find((r: { id: string }) => r.id === made.body.request.id).proxyLabel).toBe('대리 신청(이두리)');
    const cal = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: staffCookie });
    expect(cal.body.days.find((d: { mine: boolean }) => d.mine)).toMatchObject({ proxyLabel: '대리 신청(이두리)', staffId: self.staffId });
    // 동료가 보는 달력에는 신청자 정보가 없다
    const peer = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: managerCookie });
    expect(JSON.stringify(peer.body)).not.toContain('대리 신청(');
  });

  it('원장 대기함: 날짜 지난 미확정 N건', async () => {
    const before = (await h.call('GET', '/api/leave/inbox', { cookie: owner })).body.stalePendingCount as number;
    await seedRequest(target, addDaysIso(today(), -20), 'pending');
    expect((await h.call('GET', '/api/leave/inbox', { cookie: owner })).body.stalePendingCount).toBe(before + 1);
  });
});

describe('취소·승인 동시 실행', () => {
  it('직원 취소와 원장 승인이 겹쳐도 통장에 남는 use 가 없다(취소된 신청에 정정 안 된 사용 기록 0)', async () => {
    const days = nextWeekdays(addDaysIso(today(), 150), 12);
    for (const day of days) {
      const id = await seedRequest(self, day, 'pending');
      await Promise.all([
        cancel(staffCookie, id),
        h.call('POST', '/api/leave/approve', { cookie: owner, body: { ids: [id] } }),
      ]);
      const st = await statusOf(id);
      expect(['cancelled_by_staff', 'approved']).toContain(st);
    }
    const orphan = await h.m.query(`
      SELECT r.id, r.status FROM leave.request r
      JOIN leave.ledger l ON l.request_id = r.id AND l.kind = 'use'
      WHERE r.staff_id = $1 AND r.status <> 'approved'
        AND NOT EXISTS (SELECT 1 FROM leave.ledger c WHERE c.reverses_id = l.id)`, [self.staffId]);
    expect(orphan.rows).toEqual([]);
  });
});
