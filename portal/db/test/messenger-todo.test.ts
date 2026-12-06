// 0031 메신저 M4 할 일(원장 동선·할 일 보내기·자주 쓰는 말) — 2026-10-31 메신저 봇 요청, 원장 2026-10-31 20:22
// ("원장동선은 하루지나면 지우고, 백업도 안해도 되는데"). 가짜 데이터만.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { sha256 } from './fixtures.ts';
import { randomBytes } from 'node:crypto';

const ROLES = ['app_login', 'ops_writer', 'backup_reader', 'r_owner', 'r_desk', 'r_staff', 'r_display', 'messenger_app'];
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const TABLES = ['round_item', 'reception_item', 'todo_task', 'todo_word_day', 'todo_word_hidden', 'todo_setting'];
const PURGE_SQL = readFileSync(new URL('../../ops/queue-purge.sql', import.meta.url), 'utf8');

describe('메신저 M4 할 일 (0031)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await db?.drop();
  });

  it('권한: messenger_app만 SELECT·INSERT·UPDATE·DELETE, 다른 역할은 없음(backup_reader 읽기만). RLS 켜짐, 주인 migrator, PUBLIC 없음', async () => {
    const r = await m.query(
      `SELECT t, r AS role, p AS priv, has_table_privilege(r, 'messenger.' || t, p) AS ok
       FROM unnest($1::text[]) t, unnest($2::text[]) r, unnest($3::text[]) p`,
      [TABLES, ROLES, PRIVS],
    );
    for (const t of TABLES) {
      expect(r.rows.filter((x) => x.t === t && x.ok).map((x) => `${x.role}:${x.priv}`).sort(), t).toEqual([
        'backup_reader:SELECT', 'messenger_app:DELETE', 'messenger_app:INSERT', 'messenger_app:SELECT', 'messenger_app:UPDATE',
      ]);
      expect((await m.query(`SELECT relrowsecurity, pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = ('messenger.' || $1)::regclass`, [t])).rows[0]).toEqual({ relrowsecurity: true, owner: 'migrator' });
      expect((await m.query(`SELECT has_table_privilege('public', 'messenger.' || $1, 'SELECT') AS ok`, [t])).rows[0].ok).toBe(false);
    }
  });

  it('원장 동선: 기본값(서울 오늘·미완료), 글자 수·체어 범위, 지우기 SQL은 서울 날짜가 지난 줄만 지우고 여러 번 돌려도 같음', async () => {
    const today = (await m.query(`SELECT (now() AT TIME ZONE 'Asia/Seoul')::date::text AS d`)).rows[0].d;
    const row = (await msg.query(`INSERT INTO messenger.round_item (position, chair, text) VALUES (0, '수술실', '가짜 체크') RETURNING clinic_day::text AS d, done`)).rows[0];
    expect(row).toEqual({ d: today, done: false });
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.round_item (position, text) VALUES (1, $1)`, ['가'.repeat(61)]))).toMatch(/check/);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.round_item (position, text) VALUES (1, ' ')`))).toMatch(/check/);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.round_item (position, chair, text) VALUES (1, $1, '가짜')`, ['가'.repeat(13)]))).toMatch(/check/);
    await msg.query(`INSERT INTO messenger.round_item (clinic_day, position, text) VALUES (messenger.clinic_today() - 1, 0, '어제 가짜'), (messenger.clinic_today() - 9, 0, '지난주 가짜')`);
    for (let i = 0; i < 2; i++) await msg.query(PURGE_SQL); // 운영과 같은 역할(messenger_app)로
    const left = await m.query(`SELECT text FROM messenger.round_item ORDER BY text`);
    expect(left.rows).toEqual([{ text: '가짜 체크' }]);
  });

  it('할 일: 받는 곳 넷만, 완료 칸 셋이 함께', async () => {
    const id = (await msg.query(`INSERT INTO messenger.todo_task (target, text, from_place) VALUES ('전체', '가짜 할 일', '가짜 데스크 1') RETURNING id`)).rows[0].id;
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.todo_task (target, text, from_place) VALUES ('환자', '가짜', '가짜 데스크 1')`))).toMatch(/check/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.todo_task SET done = true WHERE id = $1`, [id]))).toMatch(/todo_task_done/);
    await msg.query(`UPDATE messenger.todo_task SET done = true, done_at = now(), done_by = '가짜 기공실' WHERE id = $1`, [id]);
    const old = (await msg.query(`INSERT INTO messenger.todo_task (target, text, from_place, done, done_at, done_by) VALUES ('데스크', '가짜 옛 일', '가짜 체어', true, now() - interval '8 days', '가짜 데스크') RETURNING id`)).rows[0].id;
    await msg.query(PURGE_SQL);
    const ids = (await m.query(`SELECT id FROM messenger.todo_task`)).rows.map((x) => x.id);
    expect(ids).toContain(id); // 완료 7일 안 → 남음
    expect(ids).not.toContain(old);
  });

  it('자주 쓰는 말: 낱말×날짜 한 줄, 8자 이하·공백 없음, 14일 지난 줄 지움, 숨긴 낱말', async () => {
    const add = (w: string, ago: number) =>
      msg.query(`INSERT INTO messenger.todo_word_day (word, clinic_day) VALUES ($1, messenger.clinic_today() - $2::int) ON CONFLICT DO NOTHING`, [w, ago]);
    await add('가짜낱말', 0);
    await add('가짜낱말', 0);
    await add('가짜낱말', 13);
    await add('가짜낱말', 14);
    expect(await expectSqlError(add('가나다라마바사아자', 0))).toMatch(/check/);
    expect(await expectSqlError(add('가짜 말', 0))).toMatch(/check/);
    await msg.query(PURGE_SQL);
    expect((await m.query(`SELECT (messenger.clinic_today() - clinic_day) AS ago FROM messenger.todo_word_day ORDER BY 1`)).rows.map((x) => x.ago)).toEqual([0, 13]);
    await msg.query(`INSERT INTO messenger.todo_word_hidden (word) VALUES ('가짜낱말')`);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.todo_word_hidden (word) VALUES ('가짜낱말')`))).toMatch(/duplicate|unique/);
  });

  it('연관 문구: 하루 한 줄(prev2 NULL 끼리도 중복 거부), 8자·공백 검사, 14일 지난 줄 지움, 권한 SELECT·INSERT·DELETE만(UPDATE 안 됨), RLS', async () => {
    const t = 'todo_phrase_day';
    const r = await m.query(
      `SELECT r AS role, p AS priv FROM unnest($1::text[]) r, unnest($2::text[]) p WHERE has_table_privilege(r, 'messenger.' || $3, p)`,
      [ROLES, PRIVS, t],
    );
    expect(r.rows.map((x) => `${x.role}:${x.priv}`).sort()).toEqual(['backup_reader:SELECT', 'messenger_app:DELETE', 'messenger_app:INSERT', 'messenger_app:SELECT']);
    expect((await m.query(`SELECT relrowsecurity, pg_get_userbyid(relowner) AS owner FROM pg_class WHERE oid = 'messenger.todo_phrase_day'::regclass`)).rows[0]).toEqual({ relrowsecurity: true, owner: 'migrator' });
    const ins = (p2: string | null, p1: string, w: string, ago: number) =>
      msg.query(`INSERT INTO messenger.todo_phrase_day (prev2, prev1, word, clinic_day) VALUES ($1, $2, $3, messenger.clinic_today() - $4::int)`, [p2, p1, w, ago]);
    await ins(null, '가짜앞', '가짜말', 0);
    expect(await expectSqlError(ins(null, '가짜앞', '가짜말', 0))).toMatch(/todo_phrase_day_once/);
    await ins('가짜둘', '가짜앞', '가짜말', 0);
    expect(await expectSqlError(ins('가짜둘', '가짜앞', '가짜말', 0))).toMatch(/todo_phrase_day_once/);
    const n = await msg.query(`INSERT INTO messenger.todo_phrase_day (prev2, prev1, word) VALUES (NULL, '가짜앞', '가짜말') ON CONFLICT DO NOTHING`);
    expect(n.rowCount).toBe(0);
    await ins(null, '가짜앞', '가짜말', 13);
    await ins(null, '가짜앞', '가짜말', 14);
    expect(await expectSqlError(ins('', '가짜앞', '가짜말', 1))).toMatch(/check/);
    expect(await expectSqlError(ins(null, '가짜 앞', '가짜말', 1))).toMatch(/check/);
    expect(await expectSqlError(ins(null, '가짜앞', '가나다라마바사아자', 1))).toMatch(/check/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.todo_phrase_day SET word = '가짜새말'`))).toMatch(/permission denied/);
    await msg.query(PURGE_SQL);
    expect((await m.query(`SELECT prev2, (messenger.clinic_today() - clinic_day) AS ago FROM messenger.todo_phrase_day ORDER BY 2, 1`)).rows)
      .toEqual([{ prev2: '가짜둘', ago: 0 }, { prev2: null, ago: 0 }, { prev2: null, ago: 13 }]);
    expect((await msg.query(`DELETE FROM messenger.todo_phrase_day WHERE word = '가짜말'`)).rowCount).toBe(3);
  });

  it('원장 설정: 기본값, 모양 검사, 기공실 기기를 해지·삭제하면 lab_device_ids에서 빠짐', async () => {
    const v = async (k: string) => (await msg.query(`SELECT value FROM messenger.todo_setting WHERE key = $1`, [k])).rows[0].value;
    expect(await v('chairs')).toEqual(['1번', '2번', '3번', '4번', '5번', '6번', '7번', '수술실']);
    expect(await v('lab_device_ids')).toEqual([]);
    expect(await expectSqlError(msg.query(`UPDATE messenger.todo_setting SET value = '[1]' WHERE key = 'chairs'`))).toMatch(/todo_setting_shape/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.todo_setting SET value = '["가나다라마바사아자차카타파"]' WHERE key = 'chairs'`))).toMatch(/todo_setting_shape/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.todo_setting SET value = '["x"]' WHERE key = 'lab_device_ids'`))).toMatch(/todo_setting_shape/);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.todo_setting (key, value) VALUES ('other', '[]')`))).toMatch(/check/);
    const dev = async (n: string) =>
      (await m.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ($1, 'station', $1, $2) RETURNING id`, [n, sha256(randomBytes(16))])).rows[0].id as string;
    const a = await dev('가짜 기공실 1');
    const b = await dev('가짜 기공실 2');
    const c = await dev('가짜 기공실 3');
    await msg.query(`UPDATE messenger.todo_setting SET value = $1::jsonb WHERE key = 'lab_device_ids'`, [JSON.stringify([a, b, c])]);
    expect((await msg.query(`SELECT device_id FROM messenger.v_place_directory WHERE device_id = $1`, [a])).rows).toHaveLength(1);
    await m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [a]);
    expect(await v('lab_device_ids')).toEqual([b, c]);
    await m.query(`DELETE FROM core.device WHERE id = $1`, [b]);
    expect(await v('lab_device_ids')).toEqual([c]);
  });

  it('추가(21:10): 체어 이름 규칙 하나, 원장 동선 doctor_staff_id, 할 일 from_device_id, device_kinds·rounds 설정, 기기 해지·삭제 시 device_kinds에서도 빠짐', async () => {
    // 체어 이름: round_item.chair 와 chairs 설정이 같은 규칙
    for (const bad of [' 1번', '1번 ', '1\n번', '1\t번', '가'.repeat(13), '']) {
      expect(await expectSqlError(msg.query(`INSERT INTO messenger.round_item (position, chair, text) VALUES (0, $1, '가짜')`, [bad])), JSON.stringify(bad)).toMatch(/check/);
      expect(await expectSqlError(msg.query(`UPDATE messenger.todo_setting SET value = $1::jsonb WHERE key = 'chairs'`, [JSON.stringify([bad])])), JSON.stringify(bad)).toMatch(/todo_setting_shape/);
    }
    for (const ok of ['수술 1', '가'.repeat(12)]) {
      await msg.query(`INSERT INTO messenger.round_item (position, chair, text) VALUES (0, $1, '가짜')`, [ok]);
      await msg.query(`UPDATE messenger.todo_setting SET value = $1::jsonb WHERE key = 'chairs'`, [JSON.stringify([ok])]);
    }
    // 원장 동선: doctor_staff_id NULL = 대표원장, 있는 직원만, 인덱스
    const doc = (await m.query(`INSERT INTO core.staff (name, job_title, hire_date) VALUES ('가짜원장둘', '치과의사', '2025-03-02') RETURNING id`)).rows[0].id as string;
    await msg.query(`INSERT INTO messenger.round_item (position, text, doctor_staff_id) VALUES (0, '가짜 둘째', $1)`, [doc]);
    expect((await msg.query(`SELECT doctor_staff_id FROM messenger.round_item WHERE text = '가짜 체크'`)).rows[0].doctor_staff_id).toBeNull();
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.round_item (position, text, doctor_staff_id) VALUES (0, '가짜', $1)`, ['00000000-0000-7000-8000-000000000001']))).toMatch(/foreign key/);
    expect((await m.query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'round_item_day_doctor'`)).rows[0].indexdef).toMatch(/\(clinic_day, doctor_staff_id\)/);
    // 기기
    const dev = async (n: string) =>
      (await m.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ($1, 'station', $1, $2) RETURNING id`, [n, sha256(randomBytes(16))])).rows[0].id as string;
    const a = await dev('가짜 체어 PC');
    const b = await dev('가짜 기공 PC');
    const c = await dev('가짜 데스크 PC');
    // 할 일 from_device_id: 기기 지우면 NULL
    const task = (await msg.query(`INSERT INTO messenger.todo_task (target, text, from_place, from_device_id) VALUES ('원장', '가짜 일', '가짜 체어', $1) RETURNING id`, [a])).rows[0].id;
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.todo_task (target, text, from_place, from_device_id) VALUES ('원장', '가짜', '가짜', $1)`, ['00000000-0000-7000-8000-000000000002']))).toMatch(/foreign key/);
    // 설정 기본값·모양
    const v = async (k: string) => (await msg.query(`SELECT value FROM messenger.todo_setting WHERE key = $1`, [k])).rows[0].value;
    expect(await v('device_kinds')).toEqual({});
    expect(await v('rounds.second_doctor_staff_id')).toBeNull();
    expect(await v('rounds.chair_default_doctor')).toEqual({});
    const set = (k: string, val: unknown) => msg.query(`UPDATE messenger.todo_setting SET value = $2::jsonb WHERE key = $1`, [k, JSON.stringify(val)]);
    for (const [k, bad] of [
      ['device_kinds', []], ['device_kinds', { x: 'lab' }], ['device_kinds', { [a]: 'kitchen' }], ['device_kinds', { [a]: 1 }],
      ['rounds.second_doctor_staff_id', 'x'], ['rounds.second_doctor_staff_id', 1], ['rounds.second_doctor_staff_id', [doc]],
      ['rounds.chair_default_doctor', []], ['rounds.chair_default_doctor', { ' 1번': 'owner' }], ['rounds.chair_default_doctor', { '1번': 'boss' }], ['rounds.chair_default_doctor', { '1번': null }],
    ] as [string, unknown][]) expect(await expectSqlError(set(k, bad)), `${k} ${JSON.stringify(bad)}`).toMatch(/todo_setting_shape/);
    await set('rounds.second_doctor_staff_id', doc);
    await set('rounds.second_doctor_staff_id', null);
    await set('rounds.chair_default_doctor', { '1번': 'owner', '수술실': doc });
    await set('device_kinds', { [a]: 'chair', [b]: 'lab', [c]: 'desk' });
    await set('lab_device_ids', [b]);
    // 해지 → device_kinds·lab_device_ids 둘 다에서 빠짐, 삭제 → 빠지고 할 일 from_device_id NULL
    await m.query(`UPDATE core.device SET revoked_at = now() WHERE id = $1`, [b]);
    expect(await v('device_kinds')).toEqual({ [a]: 'chair', [c]: 'desk' });
    expect(await v('lab_device_ids')).toEqual([]);
    await m.query(`DELETE FROM core.device WHERE id = $1`, [a]);
    expect(await v('device_kinds')).toEqual({ [c]: 'desk' });
    expect((await m.query(`SELECT from_device_id FROM messenger.todo_task WHERE id = $1`, [task])).rows[0].from_device_id).toBeNull();
  });

  it('접수 대기: 기본값, 이름·메모 규칙(오류에 이름 없음), 배정 묶음, 기기 지우면 NULL, 동선 줄과 서로 SET NULL, 배정 1번, 감사 없음, 지우기', async () => {
    const NAME = '홍가짜';
    // 오류 전체(message·detail·where 등)에 이름이 없어야 함
    const err = async (p: Promise<unknown>) => {
      try { await p; } catch (e) { return e as Record<string, unknown>; }
      throw new Error('거부되어야 함');
    };
    const ins = (name: string | null, note = '') =>
      msg.query(`INSERT INTO messenger.reception_item (patient_name, note) VALUES ($1, $2) RETURNING id, clinic_day::text AS d, assigned_at`, [name, note]);
    const today = (await m.query(`SELECT messenger.clinic_today()::text AS d`)).rows[0].d;
    const r1 = (await ins(NAME, '가짜 스캔')).rows[0];
    expect(r1.d).toBe(today);
    expect(r1.assigned_at).toBeNull();
    for (const [bad, c] of [
      ['가'.repeat(21) + NAME, 'reception_item_patient_name'], [' ' + NAME, 'reception_item_patient_name'], [NAME + '\n가', 'reception_item_patient_name'],
      ['', 'reception_item_patient_name'], [null, 'reception_item_patient_name'],
    ] as [string | null, string][]) {
      const e = await err(ins(bad));
      expect(e.code).toBe('23514');
      expect(e.constraint).toBe(c);
      expect(JSON.stringify(e) + String(e.message)).not.toContain(NAME);
      expect(e.detail).toBeUndefined();
    }
    const eNote = await err(ins(NAME, '가'.repeat(61)));
    expect(eNote.constraint).toBe('reception_item_note');
    expect(JSON.stringify(eNote) + String(eNote.message)).not.toContain(NAME);
    expect((await err(ins(NAME, '가짜\n메모'))).constraint).toBe('reception_item_note');
    const eAssign = await err(msg.query(`UPDATE messenger.reception_item SET assigned_round_item_id = (SELECT id FROM messenger.round_item LIMIT 1) WHERE id = $1`, [r1.id]));
    expect(eAssign.constraint).toBe('reception_item_assigned');
    expect(JSON.stringify(eAssign) + String(eAssign.message)).not.toContain(NAME);
    // 기기 FK: 지우면 NULL
    const dev = (await m.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ('가짜 데스크 접수', 'station', '가짜 데스크', $1) RETURNING id`, [sha256(randomBytes(16))])).rows[0].id;
    const r2 = (await msg.query(`INSERT INTO messenger.reception_item (patient_name, created_by_device_id) VALUES ('김가짜', $1) RETURNING id`, [dev])).rows[0].id;
    // 배정(한 트랜잭션처럼): 동선 줄 만들고 서로 가리킴. 이름은 동선 줄에 없음
    const round = (await msg.query(`INSERT INTO messenger.round_item (position, text, reception_item_id) VALUES (9, '접수', $1) RETURNING id`, [r2])).rows[0].id;
    await msg.query(`UPDATE messenger.reception_item SET assigned_at = now(), assigned_by_device_id = $2, assigned_round_item_id = $3 WHERE id = $1`, [r2, dev, round]);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.round_item (position, text, reception_item_id) VALUES (10, '접수', $1)`, [r2]))).toMatch(/round_item_reception/);
    expect(JSON.stringify((await m.query(`SELECT * FROM messenger.round_item`)).rows)).not.toContain('김가짜');
    await m.query(`DELETE FROM core.device WHERE id = $1`, [dev]);
    expect((await m.query(`SELECT created_by_device_id, assigned_by_device_id FROM messenger.reception_item WHERE id = $1`, [r2])).rows[0]).toEqual({ created_by_device_id: null, assigned_by_device_id: null });
    // 되돌리기: 동선 줄 지우면 접수 줄의 assigned_round_item_id NULL
    await msg.query(`DELETE FROM messenger.round_item WHERE id = $1`, [round]);
    expect((await m.query(`SELECT assigned_round_item_id FROM messenger.reception_item WHERE id = $1`, [r2])).rows[0].assigned_round_item_id).toBeNull();
    await msg.query(`UPDATE messenger.reception_item SET assigned_at = NULL WHERE id = $1`, [r2]);
    // 반대: 접수 줄 지우면 동선 줄 reception_item_id NULL
    const round2 = (await msg.query(`INSERT INTO messenger.round_item (position, text, reception_item_id) VALUES (11, '접수', $1) RETURNING id`, [r2])).rows[0].id;
    await msg.query(`DELETE FROM messenger.reception_item WHERE id = $1`, [r2]);
    expect((await m.query(`SELECT reception_item_id FROM messenger.round_item WHERE id = $1`, [round2])).rows[0].reception_item_id).toBeNull();
    // 감사·다른 트리거 없음(검사 트리거만), 감사 기록에 이름 없음
    expect((await m.query(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'messenger.reception_item'::regclass AND NOT tgisinternal`)).rows.map((x) => x.tgname)).toEqual(['reception_item_check']);
    expect((await m.query(`SELECT count(*)::int AS n FROM ops.audit_log WHERE table_name = 'messenger.reception_item' OR coalesce(before::text, '') || coalesce(after::text, '') ~ '홍가짜|김가짜'`)).rows[0].n).toBe(0);
    // 지우기: 어제 접수(동선 줄과 연결)도 동선 줄과 함께 지워짐, 오늘 것은 남음
    const old = (await msg.query(`INSERT INTO messenger.reception_item (patient_name, clinic_day) VALUES ('이가짜', messenger.clinic_today() - 1) RETURNING id`)).rows[0].id;
    const oldRound = (await msg.query(`INSERT INTO messenger.round_item (clinic_day, position, text, reception_item_id) VALUES (messenger.clinic_today() - 1, 0, '접수', $1) RETURNING id`, [old])).rows[0].id;
    await msg.query(`UPDATE messenger.reception_item SET assigned_at = now(), assigned_round_item_id = $2 WHERE id = $1`, [old, oldRound]);
    for (let i = 0; i < 2; i++) await msg.query(PURGE_SQL);
    expect((await m.query(`SELECT patient_name FROM messenger.reception_item`)).rows).toEqual([{ patient_name: NAME }]);
    expect((await m.query(`SELECT count(*)::int AS n FROM messenger.round_item WHERE id = $1`, [oldRound])).rows[0].n).toBe(0);
  });

  it('백업: 원장 동선·자주 쓰는 말은 구조만(되돌릴 수 없음), 할 일은 포함', async () => {
    const args = (await m.query(`SELECT * FROM ops.pg_dump_args() a`)).rows.map((x) => Object.values(x)[0]);
    expect(args).toContain('--exclude-table-data=messenger.round_item');
    expect(args).toContain('--exclude-table-data=messenger.todo_word_day');
    expect(args).toContain('--exclude-table-data=messenger.todo_word_hidden');
    expect(args).toContain('--exclude-table-data=messenger.todo_phrase_day');
    expect(args).toContain('--exclude-table-data=messenger.reception_item');
    expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.reception_item'`))).toMatch(/m4_structure_only/);
    expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.todo_phrase_day'`))).toMatch(/m4_structure_only/);
    expect(args.join(' ')).not.toMatch(/todo_setting/);
    expect(args.join(' ')).not.toMatch(/todo_task/);
    expect(await expectSqlError(m.query(`UPDATE ops.backup_scope SET structure_only = false WHERE name = 'messenger.round_item'`))).toMatch(/m4_structure_only/);
  });
});
