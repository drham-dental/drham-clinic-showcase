// 출근일수 관리(일당)·연차 겹침 알림 제외(2026-10-29 원장님). 가짜 직원·가짜 날짜만 사용.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;
let kiosk: { id: string; cookie: string };

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  await h.addStaff('가짜데스크D', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
  kiosk = await h.device('kiosk');
  await h.m.query(`UPDATE core.setting SET value = '0' WHERE key = 'punch_duplicate_window_seconds'`);
});
afterAll(async () => {
  await h?.close();
});

const today = () => seoulToday(h.clock());
async function card(staffId: string): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  await h.m.query(`INSERT INTO attendance.card (staff_id, token_hash) VALUES ($1, $2)`, [staffId, createHash('sha256').update(token).digest()]);
  return token;
}

describe('출근일수 관리(일당)', () => {
  it('원장이 켜면 데스크 달력 표시·카드 출근이 월 출근일로 집계되고, 표시마다 감사·접속 기록', async () => {
    const s = await h.addStaff('가짜일당D', { hire: addDaysIso(today(), -400) });
    const other = await h.addStaff('가짜보통D', { hire: addDaysIso(today(), -400) });
    // 연차 없음 + 출근일수 관리(페이닥터 같은 경우)
    expect((await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: ownerCookie, body: { leaveExempt: true, dailyAttendance: true } })).status).toBe(200);
    expect((await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: deskCookie, body: { dailyAttendance: false } })).status).toBe(403);

    // 연차 없음이어도 키오스크 카드 출근이 된다
    const token = await card(s.staffId);
    const scan = await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } });
    expect(scan.body).toMatchObject({ result: 'recorded', direction: 'in' });
    await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } }); // 퇴근(하루 1일 그대로)

    const t = today();
    const month = t.slice(0, 7);
    const past = t.endsWith('-01') ? null : addDaysIso(t, -1);
    const future = addDaysIso(t, 1).startsWith(month) ? addDaysIso(t, 1) : null;

    // 카드로 찍은 날은 데스크가 바꿀 수 없다
    expect((await h.call('POST', `/api/daily-attendance/${s.staffId}/days/${t}`, { cookie: deskCookie, body: {} })).status).toBe(400);
    // 일당 아닌 직원은 표시 불가
    expect((await h.call('POST', `/api/daily-attendance/${other.staffId}/days/${t}`, { cookie: deskCookie, body: {} })).status).toBe(400);
    // 직원 본인(PIN 로그인)은 못 한다
    expect((await h.call('GET', '/api/daily-attendance', { cookie: await h.loginStaff((await h.device('station')).cookie, s.staffId) })).status).toBe(403);

    if (past) {
      const r = await h.call('POST', `/api/daily-attendance/${s.staffId}/days/${past}`, { cookie: deskCookie, body: {} });
      expect(r.body.status).toBe('attended');
    }
    if (future) {
      const r = await h.call('POST', `/api/daily-attendance/${s.staffId}/days/${future}`, { cookie: deskCookie, body: {} });
      expect(r.body.status).toBe('planned');
      expect((await h.call('POST', `/api/daily-attendance/${s.staffId}/days/${future}`, { cookie: deskCookie, body: { status: 'attended' } })).status).toBe(400);
    }

    const g = await h.call('GET', `/api/daily-attendance?month=${month}`, { cookie: ownerCookie });
    expect(g.status).toBe(200);
    const mine = g.body.staff.find((x: { staffId: string }) => x.staffId === s.staffId);
    expect(g.body.staff.some((x: { staffId: string }) => x.staffId === other.staffId)).toBe(false);
    expect(mine).toMatchObject({ card: 1, desk: past ? 1 : 0, attended: past ? 2 : 1, plannedLeft: future ? 1 : 0 });
    expect(mine.days.find((d: { day: string }) => d.day === t)).toEqual({ day: t, status: 'attended', source: 'card' });

    // 다시 누르면 해제(행은 남고 none)
    if (past) {
      expect((await h.call('POST', `/api/daily-attendance/${s.staffId}/days/${past}`, { cookie: deskCookie, body: {} })).body.status).toBe('none');
      const row = await h.m.query(`SELECT status FROM attendance.day_mark WHERE staff_id = $1 AND day = $2`, [s.staffId, past]);
      expect(row.rows[0].status).toBe('none');
      const audit = await h.m.query(`SELECT operation FROM ops.audit_log WHERE table_name = 'attendance.day_mark' AND row_id = $1 ORDER BY id`, [s.staffId]);
      expect(audit.rows.map((x) => x.operation)).toContain('UPDATE');
    }
    const marked = await h.m.query(`SELECT count(*)::int AS c FROM ops.access_log WHERE event = 'attendance_day_marked' AND target = $1`, [`core.staff:${s.staffId}`]);
    expect(marked.rows[0].c).toBeGreaterThan(0);
    const flag = await h.m.query(`SELECT count(*)::int AS c FROM ops.access_log WHERE event = 'daily_attendance_changed' AND target = $1`, [`core.staff:${s.staffId}`]);
    expect(flag.rows[0].c).toBe(1);

    // 원장 홈 보고에 이번 달 집계
    const home = await h.call('GET', '/api/owner/home', { cookie: ownerCookie });
    expect(home.body.dailyAttendance.month).toBe(month);
    expect(home.body.dailyAttendance.staff.find((x: { staffId: string }) => x.staffId === s.staffId).card).toBe(1);
  });
});

describe('연차 겹침 알림 제외', () => {
  it('기본 false, 원장이 켜면 달력 응답에 overlap_exempt=true, 접속 기록', async () => {
    const s = await h.addStaff('가짜기공D', { hire: addDaysIso(today(), -800) });
    const list0 = await h.call('GET', '/api/staff', { cookie: ownerCookie });
    expect(list0.body.staff.find((x: { id: string }) => x.id === s.staffId).leave_overlap_exempt).toBe(false);
    expect((await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: ownerCookie, body: { leaveOverlapExempt: true } })).status).toBe(200);
    const day = addDaysIso(today(), 20);
    await h.m.query(`INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, status, requested_by) SELECT $1, $2, 'full', 480, 'self', 'pending', id FROM core.account WHERE staff_id = $1`, [s.staffId, day]);
    const cal = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: deskCookie });
    expect(cal.body.days.find((d: { name: string }) => d.name === '가짜기공D')).toMatchObject({ overlap_exempt: true });
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_overlap_exempt_changed' AND target = $1`, [`core.staff:${s.staffId}`]);
    expect(log.rows).toHaveLength(1);
  });
});
