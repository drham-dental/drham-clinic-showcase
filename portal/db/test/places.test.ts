// 2026-10-24 원장 결정: 무조작 자동 로그아웃 기본 없음·설정으로 조절(0019, 22:10·22:20·22:21), 메신저 자리(위치) 고유·자리 목록 뷰(0020).
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { migrate, MIGRATIONS_DIR } from '../src/migrate.ts';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld, sha256, type World } from './fixtures.ts';

const device = (c: pg.ClientBase, purpose: string, location: string | null) =>
  c.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ($1, $2, $3, $4) RETURNING id`, [
    `${purpose}-${randomBytes(3).toString('hex')}`,
    purpose,
    location,
    sha256(randomBytes(16)),
  ]);

describe('0019·0020', () => {
  let db: TestDb;
  let m: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    w = await makeWorld(m);
  });
  afterAll(async () => {
    await m?.end();
    await db?.drop();
  });

  describe('0019 무조작 자동 로그아웃: 기본 없음(원장실·데스크), 공용 PC 개인 로그인 60초, 원장이 설정으로 조절', () => {
    it('설정 기본값 owner 0·desk 0·station 60·kiosk 60(옛 결정 J 값은 덮어씀)', async () => {
      const r = await m.query(`SELECT value FROM core.setting WHERE key = 'auto_logout_seconds'`);
      expect(r.rows[0].value).toEqual({ owner: 0, desk: 0, station: 60, kiosk: 60 });
    });

    it('session_introspect: 0이면 무조작 검사 없이 12시간까지, idle_expires_at = null. station·kiosk 60초. 설정을 바꾸면 그 값, 칸이 없으면 기본값', async () => {
      await m.query(`UPDATE core.account SET must_change_password = false WHERE id = $1`, [w.deskAccountId]);
      const stationId = (await m.query(`INSERT INTO core.device (name, purpose, token_hash, location) VALUES ('체어 PC(가짜)', 'station', $1, '가짜 체어 0019') RETURNING id`, [sha256(randomBytes(16))])).rows[0].id;
      const sess = (token: string, account: string, device: string) =>
        m.query(`INSERT INTO core.session (token_hash, account_id, device_id, expires_at, last_seen_at) VALUES ($1, $2, $3, now() + interval '12 hours', now())`, [sha256(token), account, device]);
      await sess('desk-s', w.deskAccountId, w.deskDeviceId);
      await sess('kiosk-s', w.a.accountId, w.kioskDeviceId);
      await sess('station-s', w.b.accountId, stationId);
      const app = await db.connect('app_login');
      try {
        const at = (token: string, later: string) => app.query(`SELECT * FROM core.session_introspect($1, now() + $2::interval)`, [sha256(token), later]);
        const now = (await at('desk-s', '0 seconds')).rows[0];
        expect(now).toMatchObject({ role: 'desk', device_purpose: 'desk', idle_expires_at: null });
        expect((await at('desk-s', '11 hours 59 minutes')).rows).toHaveLength(1);
        expect((await at('desk-s', '12 hours 1 second')).rows).toEqual([]);
        for (const t of ['kiosk-s', 'station-s']) {
          const r = (await at(t, '0 seconds')).rows[0];
          expect(r.idle_expires_at.getTime() - r.expires_at.getTime() + 12 * 3600_000).toBeLessThanOrEqual(61_000);
          expect((await at(t, '59 seconds')).rows).toHaveLength(1);
          expect((await at(t, '61 seconds')).rows).toEqual([]);
        }
        // 원장이 데스크 5분, 체어 PC 0(없음)으로 바꾸면 바로 그 값
        await m.query(`UPDATE core.setting SET value = '{"owner": 0, "desk": 300, "station": 0, "kiosk": 60}' WHERE key = 'auto_logout_seconds'`);
        expect((await at('desk-s', '299 seconds')).rows).toHaveLength(1);
        expect((await at('desk-s', '301 seconds')).rows).toEqual([]);
        // 0052: 개인 직원 로그인은 모든 자리에서 무조작 자동 로그아웃 — 개인 로그인 칸(station)이 0이어도 60초
        expect((await at('station-s', '11 hours')).rows).toEqual([]);
        expect((await at('station-s', '59 seconds')).rows[0]).toMatchObject({ device_purpose: 'station', idle_expires_at: expect.any(Date) });
        // 데스크 PC 에서 개인 직원 PIN 로그인도 60초(데스크 공용 계정 설정 300초와 별개)
        const deskStaff = 'desk-staff-s';
        await sess(deskStaff, w.a.accountId, w.deskDeviceId);
        expect((await at(deskStaff, '59 seconds')).rows).toHaveLength(1);
        expect((await at(deskStaff, '61 seconds')).rows).toEqual([]);
        // 칸이 없으면 기본값(desk 0, station 60)
        await m.query(`UPDATE core.setting SET value = '{"kiosk": 60}' WHERE key = 'auto_logout_seconds'`);
        expect((await at('desk-s', '3 hours')).rows).toHaveLength(1);
        expect((await at('station-s', '61 seconds')).rows).toEqual([]);
      } finally {
        await m.query(`UPDATE core.setting SET value = '{"owner": 0, "desk": 0, "station": 60, "kiosk": 60}' WHERE key = 'auto_logout_seconds'`);
        await app.end();
      }
    });
  });

  describe('0020 자리(위치) 고유', () => {
    it('쓰는 중인 station·desk·owner끼리 위치가 같으면 거부(대소문자·띄어쓰기 무시)', async () => {
      await device(m, 'station', '체어 21');
      for (const [purpose, loc] of [['station', '체어 21'], ['station', '체어21'], ['station', ' 체어  21 '], ['desk', '체어 21'], ['owner', '체어 21']]) {
        expect(await expectSqlError(device(m, purpose!, loc!)), `${purpose} ${loc}`).toMatch(/device_place_location_unique/);
      }
      await device(m, 'station', 'Room A');
      expect(await expectSqlError(device(m, 'station', 'room a'))).toMatch(/device_place_location_unique/);
    });

    it('자리가 아닌 kiosk·display, 위치 없는 desk·owner, 해제한 기기는 제약 밖', async () => {
      await device(m, 'station', '체어 22');
      await device(m, 'kiosk', '체어 22');
      await device(m, 'display', '체어 22');
      await device(m, 'desk', null);
      await device(m, 'desk', null);
      await device(m, 'owner', null);
      const old = (await device(m, 'station', '체어 23')).rows[0].id;
      await m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [old]);
      await device(m, 'station', '체어 23');
      // 해제를 되돌리면 다시 겹치므로 거부
      expect(await expectSqlError(m.query(`UPDATE core.device SET revoked_at = NULL WHERE id = $1`, [old]))).toMatch(/device_place_location_unique/);
    });

    it('위치 바꾸기(UPDATE)도 같은 규칙', async () => {
      await device(m, 'desk', '데스크(가짜)');
      const s = (await device(m, 'station', '체어 24')).rows[0].id;
      expect(await expectSqlError(m.query(`UPDATE core.device SET location = '데스크 (가짜)' WHERE id = $1`, [s]))).toMatch(/device_place_location_unique/);
    });
  });

  describe('0020 messenger.v_place_directory', () => {
    it('쓰는 중인 자리만, device_id·location·purpose 세 칸만', async () => {
      const keep = (await device(m, 'owner', '원장실(가짜)')).rows[0].id;
      const gone = (await device(m, 'station', '상담실(가짜)')).rows[0].id;
      await m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [gone]);
      const msg = await db.connect('messenger_app');
      try {
        const r = await msg.query(`SELECT * FROM messenger.v_place_directory`);
        expect(r.fields.map((f) => f.name)).toEqual(['device_id', 'location', 'purpose']);
        expect(r.rows.every((x) => ['station', 'desk', 'owner'].includes(x.purpose) && x.location)).toBe(true);
        expect(r.rows.find((x) => x.device_id === keep)).toEqual({ device_id: keep, location: '원장실(가짜)', purpose: 'owner' });
        expect(r.rows.find((x) => x.device_id === gone)).toBeUndefined();
        expect(r.rows.some((x) => x.location === '체어 22' && x.purpose === 'station')).toBe(true);
        // kiosk·display(같은 '체어 22'라도)는 없음
        expect(r.rows.filter((x) => x.location === '체어 22')).toHaveLength(1);
        // 쓰기·core 직접 읽기는 안 됨(core USAGE 없음)
        expect(await expectSqlError(msg.query(`DELETE FROM messenger.v_place_directory`))).toMatch(/permission denied/);
        expect(await expectSqlError(msg.query(`SELECT id FROM core.device`))).toMatch(/permission denied/);
        expect((await msg.query(`SELECT has_schema_privilege('core', 'USAGE') AS u`)).rows[0].u).toBe(false);
      } finally {
        await msg.end();
      }
      // 다른 앱 역할은 못 읽음
      const app = await db.connect('app_login');
      try {
        expect(await expectSqlError(app.query(`SELECT * FROM messenger.v_place_directory`))).toMatch(/permission denied/);
      } finally {
        await app.end();
      }
    });
  });

  describe('0020 이전에 이미 겹친 위치는 자동으로 고친다', () => {
    let db2: TestDb;
    let dir: string;
    beforeAll(async () => {
      db2 = await createTestDb({ migrate: false });
      dir = mkdtempSync(join(tmpdir(), 'mig-0019-'));
      for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith('.sql') && f < '0020') cpSync(join(MIGRATIONS_DIR, f), join(dir, f));
    });
    afterAll(async () => {
      await db2?.drop();
      rmSync(dir, { recursive: true, force: true });
    });

    it('먼저 등록한 기기는 그대로, 나머지는 " (중복 N)"', async () => {
      const c = await db2.connect('migrator');
      try {
        await migrate(c, dir);
        const ids: string[] = [];
        for (const [purpose, loc] of [['station', '체어 1'], ['station', '체어1'], ['desk', '체어 1'], ['station', '체어 2'], ['kiosk', '체어 1']]) {
          ids.push((await device(c, purpose!, loc!)).rows[0].id);
          await c.query(`SELECT pg_sleep(0.01)`);
        }
        await migrate(c);
        const r = await c.query(`SELECT id, location FROM core.device WHERE id = ANY($1)`, [ids]);
        const loc = (i: number) => r.rows.find((x) => x.id === ids[i]).location;
        expect([loc(0), loc(1), loc(2), loc(3), loc(4)]).toEqual(['체어 1', '체어1 (중복 2)', '체어 1 (중복 3)', '체어 2', '체어 1']);
      } finally {
        await c.end();
      }
    });
  });
});
