// 출퇴근 사진 조건 (ToDo 결정 '출퇴근 사진 조건 확정', docs/legal-check.md '출퇴근 사진 촬영' 앱 규칙)
// 직원별 동의·거부·철회 기록, 30일 파기, 원장 열람 기록, NAS 백업 제외(서버 디스크에만 30일, 클라우드는 아예 없음), 얼굴인식 금지, 사진 없는 출퇴근은 원장 확인.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { asRole, createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { addStaff, issueCard, makeWorld, type Person, type World } from './fixtures.ts';

describe('출퇴근 사진 조건', () => {
  let db: TestDb;
  let m: pg.Client;
  let app: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    app = await db.connect('app_login');
    w = await makeWorld(m);
    // 키오스크 연결: 요청 문맥의 기기 = 출퇴근 태블릿(사진은 찍은 기기에서만 붙일 수 있음)
    await app.query(`SELECT set_config('app.device_id', $1, false)`, [w.kioskDeviceId]);
  });
  afterAll(async () => {
    await m?.end();
    await app?.end();
    await db?.drop();
  });
  beforeEach(async () => {
    await m.query(`UPDATE core.setting SET value = '0' WHERE key = 'punch_duplicate_window_seconds'`);
  });

  const owner = () => ({ accountId: w.ownerAccountId });
  const consent = (p: Person, decision = 'consented', days = 30) =>
    m.query(
      `INSERT INTO core.privacy_consent (staff_id, purpose, decision, consented_on, document_location, consent_version, retention_days, attachment_ref)
       VALUES ($1, 'attendance_photo', $2, '2026-10-01', CASE WHEN $2 = 'consented' THEN '원장실 금고 (가짜)' END, '2026-10-초안', $3, 'consents/2026/fake.pdf') RETURNING id`,
      [p.staffId, decision, days]);
  const scan = async (token: string, method = 'qr') =>
    (await app.query(`SELECT * FROM attendance.record_punch($1, $2, NULL, $3)`, [method, token, w.kioskDeviceId])).rows[0];
  const attach = (punchId: number, ref = `photos/2026/10/${punchId}.jpg`, opts = { w: 320, h: 240, size: 18000, type: 'image/jpeg' }) =>
    app.query(
      `INSERT INTO photo.punch_photo (punch_id, storage_ref, sha256, byte_size, content_type, width, height, expires_at)
       VALUES ($1, $2::text, sha256(convert_to($2::text, 'UTF8')), $3, $4, $5, $6, now())`, [punchId, ref, opts.size, opts.type, opts.w, opts.h]);

  describe('동의·거부·철회 기록', () => {
    it('동의서 판·동의한 보관 기간·원본 위치·스캔본 위치를 기록한다', async () => {
      const p = await addStaff(m, '가짜동의');
      await consent(p);
      const r = await m.query(`SELECT decision, consent_version, retention_days, attachment_ref FROM core.privacy_consent WHERE staff_id = $1`, [p.staffId]);
      expect(r.rows[0]).toEqual({ decision: 'consented', consent_version: '2026-10-초안', retention_days: 30, attachment_ref: 'consents/2026/fake.pdf' });
    });

    it('거부도 기록할 수 있고(원본 위치 없어도 됨), 거부는 동의로 치지 않는다', async () => {
      const p = await addStaff(m, '가짜거부');
      await consent(p, 'refused');
      const r = await m.query(`SELECT core.has_consent($1, 'attendance_photo', '2026-10-19') AS ok`, [p.staffId]);
      expect(r.rows[0].ok).toBe(false);
    });

    it('동의에는 원본 보관 위치가 필수, 동의서 보관 기간은 30일을 넘을 수 없다', async () => {
      const p = await addStaff(m, '가짜필수');
      expect(await expectSqlError(m.query(
        `INSERT INTO core.privacy_consent (staff_id, purpose, consented_on, consent_version) VALUES ($1, 'attendance_photo', '2026-10-01', 'v1')`, [p.staffId],
      ))).toMatch(/consent_needs_document/);
      expect(await expectSqlError(consent(p, 'consented', 60))).toMatch(/check/);
    });

    it('철회는 철회일과 기록자·기록 시각이 함께 있어야 한다', async () => {
      const p = await addStaff(m, '가짜철회기록');
      await consent(p);
      expect(await expectSqlError(m.query(`UPDATE core.privacy_consent SET withdrawn_on = '2026-10-20' WHERE staff_id = $1`, [p.staffId]))).toMatch(/consent_withdraw_recorded/);
    });
  });

  describe('촬영·저장', () => {
    it('기능이 꺼져 있으면 저장 거부, 켜도 동의 없는(거부 포함) 직원은 거부', async () => {
      const p = await addStaff(m, '가짜꺼짐');
      const pt = await scan(await issueCard(m, p.staffId));
      expect(await expectSqlError(attach(Number(pt.punch_id)))).toMatch(/사진 기능이 꺼져/);
      await m.query(`UPDATE core.setting SET value = 'true' WHERE key = 'attendance_photo_enabled'`);
      const r = await addStaff(m, '가짜거부2');
      await consent(r, 'refused');
      const rt = await scan(await issueCard(m, r.staffId));
      expect(rt.photo_required).toBe(false);
      expect(await expectSqlError(attach(Number(rt.punch_id)))).toMatch(/동의서가 등록되지 않았습니다/);
    });

    it('동의한 직원의 카드 스캔: 찍기 함수가 "사진 필요"를 알려 주고, 저장되면 보관 기한 = 촬영 + 30일', async () => {
      const p = await addStaff(m, '가짜동의촬영');
      await consent(p);
      const t = await scan(await issueCard(m, p.staffId));
      expect(t).toMatchObject({ result: 'recorded', photo_required: true, needs_review: false });
      await attach(Number(t.punch_id));
      const r = await m.query(`SELECT expires_at - captured_at AS keep FROM photo.punch_photo WHERE punch_id = $1`, [t.punch_id]);
      expect(r.rows[0].keep).toEqual({ days: 30 });
    });

    it('얼굴인식 금지 대비: 저해상도(640×480 이하)·200KB 이하 정지 이미지(JPEG/WebP)만, 서버 내부 photos/ 폴더만', async () => {
      const p = await addStaff(m, '가짜해상도');
      await consent(p);
      const id = Number((await scan(await issueCard(m, p.staffId))).punch_id);
      expect(await expectSqlError(attach(id, `photos/x/${id}.jpg`, { w: 1920, h: 1080, size: 18000, type: 'image/jpeg' }))).toMatch(/check/);
      expect(await expectSqlError(attach(id, `photos/x/${id}.jpg`, { w: 320, h: 240, size: 900000, type: 'image/jpeg' }))).toMatch(/photo_small_file/);
      expect(await expectSqlError(attach(id, `photos/x/${id}.mp4`, { w: 320, h: 240, size: 18000, type: 'video/mp4' }))).toMatch(/check/);
      expect(await expectSqlError(attach(id, `backup/x/${id}.jpg`))).toMatch(/photo_internal_folder/);
      expect(await expectSqlError(attach(id, 'https://example.com/a.jpg'))).toMatch(/check/);
    });

    it('얼굴인식 금지: 사진 스키마에 얼굴 특징값·임베딩을 담을 칸이 없다', async () => {
      const r = await m.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'photo'
        AND column_name ~* '(embed|feature|vector|landmark|face|template|biometric)'`);
      expect(r.rows).toEqual([]);
      const c = await m.query(`SELECT obj_description('photo'::regnamespace) AS note`);
      expect(c.rows[0].note).toContain('얼굴인식·특징점 추출·자동 대조 금지');
    });

    it('사진은 그 출퇴근을 찍은 기기에서만 붙일 수 있다(다른 기기·기기 문맥 없음 거부)', async () => {
      const p = await addStaff(m, '가짜기기사진');
      await consent(p);
      const t = await scan(await issueCard(m, p.staffId));
      await app.query('BEGIN');
      try {
        await app.query(`SELECT set_config('app.device_id', $1, true)`, [w.deskDeviceId]);
        expect(await expectSqlError(attach(Number(t.punch_id)))).toMatch(/찍은 그 기기에서만/);
      } finally {
        await app.query('ROLLBACK');
      }
      await attach(Number(t.punch_id));
    });

    it('PIN 출퇴근에는 사진을 붙일 수 없다', async () => {
      const p = await addStaff(m, '가짜핀사진');
      await consent(p);
      const t = (await app.query(`SELECT * FROM attendance.record_punch('pin', NULL, $1, $2)`, [p.staffId, w.kioskDeviceId])).rows[0];
      expect(t.photo_required).toBe(false);
      expect(await expectSqlError(attach(Number(t.punch_id)))).toMatch(/PIN 출퇴근에는/);
    });
  });

  describe('사진 없는 출퇴근은 원장 확인 대기', () => {
    it('PIN으로 찍으면 확인 대기, 사진 기능이 켜졌는데 동의 없는 직원의 카드 스캔도 확인 대기', async () => {
      const a = await addStaff(m, '가짜확인1');
      const pin = (await app.query(`SELECT * FROM attendance.record_punch('pin', NULL, $1, $2)`, [a.staffId, w.kioskDeviceId])).rows[0];
      expect(pin.needs_review).toBe(true);
      const b = await addStaff(m, '가짜확인2');
      const qr = await scan(await issueCard(m, b.staffId));
      expect(qr.needs_review).toBe(true);
      const r = await m.query(`SELECT punch_id, reason FROM attendance.punch_review WHERE punch_id = ANY($1) ORDER BY punch_id`, [[pin.punch_id, qr.punch_id]]);
      expect(r.rows.map((x) => x.reason)).toEqual(['pin', 'no_photo_consent']);
    });

    it('원장만 확인 표시를 할 수 있고(확인자·시각 기록), 데스크는 볼 수만 있다', async () => {
      const a = await addStaff(m, '가짜확인3');
      const t = (await app.query(`SELECT * FROM attendance.record_punch('pin', NULL, $1, $2)`, [a.staffId, w.kioskDeviceId])).rows[0];
      await asRole(app, 'r_desk', { accountId: w.deskAccountId, staffId: w.desk.staffId }, async () => {
        expect((await app.query('SELECT * FROM attendance.punch_review WHERE punch_id = $1', [t.punch_id])).rowCount).toBe(1);
        expect(await expectSqlError(app.query('UPDATE attendance.punch_review SET confirmed_at = now() WHERE punch_id = $1', [t.punch_id]))).toMatch(/permission denied/);
      });
      await asRole(app, 'r_owner', owner(), async () => {
        const u = await app.query('UPDATE attendance.punch_review SET confirmed_by = $2, confirmed_at = now() WHERE punch_id = $1', [t.punch_id, w.ownerAccountId]);
        expect(u.rowCount).toBe(1);
      });
    });
  });

  describe('원장 열람 기록', () => {
    let punchId = 0;
    beforeAll(async () => {
      await m.query(`UPDATE core.setting SET value = 'true' WHERE key = 'attendance_photo_enabled'`);
      const p = await addStaff(m, '가짜열람');
      await consent(p);
      punchId = Number((await scan(await issueCard(m, p.staffId))).punch_id);
      await attach(punchId);
    });

    it('원장도 표를 직접 조회할 수 없고, 열람 함수로 한 건씩만 본다', async () => {
      await asRole(app, 'r_owner', owner(), async () => {
        expect(await expectSqlError(app.query('SELECT * FROM photo.punch_photo'))).toMatch(/permission denied/);
      });
      await asRole(app, 'r_owner', owner(), async () => {
        const r = await app.query('SELECT * FROM photo.view_photo($1)', [punchId]);
        expect(r.rows).toEqual([expect.objectContaining({ storage_ref: `photos/2026/10/${punchId}.jpg`, content_type: 'image/jpeg' })]);
      });
    });

    it('열람할 때마다 접속 기록(해시 사슬)에 누가·어느 기록을 봤는지 남는다', async () => {
      await app.query('BEGIN');
      await app.query('SET LOCAL ROLE r_owner');
      await app.query(`SELECT set_config('app.account_id', $1, true), set_config('app.device_id', $2, true)`, [w.ownerAccountId, w.deskDeviceId]);
      await app.query('SELECT * FROM photo.view_photo($1)', [punchId]);
      await app.query('COMMIT');
      const r = await m.query(`SELECT account_id, device_id, target FROM ops.access_log WHERE event = 'view_photo' ORDER BY id DESC LIMIT 1`);
      expect(r.rows[0]).toEqual({ account_id: w.ownerAccountId, device_id: w.deskDeviceId, target: `punch:${punchId}` });
      expect((await m.query('SELECT ok FROM ops.verify_access_log_chain()')).rows[0].ok).toBe(true);
    });

    it('데스크·직원·키오스크는 열람 함수도, 사진이 있는지도 알 수 없다', async () => {
      for (const [role, ctx] of [['r_desk', { accountId: w.deskAccountId, staffId: w.desk.staffId }], ['r_staff', { accountId: w.a.accountId, staffId: w.a.staffId }]] as const) {
        await asRole(app, role, ctx, async () => {
          expect(await expectSqlError(app.query('SELECT * FROM photo.view_photo($1)', [punchId]))).toMatch(/permission denied/);
        });
        await asRole(app, role, ctx, async () => {
          expect(await expectSqlError(app.query('SELECT * FROM photo.photo_available($1, $2, $3)', [w.a.staffId, '2026-01-01', '2026-12-31']))).toMatch(/permission denied/);
        });
      }
      expect(await expectSqlError(app.query('SELECT * FROM photo.punch_photo'))).toMatch(/permission denied/);
    });
  });

  describe('30일 파기·철회 시 즉시 파기', () => {
    it('기한이 지나면 파기 표시 + 지울 파일 위치를 돌려줌(ops_writer). 두 번 파기되지 않음', async () => {
      const ops = await db.connect('ops_writer');
      try {
        const before = await ops.query(`SELECT * FROM photo.purge_due(now() + interval '29 days')`);
        expect(before.rows.every((r) => r.reason !== 'expired')).toBe(true);
        const due = await ops.query(`SELECT * FROM photo.purge_due(now() + interval '31 days')`);
        expect(due.rowCount).toBeGreaterThan(0);
        expect(due.rows.every((r) => r.reason === 'expired' && r.storage_ref.startsWith('photos/'))).toBe(true);
        expect((await ops.query(`SELECT * FROM photo.purge_due(now() + interval '40 days')`)).rowCount).toBe(0);
      } finally {
        await ops.end();
      }
    });

    it('동의를 철회하면 그 직원의 남은 사진이 즉시 파기 대상(사유: 동의 철회), 다른 직원 사진은 그대로', async () => {
      await m.query(`UPDATE core.setting SET value = 'true' WHERE key = 'attendance_photo_enabled'`);
      const p = await addStaff(m, '가짜철회');
      const q = await addStaff(m, '가짜유지');
      await consent(p);
      await consent(q);
      const pid = Number((await scan(await issueCard(m, p.staffId))).punch_id);
      const qid = Number((await scan(await issueCard(m, q.staffId))).punch_id);
      await attach(pid);
      await attach(qid);
      await m.query(`UPDATE core.privacy_consent SET withdrawn_on = (now() AT TIME ZONE 'Asia/Seoul')::date, withdrawn_recorded_by = $2, withdrawn_recorded_at = now()
                     WHERE staff_id = $1`, [p.staffId, w.ownerAccountId]);
      const ops = await db.connect('ops_writer');
      try {
        const r = await ops.query(`SELECT * FROM photo.purge_due()`);
        expect(r.rows.map((x) => [x.storage_ref, x.reason])).toEqual([[`photos/2026/10/${pid}.jpg`, 'consent_withdrawn']]);
      } finally {
        await ops.end();
      }
      // 철회 뒤 같은 날 다시 찍으면 사진 대상이 아니고 원장 확인 대기
      const again = await scan(await issueCardFor(p));
      expect(again).toMatchObject({ photo_required: false, needs_review: true });
    });

    async function issueCardFor(p: Person): Promise<string> {
      await m.query(`UPDATE attendance.card SET revoked_at = now(), revoke_reason = '테스트 재발급' WHERE staff_id = $1 AND revoked_at IS NULL`, [p.staffId]);
      return issueCard(m, p.staffId);
    }

    it('사진 기록은 보관 기한을 늘리거나 내용을 바꾸거나 파기를 되돌릴 수 없고, 지울 수도 없다', async () => {
      expect(await expectSqlError(m.query(`UPDATE photo.punch_photo SET expires_at = expires_at + interval '1 day' WHERE purged_at IS NULL`))).toMatch(/보관 기한 단축 외에는/);
      expect(await expectSqlError(m.query(`UPDATE photo.punch_photo SET storage_ref = 'photos/other.jpg'`))).toMatch(/보관 기한 단축 외에는/);
      expect(await expectSqlError(m.query(`UPDATE photo.punch_photo SET purged_at = NULL, purge_reason = NULL WHERE purged_at IS NOT NULL`))).toMatch(/보관 기한 단축 외에는/);
      expect(await expectSqlError(m.query(`DELETE FROM photo.punch_photo`))).toMatch(/추가만/);
    });

    it('보관 기간 설정은 동의서 기간(30일)보다 늘릴 수 없고, 줄이는 것은 허용', async () => {
      const set = (v: string) => m.query(`UPDATE core.setting SET value = $1::jsonb WHERE key = 'attendance_photo_retention_days'`, [v]);
      expect(await expectSqlError(set('45'))).toMatch(/동의서에 적힌 기간\(30일\) 이하/);
      expect(await expectSqlError(set('0'))).toMatch(/1일 이상/);
      await set('14');
      await set('30');
    });
  });

  describe('백업 범위', () => {
    it('사진(스키마·파일)은 NAS 백업 제외(서버 디스크에만 30일). 환자 스키마도 백업 대상 아님', async () => {
      const r = await m.query(`SELECT kind, name, nas, nas_retention_days FROM ops.backup_scope WHERE name IN ('photo', 'attendance_photos', 'patient') ORDER BY name`);
      expect(r.rows).toEqual([
        { kind: 'files', name: 'attendance_photos', nas: false, nas_retention_days: null },
        { kind: 'schema', name: 'patient', nas: false, nas_retention_days: null },
        { kind: 'schema', name: 'photo', nas: false, nas_retention_days: null },
      ]);
    });

    it('누가 바꾸려 해도 사진을 NAS 백업에 넣을 수 없다', async () => {
      expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET nas = true WHERE name = 'photo'`))).toMatch(/photo_never_nas/);
      expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET nas = true WHERE name = 'attendance_photos'`))).toMatch(/photo_never_nas/);
      expect(await expectSqlError(m.query(`DELETE FROM ops.backup_scope WHERE name = 'photo'`))).toMatch(/추가만/);
    });

    it('NAS 대상 스키마 목록(백업 스크립트가 읽는 값)에 사진이 없고 메신저는 있다', async () => {
      const r = await m.query(`SELECT name FROM ops.backup_scope WHERE kind = 'schema' AND nas ORDER BY name`);
      expect(r.rows.map((x) => x.name)).toEqual(['attendance', 'core', 'leave', 'messenger', 'meta', 'ops']);
    });
  });
});
