// 근로조건 이력 삭제: 삭제 표시만(행 보존, 근로기준법 제42조), 첫 이력은 못 지움, 원장만, 지우면 연차를 남은 이력으로 다시 계산.
// 가짜 직원·가짜 날짜만 사용.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDaysIso, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;

beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  const desk = await h.addStaff('가짜데스크T', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
  expect(desk.deskAccountId).toBeTruthy();
});
afterAll(async () => {
  await h?.close();
});

const today = () => seoulToday(h.clock());
const remaining = async (id: string) => (await h.call('GET', `/api/leave/staff/${id}`, { cookie: ownerCookie })).body.leave.remaining?.minutes ?? null;
const terms = async (id: string) =>
  (await h.call('GET', `/api/staff/${id}`, { cookie: ownerCookie })).body.terms as { id: string; start: string; end: string | null }[];

describe('근로조건 이력 삭제', () => {
  it('짧은 근무로 바꾼 이력을 지우면 연차가 원래대로 다시 계산되고, 기록은 남는다', async () => {
    const s = await h.addStaff('가짜이력A', { hire: addDaysIso(today(), -800) });
    const before = await remaining(s.staffId);
    const ch = await h.call('POST', `/api/staff/${s.staffId}/terms`, {
      cookie: ownerCookie,
      body: { start: addDaysIso(today(), -400), employmentType: 'part_time', dailyMinutes: [240, 240, 0, 0, 0, 0, 0] },
    });
    expect(ch.status).toBeLessThan(300);
    const list = await terms(s.staffId);
    expect(list).toHaveLength(2);
    const during = await remaining(s.staffId);
    expect(during).not.toBe(before);

    const del = await h.call('POST', `/api/staff/${s.staffId}/terms/${list[1]!.id}/delete`, { cookie: ownerCookie });
    expect(del.status).toBe(200);
    const after = await terms(s.staffId);
    expect(after).toHaveLength(1);
    expect(after[0]!.end).toBeNull();
    expect(await remaining(s.staffId)).toBe(before);

    const row = await h.m.query(`SELECT deleted_at IS NOT NULL AS gone, deleted_by FROM core.work_term WHERE id = $1`, [list[1]!.id]);
    expect(row.rows[0].gone).toBe(true);
    expect(row.rows[0].deleted_by).toBeTruthy();
    const log = await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'work_term_deleted' AND target = $1`, [
      `core.work_term:${list[1]!.id}`,
    ]);
    expect(log.rows[0].n).toBe(1);

    // 지운 뒤에도 새 근로조건을 더할 수 있다(겹침 검사는 살아 있는 이력끼리)
    const again = await h.call('POST', `/api/staff/${s.staffId}/terms`, {
      cookie: ownerCookie,
      body: { start: addDaysIso(today(), -300), employmentType: 'regular', dailyMinutes: [480, 480, 480, 480, 480, 0, 0] },
    });
    expect(again.status).toBeLessThan(300);
    expect(await terms(s.staffId)).toHaveLength(2);
  });

  it('첫(입사) 이력은 지울 수 없다', async () => {
    const s = await h.addStaff('가짜이력B', { hire: addDaysIso(today(), -500) });
    const [first] = await terms(s.staffId);
    const r = await h.call('POST', `/api/staff/${s.staffId}/terms/${first!.id}/delete`, { cookie: ownerCookie });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('first_term');
  });

  it('원장만 지울 수 있다', async () => {
    const s = await h.addStaff('가짜이력C', { hire: addDaysIso(today(), -500) });
    await h.call('POST', `/api/staff/${s.staffId}/terms`, {
      cookie: ownerCookie,
      body: { start: addDaysIso(today(), -100), employmentType: 'regular', dailyMinutes: [480, 480, 480, 480, 0, 0, 0] },
    });
    const list = await terms(s.staffId);
    const r = await h.call('POST', `/api/staff/${s.staffId}/terms/${list[1]!.id}/delete`, { cookie: deskCookie });
    expect(r.status).toBe(403);
  });
});
