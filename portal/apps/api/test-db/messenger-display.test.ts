// 0022 메신저 보관 설정(Q27)·사람 목록 표시(Q28) API: 원장만, 형식 검사, 바꿀 때마다 접속 기록 'setting_changed'. 가짜 데이터만.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;
let staffCookie: string;
let lead: { staffId: string };
let desk: { staffId: string };
beforeAll(async () => {
  h = await setup();
  ownerCookie = await h.loginOwner((await h.device('owner')).cookie);
  lead = await h.addStaff('가짜팀장');
  desk = await h.addStaff('가짜데스크', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
  staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, lead.staffId);
});
afterAll(async () => {
  await h?.close();
});

const lastLog = async (target: string) =>
  (await h.m.query(`SELECT detail FROM ops.access_log WHERE event = 'setting_changed' AND target = $1 ORDER BY id DESC LIMIT 1`, [target])).rows[0]?.detail;
const settingValue = async (key: string) => (await h.m.query(`SELECT value FROM core.setting WHERE key = $1`, [key])).rows[0].value;

describe('메신저 설정·표시 (0022)', () => {
  it('보관 기간: 90일(기본) 또는 null(영구 보관)만, 원장만, 바꾸면 접속 기록(before·after), 새 메시지부터 적용', async () => {
    const s = await h.call('GET', '/api/settings', { cookie: ownerCookie });
    expect(s.status).toBe(200);
    const put = (value: unknown, cookie = ownerCookie) => h.call('PUT', '/api/settings/messenger_message_retention_days', { cookie, body: { value } });
    for (const bad of [30, 0, 365, '90', 'forever', true]) expect((await put(bad)).status, String(bad)).toBe(400);
    expect((await put(null, deskCookie)).status).toBe(403);
    expect((await put(null, staffCookie)).status).toBe(403);
    expect(await settingValue('messenger_message_retention_days')).toBe(90);
    expect((await put(null)).status).toBe(200);
    expect(await settingValue('messenger_message_retention_days')).toBeNull();
    expect(await lastLog('setting:messenger_message_retention_days')).toEqual({ before: 90, after: null });
    // 영구 보관 중 보낸 메시지는 purge_after NULL(설정을 넣는 순간 읽음)
    const r = await h.m.query(`SELECT messenger.message_purge_after_default() AS p`);
    expect(r.rows[0].p).toBeNull();
    expect((await put(90)).status).toBe(200);
    expect(await lastLog('setting:messenger_message_retention_days')).toEqual({ before: null, after: 90 });
  });

  it('직종 보이기: true/false만, 원장만, 기록, 뷰의 job_title이 따라감', async () => {
    const put = (value: unknown, cookie = ownerCookie) => h.call('PUT', '/api/settings/messenger_directory_show_job_title', { cookie, body: { value } });
    for (const bad of ['true', 1, null]) expect((await put(bad)).status, String(bad)).toBe(400);
    expect((await put(true, deskCookie)).status).toBe(403);
    expect(await settingValue('messenger_directory_show_job_title')).toBe(false);
    const job = async () => (await h.m.query(`SELECT job_title FROM messenger.v_person_directory WHERE person_id = $1`, [lead.staffId])).rows[0].job_title;
    expect(await job()).toBeNull();
    expect((await put(true)).status).toBe(200);
    expect(await job()).toBe('치과위생사');
    expect(await lastLog('setting:messenger_directory_show_job_title')).toEqual({ before: false, after: true });
    expect((await put(false)).status).toBe(200);
    expect(await job()).toBeNull();
  });

  it('직원 메신저 표시: 원장만 보고 고침(데스크·직원 403), 자동 데스크 접두어, 팀장 접두어, 표시 이름 덮어쓰기, 형식 검사, 기록', async () => {
    const url = (id: string) => `/api/staff/${id}/display-label`;
    for (const c of [deskCookie, staffCookie]) {
      expect((await h.call('GET', url(lead.staffId), { cookie: c })).status).toBe(403);
      expect((await h.call('PUT', url(lead.staffId), { cookie: c, body: { prefix: '팀장', displayName: null } })).status).toBe(403);
    }
    expect((await h.call('GET', url(desk.staffId), { cookie: ownerCookie })).body).toEqual({ hasLabel: false, prefix: null, displayName: null, autoPrefix: '데스크', effective: '데스크 가짜데스크' });
    expect((await h.call('GET', url(lead.staffId), { cookie: ownerCookie })).body).toEqual({ hasLabel: false, prefix: null, displayName: null, autoPrefix: null, effective: '가짜팀장' });

    for (const bad of [{ prefix: '가'.repeat(11), displayName: null }, { prefix: null, displayName: '가'.repeat(21) }, { prefix: '팀장' }, { prefix: '팀장', displayName: null, phone: '010' }]) {
      expect((await h.call('PUT', url(lead.staffId), { cookie: ownerCookie, body: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await h.call('PUT', url('00000000-0000-7000-8000-000000000000'), { cookie: ownerCookie, body: { prefix: '팀장', displayName: null } })).status).toBe(404);

    const p = await h.call('PUT', url(lead.staffId), { cookie: ownerCookie, body: { prefix: ' 팀장 ', displayName: '' } });
    expect(p.status).toBe(200);
    expect(p.body).toEqual({ hasLabel: true, prefix: '팀장', displayName: null, autoPrefix: null, effective: '팀장 가짜팀장' });
    expect(await lastLog(`display_label:staff:${lead.staffId}`)).toEqual({
      before: { prefix: null, displayName: null, effective: '가짜팀장', auto: true },
      after: { prefix: '팀장', displayName: null, effective: '팀장 가짜팀장' },
    });
    const v = await h.m.query(`SELECT display_prefix, display_name FROM messenger.v_person_directory WHERE person_id = $1`, [lead.staffId]);
    expect(v.rows[0]).toEqual({ display_prefix: '팀장', display_name: '팀장 가짜팀장' });

    // 데스크 직원: 빈 접두어로 저장하면 자동 '데스크'도 없어짐
    const d = await h.call('PUT', url(desk.staffId), { cookie: ownerCookie, body: { prefix: null, displayName: null } });
    expect(d.body.effective).toBe('가짜데스크');
    expect(await lastLog(`display_label:staff:${desk.staffId}`)).toMatchObject({ before: { prefix: '데스크', auto: true }, after: { prefix: null, effective: '가짜데스크' } });

    // 표시 이름이 있으면 그것만
    const o = await h.call('PUT', url(lead.staffId), { cookie: ownerCookie, body: { prefix: '팀장', displayName: '보존과 원장' } });
    expect(o.body.effective).toBe('보존과 원장');
    const v2 = await h.m.query(`SELECT name, display_prefix, display_name FROM messenger.v_person_directory WHERE person_id = $1`, [lead.staffId]);
    expect(v2.rows[0]).toEqual({ name: '가짜팀장', display_prefix: null, display_name: '보존과 원장' });
  });

  it('원장 표시 이름: 기본 대표원장, 원장만, 기록, 빈 칸이면 기본으로', async () => {
    expect((await h.call('GET', '/api/owner/display-label', { cookie: ownerCookie })).body).toEqual({ displayName: null, defaultName: '대표원장', effective: '대표원장' });
    expect((await h.call('GET', '/api/owner/display-label', { cookie: deskCookie })).status).toBe(403);
    expect((await h.call('PUT', '/api/owner/display-label', { cookie: staffCookie, body: { displayName: '가짜' } })).status).toBe(403);
    expect((await h.call('PUT', '/api/owner/display-label', { cookie: ownerCookie, body: { displayName: '가'.repeat(21) } })).status).toBe(400);
    const r = await h.call('PUT', '/api/owner/display-label', { cookie: ownerCookie, body: { displayName: '가짜 대표' } });
    expect(r.body).toEqual({ displayName: '가짜 대표', defaultName: '대표원장', effective: '가짜 대표' });
    expect(await lastLog(`display_label:owner:${h.ownerId}`)).toEqual({ before: { displayName: null, effective: '대표원장' }, after: { displayName: '가짜 대표', effective: '가짜 대표' } });
    const v = await h.m.query(`SELECT display_name FROM messenger.v_person_directory WHERE person_id = $1`, [h.ownerId]);
    expect(v.rows[0].display_name).toBe('가짜 대표');
    expect((await h.call('PUT', '/api/owner/display-label', { cookie: ownerCookie, body: { displayName: ' ' } })).body.effective).toBe('대표원장');
  });
});
