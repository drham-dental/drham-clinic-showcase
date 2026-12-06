// ToDo 4.13 원내 메신저 연동 준비: station 기기·위치, 메신저 역할의 core 읽기 전용 권한, 세션 확인 함수.
// + 2026-10-19 결정: 카드 재발급 이력(Q18), 동의서 등록 전 사진 기능 켜기 거부.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { addStaff, makeWorld, sha256, type World } from './fixtures.ts';

describe('원내 메신저 연동 준비 (ToDo 4.13)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
    w = await makeWorld(m);
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await db?.drop();
  });

  const station = async (location: string | null) =>
    m.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ('체어 PC', 'station', $1, $2) RETURNING id`, [location, sha256(randomBytes(16))]);

  describe('station 기기와 위치', () => {
    it("공용 PC는 purpose 'station' + 위치가 필수", async () => {
      expect(await expectSqlError(station(null))).toMatch(/station_needs_location/);
      expect(await expectSqlError(station('   '))).toMatch(/check/);
      const r = await station('체어 5');
      expect(r.rows[0].id).toBeTruthy();
      expect(await expectSqlError(m.query(`INSERT INTO core.device_enrollment (code_hash, purpose, expires_at) VALUES ($1, 'station', now() + interval '1 day')`, [sha256('x')]))).toMatch(/station_needs_location/);
    });

    it('로그인(세션 생성) 때 기기 위치가 세션에 기록된다(앱이 넘기지 않아도 DB가 복사)', async () => {
      const dev = (await station('진료실 2')).rows[0].id;
      const app = await db.connect('app_login');
      try {
        await app.query(`INSERT INTO core.session (token_hash, account_id, device_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')`, [sha256('s1'), w.a.accountId, dev]);
      } finally {
        await app.end();
      }
      const s = await m.query(`SELECT location FROM core.session WHERE token_hash = $1`, [sha256('s1')]);
      expect(s.rows[0].location).toBe('진료실 2');
    });

    it('공용 PC 무조작 자동 로그아웃 기본값 60초', async () => {
      const r = await m.query(`SELECT value ->> 'station' AS v FROM core.setting WHERE key = 'auto_logout_seconds'`);
      expect(r.rows[0].v).toBe('60');
    });
  });

  describe('메신저 역할 권한', () => {
    it('직원 디렉터리 뷰(id·이름·직무·재직 여부)는 남아 있지만, 0018부터 메신저는 읽지 못한다(core 권한 없음)', async () => {
      const r = await m.query(`SELECT * FROM core.v_staff_directory ORDER BY name`);
      expect(Object.keys(r.rows[0]).sort()).toEqual(['active', 'id', 'job_title', 'name']);
      expect(r.rows.length).toBeGreaterThanOrEqual(3);
      expect(await expectSqlError(msg.query(`SELECT * FROM core.v_staff_directory`))).toMatch(/permission denied/);
    });

    it('민감 정보·직원 표·연차·출퇴근·사진·계정은 읽기 거부, core 표 쓰기 거부', async () => {
      for (const q of [
        'SELECT * FROM core.staff_private',
        'SELECT * FROM core.staff',
        'SELECT * FROM core.account',
        'SELECT * FROM core.session',
        'SELECT * FROM leave.request',
        'SELECT * FROM attendance.punch',
        'SELECT * FROM photo.punch_photo',
        'SELECT * FROM ops.access_log',
      ]) {
        expect(await expectSqlError(msg.query(q))).toMatch(/permission denied/);
      }
      expect(await expectSqlError(msg.query(`UPDATE core.staff SET name = 'x'`))).toMatch(/permission denied/);
      expect(await expectSqlError(msg.query(`INSERT INTO core.device (name, purpose, token_hash) VALUES ('x', 'desk', $1)`, [sha256('y')]))).toMatch(/permission denied/);
      expect(await expectSqlError(msg.query(`SELECT * FROM photo.view_photo(1)`))).toMatch(/permission denied/);
      expect(await expectSqlError(msg.query(`CREATE TABLE core.x (id int)`))).toMatch(/permission denied/);
    });

    it('세션 확인 함수(호환용으로 남김, 0018부터 메신저는 못 부름 — 규칙은 주인 역할로 확인): 유효한 세션만 사용자·기기·위치를 돌려주고, 해제·무조작 초과·퇴사는 빈 결과', async () => {
      const dev = (await station('체어 7')).rows[0].id;
      const ins = (token: string, staffAcc: string, lastSeen = 'now()') =>
        m.query(`INSERT INTO core.session (token_hash, account_id, device_id, expires_at, last_seen_at) VALUES ($1, $2, $3, now() + interval '1 hour', ${lastSeen})`, [sha256(token), staffAcc, dev]);
      await ins('ok', w.a.accountId);
      const ok = await m.query(`SELECT * FROM core.messenger_session($1)`, [sha256('ok')]);
      expect(ok.rows[0]).toMatchObject({ account_id: w.a.accountId, staff_id: w.a.staffId, role: 'staff', device_purpose: 'station', location: '체어 7' });

      await ins('idle', w.a.accountId, `now() - interval '61 seconds'`);
      expect((await m.query(`SELECT * FROM core.messenger_session($1)`, [sha256('idle')])).rows).toEqual([]);

      await ins('revoked', w.a.accountId);
      await m.query(`UPDATE core.session SET revoked_at = now() WHERE token_hash = $1`, [sha256('revoked')]);
      expect((await m.query(`SELECT * FROM core.messenger_session($1)`, [sha256('revoked')])).rows).toEqual([]);

      const p = await addStaff(m, '가짜메신저퇴사');
      await ins('retired', p.accountId);
      await m.query(`UPDATE core.staff SET status = 'retired', last_work_date = '2026-09-30' WHERE id = $1`, [p.staffId]);
      expect((await m.query(`SELECT * FROM core.messenger_session($1)`, [sha256('retired')])).rows).toEqual([]);
      expect(await expectSqlError(msg.query(`SELECT * FROM core.messenger_session($1)`, [sha256('ok')]))).toMatch(/permission denied/);
    });

    it('0017 core.session_introspect: 포털(app_login)만 부를 수 있고 이름·만료·관리자 여부까지, 규칙은 messenger_session과 같다', async () => {
      const dev = (await station('체어 8')).rows[0].id;
      await m.query(`INSERT INTO core.session (token_hash, account_id, device_id, expires_at, last_seen_at) VALUES ($1, $2, $3, now() + interval '1 hour', now())`, [sha256('intro'), w.a.accountId, dev]);
      const app = await db.connect('app_login');
      try {
        const r = await app.query(`SELECT * FROM core.session_introspect($1, now())`, [sha256('intro')]);
        expect(r.rows[0]).toMatchObject({ account_id: w.a.accountId, staff_id: w.a.staffId, role: 'staff', device_purpose: 'station', location: '체어 8', is_portal_admin: false });
        expect(typeof r.rows[0].name).toBe('string');
        expect(r.rows[0].idle_expires_at.getTime()).toBeLessThanOrEqual(r.rows[0].expires_at.getTime());
        // 시계를 61초 뒤로: 무조작 초과(station → kiosk 60초)
        expect((await app.query(`SELECT * FROM core.session_introspect($1, now() + interval '61 seconds')`, [sha256('intro')])).rows).toEqual([]);
      } finally {
        await app.end();
      }
      expect(await expectSqlError(msg.query(`SELECT * FROM core.session_introspect($1, now())`, [sha256('intro')]))).toMatch(/permission denied/);
      expect((await m.query(`SELECT has_function_privilege('public', 'core.session_introspect(bytea, timestamptz)', 'EXECUTE') AS ok`)).rows[0].ok).toBe(false);
    });

    it('messenger 스키마는 메신저 역할만 쓴다(앱 역할은 접근 불가)', async () => {
      const app = await db.connect('app_login');
      try {
        expect(await expectSqlError(app.query(`CREATE TABLE messenger.t (id int)`))).toMatch(/permission denied/);
      } finally {
        await app.end();
      }
      const r = await m.query(`SELECT has_schema_privilege('messenger_app', 'messenger', 'USAGE') AS u, has_schema_privilege('r_staff', 'messenger', 'USAGE') AS s`);
      expect(r.rows[0]).toEqual({ u: true, s: false });
    });
  });

  describe('2026-10-19 결정 반영', () => {
    it('Q18: 재발급하면 새 카드가 이전 카드를 대신한다는 이력이 남고, 한 카드는 한 번만 대신된다', async () => {
      const p = await addStaff(m, '가짜재발급');
      const old = (await m.query(`INSERT INTO attendance.card (staff_id, token_hash) VALUES ($1, $2) RETURNING id`, [p.staffId, sha256('old')])).rows[0].id;
      await m.query(`UPDATE attendance.card SET revoked_at = now(), revoke_reason = '분실' WHERE id = $1`, [old]);
      await m.query(`INSERT INTO attendance.card (staff_id, token_hash, replaces_id) VALUES ($1, $2, $3)`, [p.staffId, sha256('new'), old]);
      expect(await expectSqlError(m.query(`INSERT INTO attendance.card (staff_id, medium, token_hash, replaces_id) VALUES ($1, 'rfid', $2, $3)`, [p.staffId, sha256('new2'), old]))).toMatch(/card_replaced_once/);
    });

    it('동의서를 한 명도 등록하지 않았으면 사진 기능을 켤 수 없다', async () => {
      expect(await expectSqlError(m.query(`UPDATE core.setting SET value = 'true' WHERE key = 'attendance_photo_enabled'`))).toMatch(/동의서/);
      await m.query(
        `INSERT INTO core.privacy_consent (staff_id, purpose, decision, consented_on, document_location, consent_version) VALUES ($1, 'attendance_photo', 'consented', '2026-10-19', '원장실 금고(가짜)', '2026-10-초안')`,
        [w.b.staffId],
      );
      await m.query(`UPDATE core.setting SET value = 'true' WHERE key = 'attendance_photo_enabled'`);
    });
  });
});
