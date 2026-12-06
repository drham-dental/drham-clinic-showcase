// 출퇴근 (ToDo 4.7): QR·PIN 출퇴근, 취소, 사진(동의·기기·저해상도·열람 기록·파기), S11~S14.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeDuePhotos } from '../src/services/photos.ts';
import { addDaysIso, PIN, seoulToday, setup, type Harness } from './harness.ts';

let h: Harness;
let kiosk: { id: string; cookie: string };
let ownerCookie: string;

const sha256 = (s: string) => createHash('sha256').update(s).digest();

async function card(staffId: string): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  await h.m.query(`INSERT INTO attendance.card (staff_id, token_hash) VALUES ($1, $2)`, [staffId, sha256(token)]);
  return token;
}

/** 헤더만 있는 작은 JPEG(가로·세로 지정). 형식·크기 검사용 */
function jpeg(width: number, height: number, pad = 0): Buffer {
  const app0 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  return Buffer.concat([app0, sof, Buffer.alloc(pad, 0), Buffer.from([0xff, 0xd9])]);
}

beforeAll(async () => {
  h = await setup();
  kiosk = await h.device('kiosk');
  const owner = await h.device('owner');
  ownerCookie = await h.loginOwner(owner.cookie);
  await h.m.query(`UPDATE core.setting SET value = '0' WHERE key = 'punch_duplicate_window_seconds'`);
});
afterAll(async () => {
  await h?.close();
});

describe('QR 카드 출퇴근', () => {
  it('첫 스캔 = 출근, 다음 = 퇴근, 세 번째 = 이미 완료(Q17). 시각은 서버 시각', async () => {
    const s = await h.addStaff('가짜카드');
    const token = await card(s.staffId);
    const t0 = Date.now();
    const a = await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } });
    expect(a.body).toMatchObject({ result: 'recorded', direction: 'in', name: '가짜카드', needsReview: false, photoRequired: false });
    expect(Math.abs(new Date(a.body.punchedAt).getTime() - t0)).toBeLessThan(5000);
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } })).body.direction).toBe('out');
    // Q17 결정: 퇴근 뒤 같은 카드 → '이미 퇴근 완료', 아무 기록도 만들지 않음
    const before = (await h.m.query(`SELECT count(*)::int AS n FROM attendance.punch WHERE staff_id = $1`, [s.staffId])).rows[0].n;
    const third = await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } });
    expect(third.body.result).toBe('already_complete');
    expect(third.body.message).toContain('이미 퇴근 완료');
    expect((await h.m.query(`SELECT count(*)::int AS n FROM attendance.punch WHERE staff_id = $1`, [s.staffId])).rows[0].n).toBe(before);
    expect((await h.m.query(`SELECT count(*)::int AS n FROM attendance.punch_review r JOIN attendance.punch p ON p.id = r.punch_id WHERE p.staff_id = $1`, [s.staffId])).rows[0].n).toBe(0);
    const board = (await h.call('GET', '/api/kiosk/board', { cookie: kiosk.cookie })).body;
    const tile = board.staff.find((x: { staffId: string }) => x.staffId === s.staffId);
    expect(tile.clockIn).not.toBeNull();
    expect(tile.clockOut).not.toBeNull();
    expect(Object.keys(tile).sort()).toEqual(['clockIn', 'clockOut', 'compensatoryHalfDay', 'leaveUnit', 'name', 'pinKind', 'pinLocked', 'staffId']); // 연락처·사유·잔여 없음. compensatoryHalfDay는 보상반차 표시만, pinKind는 자판 종류만(PIN·해시 아님, PR-4)
  });

  it('60초 안 재스캔은 한 번만 기록, 모르는 카드·무효 카드는 거부', async () => {
    await h.m.query(`UPDATE core.setting SET value = '60' WHERE key = 'punch_duplicate_window_seconds'`);
    const s = await h.addStaff('가짜중복스캔');
    const token = await card(s.staffId);
    await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } });
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } })).body.result).toBe('duplicate_ignored');
    await h.m.query(`UPDATE core.setting SET value = '0' WHERE key = 'punch_duplicate_window_seconds'`);
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token: 'z'.repeat(32) } })).body.result).toBe('unknown_card');
    await h.m.query(`UPDATE attendance.card SET revoked_at = now(), revoke_reason = '분실' WHERE staff_id = $1`, [s.staffId]);
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } })).body.result).toBe('unknown_card');
  });

  it('출퇴근은 키오스크 기기에서만(데스크 PC에서 스캔 거부)', async () => {
    const desk = await h.device('desk');
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: desk.cookie, body: { token: 'z'.repeat(32) } })).status).toBe(403);
  });

  it('찍은 직후 5초 안 같은 기기에서만 취소', async () => {
    const s = await h.addStaff('가짜취소');
    const token = await card(s.staffId);
    const p = (await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } })).body;
    const other = await h.device('kiosk');
    expect((await h.call('POST', '/api/kiosk/cancel', { cookie: other.cookie, body: { punchId: p.punchId } })).status).toBe(404);
    expect((await h.call('POST', '/api/kiosk/cancel', { cookie: kiosk.cookie, body: { punchId: p.punchId } })).body.result).toBe('cancelled');
    // 취소했으니 다시 찍으면 다시 '출근'
    expect((await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } })).body.direction).toBe('in');
  });

  it('PIN 출퇴근(카드 분실 예비): 사진 없이 기록되고 원장 확인 대기, 원장이 확인', async () => {
    const s = await h.addStaff('가짜핀출근');
    const r = await h.call('POST', '/api/kiosk/pin-punch', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: PIN } });
    expect(r.body).toMatchObject({ result: 'recorded', needsReview: true, photoRequired: false });
    const reviews = (await h.call('GET', '/api/attendance/reviews', { cookie: ownerCookie })).body.reviews;
    expect(reviews.find((x: { punch_id: string }) => Number(x.punch_id) === r.body.punchId)).toMatchObject({ reason: 'pin', name: '가짜핀출근' });
    expect((await h.call('POST', '/api/attendance/reviews/confirm', { cookie: ownerCookie, body: { punchIds: [r.body.punchId] } })).body.confirmed).toBe(1);
    expect((await h.call('POST', '/api/kiosk/pin-punch', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: '1199' } })).status).toBe(401);
  });
});

describe('출퇴근 사진(동의한 직원만, 찍은 기기에서, 저해상도 1장)', () => {
  let staffId: string;
  let punchId: number;
  it('동의서를 등록하고 기능을 켜면 스캔 결과가 "사진 필요"를 알려 주고, 사진 1장이 서버 내부 폴더에 저장된다', async () => {
    const s = await h.addStaff('가짜사진');
    staffId = s.staffId;
    const desk = await h.device('desk');
    const deskStaff = await h.addStaff('가짜사진데스크', { desk: true });
    void deskStaff;
    // 동의서(docs/출퇴근사진_동의서_초안.md)를 등록하기 전에는 기능을 켤 수 없다(결정 2026-10-19)
    const early = await h.call('PUT', '/api/settings/attendance_photo_enabled', { cookie: ownerCookie, body: { value: true } });
    expect(early.status).toBe(409);
    expect(early.body.message).toContain('동의서');
    const c = await h.call('POST', `/api/staff/${staffId}/consents`, {
      cookie: ownerCookie,
      body: { decision: 'consented', consentVersion: '2026-10-초안', decidedOn: seoulToday(), retentionDays: 30, documentLocation: '원장실 금고(가짜)' },
    });
    expect(c.status).toBe(200);
    expect((await h.call('PUT', '/api/settings/attendance_photo_enabled', { cookie: ownerCookie, body: { value: true } })).status).toBe(200);
    const token = await card(staffId);
    const p = (await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } })).body;
    expect(p.photoRequired).toBe(true);
    punchId = p.punchId;
    // 해상도가 크면 거부(얼굴인식 금지 조건: 640×480 이하)
    const big = await h.call('POST', '/api/kiosk/photo', { cookie: kiosk.cookie, body: { punchId, image: jpeg(1280, 720).toString('base64') } });
    expect(big.status).toBe(400);
    expect(big.body.message).toMatch(/640×480 이하/);
    expect((await h.call('POST', '/api/kiosk/photo', { cookie: kiosk.cookie, body: { punchId, image: Buffer.from('GIF89a-not-allowed').toString('base64') } })).status).toBe(400);
    // 다른 기기에서는 붙일 수 없다(DB가 거부)
    const other = await h.device('kiosk');
    const wrong = await h.call('POST', '/api/kiosk/photo', { cookie: other.cookie, body: { punchId, image: jpeg(320, 240).toString('base64') } });
    expect(wrong.status).toBe(409);
    const ok = await h.call('POST', '/api/kiosk/photo', { cookie: kiosk.cookie, body: { punchId, image: jpeg(320, 240, 100).toString('base64') } });
    expect(ok.status).toBe(200);
    const row = (await h.m.query(`SELECT storage_ref, width, height, content_type, expires_at - captured_at AS keep FROM photo.punch_photo WHERE punch_id = $1`, [punchId])).rows[0];
    expect(row).toMatchObject({ width: 320, height: 240, content_type: 'image/jpeg' });
    expect(row.keep.days).toBe(30);
    expect(existsSync(join(h.config.dataDir, row.storage_ref))).toBe(true);
    // 실패한 시도(다른 기기)는 파일을 남기지 않는다: photos 폴더 안 파일은 1개
    const files = (await h.m.query(`SELECT count(*)::int AS n FROM photo.punch_photo`)).rows[0].n;
    expect(files).toBe(1);
    // 데스크는 사진을 볼 수 없다
    const deskCookie = await h.loginDesk(desk.cookie);
    expect((await h.call('GET', `/api/attendance/punches/${punchId}/photo`, { cookie: deskCookie })).status).toBe(403);
  });

  it('원장 열람: 한 번에 한 장, 볼 때마다 접속 기록', async () => {
    const before = (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'view_photo'`)).rows[0].n;
    const r = await h.call('GET', `/api/attendance/punches/${punchId}/photo`, { cookie: ownerCookie });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/jpeg');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.raw.equals(jpeg(320, 240, 100))).toBe(true);
    const after = (await h.m.query(`SELECT count(*)::int AS n FROM ops.access_log WHERE event = 'view_photo'`)).rows[0].n;
    expect(after).toBe(before + 1);
    const avail = await h.call('GET', `/api/attendance/photos?staffId=${staffId}&from=${seoulToday()}&to=${seoulToday()}`, { cookie: ownerCookie });
    expect(avail.body.photos).toEqual([{ punchId, available: true }]);
  });

  it('동의를 철회하면 다음 파기 작업 때 DB 표시와 파일이 함께 지워진다', async () => {
    const row = (await h.m.query(`SELECT storage_ref FROM photo.punch_photo WHERE punch_id = $1`, [punchId])).rows[0];
    expect((await h.call('POST', `/api/staff/${staffId}/consents/withdraw`, { cookie: ownerCookie, body: { withdrawnOn: seoulToday() } })).status).toBe(200);
    const ops = new Kysely<object>({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: h.db.url('ops_writer'), max: 1 }) }) });
    try {
      const r = await purgeDuePhotos(ops, h.config.dataDir);
      expect(r).toEqual({ expired: 0, withdrawn: 1, fileErrors: 0 });
    } finally {
      await ops.destroy();
    }
    expect(existsSync(join(h.config.dataDir, row.storage_ref))).toBe(false);
    expect((await h.call('GET', `/api/attendance/punches/${punchId}/photo`, { cookie: ownerCookie })).body.code).toBe('no_photo');
    void readFileSync;
  });
});

describe('휴게 미사용 요청과 휴게 경고 (S11~S13)', () => {
  it('S12: 2026-12-10 전에는 4시간 근무일에도 선택지를 보여 주지 않고, 요청도 저장되지 않는다', async () => {
    const s = await h.addStaff('가짜4시간', { minutes: [240, 240, 240, 240, 240, 0, 0] });
    const token = await card(s.staffId);
    const today = seoulToday();
    const r = await h.call('POST', '/api/kiosk/scan', { cookie: kiosk.cookie, body: { token } });
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const expected = today >= '2026-12-10' && dow >= 1 && dow <= 5;
    expect(r.body.restWaiverAvailable).toBe(expected);
    const w = await h.call('POST', '/api/kiosk/rest-waiver', { cookie: kiosk.cookie, body: { staffId: s.staffId, pin: PIN } });
    expect(w.status).toBe(expected ? 200 : 409);
  });

  it('S11·S13·S12(6시간): 주간 근무시간표의 휴게 공제와 경고', async () => {
    const four = await h.addStaff('가짜12월4시간', { minutes: [240, 240, 240, 240, 240, 0, 0] });
    const six = await h.addStaff('가짜12월6시간', { minutes: [360, 360, 360, 360, 360, 0, 0] });
    const punch = (staffId: string, day: string, from: string, to: string) =>
      h.m.query(
        `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES ($1, $2::date, ($2::text || 'T' || $3::text || ':00+09:00')::timestamptz, 'in', 'pin'),
                ($1, $2::date, ($2::text || 'T' || $4::text || ':00+09:00')::timestamptz, 'out', 'pin')`,
        [staffId, day, from, to],
      );
    // 2026-12-14(월): 4시간 + 본인 PIN 휴게 미사용 요청 + 휴게 0 기록 → 경고 없음(S11)
    await punch(four.staffId, '2026-12-14', '09:00', '13:00');
    await h.m.query(`INSERT INTO attendance.rest_waiver (staff_id, work_date, confirmed_by) VALUES ($1, '2026-12-14', 'self_pin')`, [four.staffId]);
    // 2026-12-15(화): 4시간 + 휴게 0 기록, 요청 없음 → 휴게 미부여 경고(S13)
    await punch(four.staffId, '2026-12-15', '09:00', '13:00');
    for (const day of ['2026-12-14', '2026-12-15']) {
      expect(
        (await h.call('POST', '/api/attendance/corrections', { cookie: ownerCookie, body: { staffId: four.staffId, workDate: day, field: 'break_minutes', breakMinutes: 0, reason: '휴게 없이 근무(가짜)' } })).status,
      ).toBe(200);
    }
    const week = (await h.call('GET', `/api/attendance/week?staffId=${four.staffId}&date=2026-12-14`, { cookie: ownerCookie })).body;
    const mon = week.days.find((x: { date: string }) => x.date === '2026-12-14');
    const tue = week.days.find((x: { date: string }) => x.date === '2026-12-15');
    expect(mon).toMatchObject({ netMinutes: 240, breakMinutes: 0, waiverValid: true, warnings: [] });
    expect(tue.warnings.map((w: { code: string }) => w.code)).toEqual(['insufficient_break']);
    expect(week.totalNetMinutes).toBe(480);
    expect(week.fifteenHours).toMatchObject({ leaveApplies: true });

    // 2026-12-16: 6시간 근무일, 휴게 20분 기록 → 선택지 대상 아님, 30분 미만 경고(S12)
    await punch(six.staffId, '2026-12-16', '09:00', '15:20');
    await h.call('POST', '/api/attendance/corrections', { cookie: ownerCookie, body: { staffId: six.staffId, workDate: '2026-12-16', field: 'break_minutes', breakMinutes: 20, reason: '가짜' } });
    const w6 = (await h.call('GET', `/api/attendance/week?staffId=${six.staffId}&date=2026-12-16`, { cookie: ownerCookie })).body;
    const wed = w6.days.find((x: { date: string }) => x.date === '2026-12-16');
    expect(wed.waiverEligible).toBe(false);
    expect(wed.warnings.map((w: { code: string }) => w.code)).toEqual(['insufficient_break']);
  });
});

describe('⑦ 주간 근무시간: 승인된 연차', () => {
  it('승인된 연차·반차는 그날 칸과 연차 합계에 들어가고, 대기 중인 신청은 넣지 않는다', async () => {
    const s = await h.addStaff('가짜주간연차');
    const kiosk = await h.device('kiosk');
    const cookie = await h.loginStaff(kiosk.cookie, s.staffId);
    let day = addDaysIso(seoulToday(), 7);
    while ([0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) day = addDaysIso(day, 1);
    const next = addDaysIso(day, new Date(`${day}T00:00:00Z`).getUTCDay() === 5 ? 3 : 1);
    const half = (await h.call('POST', '/api/leave/requests', { cookie, body: { date: day, unit: 'half_am' } })).body.request.id;
    await h.call('POST', '/api/leave/requests', { cookie, body: { date: next, unit: 'full' } }); // 대기 그대로
    expect((await h.call('POST', '/api/leave/approve', { cookie: ownerCookie, body: { ids: [half] } })).status).toBe(200);
    const week = (await h.call('GET', `/api/attendance/week?staffId=${s.staffId}&date=${day}`, { cookie: ownerCookie })).body;
    expect(week.days.find((x: { date: string }) => x.date === day).leave).toEqual({ unit: 'half_am', minutes: 240 });
    const nextDay = week.days.find((x: { date: string }) => x.date === next);
    if (nextDay) expect(nextDay.leave).toBeNull();
    expect(week.totalLeaveMinutes).toBe(240);
  });
});

describe('Q17: 재출근 등 예외는 원장이 수동으로 추가', () => {
  it('원장만 출근·퇴근·휴게를 한 번에 추가(확인된 보정 기록), 원본은 그대로', async () => {
    const s = await h.addStaff('가짜재출근');
    const day = '2026-10-16';
    await h.m.query(
      `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES ($1, $2, '2026-10-16T09:00:00+09:00', 'in', 'pin'), ($1, $2, '2026-10-16T13:00:00+09:00', 'out', 'pin')`,
      [s.staffId, day],
    );
    const body = { staffId: s.staffId, workDate: day, clockOut: '18:00', breakMinutes: 120, reason: '오후 재출근(15:00~18:00, 가짜)' };
    const desk = await h.device('desk');
    if (!(await h.m.query(`SELECT 1 FROM core.account WHERE login_id = 'desk1'`)).rowCount) await h.addStaff('가짜Q17데스크', { desk: true });
    const deskCookie = await h.loginDesk(desk.cookie);
    expect((await h.call('POST', '/api/attendance/manual-entry', { cookie: deskCookie, body })).status).toBe(403);
    expect((await h.call('POST', '/api/attendance/manual-entry', { cookie: ownerCookie, body: { staffId: s.staffId, workDate: day, reason: '빈 입력' } })).status).toBe(400);
    const r = await h.call('POST', '/api/attendance/manual-entry', { cookie: ownerCookie, body });
    expect(r.status).toBe(200);
    expect(r.body.corrections.map((c: { field: string; status: string }) => [c.field, c.status])).toEqual([['clock_out', 'confirmed'], ['break_minutes', 'confirmed']]);
    const week = (await h.call('GET', `/api/attendance/week?staffId=${s.staffId}&date=${day}`, { cookie: ownerCookie })).body;
    const fri = week.days.find((x: { date: string }) => x.date === day);
    expect(fri).toMatchObject({ grossMinutes: 540, breakMinutes: 120, breakSource: 'recorded', netMinutes: 420, corrected: true });
    expect(new Date(fri.originalOut).toISOString()).toBe('2026-10-16T04:00:00.000Z'); // 원본 13:00 그대로
  });
});

describe('S14: 데스크 출퇴근 보정', () => {
  it('원본 보존, 사유 필수, 원장 확인 전에는 반영 안 됨, 감사 기록', async () => {
    const s = await h.addStaff('가짜보정');
    const day = '2026-10-15';
    await h.m.query(
      `INSERT INTO attendance.punch (staff_id, work_date, punched_at, direction, method) VALUES ($1, $2, '2026-10-15T09:12:00+09:00', 'in', 'pin'), ($1, $2, '2026-10-15T18:00:00+09:00', 'out', 'pin')`,
      [s.staffId, day],
    );
    const desk = await h.device('desk');
    const deskStaffId = (await h.m.query(`SELECT staff_id FROM core.account WHERE login_id = 'desk1'`)).rows[0]?.staff_id;
    if (!deskStaffId) await h.addStaff('가짜보정데스크', { desk: true });
    const deskCookie = await h.loginDesk(desk.cookie);
    const noReason = await h.call('POST', '/api/attendance/corrections', { cookie: deskCookie, body: { staffId: s.staffId, workDate: day, field: 'clock_in', time: '09:00', reason: '' } });
    expect(noReason.status).toBe(400);
    const r = await h.call('POST', '/api/attendance/corrections', { cookie: deskCookie, body: { staffId: s.staffId, workDate: day, field: 'clock_in', time: '09:00', reason: '카드를 늦게 찍음(가짜)' } });
    expect(r.body.correction.status).toBe('pending');
    const rec = async () => (await h.m.query(`SELECT clock_in, original_in, corrected FROM attendance.daily_record WHERE staff_id = $1 AND work_date = $2`, [s.staffId, day])).rows[0];
    expect((await rec()).corrected).toBe(false);
    // 데스크는 확인할 수 없다
    expect((await h.call('POST', `/api/attendance/corrections/${r.body.correction.id}/confirm`, { cookie: deskCookie, body: {} })).status).toBe(403);
    const pending = (await h.call('GET', '/api/attendance/corrections?status=pending', { cookie: ownerCookie })).body.corrections;
    expect(pending.some((x: { id: string }) => x.id === r.body.correction.id)).toBe(true);
    expect((await h.call('POST', `/api/attendance/corrections/${r.body.correction.id}/confirm`, { cookie: ownerCookie, body: {} })).body.correction.status).toBe('confirmed');
    const after = await rec();
    expect(after.corrected).toBe(true);
    expect(new Date(after.clock_in).toISOString()).toBe('2026-10-15T00:00:00.000Z');
    expect(new Date(after.original_in).toISOString()).toBe('2026-10-15T00:12:00.000Z'); // 원본 그대로
    const audit = await h.m.query(`SELECT count(*)::int AS n FROM ops.audit_log WHERE table_name = 'attendance.correction' AND row_id = $1`, [r.body.correction.id]);
    expect(audit.rows[0].n).toBe(2); // 요청 + 확인
    // 확인된 보정은 다시 바꿀 수 없다
    expect((await h.call('POST', `/api/attendance/corrections/${r.body.correction.id}/withdraw`, { cookie: ownerCookie, body: {} })).status).toBe(409);
  });

  it('직원은 본인 주간 근무시간만', async () => {
    const a = await h.addStaff('가짜주간본인');
    const b = await h.addStaff('가짜주간동료');
    const cookie = await h.loginStaff(kiosk.cookie, a.staffId);
    expect((await h.call('GET', '/api/attendance/week', { cookie })).body.staffId).toBe(a.staffId);
    expect((await h.call('GET', `/api/attendance/week?staffId=${b.staffId}`, { cookie })).status).toBe(403);
  });
});
