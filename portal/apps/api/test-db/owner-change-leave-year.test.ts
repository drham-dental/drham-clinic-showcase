// 원장 '날짜 바꾸기'의 차감 연도(2026-11-27 수정). 지난 연차 연도에 쓴 확정 연차를 같은 연도 안 다른 날로 바꾸면
// 이번 연차 연도 잔여가 1일 줄던 오차(새 건이 deduct_on = 이번 연차 연도 첫날로 기록됨)를 막는다.
// 규칙: 같은 연차 연도(입사 기념일 기준) 안에서 옮기면 옛 건의 차감 기준을 그대로, 다른 연차 연도로 옮기면 새 날짜 연도의 규칙.
// 직원은 미리보기 최별처럼 '오늘 등록, 입사 3년 넘음' → 통장 시작(도입 기준일) = 이번 연차 연도 첫날. 가짜 이름만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
let blocked = new Set<string>();
const used = new Set<string>();
const today = () => seoulToday(h.clock());
const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
/** [from, to] 안에서 주말·공휴일·휴진이 아니고 아직 안 쓴 날(뒤에서부터) */
function workdayIn(from: string, to: string): string {
  for (let d = to; d >= from; d = addDaysIso(d, -1)) {
    if (dow(d) === 0 || dow(d) === 6 || blocked.has(d) || used.has(d)) continue;
    used.add(d);
    return d;
  }
  throw new Error(`${from}~${to} 에 빈 평일이 없습니다`);
}
const remaining = async (staffId: string) =>
  ((await h.call('GET', `/api/leave/staff/${staffId}`, { cookie: owner })).body as { leave: { remaining: { minutes: number } } }).leave.remaining.minutes;
const row = async (id: string) =>
  (await h.m.query(`SELECT status, leave_date::text AS d, deduct_on::text AS deduct_on FROM leave.request WHERE id = $1`, [id])).rows[0] as { status: string; d: string; deduct_on: string | null };
const change = (staffId: string, replaceId: string, date: string, unit = 'full') =>
  h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId, date, unit, replaceId } });

/** 이번 연차 연도 첫날이 오늘보다 20일 전인 직원(입사 3년 20일 전, 오늘 등록) */
async function staff(name: string) {
  const start = addDaysIso(today(), -20);
  const hire = `${Number(start.slice(0, 4)) - 3}${start.slice(4)}`;
  const s = await h.addStaff(name, { hire });
  const prevStart = `${Number(start.slice(0, 4)) - 1}${start.slice(4)}`;
  return { ...s, start, prevStart };
}
/** 지난 연차 연도에 직원이 신청해 확정된 건(앱 도입 전 — 통장 시작 전이라 잔여에 들어가지 않음, 미리보기 최별 10/19 와 같은 모양) */
async function seedPrevYearApproved(staffId: string, accountId: string, day: string) {
  const r = await h.m.query(
    `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by, memo) VALUES ($1, $2, 'full', 480, 'self', $3, '가짜') RETURNING id`,
    [staffId, day, accountId],
  );
  await h.m.query(`UPDATE leave.request SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1`, [r.rows[0].id, h.ownerId]);
  return r.rows[0].id as string;
}

beforeAll(async () => {
  h = await setup();
  owner = await h.loginOwner((await h.device('owner')).cookie);
  const rows = await h.m.query(`SELECT day::text AS day FROM core.kr_public_holiday UNION SELECT day::text FROM core.calendar_day`);
  blocked = new Set(rows.rows.map((r: { day: string }) => r.day.slice(0, 10)));
});
afterAll(async () => {
  await h?.close();
});

describe('같은 연차 연도 안에서 날짜 바꾸기 → 잔여 변화 없음(E-1)', () => {
  it('지난 연도 건(통장 시작 전, 잔여에 안 들어감)을 같은 지난 연도 다른 날로: 이번 연도 잔여 그대로, 새 건도 지난 연도 기준', async () => {
    const s = await staff('김하나');
    const d1 = workdayIn(addDaysIso(s.start, -40), addDaysIso(s.start, -10));
    const d2 = workdayIn(addDaysIso(s.start, -40), addDaysIso(s.start, -10));
    const old = await seedPrevYearApproved(s.staffId, s.accountId, d1);
    const before = await remaining(s.staffId);
    const r = await change(s.staffId, old, d2);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.leave.remaining.minutes).toBe(before); // 응답(화면 알림)도 같은 잔여
    expect(await remaining(s.staffId)).toBe(before);
    expect(await row(r.body.request.id)).toEqual({ status: 'approved', d: d2, deduct_on: null });
    expect((await row(old)).status).toBe('cancelled_by_owner');
  });

  it('이미 쓴 연차 넣기로 넣은 지난 연도 건(이번 연도 잔액에서 차감)을 같은 지난 연도 다른 날로: 잔여 그대로, 차감 기준 그대로(통장 정정 1줄 + 새 사용 1줄)', async () => {
    const s = await staff('이두리');
    const d1 = workdayIn(addDaysIso(s.start, -60), addDaysIso(s.start, -45));
    const d2 = workdayIn(addDaysIso(s.start, -60), addDaysIso(s.start, -45));
    const base = await remaining(s.staffId);
    const made = await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: s.staffId, date: d1, unit: 'full' } });
    expect(made.status).toBe(200);
    const old = made.body.request.id as string;
    expect((await row(old)).deduct_on).toBe(s.start);
    expect(await remaining(s.staffId)).toBe(base - 480);
    const r = await change(s.staffId, old, d2);
    expect(r.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(base - 480);
    expect((await row(r.body.request.id)).deduct_on).toBe(s.start);
    const ledger = await h.m.query(
      `SELECT kind, minutes FROM leave.ledger WHERE request_id IN ($1, $2) OR reverses_id IN (SELECT id FROM leave.ledger WHERE request_id = $1) ORDER BY created_at, kind`,
      [old, r.body.request.id],
    );
    expect(ledger.rows.filter((x: { kind: string }) => x.kind === 'correction').map((x: { minutes: number }) => x.minutes)).toEqual([480]);
    expect(ledger.rows.filter((x: { kind: string }) => x.kind === 'use').map((x: { minutes: number }) => x.minutes)).toEqual([-480, -480]);
  });

  it('이번 연도 건을 이번 연도 다른 지난 날로: 잔여 그대로', async () => {
    const s = await staff('박세나');
    const d1 = workdayIn(s.start, addDaysIso(today(), -1));
    const d2 = workdayIn(s.start, addDaysIso(today(), -1));
    const old = (await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: s.staffId, date: d1, unit: 'full' } })).body.request.id as string;
    const before = await remaining(s.staffId);
    const r = await change(s.staffId, old, d2, 'half_am');
    expect(r.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(before + 240); // 종일 → 오전 반차만큼만 달라진다
  });
});

describe('다른 연차 연도로 바꾸기 → 새 날짜 연도 기준(E-2)', () => {
  it('통장 시작 전 지난 연도 건을 이번 연도 날로: 이제 이번 연도 사용 → 이번 연도 잔여 1일 줄어듦', async () => {
    const s = await staff('최가람');
    const old = await seedPrevYearApproved(s.staffId, s.accountId, workdayIn(addDaysIso(s.start, -40), addDaysIso(s.start, -10)));
    const before = await remaining(s.staffId);
    const d2 = workdayIn(s.start, addDaysIso(today(), -1));
    const r = await change(s.staffId, old, d2);
    expect(r.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(before - 480);
    expect((await row(r.body.request.id)).deduct_on).toBeNull();
  });

  it('이미 쓴 연차 넣기 지난 연도 건(이번 연도에서 차감)을 이번 연도 날로: 계속 이번 연도 차감 → 잔여 그대로', async () => {
    const s = await staff('정나래');
    const old = (await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: s.staffId, date: workdayIn(addDaysIso(s.start, -60), addDaysIso(s.start, -45)), unit: 'full' } })).body.request.id as string;
    const before = await remaining(s.staffId);
    const r = await change(s.staffId, old, workdayIn(s.start, addDaysIso(today(), -1)));
    expect(r.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(before);
    expect((await row(r.body.request.id)).deduct_on).toBeNull();
  });

  it('이번 연도 건을 지난 연도 날로: 지난 연도 날짜는 이미 쓴 연차 넣기 규칙(이번 연도 잔액에서) → 잔여 그대로, 접속 기록 유지', async () => {
    const s = await staff('한별');
    const old = (await h.call('POST', '/api/leave/past-entries', { cookie: owner, body: { staffId: s.staffId, date: workdayIn(s.start, addDaysIso(today(), -1)), unit: 'full' } })).body.request.id as string;
    const before = await remaining(s.staffId);
    const d2 = workdayIn(addDaysIso(s.start, -80), addDaysIso(s.start, -65));
    const r = await change(s.staffId, old, d2);
    expect(r.status).toBe(200);
    expect(await remaining(s.staffId)).toBe(before);
    expect((await row(r.body.request.id)).deduct_on).toBe(s.start);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'leave_owner_cancelled' AND target = $1`, [`leave.request:${old}`]);
    expect(log.rows[0].detail).toMatchObject({ past: true, was: 'approved', replaced_by_date: d2 });
    // 통장 시작 1년보다 앞 날짜는 예전처럼 거부
    const tooOld = await change(s.staffId, r.body.request.id, workdayIn(addDaysIso(s.prevStart, -40), addDaysIso(s.prevStart, -5)));
    expect(tooOld.status).toBe(400);
  });
});
