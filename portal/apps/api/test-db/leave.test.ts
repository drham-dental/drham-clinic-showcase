// 연차 신청·승인 (ToDo 4.5): S1~S7, P8 + 원장 취소 정정. 62조 일괄 차감 (ToDo 4.6): S8, S9, S16.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, nextWeekdays, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let today: string;
let kiosk: { id: string; cookie: string };
let ownerCookie: string;

/** 오늘부터 months개월 + days일 전 */
function before(months: number, days = 0): string {
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCMonth(t.getUTCMonth() - months);
  t.setUTCDate(t.getUTCDate() - days);
  return t.toISOString().slice(0, 10);
}

beforeAll(async () => {
  h = await setup();
  today = seoulToday();
  kiosk = await h.device('kiosk');
  const owner = await h.device('owner');
  ownerCookie = await h.loginOwner(owner.cookie);
});
afterAll(async () => {
  await h?.close();
});

describe('S1: 공용 태블릿에서 PIN으로 1일 신청', () => {
  it("상태 '대기', 잔여 화면에 대기 1일 예약 표시, 원장 대기함에 등장", async () => {
    const s = await h.addStaff('가짜신청');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const before = (await h.call('GET', '/api/leave/me', { cookie })).body.leave;
    const [day] = nextWeekdays(today, 1);
    const r = await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'full' } });
    expect(r.status).toBe(200);
    expect(r.body.request).toMatchObject({ status: 'pending', statusLabel: '승인 대기', channel: 'self', minutes: 480 });
    const me = (await h.call('GET', '/api/leave/me', { cookie })).body;
    expect(me.leave.pending).toEqual({ minutes: 480, text: '1일(8시간)' });
    expect(me.leave.available.minutes).toBe(before.available.minutes - 480);
    expect(me.leave.remaining.minutes).toBe(before.remaining.minutes); // 잔여는 대기분을 빼지 않음(Design ②)
    const inbox = (await h.call('GET', '/api/leave/inbox', { cookie: ownerCookie })).body.pending;
    expect(inbox.find((x: { id: string }) => x.id === r.body.request.id)).toMatchObject({ name: '가짜신청', unitLabel: '종일', overdue: false });
  });

  it('본인 신청은 오늘부터: 오늘(근무일)은 접수, 어제는 거부(2026-11-02 원장님)', async () => {
    const s = await h.addStaff('가짜오늘');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const past = await h.call('POST', '/api/leave/requests', { cookie, body: { date: addDaysIso(today, -1), unit: 'full' } });
    expect(past.status).toBe(400);
    expect(past.body.message).toBe('지난 날짜는 신청할 수 없습니다.');
    // 일요일은 근무하지 않는 날이라 따로 거부된다(토요일은 가능)
    if (new Date(`${today}T00:00:00Z`).getUTCDay() !== 0) {
      const r = await h.call('POST', '/api/leave/requests', { cookie, body: { date: today, unit: 'half_pm' } });
      expect(r.status).toBe(200);
      expect(r.body.request).toMatchObject({ channel: 'self', status: 'pending' });
    }
  });
});

describe('S2: 잔여(대기 포함)보다 많이 신청', () => {
  it('잔여 2일인 직원의 세 번째 날 신청은 접수 단계에서 차단', async () => {
    const s = await h.addStaff('가짜부족', { hire: before(2, 5) }); // 1년 미만: 개근한 달마다 1일 → 2일
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const me = (await h.call('GET', '/api/leave/me', { cookie })).body.leave;
    expect(me.available.minutes).toBe(960);
    const days = nextWeekdays(today, 3);
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: days[0], unit: 'full' } })).status).toBe(200);
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: days[1], unit: 'full' } })).status).toBe(200);
    const third = await h.call('POST', '/api/leave/requests', { cookie, body: { date: days[2], unit: 'full' } });
    expect(third.status).toBe(409);
    expect(third.body.code).toBe('request_rejected');
    expect(third.body.message).toMatch(/신청할 수 없습니다/);
    const n = await h.m.query(`SELECT count(*)::int AS n FROM leave.request WHERE staff_id = $1`, [s.staffId]);
    expect(n.rows[0].n).toBe(2);
  });

  it('같은 날 두 번 신청·일요일 신청은 거부, 토요일은 가능(2026-10-28 원장님)', async () => {
    const s = await h.addStaff('가짜중복');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const [day] = nextWeekdays(today, 1);
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'half_am' } })).status).toBe(200);
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'half_pm' } })).status).toBe(409);
    let sat = addDaysIso(today, 1);
    while (new Date(`${sat}T00:00:00Z`).getUTCDay() !== 0) sat = addDaysIso(sat, 1);
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: sat, unit: 'full' } })).status).toBe(409);
    const s2 = await h.addStaff('가짜토요일');
    const cookie2 = await h.loginStaff(kiosk.cookie, s2.staffId);
    let saturday = addDaysIso(today, 1);
    while (new Date(`${saturday}T00:00:00Z`).getUTCDay() !== 6) saturday = addDaysIso(saturday, 1);
    const ok = await h.call('POST', '/api/leave/requests', { cookie: cookie2, body: { date: saturday, unit: 'full' } });
    expect(ok.status).toBe(200);
    expect(ok.body.request.minutes).toBe(480);
  });
});

describe('S3: 대기 10건 일괄 승인', () => {
  it('10건 모두 승인, 통장에 사용 기록 10건, 감사 기록', async () => {
    const s = await h.addStaff('가짜일괄');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const ids: string[] = [];
    for (const day of nextWeekdays(today, 10)) {
      const r = await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'full' } });
      expect(r.status).toBe(200);
      ids.push(r.body.request.id);
    }
    const audit0 = (await h.m.query(`SELECT count(*)::int AS n FROM ops.audit_log WHERE table_name = 'leave.request' AND operation = 'UPDATE'`)).rows[0].n;
    const r = await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ approved: 10, ledgerEntries: 10 });
    const st = await h.m.query(`SELECT status, decided_by FROM leave.request WHERE id = ANY($1)`, [ids]);
    expect(st.rows.every((x) => x.status === 'approved' && x.decided_by === h.ownerId)).toBe(true);
    const led = await h.m.query(`SELECT count(*)::int AS n, sum(minutes)::int AS m FROM leave.ledger WHERE request_id = ANY($1) AND kind = 'use'`, [ids]);
    expect(led.rows[0]).toEqual({ n: 10, m: -4800 });
    const audit1 = (await h.m.query(`SELECT count(*)::int AS n FROM ops.audit_log WHERE table_name = 'leave.request' AND operation = 'UPDATE'`)).rows[0].n;
    expect(audit1 - audit0).toBe(10);
    // 같은 건을 다시 승인하려 하면 아무것도 바뀌지 않는다
    expect((await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids } })).body.code).toBe('not_pending');
  });

  it('하나라도 문제가 있으면 아무것도 승인하지 않는다(한 트랜잭션)', async () => {
    const s = await h.addStaff('가짜원자', { hire: before(1, 3) }); // 1일
    const [d1, d2] = nextWeekdays(today, 2);
    // 접수 검사를 거치지 않은(예: 잔여가 줄어든 뒤의) 대기 2건
    const ins = (day: string) =>
      h.m.query(`INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by) VALUES ($1, $2, 'full', 480, 'self', $3) RETURNING id`, [s.staffId, day, s.accountId]);
    const ids = [(await ins(d1!)).rows[0].id, (await ins(d2!)).rows[0].id];
    const r = await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids } });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('cannot_approve');
    const st = await h.m.query(`SELECT status FROM leave.request WHERE id = ANY($1)`, [ids]);
    expect(st.rows.every((x) => x.status === 'pending')).toBe(true);
    expect((await h.m.query(`SELECT count(*)::int AS n FROM leave.ledger WHERE staff_id = $1`, [s.staffId])).rows[0].n).toBe(0);
  });
});

describe('S4: 시기변경 요청', () => {
  it("사유 없으면 저장 불가, 사유는 직원 화면에 표시. '거절' 기능은 없다", async () => {
    const s = await h.addStaff('가짜시기');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const [day] = nextWeekdays(today, 1);
    const id = (await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'full' } })).body.request.id;
    expect((await h.call('POST', `/api/leave/requests/${id}/reschedule`, { cookie: ownerCookie, body: { reason: '   ' } })).status).toBe(400);
    expect((await h.call('POST', `/api/leave/requests/${id}/reschedule`, { cookie: ownerCookie, body: {} })).status).toBe(400);
    const ok = await h.call('POST', `/api/leave/requests/${id}/reschedule`, { cookie: ownerCookie, body: { reason: '그날 수술 예약이 몰려 있음(가짜)' } });
    expect(ok.body.request.status).toBe('reschedule_requested');
    const me = (await h.call('GET', '/api/leave/me', { cookie })).body;
    expect(me.requests.find((r: { id: string }) => r.id === id)).toMatchObject({ statusLabel: '시기변경 요청', reschedule_reason: '그날 수술 예약이 몰려 있음(가짜)' });
    expect((await h.call('POST', `/api/leave/requests/${id}/reject`, { cookie: ownerCookie, body: {} })).status).toBe(404);
  });
});

describe('S5: 직원 취소', () => {
  it('대기 건은 직원이 취소, 승인 건은 직원 취소 불가(원장만, 통장 정정)', async () => {
    const s = await h.addStaff('가짜취소');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const [d1, d2] = nextWeekdays(today, 2);
    const a = (await h.call('POST', '/api/leave/requests', { cookie, body: { date: d1, unit: 'full' } })).body.request.id;
    const b = (await h.call('POST', '/api/leave/requests', { cookie, body: { date: d2, unit: 'full' } })).body.request.id;
    expect((await h.call('POST', `/api/leave/requests/${a}/cancel`, { cookie, body: {} })).body.status).toBe('cancelled_by_staff');
    await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids: [b] } });
    const denied = await h.call('POST', `/api/leave/requests/${b}/cancel`, { cookie, body: {} });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe('approved_owner_only');
    const before = (await h.call('GET', '/api/leave/me', { cookie })).body.leave.remaining.minutes;
    const byOwner = await h.call('POST', `/api/leave/requests/${b}/cancel`, { cookie: ownerCookie, body: { reason: '가짜 사유: 시험' } });
    expect(byOwner.body).toMatchObject({ status: 'cancelled_by_owner', ledgerCorrections: 1 });
    const sum = await h.m.query(`SELECT sum(minutes)::int AS m FROM leave.ledger WHERE request_id = $1`, [b]);
    expect(sum.rows[0].m).toBe(0); // 사용 −480 + 정정 +480 (지우지 않고 더함)
    expect((await h.call('GET', '/api/leave/me', { cookie })).body.leave.remaining.minutes).toBe(before + 480);
  });
});

describe('S6: 당일 병가 대리 신청 — 중간관리자(데스크 자리 개인 로그인)만, 데스크 공용 계정은 불가(2026-11-26 Q1)', () => {
  it("중간관리자: 오늘 날짜도 가능, '대리' 표시, 신청자(본인 계정)·기기·대상자 기록 / 데스크 공용 계정: 403", async () => {
    const target = await h.addStaff('가짜병가');
    const deskStaff = await h.addStaff('가짜데스크직원', { desk: true });
    await h.m.query(`UPDATE core.staff SET can_request_leave_for_others = true WHERE id = $1`, [deskStaff.staffId]);
    const desk = await h.device('desk');
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const day = weekday >= 1 && weekday <= 5 ? today : nextWeekdays(today, 1)[0];
    // 데스크 공용 계정(플래그가 켜진 사람의 계정이어도): 대리·다른 직원 연차 상세·보상반차 모두 403(500 아님)
    const deskCookie = await h.loginDesk(desk.cookie);
    const denied = await h.call('POST', '/api/leave/requests', { cookie: deskCookie, body: { staffId: target.staffId, date: day, unit: 'full' } });
    expect(denied.status).toBe(403);
    expect((await h.call('GET', `/api/leave/staff/${target.staffId}`, { cookie: deskCookie })).status).toBe(403);
    expect((await h.call('POST', '/api/compensatory', { cookie: deskCookie, body: { staffId: target.staffId, day } })).status).toBe(403);
    // 데스크 본인 신청도 직원과 같이 오늘부터: 지난 날짜는 거부
    expect((await h.call('POST', '/api/leave/requests', { cookie: deskCookie, body: { date: addDaysIso(today, -1), unit: 'full' } })).status).toBe(400);
    // 같은 데스크 PC 에서 그 사람이 개인 PIN 으로 로그인하면 중간관리자
    const cookie = await h.loginStaff(desk.cookie, deskStaff.staffId);
    const r = await h.call('POST', '/api/leave/requests', { cookie, body: { staffId: target.staffId, date: day, unit: 'full', memo: '아파서 못 나옴(대리)' } });
    expect(r.status).toBe(200);
    expect(r.body.request).toMatchObject({ channel: 'desk_proxy', channelLabel: '대리', status: 'pending' });
    const row = await h.m.query(`SELECT staff_id, requested_by, requested_device FROM leave.request WHERE id = $1`, [r.body.request.id]);
    expect(row.rows[0]).toEqual({ staff_id: target.staffId, requested_by: deskStaff.accountId, requested_device: desk.id });
    // 승인은 원장만
    expect((await h.call('POST', '/api/leave/approve', { cookie, body: { ids: [r.body.request.id] } })).status).toBe(403);
  });
});

describe('S7: 3일 넘게 처리하지 않은 신청', () => {
  it('원장 홈 경고', async () => {
    const s = await h.addStaff('가짜오래');
    const [day] = nextWeekdays(today, 3).slice(-1);
    await h.m.query(
      `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by, requested_at) VALUES ($1, $2, 'full', 480, 'self', $3, now() - interval '4 days')`,
      [s.staffId, day, s.accountId],
    );
    const home = (await h.call('GET', '/api/owner/home', { cookie: ownerCookie })).body;
    expect(home.warnings.find((w: { code: string }) => w.code === 'pending_overdue')).toMatchObject({ level: 'yellow', count: 1 });
    expect(home.pending.overdue[0].name).toBe('가짜오래');
  });
});

describe('잔여 연차 상세는 본인만', () => {
  it('직원은 자기 staffId는 열고 다른 staffId는 403', async () => {
    const self = await h.addStaff('가짜잔여본인');
    const other = await h.addStaff('가짜잔여동료');
    const cookie = await h.loginStaff(kiosk.cookie, self.staffId);
    expect((await h.call('GET', `/api/leave/staff/${self.staffId}`, { cookie })).status).toBe(200);
    const denied = await h.call('GET', `/api/leave/staff/${other.staffId}`, { cookie });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('forbidden');
  });
});

describe('P8: 직원은 다른 직원 연차를 볼 수 없다', () => {
  it('서버가 거부(경로 검사 + DB 행 수준 보안)', async () => {
    const a = await h.addStaff('가짜본인');
    const b = await h.addStaff('가짜동료');
    const cookie = await h.loginStaff(kiosk.cookie, a.staffId);
    expect((await h.call('GET', `/api/leave/staff/${b.staffId}`, { cookie })).status).toBe(403);
    expect((await h.call('GET', `/api/staff/${b.staffId}`, { cookie })).status).toBe(404);
    const list = (await h.call('GET', '/api/leave/requests', { cookie })).body.requests;
    expect(list.every((r: { staff_id: string }) => r.staff_id === a.staffId)).toBe(true);
    // 동료 연차 달력: 이름·날짜·종일/반차·상태만
    const cal = (await h.call('GET', `/api/leave/calendar?from=${today}&to=${addDaysIso(today, 30)}`, { cookie })).body.days;
    // 사유·신청자는 없다. 본인 칩 판별용 staffId·mine 만 더해졌다(PR-2)
    const keys = new Set(cal.flatMap((x: Record<string, unknown>) => Object.keys(x)));
    for (const k of keys) expect(['leave_date', 'name', 'overlap_exempt', 'status', 'unit', 'staff_id', 'staffId', 'mine', 'proxyLabel']).toContain(k);
    expect(cal.filter((x: { mine: boolean; staffId: string }) => x.mine).every((x: { staffId: string }) => x.staffId === a.staffId)).toBe(true);
  });
});

describe('2026-10-24 원장님: 신청 즉시 동료 달력에 신청 중으로, 사유는 비공개', () => {
  it('다른 직원에게 신청 중이 보이고, 응답에 사유가 없으며, 시기변경 요청·취소 건은 사라진다', async () => {
    const a = await h.addStaff('가짜보는이');
    const b = await h.addStaff('가짜신청이');
    const cookieB = await h.loginStaff(kiosk.cookie, b.staffId);
    const days = nextWeekdays(today, 12).slice(-3);
    const secret = '가짜-비공개-사유-7731';
    const ids: string[] = [];
    for (const [i, day] of days.entries()) {
      const r = await h.call('POST', '/api/leave/requests', { cookie: cookieB, body: { date: day, unit: i === 1 ? 'half_am' : 'full', memo: secret } });
      expect(r.status).toBe(200);
      ids.push(r.body.request.id);
    }
    const cookieA = await h.loginStaff(kiosk.cookie, a.staffId);
    const range = `from=${days[0]}&to=${days[2]}`;
    const res = await h.call('GET', `/api/leave/calendar?${range}`, { cookie: cookieA });
    const mine = res.body.days.filter((d: { name: string }) => d.name === '가짜신청이');
    const base = { name: '가짜신청이', status: 'pending', overlap_exempt: false, staff_id: b.staffId, staffId: b.staffId, mine: false };
    expect(mine).toEqual([
      { ...base, leave_date: days[0], unit: 'full' },
      { ...base, leave_date: days[1], unit: 'half_am' },
      { ...base, leave_date: days[2], unit: 'full' },
    ]);
    expect(JSON.stringify(res.body)).not.toContain(secret);
    // 본인은 자기 신청 목록에서 사유를 본다
    const own = (await h.call('GET', '/api/leave/me', { cookie: cookieB })).body.requests;
    expect(own.find((r: { id: string }) => r.id === ids[0]).memo).toBe(secret);
    // 원장 시기변경 요청(거절 대신) · 본인 취소 → 달력에서 사라짐
    expect((await h.call('POST', `/api/leave/requests/${ids[0]}/reschedule`, { cookie: ownerCookie, body: { reason: '가짜 사유' } })).status).toBe(200);
    expect((await h.call('POST', `/api/leave/requests/${ids[2]}/cancel`, { cookie: cookieB })).status).toBe(200);
    const after = (await h.call('GET', `/api/leave/calendar?${range}`, { cookie: cookieA })).body.days.filter((d: { name: string }) => d.name === '가짜신청이');
    expect(after).toEqual([{ ...base, leave_date: days[1], unit: 'half_am' }]);
  });
});

describe('승인 대기함은 원장만(2026-11-26 정리: 데스크·직원 화면의 승인 대기 보기 제거, 결정 2 대체)', () => {
  it('데스크·직원·알바 403, 직원 달력·목록에는 사유 없음', async () => {
    const s = await h.addStaff('가짜사유신청');
    const peer = await h.addStaff('가짜일반직원');
    const pt = await h.addStaff('가짜알바', { minutes: [360, 360, 0, 0, 0, 0, 0], breaks: [30, 30, 0, 0, 0, 0, 0] });
    if ((await h.m.query(`SELECT 1 FROM core.account WHERE role = 'desk' AND disabled_at IS NULL`)).rowCount === 0) await h.addStaff('가짜데스크2', { desk: true });
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const secret = '가짜-치과-정기검진-5520';
    const [day] = nextWeekdays(today, 9).slice(-1);
    const r = await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'half_am', memo: secret } });
    expect(r.status).toBe(200);

    const desk = await h.device('desk');
    const deskCookie = await h.loginDesk(desk.cookie);
    expect((await h.call('GET', '/api/leave/inbox', { cookie: deskCookie })).status).toBe(403);
    expect(JSON.stringify((await h.call('GET', '/api/leave/requests', { cookie: deskCookie })).body)).not.toContain(secret);
    expect((await h.call('POST', '/api/leave/approve', { cookie: deskCookie, body: { ids: [r.body.request.id] } })).status).toBe(403);
    expect((await h.call('POST', `/api/leave/requests/${r.body.request.id}/reschedule`, { cookie: deskCookie, body: { reason: '가짜' } })).status).toBe(403);
    const inbox = await h.call('GET', '/api/leave/inbox', { cookie: ownerCookie });
    expect(inbox.body.pending.find((x: { id: string }) => x.id === r.body.request.id)).toMatchObject({ name: '가짜사유신청', memo: secret, unitLabel: '오전 반차' });

    for (const who of [peer, pt]) {
      const c = await h.loginStaff(kiosk.cookie, who.staffId);
      expect((await h.call('GET', '/api/leave/inbox', { cookie: c })).status).toBe(403);
      const cal = await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie: c });
      expect(cal.body.days.some((x: { name: string }) => x.name === '가짜사유신청')).toBe(true);
      expect(JSON.stringify(cal.body)).not.toContain(secret);
      expect(JSON.stringify((await h.call('GET', '/api/leave/requests', { cookie: c })).body)).not.toContain(secret);
    }
  });
});

describe('2026-10-24 원장님: 같은 날 2명 이상이면 안내(막지 않음), 기준 인원은 원장이 바꿀 수 있음', () => {
  it('달력 응답에 기준 인원(기본 2), 같은 날 두 번째 신청도 그대로 접수, 원장만 기준을 바꾼다', async () => {
    const a = await h.addStaff('가짜안내일');
    const b = await h.addStaff('가짜안내이');
    const day = nextWeekdays(today, 14).at(-1)!;
    const cal = async (cookie: string) => (await h.call('GET', `/api/leave/calendar?from=${day}&to=${day}`, { cookie })).body;
    const cookieA = await h.loginStaff(kiosk.cookie, a.staffId);
    expect((await h.call('POST', '/api/leave/requests', { cookie: cookieA, body: { date: day, unit: 'full' } })).status).toBe(200);
    const cookieB = await h.loginStaff(kiosk.cookie, b.staffId);
    expect((await cal(cookieB)).noticeThreshold).toBe(2);
    // 반차도 센다. 안내일 뿐 막지 않는다
    expect((await h.call('POST', '/api/leave/requests', { cookie: cookieB, body: { date: day, unit: 'half_pm' } })).status).toBe(200);
    expect((await cal(ownerCookie)).days.filter((x: { name: string }) => x.name.startsWith('가짜안내'))).toHaveLength(2);
    // 승인도 막지 않는다
    const ids = (await h.call('GET', '/api/leave/inbox', { cookie: ownerCookie })).body.pending.filter((x: { name: string }) => x.name.startsWith('가짜안내')).map((x: { id: string }) => x.id);
    expect((await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids } })).status).toBe(200);
    // 기준 인원: 원장만, 2~20
    expect((await h.call('PUT', '/api/settings/leave_overlap_notice_threshold', { cookie: cookieB, body: { value: 3 } })).status).toBe(403);
    expect((await h.call('PUT', '/api/settings/leave_overlap_notice_threshold', { cookie: ownerCookie, body: { value: 1 } })).status).toBe(400);
    expect((await h.call('PUT', '/api/settings/leave_overlap_notice_threshold', { cookie: ownerCookie, body: { value: 3 } })).status).toBe(200);
    expect((await cal(cookieB)).noticeThreshold).toBe(3);
    expect((await h.call('PUT', '/api/settings/leave_overlap_notice_threshold', { cookie: ownerCookie, body: { value: 2 } })).status).toBe(200);
  });
});

describe('2026-10-24 원장님 결정 4: 연차 단위는 종일·반차(오전/오후)까지만', () => {
  it('반반차·시간 단위 같은 다른 단위는 접수 거부', async () => {
    const s = await h.addStaff('가짜단위');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    const [day] = nextWeekdays(today, 8).slice(-1);
    for (const unit of ['quarter', 'quarter_am', 'hour', 'hours', '2h', 'half']) {
      expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit } })).status).toBe(400);
    }
    expect((await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'half_pm' } })).status).toBe(200);
    // DB도 세 단위만 받는다
    const c = await h.m.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'leave.request'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%unit%'`);
    expect(c.rows.map((r: { def: string }) => r.def).join(' ')).toMatch(/full.*half_am.*half_pm/);
    expect(c.rows.map((r: { def: string }) => r.def).join(' ')).not.toMatch(/quarter|hour/);
  });
});

describe('2026-10-24 원장님 결정 5: 알바 비례 연차는 계산만, 원장님이 말하기 전까지 직원·데스크에는 숨김', () => {
  it('설정 꺼짐: 알바 본인·데스크 화면엔 미표시, 신청 불가 / 원장만 미리 계산(통장에 쓰지 않음), 15시간 미만은 없음, 정규직은 그대로', async () => {
    const pt24 = await h.addStaff('가짜알바24', { hire: before(14), minutes: [360, 360, 360, 360, 0, 0, 0], breaks: [30, 30, 30, 30, 0, 0, 0] });
    const pt12 = await h.addStaff('가짜알바12', { hire: before(14), minutes: [0, 360, 0, 360, 0, 0, 0], breaks: [0, 30, 0, 30, 0, 0, 0] });
    const reg = await h.addStaff('가짜정규');
    expect((await h.m.query(`SELECT value FROM core.setting WHERE key = 'parttime_leave_enabled'`)).rows[0].value).toBe(false);

    // 알바 본인: 연차 미표시 · 신청 불가 · 미리 계산 주소 거부
    const c = await h.loginStaff(kiosk.cookie, pt24.staffId);
    const me = (await h.call('GET', '/api/leave/me', { cookie: c })).body.leave;
    expect(me.leaveStatus).toBe('parttime_disabled');
    expect(me.remaining).toBeUndefined();
    const [day] = nextWeekdays(today, 10).slice(-1);
    expect((await h.call('POST', '/api/leave/requests', { cookie: c, body: { date: day, unit: 'full' } })).status).toBeGreaterThanOrEqual(400);
    expect((await h.call('GET', `/api/leave/staff/${pt24.staffId}/parttime-preview`, { cookie: c })).status).toBe(403);
    // 데스크: 알바 연차는 미표시, 미리 계산 주소 거부
    const desk = await h.device('desk');
    if ((await h.m.query(`SELECT 1 FROM core.account WHERE role = 'desk' AND disabled_at IS NULL`)).rowCount === 0) await h.addStaff('가짜데스크3', { desk: true });
    const deskCookie = await h.loginDesk(desk.cookie);
    // 데스크 공용 계정은 다른 직원 연차 상세를 열지 못한다(PR-2)
    expect((await h.call('GET', `/api/leave/staff/${pt24.staffId}`, { cookie: deskCookie })).status).toBe(403);
    expect((await h.call('GET', `/api/leave/staff/${pt24.staffId}/parttime-preview`, { cookie: deskCookie })).status).toBe(403);

    // 원장: 주 24시간 알바는 비례 연차가 계산되어 보인다(원장님만)
    const p24 = await h.call('GET', `/api/leave/staff/${pt24.staffId}/parttime-preview`, { cookie: ownerCookie });
    expect(p24.status).toBe(200);
    expect(p24.body).toMatchObject({ applies: true, enabled: false, hiddenFromStaff: true, leave: { leaveStatus: 'active' } });
    expect(p24.body.leave.remaining.minutes).toBeGreaterThan(0);
    // 주 15시간 미만(12시간)은 연차 없음
    const p12 = (await h.call('GET', `/api/leave/staff/${pt12.staffId}/parttime-preview`, { cookie: ownerCookie })).body;
    expect(p12.applies).toBe(true);
    expect(p12.leave.remaining.minutes).toBe(0);
    expect(p12.leave.events.filter((e: { kind: string }) => e.kind !== 'use')).toEqual([]);
    // 정규직은 대상 아님(계산 바뀌지 않음)
    expect((await h.call('GET', `/api/leave/staff/${reg.staffId}/parttime-preview`, { cookie: ownerCookie })).body).toEqual({ applies: false, enabled: false });
    // 미리 계산은 통장에 아무것도 쓰지 않는다
    expect((await h.m.query(`SELECT count(*)::int AS n FROM leave.ledger WHERE staff_id = ANY($1)`, [[pt24.staffId, pt12.staffId]])).rows[0].n).toBe(0);
  });
});

describe('제62조 병원 휴무일 일괄 차감', () => {
  let day: string;
  beforeAll(() => {
    day = nextWeekdays(today, 6)[5]!;
  });

  it('S8: 합의서 미등록이면 진행 전 경고·확인 요구, 확인하면 진행하고 그 사실을 기록', async () => {
    const s = await h.addStaff('가짜무합의');
    const warn = await h.call('POST', '/api/art62/apply', { cookie: ownerCookie, body: { day } });
    expect(warn.status).toBe(409);
    expect(warn.body).toMatchObject({ code: 'agreement_missing', details: { needsConfirm: true } });
    expect((await h.m.query(`SELECT count(*)::int AS n FROM leave.request WHERE leave_date = $1 AND staff_id = $2`, [day, s.staffId])).rows[0].n).toBe(0);
    const ok = await h.call('POST', '/api/art62/apply', { cookie: ownerCookie, body: { day, confirmWithoutAgreement: true } });
    expect(ok.status).toBe(200);
    expect(ok.body.withoutAgreement).toBe(true);
    const r = await h.m.query(`SELECT channel, status, art62_without_agreement, agreement_id FROM leave.request WHERE staff_id = $1 AND leave_date = $2`, [s.staffId, day]);
    expect(r.rows[0]).toEqual({ channel: 'art62_bulk', status: 'approved', art62_without_agreement: true, agreement_id: null });
    const home = (await h.call('GET', '/api/owner/home', { cookie: ownerCookie })).body;
    expect(home.warnings.some((w: { code: string }) => w.code === 'art62_no_agreement')).toBe(true);
  });

  it('S9·S16: 합의서 등록됨 → 정상 차감(사용 기록에 합의서 연결), 연차 부족자는 차감 없이 유급 휴무', async () => {
    const day2 = nextWeekdays(day, 1)[0]!;
    const full = await h.addStaff('가짜충분');
    // 잔여 0·2일은 오늘 기준. 다음 발생은 약 한 달 뒤라 차감일(day2)보다 늦다.
    const zero = await h.addStaff('가짜잔여영', { hire: before(1, 3) }); // 1일 발생
    const fresh = await h.addStaff('가짜신입', { hire: addDaysIso(day2, -20) }); // 차감일에도 한 달 미만 → 발생 없음
    const twoMonths = await h.addStaff('가짜두달', { hire: before(2, 3) }); // 2일 발생 → 차감 가능
    // 잔여 0 만들기: 1일을 미리 승인
    const zc = await h.loginStaff(kiosk.cookie, zero.staffId);
    const zid = (await h.call('POST', '/api/leave/requests', { cookie: zc, body: { date: nextWeekdays(today, 1)[0], unit: 'full' } })).body.request.id;
    await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids: [zid] } });

    const ag = await h.call('POST', '/api/art62/agreements', {
      cookie: ownerCookie,
      body: {
        agreementNo: '2026-합의-01(가짜)',
        agreedOn: today,
        workerRepName: '가짜대표',
        validFrom: today,
        validTo: addDaysIso(today, 365),
        targetDescription: '징검다리 휴무일(가짜)',
        originalLocation: '원장실 금고(가짜)',
      },
    });
    expect(ag.status).toBe(200);
    const r = await h.call('POST', '/api/art62/apply', { cookie: ownerCookie, body: { day: day2, agreementId: ag.body.agreement.id } });
    expect(r.status).toBe(200);
    // 그날 이미 연차를 낸 직원(앞 시험의 직원)은 건너뛰고 이유를 알려 준다
    expect(r.body.skipped.every((x: { reason: string }) => /이미|근무일/.test(x.reason))).toBe(true);
    const deductedIds = r.body.deducted.map((x: { staffId: string }) => x.staffId);
    expect(deductedIds).toEqual(expect.arrayContaining([full.staffId, twoMonths.staffId]));
    const off = Object.fromEntries(r.body.paidOff.map((x: { staffId: string; reason: string }) => [x.staffId, x.reason]));
    expect(off).toMatchObject({ [zero.staffId]: 'insufficient_balance', [fresh.staffId]: 'no_leave_entitlement' });
    expect(r.body.paidOff[0].label).toContain('유급 휴무(합의서 제5조, 통상임금 100%)');

    // S9: 차감된 사용 기록마다 합의서 연결
    const led = await h.m.query(`SELECT staff_id, agreement_id, minutes FROM leave.ledger WHERE kind = 'use' AND effective_date = $1 AND staff_id = ANY($2)`, [day2, deductedIds]);
    expect(led.rows.length).toBe(deductedIds.length);
    expect(led.rows.every((x) => x.agreement_id === ag.body.agreement.id && x.minutes === -480)).toBe(true);
    // S16: 부족자는 통장 차감·결근·무급 기록이 없다
    for (const p of [zero, fresh]) {
      expect((await h.m.query(`SELECT count(*)::int AS n FROM leave.ledger WHERE staff_id = $1 AND effective_date = $2`, [p.staffId, day2])).rows[0].n).toBe(0);
      expect((await h.m.query(`SELECT count(*)::int AS n FROM leave.attendance_exception WHERE staff_id = $1`, [p.staffId])).rows[0].n).toBe(0);
    }
    const list = await h.call('GET', `/api/art62/paid-off?day=${day2}`, { cookie: ownerCookie });
    expect(list.body.paidOff.map((x: { staff_id: string }) => x.staff_id)).toEqual(expect.arrayContaining([zero.staffId, fresh.staffId]));
    expect(list.body.paidOff).toHaveLength(r.body.paidOff.length);
    // 같은 날 다시 실행해도 중복 차감 없음
    const again = await h.call('POST', '/api/art62/apply', { cookie: ownerCookie, body: { day: day2, agreementId: ag.body.agreement.id } });
    expect(again.body.deducted).toHaveLength(0);
  });

  it('합의서 유효 기간 밖의 날짜는 거부', async () => {
    const ag = await h.call('POST', '/api/art62/agreements', {
      cookie: ownerCookie,
      body: { agreementNo: '2020-지난합의(가짜)', agreedOn: '2020-01-01', workerRepName: '가짜', validFrom: '2020-01-01', validTo: '2020-12-31', targetDescription: '가짜', originalLocation: '가짜' },
    });
    const r = await h.call('POST', '/api/art62/apply', { cookie: ownerCookie, body: { day: nextWeekdays(day, 3)[2], agreementId: ag.body.agreement.id } });
    expect(r.body.code).toBe('agreement_not_valid');
  });
});
