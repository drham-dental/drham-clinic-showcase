// 근로시간 합산(시급) — 2026-10-29 16:26 원장님. 가짜 직원·가짜 출퇴근만 사용.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  await h.addStaff('가짜데스크H', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
});
afterAll(async () => {
  await h?.close();
});

interface Day { day: string; clockIn: string | null; clockOut: string | null; originalOut: string | null; corrected: boolean; breakMinutes: number; breakSource: string; netMinutes: number; issue: string | null }

describe('근로시간 합산(시급)', () => {
  it('플래그·월 합계·병원 점심 1시간 공제·퇴근 누락 표시(추정 없음)·데스크 보정 바로 반영·빠진 날 추가', async () => {
    const t = seoulToday(h.clock());
    const prevMonthDay = addDaysIso(`${t.slice(0, 7)}-01`, -1);
    const month = prevMonthDay.slice(0, 7); // 지난달 전체(오늘과 무관하게 고정)
    const d1 = `${month}-02`, d2 = `${month}-03`, d3 = `${month}-04`;
    const s = await h.addStaff('가짜시급H', { hire: addDaysIso(t, -400) });
    const other = await h.addStaff('가짜보통H', { hire: addDaysIso(t, -400) });

    const list0 = await h.call('GET', '/api/staff', { cookie: ownerCookie });
    expect(list0.body.staff.find((x: { id: string }) => x.id === s.staffId).hourly_hours_sum).toBe(false);
    expect((await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: deskCookie, body: { hourlyHoursSum: true } })).status).toBe(403);
    expect((await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: ownerCookie, body: { hourlyHoursSum: true } })).status).toBe(200);
    const log = await h.m.query(`SELECT count(*)::int AS c FROM ops.access_log WHERE event = 'hourly_hours_sum_changed' AND target = $1`, [`core.staff:${s.staffId}`]);
    expect(log.rows[0].c).toBe(1);

    // d1: 09:00–18:00(점심 1시간 → 8시간), d2: 출근만(퇴근 누락)
    await h.m.query(
      `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES
       ($1, $2::date, ($2::text || 'T09:00:00+09:00')::timestamptz, 'in', 'pin'),
       ($1, $2::date, ($2::text || 'T18:00:00+09:00')::timestamptz, 'out', 'pin'),
       ($1, $3::date, ($3::text || 'T09:00:00+09:00')::timestamptz, 'in', 'pin')`,
      [s.staffId, d1, d2],
    );

    const get = async () => {
      const r = await h.call('GET', `/api/hourly-work?month=${month}`, { cookie: deskCookie });
      expect(r.status).toBe(200);
      expect(r.body.staff.some((x: { staffId: string }) => x.staffId === other.staffId)).toBe(false);
      return r.body.staff.find((x: { staffId: string }) => x.staffId === s.staffId) as { totalMinutes: number; workedDays: number; needsFix: string[]; deskCorrections: unknown[]; days: Day[] };
    };
    let m = await get();
    const day1 = m.days.find((d) => d.day === d1)!;
    expect(day1).toMatchObject({ clockIn: '09:00', clockOut: '18:00', breakMinutes: 60, breakSource: 'clinic_lunch', netMinutes: 480, issue: null });
    expect(m.days.find((d) => d.day === d2)).toMatchObject({ clockIn: '09:00', clockOut: null, netMinutes: 0, issue: 'missing_out' });
    expect(m.needsFix).toEqual([d2]);
    expect(m.totalMinutes).toBe(day1.netMinutes);
    expect(m.workedDays).toBe(1);

    // 데스크 보정 = 바로 반영(2026-10-29 19:09 원장님), 원본은 남음, 확인자 = 고친 데스크
    const c = await h.call('POST', '/api/attendance/corrections', { cookie: deskCookie, body: { staffId: s.staffId, workDate: d2, field: 'clock_out', time: '13:00', reason: '퇴근 카드 누락(가짜)' } });
    expect(c.status).toBe(200);
    expect(c.body.correction.status).toBe('confirmed');
    // 합산 대상이 아닌 직원은 데스크 보정이 여전히 원장 확인 대기
    const o = await h.call('POST', '/api/attendance/corrections', { cookie: deskCookie, body: { staffId: other.staffId, workDate: d2, field: 'clock_out', time: '13:00', reason: '가짜' } });
    expect(o.body.correction.status).toBe('pending');
    const audit = await h.m.query(`SELECT count(*)::int AS c FROM ops.audit_log WHERE table_name = 'attendance.correction' AND row_id = $1`, [c.body.correction.id]);
    expect(audit.rows[0].c).toBeGreaterThan(0);
    // 빠진 날 추가(출퇴근 기록 없는 날)
    await h.call('POST', '/api/attendance/corrections', { cookie: ownerCookie, body: { staffId: s.staffId, workDate: d3, field: 'clock_in', time: '10:00', reason: '빠진 날(가짜)' } });
    await h.call('POST', '/api/attendance/corrections', { cookie: ownerCookie, body: { staffId: s.staffId, workDate: d3, field: 'clock_out', time: '12:00', reason: '빠진 날(가짜)' } });
    m = await get();
    const day2 = m.days.find((d) => d.day === d2)!;
    expect(day2).toMatchObject({ clockOut: '13:00', originalOut: null, corrected: true, breakMinutes: 60, netMinutes: 180, issue: null });
    expect(m.deskCorrections).toHaveLength(3); // 데스크 1 + 원장(빠진 날) 2
    expect(m.days.find((d) => d.day === d3)).toMatchObject({ clockIn: '10:00', clockOut: '12:00', netMinutes: 120, breakMinutes: 0, issue: null }); // 2시간(4시간 미만)은 점심 공제 없음
    expect(m.needsFix).toEqual([]);
    expect(m.totalMinutes).toBe(m.days.reduce((a, d) => a + d.netMinutes, 0));
    expect(m.workedDays).toBe(3);
    const punches = await h.m.query(`SELECT count(*)::int AS c FROM attendance.punch WHERE staff_id = $1`, [s.staffId]);
    expect(punches.rows[0].c).toBe(3);

    // 직원 본인은 못 봄
    expect((await h.call('GET', `/api/hourly-work?month=${month}`, { cookie: await h.loginStaff((await h.device('station')).cookie, s.staffId) })).status).toBe(403);
    // 원장 홈에 이번 달 블록
    const home = await h.call('GET', '/api/owner/home', { cookie: ownerCookie });
    expect(home.body.hourlyWork.staff.some((x: { staffId: string }) => x.staffId === s.staffId)).toBe(true);
  });
});
