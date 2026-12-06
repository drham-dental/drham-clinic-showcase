// 공식 공휴일 자동 갱신·진료일 알림. 네트워크는 부르지 않는다. 가짜 날짜만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clinicDaysInMonth, d, shortClinicMonths } from '@dental/engine';
import type { HolidaySource } from '../src/services/holidaySource.ts';
import { runHolidaySync } from '../src/services/holidaySync.ts';
import { seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
});
afterAll(async () => {
  await h?.close();
});

const quiet = { info: () => undefined, error: () => undefined };

function source(rows: { day: string; name: string; kind?: 'statutory' | 'substitute' | 'election' | 'temporary' }[]): HolidaySource {
  return {
    id: 'google_ical',
    async load() {
      return rows.map((r) => ({ day: r.day, name: r.name, kind: r.kind ?? 'statutory', source: 'google_ical' as const, externalKey: r.day.replace(/-/g, '') }));
    },
  };
}

describe('공휴일 자동 갱신', () => {
  it('새 해만 알리고, 있는 이름은 두고, 없는 날짜는 지우지 않고, 다시 돌려도 알림이 늘지 않는다', async () => {
    const before = Number((await h.m.query(`SELECT count(*)::int AS n FROM core.kr_public_holiday`)).rows[0].n);
    const staff = await h.addStaff('가짜공휴일직원');
    await h.m.query(
      `INSERT INTO leave.compensatory_half_day (staff_id, day, entered_by) VALUES ($1, '2028-02-28', $2)`,
      [staff.staffId, h.ownerId],
    );
    const first = await runHolidaySync(
      h.appDb,
      source([
        { day: '2027-01-01', name: '다른이름' },
        { day: '2028-03-01', name: '삼일절' },
      ]),
      '2027-06-01',
      quiet,
    );
    expect(first.ok).toBe(true);
    expect(first.inserted).toBe(1);
    expect(first.newYears).toEqual([2028]);
    expect((await h.m.query(`SELECT name FROM core.kr_public_holiday WHERE day = '2027-01-01'`)).rows[0].name).toBe('신정');
    expect((await h.m.query(`SELECT name, source FROM core.kr_public_holiday WHERE day = '2028-03-01'`)).rows[0]).toEqual({
      name: '삼일절',
      source: 'google_ical',
    });
    const after = Number((await h.m.query(`SELECT count(*)::int AS n FROM core.kr_public_holiday`)).rows[0].n);
    expect(after).toBe(before + 1);
    expect((await h.m.query(`SELECT kind FROM core.calendar_day WHERE day = '2028-03-01'`)).rows[0].kind).toBe('public_holiday');
    expect((await h.m.query(`SELECT count(*)::int AS n FROM core.calendar_day WHERE day = '2027-01-01'`)).rows[0].n).toBe(0);
    const comp = await h.m.query(`SELECT status, cancel_reason FROM leave.compensatory_half_day WHERE staff_id = $1`, [staff.staffId]);
    expect(comp.rows[0]).toEqual({ status: 'cancelled', cancel_reason: 'holiday' });
    const notices = await h.call('GET', '/api/owner/notices', { cookie: ownerCookie });
    const yearNote = notices.body.notices.find((n: { message: string }) => n.message.startsWith('2028년 공휴일이 달력에 들어갔어요'));
    expect(yearNote).toBeTruthy();
    const compNotices = await h.call('GET', '/api/compensatory/notices', { cookie: ownerCookie });
    const compCount = compNotices.body.notices.filter((n: { message: string }) => n.message.includes('가짜공휴일직원')).length;

    const again = await runHolidaySync(h.appDb, source([{ day: '2028-03-01', name: '삼일절' }]), '2027-06-01', quiet);
    expect(again.inserted).toBe(0);
    expect(again.newYears).toEqual([]);
    const notices2 = await h.call('GET', '/api/owner/notices', { cookie: ownerCookie });
    expect(notices2.body.notices.filter((n: { message: string }) => n.message.startsWith('2028년 공휴일이 달력에 들어갔어요'))).toHaveLength(1);
    const compNotices2 = await h.call('GET', '/api/compensatory/notices', { cookie: ownerCookie });
    expect(compNotices2.body.notices.filter((n: { message: string }) => n.message.includes('가짜공휴일직원'))).toHaveLength(compCount);
    expect((await h.call('DELETE', '/api/holidays/2028-03-01', { cookie: ownerCookie })).status).toBe(403);

    const failed = await runHolidaySync(
      h.appDb,
      { id: 'google_ical', load: async () => { throw new Error('연결 실패'); } },
      '2027-06-01',
      quiet,
    );
    expect(failed.ok).toBe(false);
    expect(Number((await h.m.query(`SELECT count(*)::int AS n FROM core.kr_public_holiday`)).rows[0].n)).toBe(after);

    const app = await h.db.connect('app_login');
    await app.query('BEGIN');
    await app.query('SET LOCAL ROLE r_owner');
    await expect(
      app.query(`INSERT INTO core.kr_public_holiday (day, name, kind, source) VALUES ('2029-01-01', '신정', 'statutory', 'google_ical')`),
    ).rejects.toThrow(/자동 갱신/);
    await app.query('ROLLBACK');
    await app.end();
    expect((await h.call('POST', `/api/owner/notices/${yearNote.id}/ack`, { cookie: ownerCookie })).status).toBe(200);
  });

  it('진료일 목록은 원장만 보고, 휴진으로 20일 이하가 되면 한 번 알린다', async () => {
    const staff = await h.loginStaff((await h.device('kiosk')).cookie, (await h.addStaff('가짜진료일직원')).staffId);
    expect((await h.call('GET', '/api/calendar/clinic-days', { cookie: staff })).status).toBe(403);
    const today = seoulToday(h.clock());
    const holidays = new Set((await h.m.query(`SELECT day::text AS day FROM core.kr_public_holiday`)).rows.map((r: { day: string }) => String(r.day).slice(0, 10)));
    const closures = new Set((await h.m.query(`SELECT day::text AS day FROM core.calendar_day WHERE kind = 'clinic_closed'`)).rows.map((r: { day: string }) => String(r.day).slice(0, 10)));
    const expected = shortClinicMonths(d(`${today.slice(0, 7)}-01`), Number(today.slice(0, 4)) + 1, { holidays, closures });
    const list = await h.call('GET', '/api/calendar/clinic-days', { cookie: ownerCookie });
    expect(list.status).toBe(200);
    expect(list.body.months.map((m: { label: string }) => m.label)).toEqual(expected.map((m) => m.label));
    if (today <= '2027-02-28') expect(list.body.months.some((m: { label: string }) => m.label === '2027년 2월 진료일 18일')).toBe(true);
    expect(clinicDaysInMonth(2027, 2, { holidays, closures: new Set() }).days).toBe(18);

    const year = Number(today.slice(0, 4));
    let hit: string | null = null;
    for (let y = year; y <= year + 1 && !hit; y++) {
      for (let month = 1; month <= 12 && !hit; month++) {
        const key = `${y}-${String(month).padStart(2, '0')}`;
        if (key < today.slice(0, 7)) continue;
        const counted = clinicDaysInMonth(y, month, { holidays, closures });
        if (counted.days <= 20) continue;
        const days: string[] = [];
        for (let day = 1; day <= 28; day++) {
          const iso = `${key}-${String(day).padStart(2, '0')}`;
          const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
          if (dow >= 1 && dow <= 5 && !holidays.has(iso) && !closures.has(iso)) days.push(iso);
        }
        const need = counted.days - 20;
        for (let i = 0; i < need; i++) {
          const r = await h.call('POST', '/api/calendar', { cookie: ownerCookie, body: { day: days[i], kind: 'clinic_closed', name: '가짜여름휴진' } });
          expect(r.status).toBe(200);
          if (i === need - 1) hit = r.body.shortMonth;
          else expect(r.body.shortMonth).toBeNull();
        }
        const extra = await h.call('POST', '/api/calendar', { cookie: ownerCookie, body: { day: days[need], kind: 'clinic_closed', name: '가짜여름휴진' } });
        expect(extra.body.shortMonth).toBeNull();
        await h.call('DELETE', `/api/calendar/${days[need]}`, { cookie: ownerCookie });
        for (let i = 0; i < need; i++) await h.call('DELETE', `/api/calendar/${days[i]}`, { cookie: ownerCookie });
      }
    }
    expect(hit).toMatch(/진료일 20일/);
    const notes = await h.call('GET', '/api/owner/notices', { cookie: ownerCookie });
    expect(notes.body.notices.some((n: { message: string }) => n.message === hit)).toBe(true);
  });

  it('연차 달력은 2026년 1월부터 다음 해 말까지 열고, 자료 없는 달도 거절하지 않는다', async () => {
    const span = await h.call('GET', '/api/calendar/span', { cookie: ownerCookie });
    expect(span.status).toBe(200);
    expect(span.body.start).toBe('2026-01');
    const todayYear = Number(seoulToday(h.clock()).slice(0, 4));
    expect(span.body.endYear).toBeGreaterThanOrEqual(todayYear + 1);
    const staff = await h.loginStaff((await h.device('station')).cookie, (await h.addStaff('가짜달력범위')).staffId);
    for (const [from, to] of [
      ['2026-01-01', '2026-01-31'],
      [`${todayYear + 1}-06-01`, `${todayYear + 1}-06-30`],
    ] as const) {
      const cal = await h.call('GET', `/api/leave/calendar?from=${from}&to=${to}`, { cookie: staff });
      expect(cal.status).toBe(200);
      expect(Array.isArray(cal.body.days)).toBe(true);
      const hol = await h.call('GET', `/api/calendar?year=${from.slice(0, 4)}`, { cookie: staff });
      expect(hol.status).toBe(200);
    }
  });
});
