// 입사 기념일 직후 날짜 신청. 가짜 이름만 쓴다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, d, yearPeriod } from '@dental/engine';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let kioskCookie: string;

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  kioskCookie = (await h.device('kiosk')).cookie;
});
afterAll(async () => {
  await h?.close();
});

/** 기념일 이후 첫 평일(공휴일·휴진 제외) */
async function bookableOnOrAfter(from: string): Promise<string> {
  const holidays = new Set((await h.m.query(`SELECT day::text AS day FROM core.kr_public_holiday`)).rows.map((r: { day: string }) => String(r.day).slice(0, 10)));
  const closed = new Set((await h.m.query(`SELECT day::text AS day FROM core.calendar_day WHERE kind = 'clinic_closed'`)).rows.map((r: { day: string }) => String(r.day).slice(0, 10)));
  let day = from;
  for (let i = 0; i < 21; i++) {
    const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (dow >= 1 && dow <= 5 && !holidays.has(day) && !closed.has(day)) return day;
    day = addDaysIso(day, 1);
  }
  throw new Error('신청할 평일을 찾지 못했습니다');
}

describe('연차 연도 넘김 신청', () => {
  it('기념일 전인데 잔여가 있으면, 새 연도 날짜 신청과 승인이 된다', async () => {
    const today = seoulToday();
    const hire = addDaysIso(today, -330);
    const anniversary = addDays(yearPeriod(d(hire), 1).range.end, 1).toString();
    expect(anniversary > today).toBe(true);
    const date = await bookableOnOrAfter(anniversary);
    const s = await h.addStaff('가짜연도넘김', { hire });
    const cookie = await h.loginStaff(kioskCookie, s.staffId);
    const me = (await h.call('GET', '/api/leave/me', { cookie })).body.leave;
    expect(me.remaining.minutes).toBeGreaterThan(0);
    expect(me.remaining.minutes).toBeLessThanOrEqual(11 * 480);
    const r = await h.call('POST', '/api/leave/requests', { cookie, body: { date, unit: 'full' } });
    expect(r.status, r.body?.message).toBe(200);
    const approved = await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids: [r.body.request.id] } });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.approved).toBe(1);
  });
});
