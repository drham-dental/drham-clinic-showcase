// 보관·파기 (원장 결정 Q29, 2026-11-27, 0054). 가짜 직원만(김하나·이두리·박세나).
// 기준 시각은 함수 인자(p_as_of)로 넘긴다. 시계·트리거가 넣은 at 은 고치지 않는다.
// 시드 퇴사자 서가을(마지막 근무일 2026-10-10)은 아직 3년 전이 아니라 이 시험에 쓰지 않는다(이 시험 DB 에는 시드가 없음).
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inTx } from '../src/db/index.ts';
import { runRetention } from '../src/services/retention.ts';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let owner: string;
let desk: string;
let staffCookie: string;
let active: { staffId: string; accountId: string; deskAccountId?: string };
let old: { staffId: string; accountId: string };
let recent: { staffId: string; accountId: string };
let today: string;
let oldLast: string;
let oldDue: string;

/** 서울 날짜 자정(00:00 KST) */
const seoulMidnight = (iso: string) => new Date(`${iso}T00:00:00+09:00`);
const plusYears = (iso: string, y: number) => `${Number(iso.slice(0, 4)) + y}${iso.slice(4)}`;

async function chainOk() {
  const r = await h.m.query(`SELECT ok, reason FROM ops.verify_access_log_chain()`);
  return r.rows[0] as { ok: boolean; reason: string | null };
}
async function privateAudit(staffId: string) {
  const r = await h.m.query(`SELECT id, before, after FROM ops.audit_log WHERE table_name = 'core.staff_private' AND row_id = $1 ORDER BY id`, [staffId]);
  return r.rows as { id: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[];
}
async function countOf(table: string, staffId: string) {
  return Number((await h.m.query(`SELECT count(*)::int AS n FROM ${table} WHERE staff_id = $1`, [staffId])).rows[0].n);
}
async function punch(staffId: string, day: string) {
  await h.m.query(
    `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES
     ($1, $2::date, ($2::text || 'T09:00:00+09:00')::timestamptz, 'in', 'pin'),
     ($1, $2::date, ($2::text || 'T18:00:00+09:00')::timestamptz, 'out', 'pin')`,
    [staffId, day],
  );
}

beforeAll(async () => {
  h = await setup();
  today = seoulToday(h.clock());
  owner = await h.loginOwner((await h.device('owner')).cookie);
  active = await h.addStaff('김하나', { desk: true });
  desk = await h.loginDesk((await h.device('desk')).cookie);
  old = await h.addStaff('이두리', { hire: '2019-03-04' });
  recent = await h.addStaff('박세나', { hire: '2019-03-04' });
  staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, active.staffId);

  // 민감 정보를 바꾼다 → 변경 기록에 주소·생년월일 전/후가 남는다
  for (const s of [old, recent]) {
    const r = await h.call('PATCH', `/api/staff/${s.staffId}`, { cookie: owner, body: { private: { address: '가짜시 가짜구 1-2 (시험)', birthDate: '1991-01-01' } } });
    expect(r.status).toBe(200);
  }
  // 이두리: 3년 넘게 전에 퇴사(출퇴근·연차 기록이 있음). 박세나: 1년여 전 퇴사(아직 3년 전 아님)
  oldLast = addDaysIso(today, -1200);
  oldDue = plusYears(oldLast, 3);
  await punch(old.staffId, addDaysIso(oldLast, -2));
  await punch(recent.staffId, addDaysIso(today, -402));
  const r1 = await h.call('POST', `/api/staff/${old.staffId}/retire`, { cookie: owner, body: { lastWorkDate: oldLast, reason: '시험용 가짜 사유' } });
  expect(r1.status).toBe(200);
  const r2 = await h.call('POST', `/api/staff/${recent.staffId}/retire`, { cookie: owner, body: { lastWorkDate: addDaysIso(today, -400) } });
  expect(r2.status).toBe(200);
  // 연차 통장(가짜 발생·사용 기록)
  for (const s of [old, recent]) {
    await h.m.query(
      `INSERT INTO leave.ledger (staff_id, entry_key, kind, effective_date, minutes, expires_on, explanation) VALUES ($1::uuid, 'q29-grant-' || $1::text, 'grant_annual', '2020-03-04', 480, '2021-03-03', '가짜 발생')`,
      [s.staffId],
    );
  }
});
afterAll(async () => {
  await h?.close();
});

describe('Q29 ① 접속 기록은 2년(730일)이 지나면 삭제한다', () => {
  it('기록 시각 + 729일이면 남고, + 730일 + 1초면 앞부분만 지워지며 사슬 검사는 통과', async () => {
    const logRow = async (target: string) => {
      const id = (await h.m.query(`SELECT ops.log_access('login', $1) AS id`, [target])).rows[0].id as string;
      return (await h.m.query(`SELECT id, at FROM ops.access_log WHERE id = $1`, [id])).rows[0] as { id: string; at: Date };
    };
    const a = await logRow('retention-test:a');
    await h.m.query(`SELECT pg_sleep(1.2)`); // b 는 a 보다 1초 넘게 뒤(시각을 고치지 않고 실제로 기다림)
    const b = await logRow('retention-test:b');
    const before = Number((await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log`)).rows[0].n);

    const keep = await h.m.query(`SELECT ops.purge_access_log($1::timestamptz + interval '729 days') AS n`, [a.at]);
    expect(Number(keep.rows[0].n)).toBe(0);
    expect((await h.m.query(`SELECT 1 FROM ops.access_log WHERE id = $1`, [a.id])).rowCount).toBe(1);

    // a 의 730일 + 1초 뒤 → a 와 그 앞은 사라지고, 기간 안의 b 와 그 뒤(최신 줄)는 남는다
    const gone = await h.m.query(`SELECT ops.purge_access_log($1::timestamptz + interval '730 days 1 second') AS n`, [a.at]);
    const n = Number(gone.rows[0].n);
    expect(n).toBeGreaterThan(0);
    expect((await h.m.query(`SELECT 1 FROM ops.access_log WHERE id <= $1`, [a.id])).rowCount).toBe(0);
    expect((await h.m.query(`SELECT 1 FROM ops.access_log WHERE id = $1`, [b.id])).rowCount).toBe(1);
    // 남은 줄 = (전 - 지운 줄) + 삭제 사실 1줄
    expect(Number((await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log`)).rows[0].n)).toBe(before - n + 1);
    const log = (await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'access_log_purged' ORDER BY id DESC LIMIT 1`)).rows[0].detail;
    expect(log).toMatchObject({ deleted: n, retention_days: 730 });
    expect(await chainOk()).toMatchObject({ ok: true });
    // 가장 앞 줄은 b(중간 줄을 건너뛰어 지우지 않음)
    expect(String((await h.m.query(`SELECT min(id) AS id FROM ops.access_log`)).rows[0].id)).toBe(String(b.id));
  });

  it('보관 설정을 더 길게 두면 그 기간을 따르고, 730 미만 값은 730으로 본다', async () => {
    const b = (await h.m.query(`SELECT min(at) AS at FROM ops.access_log`)).rows[0].at as Date;
    await h.m.query(`UPDATE core.setting SET value = '1000' WHERE key = 'access_log_retention_days'`);
    try {
      const r = await h.m.query(`SELECT ops.purge_access_log($1::timestamptz + interval '999 days') AS n`, [b]);
      expect(Number(r.rows[0].n)).toBe(0);
      expect(Number((await h.m.query(`SELECT ops.access_log_retention_days() AS d`)).rows[0].d)).toBe(1000);
    } finally {
      await h.m.query(`UPDATE core.setting SET value = '730' WHERE key = 'access_log_retention_days'`);
    }
    // API 는 730 미만을 받지 않는다(이미 있던 하한)
    const low = await h.call('PUT', '/api/settings/access_log_retention_days', { cookie: owner, body: { value: 365 } });
    expect(low.status).toBe(400);
  });

  it('일반 경로의 삭제·수정은 계속 거부(원장 역할 포함, 표 주인도 문 없이 못 지움)', async () => {
    for (const role of ['r_owner', 'r_desk', 'r_staff'] as const) {
      await expect(inTx(h.appDb, { role }, (trx) => sql`DELETE FROM ops.access_log`.execute(trx))).rejects.toThrow(/permission denied/);
      await expect(inTx(h.appDb, { role }, (trx) => sql`SELECT ops.purge_access_log(now())`.execute(trx))).rejects.toThrow(/permission denied/);
    }
    await expect(h.m.query(`DELETE FROM ops.access_log WHERE id = (SELECT min(id) FROM ops.access_log)`)).rejects.toThrow(/추가만 할 수 있는 기록/);
    await expect(h.m.query(`UPDATE ops.access_log SET target = 'x' WHERE id = (SELECT min(id) FROM ops.access_log)`)).rejects.toThrow(/추가만 할 수 있는 기록/);
    // 앱 역할은 파기 문을 직접 열 수 없다
    await expect(inTx(h.appDb, { role: 'r_owner' }, (trx) => sql`SELECT ops.retention_gate_open('DELETE', ARRAY['ops.access_log'::regclass])`.execute(trx))).rejects.toThrow(/permission denied/);
    await expect(inTx(h.appDb, { role: 'r_owner' }, (trx) => sql`INSERT INTO ops.retention_gate VALUES (pg_current_xact_id(), 'DELETE', ARRAY['ops.access_log'::regclass])`.execute(trx))).rejects.toThrow(/permission denied/);
    expect(await chainOk()).toMatchObject({ ok: true });
  });
});

describe('Q29 ② 변경 기록 안의 주소와 생년월일은 퇴사 3년 뒤 가림 처리한다', () => {
  it('3년 전에는 그대로, 3주년 당일부터 주소·생년월일만 가림, 다시 돌려도 같은 결과', async () => {
    const before = await privateAudit(old.staffId);
    expect(before.some((r) => r.after?.address === '가짜시 가짜구 1-2 (시험)')).toBe(true);
    expect(before.some((r) => r.before?.birth_date === '1990-05-05')).toBe(true);

    // 3주년 전날(서울) — 아무것도 바뀌지 않음, 알림도 없음
    const eve = await runRetention(h.appDb, seoulMidnight(addDaysIso(oldDue, -1)));
    expect(eve).toMatchObject({ ok: true, casesNotified: 0, auditRowsMasked: 0 });
    expect(await privateAudit(old.staffId)).toEqual(before);

    // 3주년 당일
    const due = await runRetention(h.appDb, seoulMidnight(oldDue));
    expect(due.ok).toBe(true);
    expect(due.auditRowsMasked).toBeGreaterThan(0);
    const after = await privateAudit(old.staffId);
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id)); // 줄은 그대로
    for (const r of after) {
      for (const j of [r.before, r.after]) {
        if (!j) continue;
        if ('address' in j && j.address !== null) expect(j.address).toBe('가림');
        if ('birth_date' in j && j.birth_date !== null) expect(j.birth_date).toBe('가림');
      }
    }
    // 다른 칸은 그대로(성별·퇴사 사유·직원 id)
    expect(after.some((r) => r.after?.gender === 'female')).toBe(true);
    expect(after.some((r) => r.after?.retirement_reason === '시험용 가짜 사유')).toBe(true);
    expect(after.every((r) => (r.after ?? r.before)!.staff_id === old.staffId)).toBe(true);
    // 살아 있는 민감 정보는 아직 그대로(③ 승인 전)
    const live = (await h.m.query(`SELECT address, birth_date::text AS b FROM core.staff_private WHERE staff_id = $1`, [old.staffId])).rows[0];
    expect(live).toEqual({ address: '가짜시 가짜구 1-2 (시험)', b: '1991-01-01' });
    // 3년이 안 된 박세나는 그대로
    expect((await privateAudit(recent.staffId)).some((r) => r.after?.address === '가짜시 가짜구 1-2 (시험)')).toBe(true);

    // 한 번 더(같은 날·다음 날): 가린 줄을 다시 쓰지 않음
    const again = await runRetention(h.appDb, seoulMidnight(addDaysIso(oldDue, 1)));
    expect(again).toMatchObject({ ok: true, casesNotified: 0, auditRowsMasked: 0, accessLogDeleted: 0 });
    expect(await privateAudit(old.staffId)).toEqual(after);
    // 가린 사실은 접속 기록에 직원 id 로만 남는다(주소·이름 없음)
    const ev = (await h.m.query(`SELECT target, detail::text AS d FROM ops.access_log WHERE event = 'audit_private_masked'`)).rows;
    expect(ev).toHaveLength(1);
    expect(ev[0].target).toBe(`core.staff:${old.staffId}`);
    expect(ev[0].d).not.toMatch(/가짜시|이두리|1991/);
    expect(await chainOk()).toMatchObject({ ok: true });
  });

  it('일반 경로의 변경 기록 UPDATE·DELETE 는 계속 거부', async () => {
    await expect(inTx(h.appDb, { role: 'r_owner' }, (trx) => sql`UPDATE ops.audit_log SET after = '{}'`.execute(trx))).rejects.toThrow(/permission denied/);
    await expect(h.m.query(`UPDATE ops.audit_log SET after = '{}' WHERE id = (SELECT min(id) FROM ops.audit_log)`)).rejects.toThrow(/추가만 할 수 있는 기록/);
    await expect(h.m.query(`DELETE FROM ops.audit_log WHERE id = (SELECT min(id) FROM ops.audit_log)`)).rejects.toThrow(/추가만 할 수 있는 기록/);
    // 파기 문은 그 트랜잭션·그 표·그 동작에만: 감사 가림 문으로 접속 기록을 지울 수 없다
    await h.m.query('BEGIN');
    try {
      await h.m.query(`SELECT ops.retention_gate_open('UPDATE', ARRAY['ops.audit_log'::regclass])`);
      await expect(h.m.query(`DELETE FROM ops.access_log WHERE id = (SELECT min(id) FROM ops.access_log)`)).rejects.toThrow(/추가만 할 수 있는 기록/);
    } finally {
      await h.m.query('ROLLBACK');
    }
    expect((await h.m.query(`SELECT count(*)::int AS n FROM ops.retention_gate`)).rows[0].n).toBe(0);
  });
});

describe('Q29 ③ 퇴사자 자료는 퇴사 3년 뒤 원장님께 알리고, 원장님이 승인하면 삭제한다', () => {
  it('원장 목록·배너: 3년 지난 퇴사자만, 재직자·3년 전 퇴사자는 없음. 데스크·직원은 볼 수 없다', async () => {
    const r = await h.call('GET', '/api/owner/retention', { cookie: owner });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ cases: [{ staffId: old.staffId, name: '이두리', lastWorkDate: oldLast, dueOn: oldDue }], banner: 1 });
    expect((await h.call('GET', '/api/owner/retention', { cookie: desk })).status).toBe(403);
    expect((await h.call('GET', '/api/owner/retention', { cookie: staffCookie })).status).toBe(403);
    // 알림 사실은 접속 기록에 직원 id 로만
    const ev = (await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'retention_notified'`)).rows;
    expect(ev).toHaveLength(1);
    expect(ev[0].detail.staff_ids).toEqual([old.staffId]);
  });

  it('배너만 닫아도 목록과 삭제 대기는 남고, 일일 작업만으로는 자료가 지워지지 않는다', async () => {
    const d = await h.call('POST', '/api/owner/retention/dismiss', { cookie: owner });
    expect(d.body).toEqual({ dismissed: 1 });
    const r = await h.call('GET', '/api/owner/retention', { cookie: owner });
    expect(r.body).toMatchObject({ banner: 0, cases: [{ staffId: old.staffId }] });
    expect((await h.call('POST', '/api/owner/retention/dismiss', { cookie: desk })).status).toBe(403);

    for (let i = 0; i < 3; i++) await runRetention(h.appDb, seoulMidnight(addDaysIso(oldDue, 30 + i)));
    expect(await countOf('core.staff_private', old.staffId)).toBe(1);
    expect(await countOf('core.work_term', old.staffId)).toBeGreaterThan(0);
    expect(await countOf('leave.ledger', old.staffId)).toBeGreaterThan(0);
    expect(await countOf('attendance.punch', old.staffId)).toBe(2);
    expect((await h.m.query(`SELECT name FROM core.staff WHERE id = $1`, [old.staffId])).rows[0].name).toBe('이두리');
    expect((await h.m.query(`SELECT status FROM ops.staff_retention_case WHERE staff_id = $1`, [old.staffId])).rows[0].status).toBe('notified');
  });

  it('데스크·직원 계정·승인 없는 r_owner 문맥(일일 작업)으로는 지울 수 없다. 3년 전 퇴사자는 지울 수 없다', async () => {
    expect((await h.call('POST', `/api/owner/retention/${old.staffId}/erase`, { cookie: desk })).status).toBe(403);
    expect((await h.call('POST', `/api/owner/retention/${old.staffId}/erase`, { cookie: staffCookie })).status).toBe(403);
    await expect(inTx(h.appDb, { role: 'r_owner' }, (trx) => sql`SELECT ops.erase_retired_staff(${old.staffId}::uuid, now())`.execute(trx))).rejects.toThrow(/원장만/);
    await expect(
      inTx(h.appDb, { role: 'r_desk', accountId: active.deskAccountId! }, (trx) => sql`SELECT ops.erase_retired_staff(${old.staffId}::uuid, now())`.execute(trx)),
    ).rejects.toThrow(/permission denied/);
    expect((await h.call('POST', `/api/owner/retention/${recent.staffId}/erase`, { cookie: owner })).status).toBe(404);
    expect((await h.call('POST', `/api/owner/retention/${active.staffId}/erase`, { cookie: owner })).status).toBe(404);
    expect(await countOf('core.staff_private', old.staffId)).toBe(1);
  });

  it('원장 승인 → 민감·식별 정보와 근로·연차·출퇴근 자료가 없어지고, 파기 기록·감사 줄(가림)·사슬은 남는다', async () => {
    const auditBefore = (await h.m.query(`SELECT count(*)::int AS n FROM ops.audit_log`)).rows[0].n as number;
    const r = await h.call('POST', `/api/owner/retention/${old.staffId}/erase`, { cookie: owner });
    expect(r.status).toBe(200);
    const counts = (r.body as { counts: Record<string, number> }).counts;
    expect(counts['core.staff_private']).toBe(1);
    expect(counts['attendance.punch']).toBe(2);
    expect(counts['leave.ledger']).toBeGreaterThan(0);

    for (const t of ['core.staff_private', 'core.work_term', 'leave.ledger', 'leave.request', 'attendance.punch', 'attendance.card', 'core.privacy_consent', 'core.person_label']) {
      expect(await countOf(t, old.staffId), t).toBe(0);
    }
    const s = (await h.m.query(`SELECT name, phone, status FROM core.staff WHERE id = $1`, [old.staffId])).rows[0];
    expect(s).toEqual({ name: '삭제된 직원', phone: null, status: 'retired' });
    const acc = (await h.m.query(`SELECT login_id, password_hash, pin_hash, disabled_at FROM core.account WHERE id = $1`, [old.accountId])).rows[0];
    expect(acc.pin_hash).toBe('!erased');
    expect(acc.login_id).toBeNull();
    expect(acc.disabled_at).not.toBeNull();
    expect(Number((await h.m.query(`SELECT count(*)::int AS n FROM core.session WHERE account_id = $1`, [old.accountId])).rows[0].n)).toBe(0);

    // 파기 기록: 누가·언제·어느 직원 id
    const c = (await h.m.query(`SELECT status, approved_by, approved_at, erased_at FROM ops.staff_retention_case WHERE staff_id = $1`, [old.staffId])).rows[0];
    expect(c.status).toBe('erased');
    expect(c.approved_by).toBe(h.ownerId);
    expect(c.erased_at).not.toBeNull();
    const ev = (await h.m.query(`SELECT account_id, target FROM ops.access_log WHERE event = 'retention_staff_erased'`)).rows;
    expect(ev).toEqual([{ account_id: h.ownerId, target: `core.staff:${old.staffId}` }]);

    // 감사 줄은 지우지 않는다(삭제로 새 줄이 더 생김). 민감 정보 줄의 주소·생년월일은 모두 가림
    expect((await h.m.query(`SELECT count(*)::int AS n FROM ops.audit_log`)).rows[0].n).toBeGreaterThan(auditBefore);
    const pa = await privateAudit(old.staffId);
    expect(pa.some((x) => x.before && !x.after)).toBe(true); // DELETE 줄
    expect(JSON.stringify(pa)).not.toMatch(/가짜시|1991-01-01|1990-05-05/);
    expect(await chainOk()).toMatchObject({ ok: true });

    // 다른 직원 자료는 그대로
    expect(await countOf('core.staff_private', recent.staffId)).toBe(1);
    expect(await countOf('attendance.punch', recent.staffId)).toBe(2);
    expect(await countOf('core.staff_private', active.staffId)).toBe(1);

    // 목록에서 빠지고, 다시 지우기는 거부. 지운 기록은 고치거나 지울 수 없다
    expect((await h.call('GET', '/api/owner/retention', { cookie: owner })).body).toEqual({ cases: [], banner: 0 });
    expect((await h.call('POST', `/api/owner/retention/${old.staffId}/erase`, { cookie: owner })).status).toBe(409);
    await expect(h.m.query(`DELETE FROM ops.staff_retention_case WHERE staff_id = $1`, [old.staffId])).rejects.toThrow(/고치거나 지울 수 없습니다/);
    // 퇴사자 명부에서 빠진다
    const retired = (await h.call('GET', '/api/staff?status=retired', { cookie: owner })).body as { staff: { id: string }[] };
    expect(retired.staff.map((x) => x.id)).toEqual([recent.staffId]);
    // 일일 작업을 다시 돌려도 알림이 되살아나지 않는다
    const again = await runRetention(h.appDb, seoulMidnight(addDaysIso(oldDue, 60)));
    expect(again).toMatchObject({ ok: true, casesNotified: 0, auditRowsMasked: 0 });
  });

  it('다시 입사(재직)하면 알림을 거둔다', async () => {
    const x = await h.addStaff('박세나', { hire: '2019-03-04' });
    await h.m.query(`UPDATE core.staff SET status = 'retired', last_work_date = $2 WHERE id = $1`, [x.staffId, addDaysIso(today, -1300)]);
    const as = seoulMidnight(today);
    expect((await runRetention(h.appDb, as)).casesNotified).toBe(1);
    await h.m.query(`UPDATE core.staff SET status = 'active', last_work_date = NULL WHERE id = $1`, [x.staffId]);
    await runRetention(h.appDb, as);
    expect((await h.call('GET', '/api/owner/retention', { cookie: owner })).body).toEqual({ cases: [], banner: 0 });
  });
});
