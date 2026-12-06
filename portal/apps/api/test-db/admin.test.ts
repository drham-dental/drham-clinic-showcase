// 직원 명부(4.8)·설정(4.9)·내보내기(4.10)·매일 발생 작업(4.11)·운영 API(4.12): P7, P15 정산, S10, S15, 데스크 운영 거부.
import { inflateRawSync } from 'node:zlib';
import { readdir } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, computeLeave, d } from '@dental/engine';
import { inTx } from '../src/db/index.ts';
import { runAccrual } from '../src/services/accrual.ts';
import { loadLeaveInput } from '../src/services/leave.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;
let kiosk: { id: string; cookie: string };

/** xlsx(zip) 안의 파일 목록과 내용 */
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

beforeAll(async () => {
  h = await setup();
  const owner = await h.device('owner');
  ownerCookie = await h.loginOwner(owner.cookie);
  await h.addStaff('가짜데스크', { desk: true });
  const desk = await h.device('desk');
  deskCookie = await h.loginDesk(desk.cookie);
  kiosk = await h.device('kiosk');
});
afterAll(async () => {
  await h?.close();
});

describe('직원 명부', () => {
  it('등록: 무작위 초기 PIN과 QR 카드 토큰을 한 번만 보여 주고, 바로 PIN 로그인·카드 출퇴근이 된다', async () => {
    const r = await h.call('POST', '/api/staff', {
      cookie: ownerCookie,
      body: {
        name: '가짜신규',
        jobTitle: '치과위생사',
        hireDate: '2025-05-12',
        phone: '010-1111-2222',
        private: { gender: 'female', birthDate: '1998-02-03', address: '가상시 가상로 9 (가짜)' },
        term: { employmentType: 'regular', dailyMinutes: [480, 480, 480, 480, 480, 0, 0], dailyBreakMinutes: [60, 60, 60, 60, 60, 0, 0] },
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.initialPin).toMatch(/^\d{4}$/);
    const id = r.body.staff.id;
    const stored = await h.m.query(`SELECT pin_hash, pin_is_initial FROM core.account WHERE staff_id = $1`, [id]);
    expect(stored.rows[0].pin_hash).toMatch(/^\$argon2id\$/);
    expect(stored.rows[0].pin_hash).not.toContain(r.body.initialPin);
    await h.loginStaff(kiosk.cookie, id, r.body.initialPin);
    const scan = await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token: r.body.cardToken } });
    expect(scan.body).toMatchObject({ result: 'recorded', name: '가짜신규' });
    // 카드 재발급: 이전 카드 무효(Q18)
    const re = await h.call('POST', `/api/staff/${id}/card`, { cookie: ownerCookie, body: { reason: '분실', note: '가짜' } });
    expect(re.body.cardToken).not.toBe(r.body.cardToken);
    // Q18 결정: 재발급 이력(이전 카드 무효 사유·시각, 새 카드가 대신하는 카드)
    const cards = (await h.call('GET', `/api/staff/${id}`, { cookie: ownerCookie })).body.cards;
    const [now, prev] = cards;
    expect(prev).toMatchObject({ revoke_reason: '분실: 가짜', replaces_id: null });
    expect(prev.revoked_at).not.toBeNull();
    expect(now).toMatchObject({ revoked_at: null, replaces_id: prev.id, issued_by: h.ownerId });
    expect(re.body.replacedCardId).toBe(prev.id);
    expect((await h.call('POST', `/api/staff/${id}/card`, { cookie: ownerCookie, body: { reason: '아무거나' } })).status).toBe(400);
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token: r.body.cardToken } })).body.result).toBe('unknown_card');
    // 원장 목록: 초기 PIN 표시
    const list = (await h.call('GET', '/api/staff', { cookie: ownerCookie })).body.staff;
    expect(list.find((x: { id: string }) => x.id === id)).toMatchObject({ pinIsInitial: true, locked: false, employment_type: 'regular', weekly_minutes: 2400 });
  });

  it('P7: 데스크는 민감 정보(성별·생년월일·주소)를 받지 못하고, 원장 열람은 접속 기록에 남는다', async () => {
    const s = await h.addStaff('가짜민감');
    const desk = (await h.call('GET', `/api/staff/${s.staffId}`, { cookie: deskCookie })).body;
    expect(desk.staff.phone).toBe('010-0000-0000'); // 연락처는 데스크도(결정 ⑥)
    expect(desk.private).toBeUndefined();
    expect(desk.terms).toEqual([]); // 근로조건 이력은 데스크에게 주지 않는다(리뷰 수정 1차 PR-2)
    expect(JSON.stringify(desk)).not.toContain('1990-05-05');
    expect(JSON.stringify(desk)).not.toContain('가상로');
    const before = (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'view_sensitive'`)).rows[0].n;
    const owner = (await h.call('GET', `/api/staff/${s.staffId}`, { cookie: ownerCookie })).body;
    expect(owner.private).toMatchObject({ birth_date: '1990-05-05', gender: 'female' });
    expect((await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'view_sensitive'`)).rows[0].n).toBe(before + 1);
    // 데스크는 수정도 못 한다
    expect((await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: deskCookie, body: { name: '바꿈' } })).status).toBe(403);
  });

  it('근로조건 변경: 이력이 남고(이전 조건은 전날로 끝남) 겹치지 않는다', async () => {
    const s = await h.addStaff('가짜조건변경', { hire: '2025-01-06' });
    const r = await h.call('POST', `/api/staff/${s.staffId}/terms`, {
      cookie: ownerCookie,
      body: { start: '2026-01-05', employmentType: 'part_time', dailyMinutes: [300, 300, 300, 300, 0, 0, 0] },
    });
    expect(r.status).toBe(200);
    const terms = (await h.call('GET', `/api/staff/${s.staffId}`, { cookie: ownerCookie })).body.terms;
    expect(terms.map((t: { start: string; end: string | null }) => [t.start, t.end])).toEqual([
      ['2025-01-06', '2026-01-04'],
      ['2026-01-05', null],
    ]);
    // 알바(주 20시간): 1차 버전은 연차를 표시하지 않는다(ToDo 결정)
    const leave = (await h.call('GET', `/api/leave/staff/${s.staffId}`, { cookie: ownerCookie })).body.leave;
    expect(leave.leaveStatus).toBe('parttime_disabled');
  });

  it('P15·4.8: 퇴사 정산표가 엔진 결과와 같고, 지급 기한은 퇴직일로부터 14일(Q14 결정, 확인 표시 없음)', async () => {
    const s = await h.addStaff('가짜정산', { hire: '2024-03-04' });
    const last = '2026-09-30';
    const r = await h.call('POST', `/api/staff/${s.staffId}/retire`, { cookie: ownerCookie, body: { lastWorkDate: last } });
    expect(r.status).toBe(200);
    const expected = await inTx(h.appDb, { role: 'r_owner' }, async (trx) => computeLeave(await loadLeaveInput(trx, s.staffId, { includePending: false }), addDays(d(last), 1)));
    expect(r.body.settlement.settlementMinutes).toBe(expected.payable.settlementMinutes);
    expect(r.body.settlement.settlementMinutes).toBeGreaterThan(0);
    expect(r.body.settlement.retirementDate).toBe('2026-10-01');
    expect(r.body.settlement.paymentDueDate).toBe('2026-10-14'); // 퇴직일 10/1을 첫날로 센 14일째(Q14 결정)
    expect(r.body.settlement.reviewReasons).toEqual([]);
    expect(r.body.settlement.legalCitations).toEqual(['근로기준법 제36조', '근로자퇴직급여 보장법 제9조']);
    expect(r.body.settlement.paymentDueNote).toContain('합의');
    const st = await h.m.query(`SELECT status, last_work_date FROM core.staff WHERE id = $1`, [s.staffId]);
    expect(st.rows[0]).toEqual({ status: 'retired', last_work_date: last });
    expect((await h.call('POST', `/api/staff/${s.staffId}/retire`, { cookie: ownerCookie, body: { lastWorkDate: last } })).body.code).toBe('already_retired');
    // 미리(마지막 근무일 전에) 처리하면 남은 근무일에 막히므로 거부
    const later = await h.addStaff('가짜미래퇴사');
    expect((await h.call('POST', `/api/staff/${later.staffId}/retire`, { cookie: ownerCookie, body: { lastWorkDate: addDaysIso(seoulToday(), 10) } })).body.code).toBe('future_last_day');
  });
});

describe('설정 (S10)', () => {
  it('반차 연간 상한을 연 5일분 미만으로 저장하면 거부, 5일 이상·상한 없음은 저장되고 접속 기록에 남는다', async () => {
    const low = await h.call('PUT', '/api/settings/half_day_annual_cap_days', { cookie: ownerCookie, body: { value: 3 } });
    expect(low.status).toBe(409);
    expect(low.body.message).toMatch(/법정 최소/);
    expect((await h.call('PUT', '/api/settings/half_day_annual_cap_days', { cookie: ownerCookie, body: { value: 5 } })).status).toBe(200);
    expect((await h.call('PUT', '/api/settings/half_day_annual_cap_days', { cookie: ownerCookie, body: { value: null } })).status).toBe(200);
    const log = await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'setting_changed' ORDER BY id DESC LIMIT 1`);
    expect(log.rows[0].detail).toMatchObject({ before: 5, after: null });
  });

  it('바꿀 수 없는 설정·잘못된 형식·데스크 변경은 거부', async () => {
    expect((await h.call('PUT', '/api/settings/data_kind', { cookie: ownerCookie, body: { value: 'production' } })).status).toBe(400);
    expect((await h.call('PUT', '/api/settings/week_starts_on', { cookie: ownerCookie, body: { value: 9 } })).status).toBe(400);
    expect((await h.call('PUT', '/api/settings/attendance_photo_retention_days', { cookie: ownerCookie, body: { value: 31 } })).status).toBe(400);
    expect((await h.call('PUT', '/api/settings/week_starts_on', { cookie: deskCookie, body: { value: 1 } })).status).toBe(403);
  });

  it('공휴일·휴무일 등록과 삭제', async () => {
    const day = addDaysIso(seoulToday(), 40);
    expect((await h.call('POST', '/api/calendar', { cookie: ownerCookie, body: { day, kind: 'clinic_closed', name: '병원 휴무(가짜)' } })).status).toBe(200);
    const year = day.slice(0, 4);
    expect((await h.call('GET', `/api/calendar?year=${year}`, { cookie: deskCookie })).body.days.some((x: { day: string }) => x.day === day)).toBe(true);
    expect((await h.call('DELETE', `/api/calendar/${day}`, { cookie: ownerCookie })).status).toBe(200);
  });
});

describe('내보내기 (4.10)', () => {
  it('직원별 연차 대장 엑셀: 내용이 맞고, 내보낼 때마다 접속 기록 1건', async () => {
    await h.addStaff('가짜대장', { hire: '2025-03-03' });
    const before = (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'export'`)).rows[0].n;
    const r = await h.call('GET', '/api/exports/leave-ledger.xlsx', { cookie: ownerCookie });
    expect(r.status).toBe(200);
    expect(String(r.headers['content-type'])).toContain('spreadsheetml');
    expect(String(r.headers['content-disposition'])).toContain(encodeURIComponent('연차대장_'));
    const files = unzip(r.raw);
    expect([...files.keys()]).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/styles.xml']));
    expect(files.get('xl/workbook.xml')).toContain('name="가짜대장"');
    expect(files.get('xl/worksheets/sheet1.xml')).toContain('가짜대장');
    const after = (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'export'`)).rows[0].n;
    expect(after).toBe(before + 1);
    // 데스크는 내보낼 수 없다
    expect((await h.call('GET', '/api/exports/leave-ledger.xlsx', { cookie: deskCookie })).status).toBe(403);
  });

  it('월별 근무시간표 엑셀', async () => {
    const s = await h.addStaff('가짜월별');
    await h.m.query(
      `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES ($1, '2026-10-14', '2026-10-14T09:00:00+09:00', 'in', 'pin'), ($1, '2026-10-14', '2026-10-14T18:00:00+09:00', 'out', 'pin')`,
      [s.staffId],
    );
    const r = await h.call('GET', '/api/exports/monthly-hours.xlsx?month=2026-10', { cookie: ownerCookie });
    expect(r.status).toBe(200);
    const detail = unzip(r.raw).get('xl/worksheets/sheet2.xml')!;
    expect(detail).toContain('가짜월별');
    expect(detail).toContain('2026-10-14');
    expect(detail).toContain('09:00');
    expect(detail).toContain('<v>480</v>'); // 9시간 체류 − 법정 최소 휴게 60분 = 480분
    expect((await h.call('GET', '/api/exports/monthly-hours.xlsx?month=2026-13', { cookie: ownerCookie })).status).toBe(400);
  });
});

describe('S15: 서버가 사흘 꺼졌다 켜짐 (매일 발생 작업)', () => {
  it('켜진 날 한 번에 빠짐없이, 다시 돌려도 중복 없이 기록된다', async () => {
    const s = await h.addStaff('가짜따라잡기', { hire: before3Months() });
    const today = d(seoulToday());
    const owner = { role: 'r_owner' as const };
    const count = async () => (await h.m.query(`SELECT count(*)::int AS n FROM leave.ledger WHERE staff_id = $1`, [s.staffId])).rows[0].n;
    // 사흘 전까지만 돌았던 상태
    await runAccrual(h.appDb, addDays(today, -3), { logKey: 'test' });
    const partial = await count();
    // 켜진 날(오늘) 따라잡기
    const r1 = await runAccrual(h.appDb, today, { logKey: 'test' });
    expect(r1.ok).toBe(true);
    const full = await count();
    const expected = await inTx(h.appDb, owner, async (trx) => computeLeave(await loadLeaveInput(trx, s.staffId, { includePending: false }), today).events.length);
    expect(full).toBe(expected);
    expect(full).toBeGreaterThan(partial); // 꺼져 있던 동안 생겼어야 할 발생(어제)이 채워짐
    // 같은 날 다시(기동 + 00:10이 겹쳐도) → 새 기록 0
    const r2 = await runAccrual(h.appDb, today, { logKey: 'test' });
    expect(await count()).toBe(full);
    const runs = await h.m.query(`SELECT ok, inserted_count FROM leave.accrual_run ORDER BY id DESC LIMIT 1`);
    expect(runs.rows[0]).toEqual({ ok: true, inserted_count: r2.inserted });
    expect(r2.inserted).toBe(0);
  });

  it('한 직원 자료에 문제가 있어도 나머지는 기록하고, 실패는 이름 없이 해시로 남긴다', async () => {
    const bad = await h.addStaff('가짜자료문제');
    await h.m.query('DELETE FROM core.work_term WHERE staff_id = $1', [bad.staffId]);
    const r = await runAccrual(h.appDb, d(seoulToday()), { logKey: 'test' });
    expect(r.ok).toBe(false);
    expect(r.failedStaff).toBe(1);
    const run = (await h.m.query(`SELECT ok, message FROM leave.accrual_run ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(run.ok).toBe(false);
    expect(run.message).not.toContain('가짜자료문제');
    expect(run.message).not.toContain(bad.staffId);
    await h.m.query(`INSERT INTO core.work_term (staff_id, period, employment_type, daily_minutes) VALUES ($1, daterange('2024-03-04', NULL), 'regular', '{480,480,480,480,480,0,0}')`, [bad.staffId]);
  });
});

describe('운영 API (4.12)', () => {
  it('데스크는 운영 상태를 볼 수 없고 백업 경고 문구만 받는다', async () => {
    expect((await h.call('GET', '/api/ops/status', { cookie: deskCookie })).status).toBe(403);
    expect((await h.call('POST', '/api/ops/commands', { cookie: deskCookie, body: { command: 'backup_now' } })).status).toBe(403);
    expect((await h.call('POST', '/api/ops/health-refresh', { cookie: deskCookie })).status).toBe(403);
    const w = await h.call('GET', '/api/ops/backup-warning', { cookie: deskCookie });
    expect(w.status).toBe(200);
    expect(w.body).toEqual({ ok: false, message: expect.stringContaining('원장님께 알려 주세요') });
  });

  it('NAS 백업이 성공하면 정상, 원장은 상태·접속 기록 사슬 검사·명령 대기열을 본다', async () => {
    await h.m.query(`INSERT INTO ops.backup_run (started_at, finished_at, kind, target, ok) VALUES (now() - interval '1 hour', now(), 'daily', 'nas', true)`);
    expect((await h.call('GET', '/api/ops/backup-warning', { cookie: deskCookie })).body).toEqual({ ok: true, message: '백업 정상' });
    const beforeTriggers = (await readdir(h.config.commandTriggerDir!)).length;
    const c = await h.call('POST', '/api/ops/commands', { cookie: ownerCookie, body: { command: 'backup_now' } });
    expect(c.body.command.command).toBe('backup_now');
    expect(c.body.note).toContain('곧');
    const triggers = await readdir(h.config.commandTriggerDir!);
    expect(triggers.length).toBe(beforeTriggers + 1);
    expect(triggers.some((name) => name.startsWith('q-'))).toBe(true);
    expect((await h.call('POST', '/api/ops/commands', { cookie: ownerCookie, body: { command: 'rm -rf /' } })).status).toBe(400);
    const st = (await h.call('GET', '/api/ops/status', { cookie: ownerCookie })).body;
    expect(st.accessLogChain.ok).toBe(true);
    expect(st.commands[0].command).toBe('backup_now');
    const refresh = await h.call('POST', '/api/ops/health-refresh', { cookie: ownerCookie, body: {} });
    expect(refresh.status).toBe(200);
    expect(refresh.body.started).toBe(true);
    expect((await readdir(h.config.opsAgentTriggerDir!)).some((name) => name.startsWith('force-'))).toBe(true);
    expect(st.backupScope.find((x: { name: string }) => x.name === 'photo')).toMatchObject({ nas: false });
    expect(st.backupScope[0]).not.toHaveProperty('cloud');
    const log = (await h.call('GET', '/api/ops/access-log?limit=5', { cookie: ownerCookie })).body.entries;
    expect(log.length).toBeGreaterThan(0);
  });

  it('Q14: 퇴직 정산 지급 기한 7일 전부터 원장 홈에 알림, 기한이 지나면 사라짐', async () => {
    const today = d(seoulToday());
    const soon = await h.addStaff('가짜기한임박', { hire: '2024-03-04' });
    // 마지막 근무일 8일 전 → 퇴직일 7일 전 → 기한은 6일 뒤
    await h.call('POST', `/api/staff/${soon.staffId}/retire`, { cookie: ownerCookie, body: { lastWorkDate: addDays(today, -8).toString() } });
    const home = (await h.call('GET', '/api/owner/home', { cookie: ownerCookie })).body;
    const due = home.settlementDue.find((x: { staffId: string }) => x.staffId === soon.staffId);
    expect(due).toMatchObject({ daysLeft: 6, dueDate: addDays(today, 6).toString() });
    expect(home.warnings.find((w: { code: string; message: string }) => w.code === 'settlement_due' && w.message.includes('가짜기한임박'))).toMatchObject({ level: 'yellow' });
    // 앞의 시험에서 9/30에 퇴사한 직원은 기한(10/14)이 지나 알림 없음
    expect(home.settlementDue.find((x: { name: string }) => x.name === '가짜정산')).toBeUndefined();
  });

  it('원장 홈: 백업·발생 작업·잠금·초기 PIN 경고', async () => {
    const home = (await h.call('GET', '/api/owner/home', { cookie: ownerCookie })).body;
    expect(home.dataKind).toBe('empty');
    expect(Array.isArray(home.warnings)).toBe(true);
    expect(home.backup.ok).toBe(true);
    // 마지막 성공 백업 시각(NAS만, 24시간 안이면 stale=false)
    expect(home.backup.targets.map((t: { target: string; stale: boolean }) => [t.target, t.stale])).toEqual([['nas', false]]);
    expect(home.backup.targets[0].last_success).not.toBeNull();
    // 정전 뒤 기동 점검이 이상이면 빨간 경고(UPS 없음, ADR 005)
    await h.m.query(`INSERT INTO ops.health_snapshot (metrics) VALUES ('{"boot_check": {"ok": false, "problems": "pg_amcheck 이상;"}}')`);
    const after = (await h.call('GET', '/api/owner/home', { cookie: ownerCookie })).body;
    expect(after.warnings.find((w: { code: string }) => w.code === 'boot_check')).toMatchObject({ level: 'red' });
    // 복원 시험 기록이 없으면 월 1회 점검 알림
    expect(home.warnings.some((w: { code: string }) => w.code === 'restore_test_due')).toBe(true);
    expect(home.accrual).not.toBeNull();
  });
});

describe('관리자 대시보드(ToDo 6장)', () => {
  it('감시 기록이 없으면 회색 카드 한 줄, 기록이 들어오면 카드·경고(디스크 80% 초과·SMART 이상)가 원장 홈에도', async () => {
    const before = (await h.call('GET', '/api/ops/status', { cookie: ownerCookie })).body;
    expect(Array.isArray(before.healthItems)).toBe(true);
    await h.m.query(`INSERT INTO ops.health_snapshot (metrics) VALUES ($1)`, [
      { disk: { percent: 91, free_bytes: 40 * 2 ** 30 }, smart: { passed: false }, nas: { connected: true, free_bytes: 2 ** 40, total_bytes: 2 * 2 ** 40 }, time_sync: { synchronized: true }, cert: { days_left: 200 } },
    ]);
    const st = (await h.call('GET', '/api/ops/status', { cookie: ownerCookie })).body;
    const item = (k: string) => st.healthItems.find((x: { key: string }) => x.key === k);
    expect(item('disk')).toMatchObject({ tone: 'amber', text: '91% 사용 · 남은 40GB' });
    expect(item('smart')).toMatchObject({ tone: 'red' });
    expect(item('nas')).toMatchObject({ tone: 'green' });
    expect(st.healthWarnings.map((w: { code: string }) => w.code)).toEqual(['smart', 'disk']);
    const home = (await h.call('GET', '/api/owner/home', { cookie: ownerCookie })).body;
    expect(home.warnings.find((w: { code: string }) => w.code === 'smart')).toMatchObject({ level: 'red' });
    expect(home.warnings.find((w: { code: string }) => w.code === 'disk')).toMatchObject({ level: 'yellow' });
    // 정상 기록이 다시 들어오면 경고가 사라진다
    await h.m.query(`INSERT INTO ops.health_snapshot (metrics) VALUES ($1)`, [{ disk: { percent: 40 }, smart: { passed: true } }]);
    const after = (await h.call('GET', '/api/owner/home', { cookie: ownerCookie })).body;
    expect(after.warnings.filter((w: { code: string }) => ['smart', 'disk'].includes(w.code))).toEqual([]);
  });

  it('핵심 지표(6.3): 재직 직원·승인 대기·오늘 연차·근무 중·이번 주 미기록·잠김·24시간 로그인 실패·월간 점검', async () => {
    const ind = (await h.call('GET', '/api/ops/status', { cookie: ownerCookie })).body.indicators;
    const n = await h.m.query(`SELECT count(*)::int AS n FROM core.staff WHERE status = 'active'`);
    expect(ind.activeStaff).toBe(n.rows[0].n);
    for (const k of ['pendingCount', 'todayLeave', 'workingNow', 'missingThisWeek', 'lockedAccounts', 'loginFailures24h']) expect(typeof ind[k]).toBe('number');
    expect(typeof ind.monthlyCheckDone).toBe('boolean');
  });

  it('월간 점검 체크: 이번 달 한 번(두 번째는 이미 완료), 접속 기록에 남음', async () => {
    const r1 = await h.call('POST', '/api/ops/monthly-check', { cookie: ownerCookie, body: { note: '점검표 이상 없음(가짜)' } });
    expect(r1.status).toBe(200);
    const r2 = (await h.call('POST', '/api/ops/monthly-check', { cookie: ownerCookie, body: {} })).body;
    expect(r2.already).toBe(true);
    const st = (await h.call('GET', '/api/ops/status', { cookie: ownerCookie })).body;
    expect(st.monthlyCheck.checked_at).not.toBeNull();
    expect(st.indicators.monthlyCheckDone).toBe(true);
    const log = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'monthly_review_checked'`);
    expect(log.rows[0].n).toBeGreaterThan(0);
    expect((await h.call('POST', '/api/ops/monthly-check', { cookie: deskCookie, body: {} })).status).toBe(403);
  });

  it('분기 복원 리허설 수동 기록(6.5): 성공 → 복원 시험 이력, 미래 날짜는 거부', async () => {
    const ok = await h.call('POST', '/api/ops/rehearsal', { cookie: ownerCookie, body: { date: '2026-09-20', durationMinutes: 95, ok: true, note: '가상 머신(가짜)' } });
    expect(ok.status).toBe(200);
    const st = (await h.call('GET', '/api/ops/status', { cookie: ownerCookie })).body;
    expect(st.restoreTests.find((t: { source: string; duration_seconds: number }) => t.source === 'rehearsal' && t.duration_seconds === 5700)).toBeTruthy();
    const future = await h.call('POST', '/api/ops/rehearsal', { cookie: ownerCookie, body: { date: '2099-01-01', durationMinutes: 30, ok: true } });
    expect(future.status).toBe(409);
    expect(future.body.message).toMatch(/오늘이나 그 전/);
    expect((await h.call('POST', '/api/ops/rehearsal', { cookie: ownerCookie, body: { date: '2026-09-20', durationMinutes: 0, ok: true } })).status).toBe(400);
  });

  it('백업 이력(6.5): 크기·체크섬 확인·걸린 시간, NAS만', async () => {
    await h.m.query(`INSERT INTO ops.backup_run (started_at, finished_at, kind, target, ok, byte_size, checksum) VALUES (now() - interval '10 minutes', now() - interval '7 minutes', 'manual', 'nas', true, 42000000, 'abc')`);
    const b = (await h.call('GET', '/api/ops/status', { cookie: ownerCookie })).body.backups[0];
    expect(b).toMatchObject({ kind: 'manual', target: 'nas', ok: true, checksum_ok: true, duration_seconds: 180 });
  });

  it('로그(6.4): 에러·로그인 실패를 합쳐 묶고, 개인정보(전화번호·PIN 숫자)는 가림, 필터', async () => {
    for (let i = 0; i < 3; i++) await h.m.query(`INSERT INTO ops.error_log (level, code, message) VALUES ('error', 'nas_mount', 'NAS 연결 실패 010-1234-5678 147258(가짜)')`);
    await h.m.query(`INSERT INTO ops.error_log (level, code, message) VALUES ('warn', 'slow', '응답이 느림(가짜)')`);
    const all = (await h.call('GET', '/api/ops/logs', { cookie: ownerCookie })).body.groups;
    const nas = all.find((g: { code: string }) => g.code === 'nas_mount');
    expect(nas).toMatchObject({ kind: 'error', count: 3, message: 'NAS 연결 실패 010-****-**** ******(가짜)' });
    expect(all.some((g: { kind: string }) => g.kind === 'login')).toBe(true); // 시험 중 로그인 기록
    const warn = (await h.call('GET', '/api/ops/logs?type=warn', { cookie: ownerCookie })).body.groups;
    expect(warn.every((g: { kind: string }) => g.kind === 'warn')).toBe(true);
    const login = (await h.call('GET', '/api/ops/logs?type=login', { cookie: ownerCookie })).body.groups;
    expect(login.every((g: { kind: string; message: string }) => g.kind === 'login' && !/admin|desk1/.test(g.message))).toBe(true);
    expect((await h.call('GET', '/api/ops/logs', { cookie: deskCookie })).status).toBe(403);
  });

  it('지금 복원 시험도 대기열에 넣을 수 있고, 허용 목록 밖은 거부(O5)', async () => {
    expect((await h.call('POST', '/api/ops/commands', { cookie: ownerCookie, body: { command: 'restore_test_now' } })).status).toBe(200);
    expect((await h.call('POST', '/api/ops/commands', { cookie: ownerCookie, body: { command: 'shutdown' } })).status).toBe(400);
  });
});

function before3Months(): string {
  const t = new Date(`${seoulToday()}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1); // 3개월 개근 발생일이 어제(꺼져 있던 사흘 안)가 되도록
  t.setUTCMonth(t.getUTCMonth() - 3);
  return t.toISOString().slice(0, 10);
}
