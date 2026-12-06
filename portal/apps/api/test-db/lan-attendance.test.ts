// 자동 출석 API: 동의 없으면 등록 불가, 수정은 감사 로그, 기존 punch는 그대로.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_LAN_SCHEDULE } from '../src/lan-attendance.ts';
import { setup, seoulToday, type Harness } from './harness.ts';

let h: Harness;
let ownerCookie: string;
let deskCookie: string;

beforeAll(async () => {
  h = await setup();
  const owner = await h.device('owner');
  ownerCookie = await h.loginOwner(owner.cookie);
  await h.addStaff('가짜출석데스크', { desk: true });
  deskCookie = await h.loginDesk((await h.device('desk')).cookie);
});
afterAll(() => h?.close());

describe('자동 출석 API', () => {
  it('동의 전 등록은 거절하고, 개인 Wi-Fi 주소는 안내한다', async () => {
    const s = await h.addStaff('가짜출석');
    const day = seoulToday();
    const early = await h.call('PUT', `/api/staff/${s.staffId}/lan-device`, { cookie: ownerCookie, body: { mac: '00:1a:2b:3c:4d:5e' } });
    expect(early.status).toBe(400);
    expect(early.body.message).toMatch(/동의/);
    expect((await h.call('PUT', `/api/staff/${s.staffId}/lan-consent`, { cookie: ownerCookie, body: { consentedOn: day } })).status).toBe(200);
    const local = await h.call('PUT', `/api/staff/${s.staffId}/lan-device`, { cookie: ownerCookie, body: { mac: '02:1a:2b:3c:4d:5e' } });
    expect(local.status).toBe(400);
    expect(local.body.message).toContain('개인 Wi-Fi 주소');
    expect((await h.call('PUT', `/api/staff/${s.staffId}/lan-device`, { cookie: ownerCookie, body: { mac: '00-1A-2B-3C-4D-5E' } })).body.mac).toBe('00:1a:2b:3c:4d:5e');
    const staffCookie = await h.loginStaff((await h.device('kiosk')).cookie, s.staffId);
    expect((await h.call('PUT', `/api/staff/${s.staffId}/lan-device`, { cookie: staffCookie, body: { mac: '00:11:22:33:44:55' } })).status).toBe(403);
  });

  it('첫 시각만 출석이고, 원장·데스크 수정은 감사 로그에 남으며 punch는 늘지 않는다', async () => {
    const s = await h.addStaff('가짜출석둘');
    const day = seoulToday();
    await h.call('PUT', '/api/settings/lan_attendance_enabled', { cookie: ownerCookie, body: { value: true } });
    await h.call('PUT', '/api/settings/lan_attendance_schedule', { cookie: ownerCookie, body: { value: DEFAULT_LAN_SCHEDULE } });
    expect((await h.call('PUT', `/api/staff/${s.staffId}/lan-consent`, { cookie: deskCookie, body: { consentedOn: day } })).status).toBe(403);
    expect((await h.call('PUT', `/api/staff/${s.staffId}/lan-device`, { cookie: deskCookie, body: { mac: '00:10:20:30:40:50' } })).status).toBe(403);
    await h.call('PUT', `/api/staff/${s.staffId}/lan-consent`, { cookie: ownerCookie, body: { consentedOn: day } });
    await h.call('PUT', `/api/staff/${s.staffId}/lan-device`, { cookie: ownerCookie, body: { mac: '00:10:20:30:40:50' } });
    const seen = `${day}T09:12:00+09:00`;
    expect((await h.m.query(`SELECT attendance.lan_note_seen($1, $2::timestamptz) AS r`, [s.staffId, seen])).rows[0].r).toBe('recorded');
    expect((await h.m.query(`SELECT attendance.lan_note_seen($1, $2::timestamptz) AS r`, [s.staffId, `${day}T18:10:00+09:00`])).rows[0].r).toBe('already');
    const board = await h.call('GET', `/api/lan-attendance?date=${day}`, { cookie: deskCookie });
    const row = board.body.rows.find((r: { staffId: string }) => r.staffId === s.staffId);
    expect(row.auto).toBe(true);
    expect(row.corrected).toBe(false);
    const noReason = await h.call('POST', '/api/lan-attendance/corrections', { cookie: deskCookie, body: { staffId: s.staffId, workDate: day, time: '09:00', reason: '' } });
    expect(noReason.status).toBe(400);
    const fixed = await h.call('POST', '/api/lan-attendance/corrections', { cookie: deskCookie, body: { staffId: s.staffId, workDate: day, time: '09:00', reason: '가짜 수정' } });
    expect(fixed.status).toBe(200);
    const after = (await h.m.query(`SELECT corrected_seen_at IS NOT NULL AS c, seen_at FROM attendance.lan_presence WHERE staff_id = $1`, [s.staffId])).rows[0];
    expect(after.c).toBe(true);
    expect(new Date(after.seen_at).toISOString()).toBe(new Date(seen).toISOString());
    const audit = await h.m.query(`SELECT count(*)::int AS n FROM ops.audit_log WHERE table_name = 'attendance.lan_presence' AND operation = 'UPDATE'`);
    expect(audit.rows[0].n).toBeGreaterThan(0);
    expect((await h.m.query(`SELECT count(*)::int AS n FROM attendance.punch WHERE staff_id = $1`, [s.staffId])).rows[0].n).toBe(0);
    expect((await h.m.query(`SELECT count(*)::int AS n FROM attendance.lan_observation WHERE staff_id = $1`, [s.staffId])).rows[0].n).toBe(0);
    await h.call('POST', `/api/staff/${s.staffId}/lan-consent/withdraw`, { cookie: ownerCookie, body: {} });
    expect((await h.m.query(`SELECT count(*)::int AS n FROM attendance.lan_device WHERE staff_id = $1`, [s.staffId])).rows[0].n).toBe(0);
  });

  it('겹치는 같은 간격과 기능 끄기는 설정에서 막거나 기본이 꺼짐이다', async () => {
    const overlap = await h.call('PUT', '/api/settings/lan_attendance_schedule', {
      cookie: ownerCookie,
      body: { value: { ranges: { 1: [{ start: '08:00', end: '10:00' }, { start: '09:00', end: '11:00' }], 10: [] } } },
    });
    expect(overlap.status).toBe(400);
    expect(overlap.body.message).toContain('겹칩');
    const hourly = await h.call('PUT', '/api/settings/lan_attendance_schedule', {
      cookie: ownerCookie,
      body: { value: { ranges: { 60: [{ start: '09:00', end: '18:00' }] } } },
    });
    expect(hourly.status).toBe(400);
  });
});
