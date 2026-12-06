// 보상반차. 가짜 이름만 사용한다. 연차 잔여·원장 보고서 경계는 바꾸지 않는다.
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COMP_REASON, compensatoryOpenFrom, computeLeave, d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { COMP_WEEK_LOCK_MESSAGE, PAST_COMP_DATE_MESSAGE } from '../src/services/compensatory.ts';
import { loadLeaveInput } from '../src/services/leave.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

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

function dow(iso: string): number {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`).getUTCDay();
}
function mondayOf(iso: string): string {
  const d0 = dow(iso);
  return addDaysIso(iso, d0 === 0 ? -6 : 1 - d0);
}

async function daySet(sql: string): Promise<Set<string>> {
  const r = await h.m.query(sql);
  return new Set(r.rows.map((x: { day: string | Date }) => String(x.day).slice(0, 10)));
}

/** 앞날 중, 월~금이고 그 주에 공휴일·휴진이 없는 날 */
async function cleanWeekday(): Promise<string> {
  const holidays = await daySet(`SELECT day::text AS day FROM core.kr_public_holiday`);
  const closed = await daySet(`SELECT day::text AS day FROM core.calendar_day WHERE kind = 'clinic_closed'`);
  for (let i = 1; i < 320; i++) {
    const day = addDaysIso(today(), i);
    const w = dow(day);
    if (w === 0 || w === 6) continue;
    const monday = mondayOf(day);
    let blocked = false;
    for (let k = 0; k < 5; k++) {
      const x = addDaysIso(monday, k);
      if (holidays.has(x) || closed.has(x)) blocked = true;
    }
    if (!blocked) return day;
  }
  throw new Error('깨끗한 주를 찾지 못했습니다');
}

async function holidayInRange(): Promise<string> {
  const r = await h.m.query(
    `SELECT day::text AS day FROM core.kr_public_holiday
     WHERE EXTRACT(ISODOW FROM day) BETWEEN 1 AND 5
       AND day BETWEEN $1::date - 300 AND $1::date + 300
     ORDER BY day LIMIT 1`,
    [today()],
  );
  if (!r.rows[0]) throw new Error('범위 안 평일 공휴일이 없습니다');
  return String(r.rows[0].day).slice(0, 10);
}

async function remaining(staffId: string) {
  return inTx(h.appDb, { role: 'r_owner' }, async (trx) => computeLeave(await loadLeaveInput(trx, staffId), d(today())).remainingMinutes);
}

async function setEligible(staffId: string, on: boolean) {
  const r = await h.call('PATCH', `/api/staff/${staffId}`, { cookie: ownerCookie, body: { compensatoryHalfDayEligible: on } });
  expect(r.status).toBe(200);
}

function unzip(buf: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const lName = buf.readUInt16LE(offset + 26);
    const lExtra = buf.readUInt16LE(offset + 28);
    const start = offset + 30 + lName + lExtra;
    out.set(name, inflateRawSync(buf.subarray(start, start + size)).toString('utf8'));
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

describe('보상반차 자격·권한·잔여', () => {
  it('대상이 아니면 막고, 대상이면 넣으며 잔여 연차는 그대로다', async () => {
    const s = await h.addStaff('가짜보상대상');
    const day = await cleanWeekday();
    const before = await remaining(s.staffId);
    const denied = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day } });
    expect(denied.status).toBe(409);
    expect(denied.body.message).toContain(COMP_REASON.ineligible);
    expect(await remaining(s.staffId)).toBe(before);
    await setEligible(s.staffId, true);
    const log = await h.m.query(
      `SELECT detail FROM ops.access_log WHERE event = 'compensatory_half_day_eligible_changed' AND target = $1 ORDER BY id DESC LIMIT 1`,
      [`core.staff:${s.staffId}`],
    );
    expect(log.rows[0].detail).toEqual({ compensatory_half_day_eligible: true });
    const ok = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day } });
    expect(ok.status).toBe(200);
    expect(ok.body.entry.uiLabel).toBe('보상반차');
    expect(await remaining(s.staffId)).toBe(before);
    const ledger = await h.m.query(`SELECT count(*)::int AS n FROM leave.ledger WHERE staff_id = $1 AND kind = 'use'`, [s.staffId]);
    expect(ledger.rows[0].n).toBe(0);
  });

  it('공휴일·휴진·승인 연차가 있는 주, 주 1회, 주말은 막는다', async () => {
    const s = await h.addStaff('가짜보상주');
    await setEligible(s.staffId, true);
    const holiday = await holidayInRange();
    const onHoliday = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: holiday } });
    expect(onHoliday.status).toBe(409);
    expect(onHoliday.body.message).toContain(COMP_REASON.holiday);

    const day = await cleanWeekday();
    const monday = mondayOf(day);
    const other = addDaysIso(monday, day === monday ? 1 : 0);
    await h.m.query(`INSERT INTO core.calendar_day (day, kind, name) VALUES ($1, 'clinic_closed', '가짜휴진')`, [monday]);
    const closed = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: other === monday ? addDaysIso(monday, 2) : other } });
    expect(closed.status).toBe(409);
    expect(closed.body.message).toContain(COMP_REASON.closure);
    await h.m.query(`DELETE FROM core.calendar_day WHERE day = $1 AND kind = 'clinic_closed'`, [monday]);

    const leaveDay = addDaysIso(monday, 4);
    const putLeave = await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: leaveDay, unit: 'half_pm' } });
    expect(putLeave.status).toBe(200);
    const blocked = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: monday } });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toContain(COMP_REASON.ownLeave);
    await h.call('POST', `/api/leave/requests/${putLeave.body.request.id}/cancel`, { cookie: ownerCookie, body: { reason: '가짜 사유: 시험' } });

    const sat = addDaysIso(monday, 5);
    const weekend = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: sat } });
    expect(weekend.status).toBe(409);
    expect(weekend.body.message).toContain(COMP_REASON.notWeekday);

    const first = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: monday } });
    expect(first.status).toBe(200);
    const secondDay = addDaysIso(monday, 2);
    const second = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: secondDay } });
    expect(second.status).toBe(409);
    expect(second.body.message).toContain(COMP_REASON.already);
  });

  it('일반 직원은 넣지 못하고 본인만 본다. 플래그 직원은 넣는다', async () => {
    const who = await h.addStaff('가짜무권한보상');
    const target = await h.addStaff('가짜동료보상');
    await setEligible(target.staffId, true);
    const day = await cleanWeekday();
    let cookie = await h.loginStaff((await h.device('station')).cookie, who.staffId);
    expect((await h.call('POST', '/api/compensatory', { cookie, body: { staffId: target.staffId, day } })).status).toBe(403);
    expect((await h.call('POST', '/api/compensatory', { cookie, body: { staffId: who.staffId, day } })).status).toBe(403);
    expect((await h.call('PATCH', `/api/staff/${who.staffId}`, { cookie, body: { compensatoryHalfDayEligible: true } })).status).toBe(403);
    const ownerPut = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: target.staffId, day } });
    expect(ownerPut.status).toBe(200);
    const mine = await h.call('GET', `/api/compensatory?from=${day}&to=${day}`, { cookie });
    expect(mine.status).toBe(200);
    expect(mine.body.entries).toEqual([]);
    expect(mine.body.canEdit).toBe(false);
    const hidden = await h.call('GET', `/api/compensatory?from=${day}&to=${day}&staffId=${target.staffId}`, { cookie });
    expect(hidden.status).toBe(403);

    await setEligible(who.staffId, false);
    await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [who.staffId]);
    // 중간관리자는 어느 자리에서든(2026-12-01 원장님: "어디 컴퓨터에서 로그인 하더라도"). 진료실 PC 에서 넣는다(예전 Q2 에서는 403)
    cookie = await h.loginStaff((await h.device('station')).cookie, who.staffId);
    let posted = false;
    for (let i = 1; i <= 8 && !posted; i++) {
      const tryDay = addDaysIso(mondayOf(day), 7 * i);
      if (dow(tryDay) === 0 || dow(tryDay) === 6) continue;
      const r = await h.call('POST', '/api/compensatory', { cookie, body: { staffId: target.staffId, day: tryDay } });
      if (r.status === 200) posted = true;
      else expect(r.body.message).toMatch(/보상반차/);
    }
    expect(posted).toBe(true);
    const seen = await h.call('GET', `/api/compensatory?from=${addDaysIso(today(), 1)}&to=${addDaysIso(today(), 120)}`, { cookie });
    expect(seen.body.canEdit).toBe(true);
    expect(seen.body.entries.some((e: { name: string }) => e.name === '가짜동료보상')).toBe(true);
  });

  it('나중에 연차 승인·휴진·공휴일이 생기면 소프트 삭제되고 알림이 뜬다', async () => {
    const s = await h.addStaff('가짜사후보상');
    await setEligible(s.staffId, true);
    const viewer = await h.addStaff('가짜알림권한');
    await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [viewer.staffId]);
    const viewerCookie = await h.loginStaff((await h.device('desk')).cookie, viewer.staffId);
    const plain = await h.loginStaff((await h.device('kiosk')).cookie, (await h.addStaff('가짜알림무권')).staffId);
    const holidays = await daySet(`SELECT day::text AS day FROM core.kr_public_holiday`);
    const closedDays = await daySet(`SELECT day::text AS day FROM core.calendar_day WHERE kind = 'clinic_closed'`);
    // 같은 테스트가 이 월요일, +14일, +21일에 보상반차를 넣는다. 그 세 주의 월~금에 이미 공휴일·휴진이 있으면 입력이 거절된다(예: 2026-11-30 다음 3주는 12-25 기독탄신일).
    const weekClean = (start: string) => {
      for (let k = 0; k < 5; k++) {
        const x = addDaysIso(start, k);
        if (holidays.has(x) || closedDays.has(x)) return false;
      }
      return true;
    };
    let monday = '';
    for (let i = 1; i < 240 && !monday; i++) {
      const day = addDaysIso(today(), i);
      if (dow(day) !== 1) continue;
      if (!weekClean(day) || !weekClean(addDaysIso(day, 14)) || !weekClean(addDaysIso(day, 21))) continue;
      monday = day;
    }
    expect(monday > today(), '공휴일·휴진이 없는 세 주를 찾지 못했습니다').toBe(true);
    const before = await remaining(s.staffId);
    const made = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: monday } });
    expect(made.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(before);

    const leaveDay = addDaysIso(monday, 3);
    const leave = await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: leaveDay, unit: 'half_am' } });
    expect(leave.status).toBe(200);
    const leaveMinutes = leave.body.request.minutes as number;
    expect(before - (await remaining(s.staffId))).toBe(leaveMinutes);
    const row = await h.m.query(`SELECT status, cancel_reason FROM leave.compensatory_half_day WHERE id = $1`, [made.body.entry.id]);
    expect(row.rows[0]).toEqual({ status: 'cancelled', cancel_reason: 'leave' });
    const log = await h.m.query(
      `SELECT detail FROM ops.access_log WHERE event = 'compensatory_half_day_auto_cancelled' AND target = $1`,
      [`leave.compensatory_half_day:${made.body.entry.id}`],
    );
    expect(log.rows[0].detail).toMatchObject({ staff_id: s.staffId, day: monday, reason: 'leave', reason_label: '연차 승인' });
    const [, month, date] = monday.split('-');
    const text = `가짜사후보상님 ${Number(month)}월 ${Number(date)}일 보상반차가 연차 승인으로 자동 취소됐어요`;
    const notices = await h.call('GET', '/api/compensatory/notices', { cookie: ownerCookie });
    expect(notices.status).toBe(200);
    const mine = notices.body.notices.find((n: { message: string }) => n.message === text);
    expect(mine).toBeTruthy();
    const also = await h.call('GET', '/api/compensatory/notices', { cookie: viewerCookie });
    expect(also.body.notices.some((n: { message: string }) => n.message === text)).toBe(true);
    expect((await h.call('GET', '/api/compensatory/notices', { cookie: plain })).status).toBe(403);
    expect((await h.call('POST', `/api/compensatory/notices/${mine.id}/ack`, { cookie: ownerCookie })).status).toBe(200);
    const afterAck = await h.call('GET', '/api/compensatory/notices', { cookie: ownerCookie });
    expect(afterAck.body.notices.some((n: { id: string }) => n.id === mine.id)).toBe(false);
    const still = await h.call('GET', '/api/compensatory/notices', { cookie: viewerCookie });
    expect(still.body.notices.some((n: { id: string }) => n.id === mine.id)).toBe(true);
    await h.call('POST', `/api/leave/requests/${leave.body.request.id}/cancel`, { cookie: ownerCookie, body: { reason: '가짜 사유: 시험' } });
    const stays = await h.m.query(`SELECT status FROM leave.compensatory_half_day WHERE id = $1`, [made.body.entry.id]);
    expect(stays.rows[0].status).toBe('cancelled');

    const other = await h.addStaff('가짜휴진취소');
    await setEligible(other.staffId, true);
    const week2 = addDaysIso(monday, 14);
    const made2 = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: other.staffId, day: week2 } });
    expect(made2.status).toBe(200);
    const closure = addDaysIso(week2, 2);
    const closed = await h.call('POST', '/api/calendar', { cookie: ownerCookie, body: { day: closure, kind: 'clinic_closed', name: '가짜휴진주' } });
    expect(closed.status).toBe(200);
    expect(closed.body.compensatoryCancelled).toMatch(/자동 취소/);
    const closedRow = await h.m.query(`SELECT status, cancel_reason FROM leave.compensatory_half_day WHERE id = $1`, [made2.body.entry.id]);
    expect(closedRow.rows[0]).toEqual({ status: 'cancelled', cancel_reason: 'closure' });
    await h.call('DELETE', `/api/calendar/${closure}`, { cookie: ownerCookie });

    const third = await h.addStaff('가짜공휴취소');
    await setEligible(third.staffId, true);
    const week3 = addDaysIso(monday, 21);
    const made3 = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: third.staffId, day: week3 } });
    expect(made3.status).toBe(200);
    const holiday = addDaysIso(week3, 1);
    expect((await h.call('POST', '/api/holidays', { cookie: ownerCookie, body: { day: holiday, name: '가짜임시공휴' } })).status).toBe(200);
    const holRow = await h.m.query(`SELECT status, cancel_reason FROM leave.compensatory_half_day WHERE id = $1`, [made3.body.entry.id]);
    expect(holRow.rows[0]).toEqual({ status: 'cancelled', cancel_reason: 'holiday' });
    expect((await h.m.query(`SELECT count(*)::int AS n FROM leave.compensatory_half_day WHERE id = $1`, [made3.body.entry.id])).rows[0].n).toBe(1);
    const holNotice = await h.call('GET', '/api/compensatory/notices', { cookie: ownerCookie });
    const [, wm, wd] = week3.split('-');
    expect(holNotice.body.notices.some((n: { message: string }) => n.message === `가짜공휴취소님 ${Number(wm)}월 ${Number(wd)}일 보상반차가 공휴일로 자동 취소됐어요`)).toBe(true);
    await h.call('DELETE', `/api/holidays/${holiday}`, { cookie: ownerCookie });
  });

  it('설정 화면에서 재직 직원을 한 번에 고르면 바뀐 사람만 접속 기록에 남는다', async () => {
    const a = await h.addStaff('가짜묶음가');
    const b = await h.addStaff('가짜묶음나');
    const c = await h.addStaff('가짜묶음다');
    const save = (ids: string[]) => h.call('PUT', '/api/staff/compensatory-eligibility', { cookie: ownerCookie, body: { staffIds: ids } });
    const first = await save([a.staffId, b.staffId]);
    expect(first.status).toBe(200);
    expect(first.body.changed).toBeGreaterThanOrEqual(2);
    const flags = async (id: string) => (await h.m.query(`SELECT compensatory_half_day_eligible AS on FROM core.staff WHERE id = $1`, [id])).rows[0].on;
    expect(await flags(a.staffId)).toBe(true);
    expect(await flags(b.staffId)).toBe(true);
    expect(await flags(c.staffId)).toBe(false);
    const logs = async (id: string) =>
      (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'compensatory_half_day_eligible_changed' AND target = $1`, [`core.staff:${id}`])).rows[0].n;
    const aLogs = await logs(a.staffId);
    const second = await save([a.staffId]);
    expect(second.status).toBe(200);
    expect(await flags(b.staffId)).toBe(false);
    expect(await logs(a.staffId)).toBe(aLogs);
    expect(await logs(b.staffId)).toBeGreaterThan(0);
    const staffOnly = await h.loginStaff((await h.device('kiosk')).cookie, c.staffId);
    expect((await h.call('PUT', '/api/staff/compensatory-eligibility', { cookie: staffOnly, body: { staffIds: [c.staffId] } })).status).toBe(403);
    const retired = await h.addStaff('가짜퇴사보상');
    await h.m.query(`UPDATE core.staff SET status = 'retired', last_work_date = hire_date WHERE id = $1`, [retired.staffId]);
    expect((await save([retired.staffId])).status).toBe(400);
  });

  it('달력·출퇴근판은 보상반차로 구분하고, 내보내기는 보상휴가(반차)다', async () => {
    const s = await h.addStaff('가짜표시보상');
    await setEligible(s.staffId, true);
    const day = await cleanWeekday();
    const made = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day } });
    expect(made.status).toBe(200);
    const cal = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: ownerCookie });
    const chip = cal.body.days.find((x: { name: string; unit: string }) => x.name === '가짜표시보상' && x.unit === 'comp_am');
    expect(chip).toMatchObject({ unit: 'comp_am', status: 'approved' });
    const viewer = await h.loginStaff((await h.device('station')).cookie, (await h.addStaff('가짜달력동료')).staffId);
    const peer = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: viewer });
    expect(peer.body.days.some((x: { name: string; unit: string }) => x.name === '가짜표시보상' && x.unit === 'comp_am')).toBe(true);

    const fn = await h.m.query(`SELECT compensatory, leave_unit FROM attendance.kiosk_board($1::date) WHERE staff_id = $2`, [day, s.staffId]);
    expect(fn.rows[0].compensatory).toBe(true);
    expect(fn.rows[0].leave_unit).toBeNull();
    const kiosk = await h.device('kiosk');
    const board = await h.call('GET', '/api/kiosk/board', { cookie: kiosk.cookie });
    const tile = board.body.staff.find((x: { staffId: string }) => x.staffId === s.staffId);
    expect(typeof tile.compensatoryHalfDay).toBe('boolean');
    expect(tile.leaveUnit === null || tile.leaveUnit === undefined || ['full', 'half_am', 'half_pm'].includes(tile.leaveUnit)).toBe(true);
    // 메신저 오늘 연차 줄이 읽는 출퇴근판: 취소(status=cancelled)는 빼 연차(leaveUnit)와 섞지 않는다.
    expect((await h.call('POST', `/api/compensatory/${made.body.entry.id}/cancel`, { cookie: ownerCookie })).status).toBe(200);
    const hidden = await h.m.query(`SELECT compensatory FROM attendance.kiosk_board($1::date) WHERE staff_id = $2`, [day, s.staffId]);
    expect(hidden.rows[0].compensatory).toBe(false);

    const month = day.slice(0, 7);
    const file = await h.call('GET', `/api/exports/monthly-hours.xlsx?month=${month}`, { cookie: ownerCookie });
    expect(file.status).toBe(200);
    const xml = [...unzip(file.raw).values()].join('\n');
    expect(xml).toContain('보상휴가(반차)');
    expect(xml).toContain('가짜표시보상');
    const ledger = await h.call('GET', `/api/exports/leave-ledger.xlsx?staffId=${s.staffId}`, { cookie: ownerCookie });
    const ledgerXml = [...unzip(ledger.raw).values()].join('\n');
    expect(ledgerXml).not.toContain('보상휴가(반차)');
  });

  it('입력 권한자는 휴진일을 넣고 지우고, 임시공휴일은 원장만, 공식 공휴일은 못 지운다', async () => {
    const who = await h.addStaff('가짜휴진권한');
    await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [who.staffId]);
    const cookie = await h.loginStaff((await h.device('desk')).cookie, who.staffId);
    const plain = await h.loginStaff((await h.device('station')).cookie, (await h.addStaff('가짜휴진무권')).staffId);
    const day = await cleanWeekday();
    expect((await h.call('POST', '/api/calendar', { cookie: plain, body: { day, kind: 'clinic_closed', name: '가짜휴진거부' } })).status).toBe(403);
    expect((await h.call('POST', '/api/calendar', { cookie, body: { day, kind: 'public_holiday', name: '가짜공휴거부' } })).status).toBe(403);
    expect((await h.call('POST', '/api/calendar', { cookie, body: { day, kind: 'clinic_closed', name: '가짜휴진허용' } })).status).toBe(200);
    expect((await h.call('DELETE', `/api/calendar/${day}`, { cookie })).status).toBe(200);
    const temp = addDaysIso(day, 40);
    expect((await h.call('POST', '/api/holidays', { cookie, body: { day: temp, name: '가짜임시거부' } })).status).toBe(403);
    expect((await h.call('POST', '/api/holidays', { cookie: ownerCookie, body: { day: temp, name: '가짜임시허용' } })).status).toBe(200);
    const official = await holidayInRange();
    expect((await h.call('DELETE', `/api/holidays/${official}`, { cookie: ownerCookie })).status).toBe(403);
    expect((await h.call('DELETE', `/api/holidays/${temp}`, { cookie: ownerCookie })).status).toBe(200);
  });

  it('이미 쓴 보상반차는 연차가 승인되면 오전반차로 차감되고, 연차를 취소해도 되돌리지 않는다', async () => {
    const s = await h.addStaff('가짜반차차감');
    await setEligible(s.staffId, true);
    const holidays = await daySet(`SELECT day::text AS day FROM core.kr_public_holiday`);
    const closed = await daySet(`SELECT day::text AS day FROM core.calendar_day WHERE kind = 'clinic_closed'`);
    const clean = (monday: string) => {
      for (let k = 0; k < 5; k++) if (holidays.has(addDaysIso(monday, k)) || closed.has(addDaysIso(monday, k))) return false;
      return true;
    };
    let comp = '';
    let leave = '';
    let past = false;
    for (let back = 0; back < 21 && !comp; back++) {
      const day = addDaysIso(today(), -back);
      if (dow(day) === 0 || dow(day) === 6) continue;
      const monday = mondayOf(day);
      if (!clean(monday)) continue;
      for (let k = 0; k < 5; k++) {
        const other = addDaysIso(monday, k);
        if (other === day || dow(other) === 0 || dow(other) === 6) continue;
        if (other > today()) {
          comp = day;
          leave = other;
          past = false;
          break;
        }
        if (other < today() && day < today()) {
          comp = day;
          leave = other;
          past = true;
          break;
        }
      }
    }
    expect(comp).not.toBe('');
    const made = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: comp } });
    expect(made.status).toBe(200);
    const preview = await h.call('GET', `/api/leave/compensatory-week?staffId=${s.staffId}&date=${leave}`, { cookie: ownerCookie });
    expect(preview.body).toMatchObject({ kind: 'used', compensatoryDay: comp });
    expect(preview.body.message).toContain('이미 보상반차를 쓰셨어요');
    const stranger = await h.loginStaff((await h.device('kiosk')).cookie, (await h.addStaff('가짜차감무권')).staffId);
    expect((await h.call('GET', `/api/leave/compensatory-week?staffId=${s.staffId}&date=${leave}`, { cookie: stranger })).status).toBe(403);
    const before = await remaining(s.staffId);
    const saved = past
      ? await h.call('POST', '/api/leave/past-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: leave, unit: 'full' } })
      : await h.call('POST', '/api/leave/owner-entries', { cookie: ownerCookie, body: { staffId: s.staffId, date: leave, unit: 'full' } });
    expect(saved.status).toBe(200);
    expect((await h.m.query(`SELECT status, cancel_reason FROM leave.compensatory_half_day WHERE id = $1`, [made.body.entry.id])).rows[0]).toEqual({
      status: 'cancelled',
      cancel_reason: 'converted',
    });
    const half = await h.m.query(`SELECT unit, status, memo, minutes FROM leave.request WHERE staff_id = $1 AND leave_date = $2::date`, [s.staffId, comp]);
    expect(half.rows[0]).toMatchObject({ unit: 'half_am', status: 'approved', memo: '보상반차 차감' });
    expect(half.rows[0].minutes).toBe(240);
    expect(before - (await remaining(s.staffId))).toBe((saved.body.request.minutes as number) + 240);
    const text = (await h.m.query(`SELECT s.name FROM core.staff s WHERE s.id = $1`, [s.staffId])).rows[0].name as string;
    const [, month, date] = comp.split('-');
    const notices = await h.call('GET', '/api/compensatory/notices', { cookie: ownerCookie });
    expect(notices.body.notices.some((n: { message: string }) => n.message === `${text}님 ${Number(month)}월 ${Number(date)}일 보상반차가 연차 사용으로 반차 차감으로 바뀌었어요`)).toBe(true);
    const ledger = await h.call('GET', `/api/exports/leave-ledger.xlsx?staffId=${s.staffId}`, { cookie: ownerCookie });
    const ledgerXml = [...unzip(ledger.raw).values()].join('\n');
    expect(ledgerXml).toContain('오전 반차');
    expect(ledgerXml).not.toContain('보상휴가(반차)');
    const monthFile = await h.call('GET', `/api/exports/monthly-hours.xlsx?month=${comp.slice(0, 7)}`, { cookie: ownerCookie });
    const active = await h.call('GET', `/api/compensatory?from=${comp}&to=${comp}&staffId=${s.staffId}`, { cookie: ownerCookie });
    expect(active.body.entries).toEqual([]);
    expect([...unzip(monthFile.raw).values()].join('\n')).toContain('가짜반차차감');
    await h.call('POST', `/api/leave/requests/${saved.body.request.id}/cancel`, { cookie: ownerCookie, body: { reason: '가짜 사유: 시험' } });
    expect((await h.m.query(`SELECT status FROM leave.compensatory_half_day WHERE id = $1`, [made.body.entry.id])).rows[0].status).toBe('cancelled');
    expect((await h.m.query(`SELECT status FROM leave.request WHERE staff_id = $1 AND leave_date = $2::date`, [s.staffId, comp])).rows[0].status).toBe('approved');
    expect(before - (await remaining(s.staffId))).toBe(240);
    const use = await h.m.query(`SELECT count(*)::int AS n FROM leave.ledger WHERE staff_id = $1 AND kind = 'use' AND request_id = (SELECT id FROM leave.request WHERE staff_id = $1 AND leave_date = $2::date AND unit = 'half_am')`, [s.staffId, comp]);
    expect(use.rows[0].n).toBe(1);
  });

  it('지난 날짜의 보상반차는 날짜를 바꾸지 못한다', async () => {
    const s = await h.addStaff('가짜지난보상');
    let past = addDaysIso(today(), -7);
    while (dow(past) === 0 || dow(past) === 6) past = addDaysIso(past, -1);
    const future = await cleanWeekday();
    const row = await h.m.query(
      `INSERT INTO leave.compensatory_half_day (staff_id, day, entered_by) VALUES ($1, $2, $3) RETURNING id`,
      [s.staffId, past, h.ownerId],
    );
    const fromPast = await h.call('PATCH', `/api/compensatory/${row.rows[0].id}`, { cookie: ownerCookie, body: { day: future } });
    expect(fromPast.status).toBe(409);
    expect(fromPast.body.message).toBe(PAST_COMP_DATE_MESSAGE);
    expect(String((await h.m.query(`SELECT day::text AS day FROM leave.compensatory_half_day WHERE id = $1`, [row.rows[0].id])).rows[0].day).slice(0, 10)).toBe(past);

    await setEligible(s.staffId, true);
    const made = await h.call('POST', '/api/compensatory', { cookie: ownerCookie, body: { staffId: s.staffId, day: future } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const toPast = await h.call('PATCH', `/api/compensatory/${made.body.entry.id}`, { cookie: ownerCookie, body: { day: past } });
    expect(toPast.status).toBe(409);
    expect(toPast.body.message).toBe(PAST_COMP_DATE_MESSAGE);
    expect(String((await h.m.query(`SELECT day::text AS day FROM leave.compensatory_half_day WHERE id = $1`, [made.body.entry.id])).rows[0].day).slice(0, 10)).toBe(future);
  });

  it('대리 직원은 이번 주와 그 전 보상반차를 취소·날짜변경하지 못하고, 다음 월요일부터는 된다. 입력은 그대로다', async () => {
    const who = await h.addStaff('가짜주잠금대리');
    const target = await h.addStaff('가짜주잠금대상');
    const plain = await h.addStaff('가짜주잠금일반');
    await setEligible(target.staffId, true);
    await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [who.staffId]);
    const proxy = await h.loginStaff((await h.device('desk')).cookie, who.staffId);
    const staff = await h.loginStaff((await h.device('station')).cookie, plain.staffId);
    const holidays = await daySet(`SELECT day::text AS day FROM core.kr_public_holiday`);
    const closed = await daySet(`SELECT day::text AS day FROM core.calendar_day WHERE kind = 'clinic_closed'`);
    const jsOpen = compensatoryOpenFrom(d(today())).toString();
    const sqlOpen = String((await h.m.query(`SELECT leave.compensatory_open_from(now())::text AS d`)).rows[0].d).slice(0, 10);
    const lockedBefore = jsOpen < sqlOpen ? jsOpen : sqlOpen;
    const openFrom = jsOpen > sqlOpen ? jsOpen : sqlOpen;
    const weekClean = (monday: string) => {
      for (let k = 0; k < 5; k++) {
        const x = addDaysIso(monday, k);
        if (x.slice(5) === '12-25' || holidays.has(x) || closed.has(x)) return false;
      }
      return true;
    };
    let lockedDay = '';
    for (let i = 1; i < 160 && !lockedDay; i++) {
      const day = addDaysIso(lockedBefore, -i);
      if (dow(day) === 0 || dow(day) === 6) continue;
      if (weekClean(mondayOf(day))) lockedDay = day;
    }
    expect(lockedDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(lockedDay < lockedBefore).toBe(true);
    let openMonday = '';
    for (let w = 0; w < 30 && !openMonday; w++) {
      const monday = addDaysIso(openFrom, 7 * w);
      if (weekClean(monday)) openMonday = monday;
    }
    expect(openMonday >= openFrom).toBe(true);

    const enteredEarly = await h.call('POST', '/api/compensatory', { cookie: proxy, body: { staffId: target.staffId, day: lockedDay } });
    expect(enteredEarly.status, JSON.stringify(enteredEarly.body)).toBe(200);
    const earlyId = enteredEarly.body.entry.id as string;
    const earlyCancel = await h.call('POST', `/api/compensatory/${earlyId}/cancel`, { cookie: proxy });
    expect(earlyCancel.status).toBe(403);
    expect(earlyCancel.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    const earlyMove = await h.call('PATCH', `/api/compensatory/${earlyId}`, { cookie: proxy, body: { day: openMonday } });
    expect(earlyMove.status).toBe(403);
    expect(earlyMove.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    expect(String((await h.m.query(`SELECT day::text AS day, status FROM leave.compensatory_half_day WHERE id = $1`, [earlyId])).rows[0].day).slice(0, 10)).toBe(lockedDay);

    const ownerCancel = await h.call('POST', `/api/compensatory/${earlyId}/cancel`, { cookie: ownerCookie });
    expect(ownerCancel.status).toBe(200);

    const enteredLate = await h.call('POST', '/api/compensatory', { cookie: proxy, body: { staffId: target.staffId, day: openMonday } });
    expect(enteredLate.status, JSON.stringify(enteredLate.body)).toBe(200);
    const lateId = enteredLate.body.entry.id as string;
    const thisMonday = mondayOf(today());
    let lockedTarget = thisMonday;
    for (let k = 0; k < 5; k++) {
      const x = addDaysIso(thisMonday, k);
      if (x >= today()) {
        lockedTarget = x;
        break;
      }
    }
    const intoWeek = await h.call('PATCH', `/api/compensatory/${lateId}`, { cookie: proxy, body: { day: lockedTarget } });
    expect(intoWeek.status).toBe(403);
    expect(intoWeek.body.message).toBe(COMP_WEEK_LOCK_MESSAGE);
    const moved = await h.call('PATCH', `/api/compensatory/${lateId}`, { cookie: proxy, body: { day: addDaysIso(openMonday, 2) } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(String((await h.m.query(`SELECT day::text AS day FROM leave.compensatory_half_day WHERE id = $1`, [lateId])).rows[0].day).slice(0, 10)).toBe(addDaysIso(openMonday, 2));

    const plainCancel = await h.call('POST', `/api/compensatory/${lateId}/cancel`, { cookie: staff });
    expect(plainCancel.status).toBe(403);
    expect(plainCancel.body.message).not.toBe(COMP_WEEK_LOCK_MESSAGE);
    const plainMove = await h.call('PATCH', `/api/compensatory/${lateId}`, { cookie: staff, body: { day: addDaysIso(openMonday, 3) } });
    expect(plainMove.status).toBe(403);
    const lateCancel = await h.call('POST', `/api/compensatory/${lateId}/cancel`, { cookie: proxy });
    expect(lateCancel.status).toBe(200);
    expect((await h.m.query(`SELECT status FROM leave.compensatory_half_day WHERE id = $1`, [lateId])).rows[0].status).toBe('cancelled');
  });
});
