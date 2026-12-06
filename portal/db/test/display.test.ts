// 0012 원내 메신저 연동(2026-10-22): 대기실 TV(display) 표시 전용 역할, 대기 순번은 NAS 백업에 구조만,
// PIN 잠금·관리자는 core 하나(메신저 전용 관리자·잠금 규칙 없음).
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { makeWorld, sha256, type World } from './fixtures.ts';
import { fakeMaskName } from '../seed/fake-data.ts';

describe('원내 메신저 연동: 대기실 TV·대기 순번·관리자/잠금 단일화 (0012)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  let app: pg.Client;
  let w: World;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
    app = await db.connect('app_login');
    w = await makeWorld(m);
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await app?.end();
    await db?.drop();
  });

  /** 대기실 TV 역할로(앱이 요청마다 SET LOCAL ROLE r_display) */
  const asDisplay = async <T>(fn: () => Promise<T>): Promise<T> => {
    await app.query('BEGIN');
    try {
      await app.query('SET LOCAL ROLE r_display');
      return await fn();
    } finally {
      await app.query('ROLLBACK');
    }
  };
  const display = () => m.query(`INSERT INTO core.device (name, purpose, token_hash) VALUES ('대기실 TV', 'display', $1) RETURNING id`, [sha256(randomBytes(16))]);

  describe("기기 용도 'display'(대기실 TV)", () => {
    it('기기·등록 코드에 display를 쓸 수 있다(위치는 선택)', async () => {
      expect((await display()).rows[0].id).toBeTruthy();
      const e = await m.query(`INSERT INTO core.device_enrollment (code_hash, purpose, expires_at) VALUES ($1, 'display', now() + interval '1 day') RETURNING id`, [sha256(randomBytes(8))]);
      expect(e.rowCount).toBe(1);
    });

    it('표시 기기에는 로그인 세션을 만들 수 없다(DB가 막음)', async () => {
      const dev = (await display()).rows[0].id;
      expect(
        await expectSqlError(app.query(`INSERT INTO core.session (token_hash, account_id, device_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')`, [sha256(randomBytes(8)), w.a.accountId, dev])),
      ).toMatch(/대기실 TV/);
    });
  });

  describe('대기 순번과 이름 가림', () => {
    it('이름 가리기는 메신저 서버가 한다: DB 함수 mask_name은 없고, 가짜 데이터 참고 규칙은 김○·김○수·남○○수·J○○○ S○○○○', async () => {
      expect((await m.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'mask_name'`)).rows[0].n).toBe(0);
      expect(['김수', '김철수', '남궁민수', '김', 'John Smith', 'Tanaka', '王小明', ' 성춘향 '].map(fakeMaskName)).toEqual([
        '김○', '김○수', '남○○수', '○', 'J○○○ S○○○○', 'T○○○○○', '王○○', '성○향',
      ]);
    });

    it('상태는 waiting·in_treatment·done 세 가지(옛 called·cancelled 거부), 과는 기본 대표원장·보존과이고 이름을 바꾸면 따라 바뀜', async () => {
      expect(await expectSqlError(msg.query(`INSERT INTO messenger.queue_entry (patient_name, status) VALUES ('가짜', 'called')`))).toMatch(/queue_entry_status_check/);
      expect(await expectSqlError(msg.query(`INSERT INTO messenger.queue_entry (patient_name, status) VALUES ('가짜', 'cancelled')`))).toMatch(/queue_entry_status_check/);
      expect((await msg.query(`SELECT name FROM messenger.department ORDER BY sort_order`)).rows.map((r) => r.name)).toEqual(['대표원장', '보존과']);
      const id = (await msg.query(`INSERT INTO messenger.queue_entry (patient_name, masked_name, department) VALUES ('가짜과', '가○과', '보존과') RETURNING id`)).rows[0].id;
      await msg.query(`UPDATE messenger.department SET name = '보존과(2층)' WHERE name = '보존과'`);
      expect((await m.query(`SELECT department FROM messenger.queue_entry WHERE id = $1`, [id])).rows[0].department).toBe('보존과(2층)');
      await msg.query(`UPDATE messenger.department SET name = '보존과' WHERE name = '보존과(2층)'`);
      expect(await expectSqlError(msg.query(`INSERT INTO messenger.queue_entry (patient_name, department) VALUES ('가짜', '없는과')`))).toMatch(/foreign key/);
      await msg.query(`DELETE FROM messenger.queue_entry WHERE id = $1`, [id]);
    });

    it('대기실 TV 뷰는 masked_name·status·department·sort_order·reception_no만, 오늘·대기 중/진료 중만, 순서대로', async () => {
      await msg.query(`DELETE FROM messenger.queue_entry`);
      await msg.query(`INSERT INTO messenger.queue_entry (patient_name, masked_name, department, sort_order, reception_no) VALUES
        ('홍길동', '홍○동', '대표원장', 2, '103'), ('성춘향', '성○향', '보존과', 1, '102'), ('이몽룡', '이○룡', '보존과', 3, '101'), ('빈칸', '  ', '대표원장', 4, '104'), ('널', NULL, '대표원장', 5, NULL)`);
      await msg.query(`UPDATE messenger.queue_entry SET status = 'in_treatment', room = '체어 3', called_at = now() WHERE patient_name = '성춘향'`);
      await msg.query(`UPDATE messenger.queue_entry SET status = 'done' WHERE patient_name = '이몽룡'`);
      await m.query(`INSERT INTO messenger.queue_entry (patient_name, masked_name, created_at) VALUES ('임꺽정', '임○정', now() - interval '2 days')`); // 지난 기록
      const rows = await asDisplay(async () => (await app.query(`SELECT * FROM messenger.v_queue_display`)).rows);
      expect(rows).toEqual([
        { masked_name: '성○향', status: 'in_treatment', department: '보존과', sort_order: 1, reception_no: null },
        { masked_name: '홍○동', status: 'waiting', department: '대표원장', sort_order: 2, reception_no: null },
        { masked_name: '○○○', status: 'waiting', department: '대표원장', sort_order: 4, reception_no: null },
        { masked_name: '○○○', status: 'waiting', department: '대표원장', sort_order: 5, reception_no: null },
      ]);
      expect(Object.keys(rows[0]).sort()).toEqual(['department', 'masked_name', 'reception_no', 'sort_order', 'status']);
      expect(JSON.stringify(rows)).not.toMatch(/홍길동|성춘향|patient_name|체어/);
      // 번호 모드: 접수 번호만, 가린 이름은 내보내지 않음
      await m.query(`UPDATE core.setting SET value = 'true' WHERE key = 'display_number_mode'`);
      try {
        const nm = await asDisplay(async () => (await app.query(`SELECT masked_name, reception_no FROM messenger.v_queue_display`)).rows);
        expect(nm).toEqual([
          { masked_name: null, reception_no: '102' },
          { masked_name: null, reception_no: '103' },
          { masked_name: null, reception_no: '104' },
          { masked_name: null, reception_no: null },
        ]);
      } finally {
        await m.query(`UPDATE core.setting SET value = 'false' WHERE key = 'display_number_mode'`);
      }
    });

    it('메신저는 정해진 칸(상태·과·순서·접수 번호·가린 이름 등)만 고칠 수 있고 환자 이름 원본은 못 고친다', async () => {
      await msg.query(`UPDATE messenger.queue_entry SET status = 'waiting', department = '보존과', sort_order = 9, reception_no = '9', masked_name = '홍○동', updated_at = now() WHERE patient_name = '홍길동'`);
      expect(await expectSqlError(msg.query(`UPDATE messenger.queue_entry SET patient_name = 'x'`))).toMatch(/permission denied/);
    });

    it('대기실 TV 역할은 원본 이름 표·직원·계정·연차·출퇴근·운영 기록을 읽지 못하고, 아무것도 쓰지 못한다', async () => {
      for (const q of [
        'SELECT * FROM messenger.queue_entry',
        'SELECT * FROM core.staff',
        'SELECT * FROM core.staff_names',
        'SELECT * FROM core.account',
        'SELECT * FROM core.setting',
        'SELECT * FROM leave.request',
        'SELECT * FROM attendance.punch',
        'SELECT * FROM ops.health_snapshot',
        `INSERT INTO messenger.queue_entry (patient_name) VALUES ('x')`,
        `UPDATE messenger.queue_entry SET status = 'done'`,
      ]) {
        expect(await expectSqlError(asDisplay(() => app.query(q)))).toMatch(/permission denied/);
      }
    });

    it('직원·데스크 역할은 대기 순번을 읽지 못한다(메신저 화면에서만)', async () => {
      for (const role of ['r_staff', 'r_desk']) {
        await app.query('BEGIN');
        try {
          await app.query(`SET LOCAL ROLE ${role}`);
          expect(await expectSqlError(app.query('SELECT * FROM messenger.v_queue_display'))).toMatch(/permission denied/);
        } finally {
          await app.query('ROLLBACK');
        }
      }
    });

    it('메신저는 지난 대기 기록을 지울 수 있다(시작할 때 오늘 전 것)', async () => {
      const r = await msg.query(`DELETE FROM messenger.queue_entry WHERE created_at < ((now() AT TIME ZONE 'Asia/Seoul')::date) AT TIME ZONE 'Asia/Seoul'`);
      expect(r.rowCount).toBeGreaterThanOrEqual(1);
    });

    it('매일 23:59 서버 타이머의 지우기(ops/queue-purge.sql)는 전부 지우고, 두 번 돌려도 같다', async () => {
      const sql = readFileSync(new URL('../../ops/queue-purge.sql', import.meta.url), 'utf8');
      expect((await msg.query(`SELECT count(*)::int AS n FROM messenger.queue_entry`)).rows[0].n).toBeGreaterThan(0);
      await msg.query(sql);
      await msg.query(sql);
      expect((await m.query(`SELECT count(*)::int AS n FROM messenger.queue_entry`)).rows[0].n).toBe(0);
    });
  });

  describe('NAS 백업: 대기 순번은 구조만', () => {
    it('백업 범위 표에 표 단위 "구조만"으로 표시, 해제할 수 없음', async () => {
      const r = await m.query(`SELECT kind, nas, structure_only FROM ops.backup_scope WHERE name = 'messenger.queue_entry'`);
      expect(r.rows).toEqual([{ kind: 'table', nas: true, structure_only: true }]);
      expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.queue_entry'`))).toMatch(/queue_entry_structure_only/);
      expect(await expectSqlError(m.query(`INSERT INTO ops.backup_scope (kind, name, nas, structure_only, note) VALUES ('schema', 'x', true, true, '시험')`))).toMatch(/structure_only_tables/);
    });

    it('backup.sh가 쓸 pg_dump 인자: NAS 대상 아닌 스키마 제외 + 대기 순번·공지(0023) 데이터 제외', async () => {
      const bk = await db.connect('backup_reader');
      try {
        const r = await bk.query(`SELECT * FROM ops.pg_dump_args() AS a`);
        expect(r.rows.map((x) => x.a)).toEqual(['--exclude-schema=patient', '--exclude-schema=photo', '--exclude-table-data=messenger.notice', '--exclude-table-data=messenger.notice_ack', '--exclude-table-data=messenger.queue_entry', '--exclude-table-data=messenger.reception_item', '--exclude-table-data=messenger.round_item', '--exclude-table-data=messenger.system_notice', '--exclude-table-data=messenger.todo_phrase_day', '--exclude-table-data=messenger.todo_word_day', '--exclude-table-data=messenger.todo_word_hidden']);
      } finally {
        await bk.end();
      }
    });
  });

  describe('PIN 잠금·관리자는 core 하나', () => {
    it('메신저는 계정의 PIN·비밀번호·잠금 칸을 읽거나 바꿀 수 없고, 계정을 만들 수 없다', async () => {
      for (const q of [
        'SELECT pin_hash FROM core.account',
        `UPDATE core.account SET failed_attempts = 0, locked_at = NULL`,
        `INSERT INTO core.account (role, login_id, password_hash) VALUES ('owner', 'messenger-admin', 'x')`,
      ]) {
        expect(await expectSqlError(msg.query(q))).toMatch(/permission denied/);
      }
    });

    it('계정 역할은 owner·desk·staff뿐이고, 원장 계정은 하나뿐', async () => {
      expect(await expectSqlError(m.query(`INSERT INTO core.account (role, login_id, password_hash) VALUES ('admin', 'x2', 'x')`))).toMatch(/check/);
      expect(await expectSqlError(m.query(`INSERT INTO core.account (role, login_id, password_hash) VALUES ('owner', 'owner2', 'x')`))).toMatch(/account_single_owner/);
    });

    it('core.is_portal_admin(호환용으로 남김): 포털 원장 계정(첫 설치=비밀번호 변경+OTP 완료) 세션일 때만 true — 0018부터 메신저는 못 부르고 introspect의 is_portal_admin을 쓴다', async () => {
      const dev = (await m.query(`INSERT INTO core.device (name, purpose, token_hash) VALUES ('원장 PC', 'owner', $1) RETURNING id`, [sha256(randomBytes(16))])).rows[0].id;
      const ins = (token: string, acc: string) =>
        m.query(`INSERT INTO core.session (token_hash, account_id, device_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')`, [sha256(token), acc, dev]);
      await ins('owner-before-setup', w.ownerAccountId);
      expect((await m.query(`SELECT core.is_portal_admin($1) AS a`, [sha256('owner-before-setup')])).rows[0].a).toBe(false);
      await m.query(`UPDATE core.account SET setup_completed_at = now() WHERE id = $1`, [w.ownerAccountId]);
      expect((await m.query(`SELECT core.is_portal_admin($1) AS a`, [sha256('owner-before-setup')])).rows[0].a).toBe(true);
      await ins('desk', w.deskAccountId);
      expect((await m.query(`SELECT core.is_portal_admin($1) AS a`, [sha256('desk')])).rows[0].a).toBe(false);
      expect((await m.query(`SELECT core.is_portal_admin($1) AS a`, [sha256('no-such-session')])).rows[0].a).toBe(false);
      expect(await expectSqlError(msg.query(`SELECT core.is_portal_admin($1) AS a`, [sha256('owner-before-setup')]))).toMatch(/permission denied/);
    });
  });
});
