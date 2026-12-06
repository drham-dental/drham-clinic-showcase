// 리뷰 수정 1차 PR-3: 연차 표시 단일 원천 + 통장 대조(정정 기록) + 휴일 원천 통합. 가짜 직원만(김하나·이두리·박세나).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { runAccrual } from '../src/services/accrual.ts';
import { loadCompFacts } from '../src/services/compensatory.ts';
import { loadCalendar } from '../src/services/leave.ts';
import { loadWindowMarks } from '../src/services/leaveSync.ts';
import { leaveSummary } from '../src/services/reconcile.ts';
import { addDaysIso, nextWeekdays, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
const today = () => seoulToday(h.clock());
const ledger = async (staffId: string) =>
  (await h.m.query(`SELECT id, entry_key, kind, minutes, reverses_id FROM leave.ledger WHERE staff_id = $1 ORDER BY id`, [staffId])).rows as {
    id: string; entry_key: string; kind: string; minutes: number; reverses_id: string | null;
  }[];
const ledgerSum = async (staffId: string) => (await ledger(staffId)).reduce((t, r) => t + r.minutes, 0);
const accrue = () => runAccrual(h.appDb, d(today()), { logKey: h.config.secrets.SESSION_SECRET });

beforeAll(async () => {
  h = await setup();
  owner = await h.loginOwner((await h.device('owner')).cookie);
});
afterAll(async () => {
  await h?.close();
});

describe('통장 대조', () => {
  it('지난 결근을 소급 입력하면 정정 기록이 생기고 화면 잔여 = 통장 합계', async () => {
    // 입사 5개월 전후(1년 미만 — 월 개근 발생)
    const hire = addDaysIso(today(), -160);
    const s = await h.addStaff('김하나', { hire });
    await accrue();
    const before = await ledger(s.staffId);
    const monthly = before.filter((r) => r.kind === 'grant_monthly');
    expect(monthly.length).toBeGreaterThanOrEqual(4);
    // 두 번째 달 한가운데 평일 하루 결근
    const absent = nextWeekdays(addDaysIso(hire, 40), 1)[0]!;
    const r = await h.call('POST', `/api/staff/${s.staffId}/exceptions`, { cookie: owner, body: { start: absent, end: absent, kind: 'absence' } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.reconciled.reversed).toBeGreaterThanOrEqual(1);
    const after = await ledger(s.staffId);
    // 지우지 않고 정정 기록(reverses_id)만 더했다
    expect(after.slice(0, before.length)).toEqual(before);
    const corrections = after.filter((x) => x.kind === 'correction' && x.reverses_id);
    expect(corrections.length).toBe(r.body.reconciled.reversed);
    for (const c of corrections) {
      const target = after.find((x) => String(x.id) === String(c.reverses_id))!;
      expect(c.minutes).toBe(-target.minutes);
    }
    const view = await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie: owner });
    expect(view.body.ledger).toEqual({ sumMinutes: await ledgerSum(s.staffId), matches: true });
    expect(view.body.leave.remaining.minutes).toBe(await ledgerSum(s.staffId));
    expect(await ledgerSum(s.staffId)).toBeLessThan(before.reduce((t, x) => t + x.minutes, 0));
  });

  it('대조를 두 번 돌려도 추가 기록이 없다(멱등)', async () => {
    const s = await h.addStaff('이두리', { hire: addDaysIso(today(), -500) });
    await accrue();
    const n1 = (await ledger(s.staffId)).length;
    const again = await accrue();
    expect(again.ok).toBe(true);
    expect((await ledger(s.staffId)).length).toBe(n1);
    expect(again.inserted).toBe(0);
  });

  it('같은 기록을 두 번 정정하려 하면 DB가 거부한다(UNIQUE reverses_id)', async () => {
    const s = await h.addStaff('박세나');
    await accrue();
    const row = (await ledger(s.staffId)).find((x) => x.kind.startsWith('grant'))!;
    const ins = (key: string) =>
      h.m.query(`INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, reverses_id, explanation) VALUES ($1, $2, 'correction', now()::date, $3, $4, '가짜 정정')`, [
        s.staffId, key, -row.minutes, row.id,
      ]);
    await ins('perm-fix-1');
    await expect(ins('perm-fix-2')).rejects.toThrow(/ledger_reverses_once|duplicate key/);
  });
});

describe('휴일 원천 통합', () => {
  it('승인 연차가 있는 날을 임시공휴일로 바꾸면 차감이 정정되고, 보상반차 판단도 같은 휴일을 본다', async () => {
    const s = await h.addStaff('최다온', { hire: addDaysIso(today(), -700) });
    await accrue();
    // 공휴일이 없는 미래 평일
    const holidays = new Set((await h.m.query(`SELECT day::text AS day FROM core.closed_day`)).rows.map((x: { day: string }) => x.day));
    const day = nextWeekdays(addDaysIso(today(), 30), 40).find((x) => !holidays.has(x))!;
    const made = await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: s.staffId, date: day, unit: 'full' } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const withLeave = await ledgerSum(s.staffId);
    const add = await h.call('POST', '/api/holidays', { cookie: owner, body: { day, name: '가짜 임시공휴일' } });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    expect(add.body.reconciled.reversed).toBeGreaterThanOrEqual(1);
    // 휴일에는 연차를 쓰지 않으므로 사용 기록이 되돌아가 통장이 그만큼 늘었다
    expect(await ledgerSum(s.staffId)).toBe(withLeave + 480);
    const view = await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie: owner });
    expect(view.body.ledger.matches).toBe(true);
    // 연차 계산과 보상반차 판단이 같은 휴일 원천을 본다
    await inTx(h.appDb, { role: 'r_owner' }, async (trx) => {
      const cal = await loadCalendar(trx);
      expect(cal.nonWorkingDays.has(day)).toBe(true);
      const facts = await loadCompFacts(trx, s.staffId, day);
      expect(facts.holidays).toContain(day);
    });
    // 지우면 다시 차감
    const del = await h.call('DELETE', `/api/holidays/${day}`, { cookie: owner });
    expect(del.status).toBe(200);
    expect(await ledgerSum(s.staffId)).toBe(withLeave);
  });
});

describe('한 직원의 표시 수치가 어디서나 같다', () => {
  it('연차상세·원장 승인 대기함·통장 합계·덴트웹 표시가 같은 값', async () => {
    const s = await h.addStaff('한바다', { hire: addDaysIso(today(), -900) });
    await accrue();
    const [d1, d2] = nextWeekdays(addDaysIso(today(), 60), 2) as [string, string];
    expect((await h.call('POST', '/api/leave/owner-entries', { cookie: owner, body: { staffId: s.staffId, date: d1, unit: 'full' } })).status).toBe(200);
    const station = await h.device('station');
    const staffCookie = await h.loginStaff(station.cookie, s.staffId);
    const req = await h.call('POST', '/api/leave/requests', { cookie: staffCookie, body: { date: d2, unit: 'half_am' } });
    expect(req.status).toBe(200);
    const detail = (await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie: owner })).body;
    const me = (await h.call('GET', '/api/leave/me', { cookie: staffCookie })).body;
    const inbox = (await h.call('GET', '/api/leave/inbox', { cookie: owner })).body.pending.find((p: { id: string }) => p.id === req.body.request.id);
    const summary = await inTx(h.appDb, { role: 'r_owner' }, (trx) => leaveSummary(trx, s.staffId, d(today())));
    const remaining = detail.leave.remaining.minutes;
    expect(me.leave.remaining.minutes).toBe(remaining);
    expect(inbox.staffLeave.remaining.minutes).toBe(remaining);
    expect(summary.view.remaining?.minutes).toBe(remaining);
    expect(await ledgerSum(s.staffId)).toBe(remaining);
    expect(detail.ledger.matches).toBe(true);
    // 덴트웹 표시(desired.json 원천)와 달력이 같은 날짜를 본다
    const marks = await inTx(h.appDb, { role: 'r_owner' }, (trx) => loadWindowMarks(trx, { start: today(), end: null }));
    const mine = marks.filter((m) => m.staff_name === '한바다').map((m) => m.date).sort();
    const cal = (await h.call('GET', `/api/leave/calendar?from=${today()}&to=${addDaysIso(today(), 120)}`, { cookie: owner })).body.days
      .filter((x: { name: string; unit: string }) => x.name === '한바다' && x.unit !== 'comp_am')
      .map((x: { leave_date: string }) => x.leave_date)
      .sort();
    expect(mine.length).toBeGreaterThan(0);
    for (const m of mine) expect(cal).toContain(m);
  });

  it('원장 홈: 통장과 계산이 어긋나면 경고 한 줄, 대조하면 사라진다', async () => {
    const s = await h.addStaff('윤가람', { hire: addDaysIso(today(), -400) });
    await accrue();
    const warn = async () => ((await h.call('GET', '/api/owner/home', { cookie: owner })).body.warnings as { code: string; message: string }[]).find((w) => w.code === 'ledger_mismatch');
    expect(await warn()).toBeUndefined();
    // 계산 밖에서 통장을 건드린 상황(옛 판의 '없는 키만 추가'로 남은 차이)을 흉내
    await h.m.query(`INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, expires_on, explanation) VALUES ($1, 'stale-grant-test', 'grant_monthly', now()::date, 480, now()::date + 300, '가짜 옛 기록')`, [s.staffId]);
    expect((await warn())?.message).toMatch(/윤가람/);
    await accrue();
    expect(await warn()).toBeUndefined();
    const rows = await ledger(s.staffId);
    expect(rows.some((r) => r.entry_key === 'stale-grant-test|fix')).toBe(true);
  });
});
