// 0021 메신저 M2(2026-10-25, 메신저 봇 요청): 채널·채널 기기·대화방·메시지·읽음 표와 1:1 상대 목록 뷰.
// messenger_app만 필요한 만큼(칸 단위 UPDATE, 메시지 보관 기한은 못 넣음), 다른 역할은 없음. core USAGE 없이 core.device 외래키가 된다.
// 가짜 데이터만.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createTestDb, expectSqlError, type TestDb } from './testdb.ts';
import { addStaff, makeWorld, sha256, type World } from './fixtures.ts';

const ROLES = ['app_login', 'ops_writer', 'backup_reader', 'migrator', 'r_owner', 'r_desk', 'r_staff', 'r_display', 'messenger_app'];
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const TABLES = ['channel', 'channel_device', 'conversation', 'message', 'conversation_read'];
/** 대화 당사자 정렬된 쌍(작은 쪽이 a) */
const pair = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);

describe('메신저 M2 채널·메시지 (0021)', () => {
  let db: TestDb;
  let m: pg.Client;
  let msg: pg.Client;
  let app: pg.Client;
  let w: World;
  let place1: string;
  let place2: string;
  let deskChannelConv: string;
  beforeAll(async () => {
    db = await createTestDb();
    m = await db.connect('migrator');
    msg = await db.connect('messenger_app');
    app = await db.connect('app_login');
    w = await makeWorld(m);
    const dev = async (location: string) =>
      (await m.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ($1, 'station', $2, $3) RETURNING id`, [`가짜-${location}`, location, sha256(randomBytes(16))])).rows[0].id as string;
    place1 = await dev('가짜 체어 1');
    place2 = await dev('가짜 체어 2');
    deskChannelConv = (await m.query(`SELECT c.id FROM messenger.conversation c JOIN messenger.channel ch ON ch.id = c.channel_id WHERE ch.key = 'desk'`)).rows[0].id;
  });
  afterAll(async () => {
    await m?.end();
    await msg?.end();
    await app?.end();
    await db?.drop();
  });

  const placeConv = async (a: string, b: string) => {
    const [x, y] = pair(a, b);
    return (await msg.query(`INSERT INTO messenger.conversation (kind, a_kind, a_id, b_kind, b_id) VALUES ('place', 'place', $1, 'place', $2) RETURNING id`, [x, y])).rows[0].id as string;
  };
  const send = (c: pg.Client, conv: string, over: Record<string, unknown> = {}) => {
    const v = { sender_kind: 'place', sender_device_id: place1, sender_person_id: null, sender_account_id: null, sender_label: '가짜 체어 1', body: '가짜 메시지', client_id: null, ...over };
    return c.query(
      `INSERT INTO messenger.message (conversation_id, sender_kind, sender_device_id, sender_person_id, sender_account_id, sender_label, body, client_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (conversation_id, client_id) WHERE client_id IS NOT NULL DO NOTHING RETURNING id, purge_after, created_at`,
      [conv, v.sender_kind, v.sender_device_id, v.sender_person_id, v.sender_account_id, v.sender_label, v.body, v.client_id],
    );
  };

  it('권한: 표마다 messenger_app만 요청한 만큼(UPDATE는 칸 단위), 다른 역할은 없음 — backup_reader 읽기(pg_read_all_data)만 예외. RLS 켜짐, PUBLIC 없음', async () => {
    const r = await m.query(
      `SELECT t, r AS role, p AS priv, has_table_privilege(r, 'messenger.' || t, p) AS ok
       FROM unnest($1::text[]) t, unnest($2::text[]) r, unnest($3::text[]) p`,
      [[...TABLES, 'v_person_directory'], ROLES, PRIVS],
    );
    const granted = (t: string) => r.rows.filter((x) => x.t === t && x.ok && x.role !== 'migrator').map((x) => `${x.role}:${x.priv}`).sort();
    expect(granted('channel')).toEqual(['backup_reader:SELECT', 'messenger_app:SELECT']);
    expect(granted('channel_device')).toEqual(['backup_reader:SELECT', 'messenger_app:DELETE', 'messenger_app:INSERT', 'messenger_app:SELECT']);
    expect(granted('conversation')).toEqual(['backup_reader:SELECT', 'messenger_app:INSERT', 'messenger_app:SELECT']);
    // message INSERT는 칸 단위(purge_after 빼고)라 표 단위 INSERT는 없음
    expect(granted('message')).toEqual(['backup_reader:SELECT', 'messenger_app:DELETE', 'messenger_app:SELECT']);
    expect(granted('conversation_read')).toEqual(['backup_reader:SELECT', 'messenger_app:INSERT', 'messenger_app:SELECT']);
    expect(granted('v_person_directory')).toEqual(['backup_reader:SELECT', 'messenger_app:SELECT']);

    const col = async (t: string, p: string) =>
      (await m.query(
        `SELECT attname FROM pg_attribute WHERE attrelid = ('messenger.' || $1)::regclass AND attnum > 0 AND NOT attisdropped
           AND has_column_privilege('messenger_app', attrelid, attname, $2) AND NOT has_table_privilege('messenger_app', attrelid, $2) ORDER BY attnum`,
        [t, p],
      )).rows.map((x) => x.attname);
    expect(await col('channel_device', 'UPDATE')).toEqual(['notify_level']);
    expect(await col('conversation', 'UPDATE')).toEqual(['last_message_at']);
    expect(await col('message', 'UPDATE')).toEqual(['body', 'deleted_at']);
    expect(await col('conversation_read', 'UPDATE')).toEqual(['last_read_at']);
    const msgInsert = await col('message', 'INSERT');
    expect(msgInsert).not.toContain('purge_after');
    expect(msgInsert).toEqual(expect.arrayContaining(['conversation_id', 'sender_kind', 'sender_device_id', 'sender_person_id', 'sender_account_id', 'sender_label', 'body', 'sensitive_confirmed', 'client_id']));
    // 칸 단위 권한도 메신저 말고는 없음
    const others = await m.query(
      `SELECT DISTINCT grantee FROM information_schema.column_privileges WHERE table_schema = 'messenger' AND table_name = ANY($1) AND grantee NOT IN ('migrator', 'messenger_app')`,
      [[...TABLES, 'v_person_directory']],
    );
    expect(others.rows).toEqual([]);

    for (const t of TABLES) {
      expect((await m.query(`SELECT relrowsecurity FROM pg_class WHERE oid = ('messenger.' || $1)::regclass`, [t])).rows[0].relrowsecurity).toBe(true);
      expect((await m.query(`SELECT has_table_privilege('public', 'messenger.' || $1, 'SELECT') AS ok`, [t])).rows[0].ok).toBe(false);
      expect(await expectSqlError(app.query(`SELECT * FROM messenger.${t}`))).toMatch(/permission denied/);
    }
    const pol = await m.query(`SELECT tablename, policyname, roles::text[] AS roles, cmd FROM pg_policies WHERE schemaname = 'messenger' AND tablename = ANY($1) ORDER BY tablename`, [TABLES]);
    expect(pol.rows).toEqual(TABLES.slice().sort().map((t) => ({ tablename: t, policyname: `${t}_messenger`, roles: ['messenger_app'], cmd: 'ALL' })));
    // core 권한은 여전히 없음(0018), 대기실 TV 역할도 새 표를 못 읽음
    expect((await m.query(`SELECT has_schema_privilege('messenger_app', 'core', 'USAGE') AS ok`)).rows[0].ok).toBe(false);
    expect(await expectSqlError(msg.query(`SELECT * FROM core.device`))).toMatch(/permission denied/);
  });

  it('기본 채널 4개(공지는 원장·데스크만 쓰기)와 채널마다 대화방 한 줄. 메신저는 채널을 고치지 못함', async () => {
    const ch = await msg.query(`SELECT key, name, post_policy, sort_order, archived_at FROM messenger.channel ORDER BY sort_order`);
    expect(ch.rows).toEqual([
      { key: 'notice', name: '공지', post_policy: 'owner_desk', sort_order: 0, archived_at: null },
      { key: 'desk', name: '데스크', post_policy: 'all', sort_order: 1, archived_at: null },
      { key: 'clinic', name: '진료실', post_policy: 'all', sort_order: 2, archived_at: null },
      { key: 'lab', name: '기공실', post_policy: 'all', sort_order: 3, archived_at: null },
    ]);
    const conv = await msg.query(`SELECT ch.key FROM messenger.conversation c JOIN messenger.channel ch ON ch.id = c.channel_id WHERE c.kind = 'channel' ORDER BY ch.sort_order`);
    expect(conv.rows.map((x) => x.key)).toEqual(['notice', 'desk', 'clinic', 'lab']);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.channel (key, name) VALUES ('extra', '가짜')`))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.channel SET name = '가짜'`))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`DELETE FROM messenger.channel`))).toMatch(/permission denied/);
    // 같은 채널 대화방 두 번 거부, 채널 키 형식
    const notice = (await m.query(`SELECT id FROM messenger.channel WHERE key = 'notice'`)).rows[0].id;
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.conversation (kind, channel_id) VALUES ('channel', $1)`, [notice]))).toMatch(/duplicate key/);
    expect(await expectSqlError(m.query(`INSERT INTO messenger.channel (key, name) VALUES ('Bad Key', '가짜')`))).toMatch(/check/);
    expect(await expectSqlError(m.query(`INSERT INTO messenger.channel (key, name, post_policy) VALUES ('x', '가짜', 'staff')`))).toMatch(/check/);
  });

  it('channel_device: core USAGE 없이 core.device 외래키가 검사된다(없는 기기 거부), 알림 강도만 고침 0~3, 기기를 지우면 함께 지워짐', async () => {
    const desk = (await msg.query(`SELECT id FROM messenger.channel WHERE key = 'desk'`)).rows[0].id;
    expect((await msg.query(`INSERT INTO messenger.channel_device (channel_id, device_id, notify_level) VALUES ($1, $2, 2)`, [desk, place1])).rowCount).toBe(1);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.channel_device (channel_id, device_id) VALUES ($1, $2)`, [desk, randomUUID()]))).toMatch(/foreign key/);
    expect(await expectSqlError(msg.query(`INSERT INTO messenger.channel_device (channel_id, device_id) VALUES ($1, $2)`, [desk, place1]))).toMatch(/duplicate key/);
    expect((await msg.query(`UPDATE messenger.channel_device SET notify_level = 3 WHERE device_id = $1`, [place1])).rowCount).toBe(1);
    expect(await expectSqlError(msg.query(`UPDATE messenger.channel_device SET notify_level = 4 WHERE device_id = $1`, [place1]))).toMatch(/check/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.channel_device SET device_id = $2 WHERE device_id = $1`, [place1, place2]))).toMatch(/permission denied/);
    const r = await msg.query(`SELECT ch.key, cd.notify_level FROM messenger.channel_device cd JOIN messenger.channel ch ON ch.id = cd.channel_id WHERE cd.device_id = $1`, [place1]);
    expect(r.rows).toEqual([{ key: 'desk', notify_level: 3 }]);
    // 기본 강도 1, 메신저가 지움
    await msg.query(`INSERT INTO messenger.channel_device (channel_id, device_id) VALUES ($1, $2)`, [desk, place2]);
    expect((await msg.query(`SELECT notify_level FROM messenger.channel_device WHERE device_id = $1`, [place2])).rows[0].notify_level).toBe(1);
    expect((await msg.query(`DELETE FROM messenger.channel_device WHERE device_id = $1`, [place2])).rowCount).toBe(1);
    // 기기는 평소 해제만 하지만, 지워지면 이 표 행도 함께(migrator만 기기를 지울 수 있음)
    const tmp = (await m.query(`INSERT INTO core.device (name, purpose, token_hash) VALUES ('가짜-지울기기', 'desk', $1) RETURNING id`, [sha256(randomBytes(16))])).rows[0].id;
    await msg.query(`INSERT INTO messenger.channel_device (channel_id, device_id) VALUES ($1, $2)`, [desk, tmp]);
    await m.query(`DELETE FROM core.device WHERE id = $1`, [tmp]);
    expect((await m.query(`SELECT count(*)::int AS n FROM messenger.channel_device WHERE device_id = $1`, [tmp])).rows[0].n).toBe(0);
  });

  it('conversation: 같은 두 당사자는 한 방(정렬된 쌍), 자리 대화는 한쪽이 자리, 1:1은 사람끼리, last_message_at만 고침', async () => {
    const [x, y] = pair(place1, place2);
    const id = await placeConv(place1, place2);
    const again = await msg.query(
      `INSERT INTO messenger.conversation (kind, a_kind, a_id, b_kind, b_id) VALUES ('place', 'place', $1, 'place', $2) ON CONFLICT (a_kind, a_id, b_kind, b_id) WHERE kind <> 'channel' DO NOTHING RETURNING id`,
      [x, y],
    );
    expect(again.rowCount).toBe(0);
    const bad = (kind: string, ak: string | null, a: string | null, bk: string | null, b: string | null, ch: string | null = null) =>
      expectSqlError(msg.query(`INSERT INTO messenger.conversation (kind, a_kind, a_id, b_kind, b_id, channel_id) VALUES ($1, $2, $3, $4, $5, $6)`, [kind, ak, a, bk, b, ch]));
    expect(await bad('place', 'place', y, 'place', x)).toMatch(/check/); // 거꾸로 된 쌍
    expect(await bad('place', 'place', x, 'place', x)).toMatch(/check/); // 자기 자신
    expect(await bad('place', 'person', w.a.staffId, 'person', w.b.staffId)).toMatch(/check/); // 자리 없음
    const [p, q] = pair(w.a.staffId, w.b.staffId);
    expect(await bad('direct', 'person', p, 'place', place1)).toMatch(/check/);
    expect(await bad('direct', 'person', p, null, null)).toMatch(/check/);
    expect(await bad('channel', null, null, null, null)).toMatch(/check/); // 채널 대화방에 채널 없음
    expect(await bad('direct', 'person', p, 'person', q, deskChannelConv)).toMatch(/check|foreign key/);
    expect((await msg.query(`INSERT INTO messenger.conversation (kind, a_kind, a_id, b_kind, b_id) VALUES ('direct', 'person', $1, 'person', $2)`, [p, q])).rowCount).toBe(1);
    // 사람 → 자리('person:…' < 'place:…'라 사람이 a)
    expect(await bad('place', 'place', place1, 'person', w.a.staffId)).toMatch(/check/);
    expect((await msg.query(`INSERT INTO messenger.conversation (kind, a_kind, a_id, b_kind, b_id) VALUES ('place', 'person', $1, 'place', $2)`, [w.a.staffId, place1])).rowCount).toBe(1);
    expect((await msg.query(`UPDATE messenger.conversation SET last_message_at = now() WHERE id = $1`, [id])).rowCount).toBe(1);
    expect(await expectSqlError(msg.query(`UPDATE messenger.conversation SET kind = 'direct' WHERE id = $1`, [id]))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`DELETE FROM messenger.conversation WHERE id = $1`, [id]))).toMatch(/permission denied/);
  });

  it('message: 보관 기한은 기본 90일이고 메신저가 정하지 못함, 같은 client_id는 한 건, 칸 제한, 지우기는 본문만 한 방향', async () => {
    const r = await send(msg, deskChannelConv, { client_id: randomUUID() });
    const { id, purge_after, created_at } = r.rows[0];
    expect(purge_after.getTime() - created_at.getTime()).toBe(90 * 86_400_000);
    // 같은 전송 두 번 = 한 건
    const cid = randomUUID();
    expect((await send(msg, deskChannelConv, { client_id: cid })).rowCount).toBe(1);
    expect((await send(msg, deskChannelConv, { client_id: cid, body: '다른 본문' })).rowCount).toBe(0);
    // 보관 기한 늘리기 거부(INSERT·UPDATE 모두)
    expect(await expectSqlError(msg.query(
      `INSERT INTO messenger.message (conversation_id, sender_kind, sender_device_id, sender_label, body, purge_after) VALUES ($1, 'place', $2, '가짜', '가짜', now() + interval '10 years')`,
      [deskChannelConv, place1],
    ))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.message SET purge_after = now() + interval '10 years' WHERE id = $1`, [id]))).toMatch(/permission denied/);
    expect(await expectSqlError(m.query(`UPDATE messenger.message SET purge_after = created_at WHERE id = $1`, [id]))).toMatch(/message_purge_after_created/);
    // 칸 제한
    expect(await expectSqlError(send(msg, deskChannelConv, { body: '가'.repeat(501) }))).toMatch(/check/);
    expect((await send(msg, deskChannelConv, { body: '가'.repeat(500) })).rowCount).toBe(1);
    expect(await expectSqlError(send(msg, deskChannelConv, { body: null }))).toMatch(/check/);
    expect(await expectSqlError(send(msg, deskChannelConv, { sender_label: '  ' }))).toMatch(/check/);
    expect(await expectSqlError(send(msg, deskChannelConv, { sender_kind: 'robot' }))).toMatch(/check/);
    expect(await expectSqlError(send(msg, deskChannelConv, { sender_device_id: null }))).toMatch(/check/); // 기기 없는 place
    expect(await expectSqlError(send(msg, deskChannelConv, { sender_kind: 'person' }))).toMatch(/check/); // 사람인데 person·account 없음
    expect(await expectSqlError(send(msg, deskChannelConv, { sender_person_id: w.a.staffId, sender_account_id: w.a.accountId }))).toMatch(/check/); // place인데 사람 칸
    expect((await send(msg, deskChannelConv, { sender_kind: 'person', sender_person_id: w.a.staffId, sender_account_id: w.a.accountId, sender_label: '가짜직원가' })).rowCount).toBe(1);
    expect((await send(msg, deskChannelConv, { sender_kind: 'system', sender_device_id: null, sender_label: '시스템' })).rowCount).toBe(1);
    expect(await expectSqlError(send(msg, randomUUID()))).toMatch(/foreign key/);
    // 고치기 거부, 지우기(본문 NULL + 삭제 시각)는 한 번만, 되살리기 거부
    expect(await expectSqlError(msg.query(`UPDATE messenger.message SET body = '고친 본문' WHERE id = $1`, [id]))).toMatch(/지우기/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.message SET sender_label = '가짜' WHERE id = $1`, [id]))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.message SET deleted_at = now() WHERE id = $1`, [id]))).toMatch(/지우기/); // 본문은 남기고 삭제 시각만
    expect((await msg.query(`UPDATE messenger.message SET body = NULL, deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, [id])).rowCount).toBe(1);
    expect(await expectSqlError(msg.query(`UPDATE messenger.message SET body = '되살림', deleted_at = NULL WHERE id = $1`, [id]))).toMatch(/지우기/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.message SET deleted_at = now() + interval '1 hour' WHERE id = $1`, [id]))).toMatch(/지우기/);
    expect((await msg.query(`SELECT body, deleted_at IS NOT NULL AS gone FROM messenger.message WHERE id = $1`, [id])).rows[0]).toEqual({ body: null, gone: true });
    // 보관 기한 지난 것 파기(M11) = DELETE
    expect((await msg.query(`DELETE FROM messenger.message WHERE id = $1`, [id])).rowCount).toBe(1);
  });

  it('conversation_read: 자리·사람 기준 upsert(last_read_at만 고침)', async () => {
    const upsert = (kind: string, rid: string, at: string) =>
      msg.query(
        `INSERT INTO messenger.conversation_read (conversation_id, reader_kind, reader_id, last_read_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (conversation_id, reader_kind, reader_id) DO UPDATE SET last_read_at = excluded.last_read_at`,
        [deskChannelConv, kind, rid, at],
      );
    await upsert('place', place1, '2026-10-25T01:00:00Z');
    await upsert('place', place1, '2026-10-25T02:00:00Z');
    await upsert('person', w.a.staffId, '2026-10-25T03:00:00Z');
    const r = await msg.query(`SELECT reader_kind, last_read_at FROM messenger.conversation_read WHERE conversation_id = $1 ORDER BY reader_kind`, [deskChannelConv]);
    expect(r.rows.map((x) => [x.reader_kind, x.last_read_at.toISOString()])).toEqual([
      ['person', '2026-10-25T03:00:00.000Z'],
      ['place', '2026-10-25T02:00:00.000Z'],
    ]);
    expect(await expectSqlError(upsert('device', place1, '2026-10-25T03:00:00Z'))).toMatch(/check/);
    expect(await expectSqlError(msg.query(`UPDATE messenger.conversation_read SET reader_id = $1`, [place2]))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`DELETE FROM messenger.conversation_read`))).toMatch(/permission denied/);
  });

  it('v_person_directory: 재직 중이고 쓰는 계정이 있는 직원 + 직원 없는 원장(0022부터 "대표원장"), 연락처 없음, core 없이 읽음 — 표시 칸·직종 설정은 messenger-retention-display.test.ts', async () => {
    const retired = await addStaff(m, '가짜퇴사자');
    await m.query(`UPDATE core.staff SET status = 'retired', last_work_date = '2026-01-31' WHERE id = $1`, [retired.staffId]);
    const leaving = await addStaff(m, '가짜마지막근무지남');
    await m.query(`UPDATE core.staff SET last_work_date = '2025-12-31' WHERE id = $1`, [leaving.staffId]);
    const leavingSoon = await addStaff(m, '가짜퇴사예정');
    await m.query(`UPDATE core.staff SET last_work_date = (now() AT TIME ZONE 'Asia/Seoul')::date + 30 WHERE id = $1`, [leavingSoon.staffId]);
    const disabled = await addStaff(m, '가짜계정끔');
    await m.query(`UPDATE core.account SET disabled_at = now() WHERE id = $1`, [disabled.accountId]);
    const noAccount = (await m.query(`INSERT INTO core.staff (name, job_title, hire_date) VALUES ('가짜계정없음', '치과위생사', '2025-03-02') RETURNING id`)).rows[0].id;

    const cols = (await m.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'messenger' AND table_name = 'v_person_directory' ORDER BY ordinal_position`)).rows.map((x) => x.column_name);
    expect(cols).toEqual(['person_id', 'name', 'display_prefix', 'display_name', 'job_title']);
    expect((await m.query(`SELECT reloptions FROM pg_class WHERE oid = 'messenger.v_person_directory'::regclass`)).rows[0].reloptions).toEqual(['security_barrier=true']);
    expect((await m.query(`SELECT pg_get_userbyid(relowner) AS o FROM pg_class WHERE oid = 'messenger.v_person_directory'::regclass`)).rows[0].o).toBe('migrator');

    const rows = (await msg.query(`SELECT person_id, name, job_title FROM messenger.v_person_directory`)).rows;
    const ids = rows.map((x) => x.person_id);
    // 데스크 직원은 계정이 둘(직원·데스크)이어도 한 줄
    expect(rows.map((x) => x.name).sort()).toEqual(['가짜데스크', '가짜직원가', '가짜직원나', '가짜퇴사예정', '대표원장'].sort());
    expect(ids).toContain(w.ownerAccountId);
    for (const gone of [retired.staffId, leaving.staffId, disabled.staffId, noAccount]) expect(ids).not.toContain(gone);
    expect(rows.find((x) => x.person_id === w.ownerAccountId)).toEqual({ person_id: w.ownerAccountId, name: '대표원장', job_title: null });
    expect(rows.find((x) => x.person_id === w.a.staffId)).toEqual({ person_id: w.a.staffId, name: '가짜직원가', job_title: null }); // 직종은 기본 숨김(0022 Q28)
    expect(JSON.stringify(rows)).not.toMatch(/010-\d{4}-\d{4}|가상시/);
    // 원장 계정을 끄면 원장 줄도 빠짐
    const before = rows.length;
    await m.query(`UPDATE core.account SET disabled_at = now() WHERE id = $1`, [w.ownerAccountId]);
    expect((await msg.query(`SELECT count(*)::int AS n FROM messenger.v_person_directory WHERE name = '대표원장'`)).rows[0].n).toBe(0);
    expect((await msg.query(`SELECT count(*)::int AS n FROM messenger.v_person_directory`)).rows[0].n).toBe(before - 1);
    await m.query(`UPDATE core.account SET disabled_at = NULL WHERE id = $1`, [w.ownerAccountId]);

    expect(await expectSqlError(msg.query(`DELETE FROM messenger.v_person_directory`))).toMatch(/permission denied|cannot delete/);
    expect(await expectSqlError(app.query(`SELECT * FROM messenger.v_person_directory`))).toMatch(/permission denied/);
    expect(await expectSqlError(msg.query(`SELECT * FROM core.staff`))).toMatch(/permission denied/);
  });

  it('백업: messenger 스키마는 NAS 포함 그대로(0010), 메시지 표 행은 기록용(구조만 아님), M7 할 일 표는 아직 없음', async () => {
    expect((await m.query(`SELECT nas FROM ops.backup_scope WHERE kind = 'schema' AND name = 'messenger'`)).rows).toEqual([{ nas: true }]);
    expect((await m.query(`SELECT nas, structure_only FROM ops.backup_scope WHERE kind = 'table' AND name = 'messenger.message'`)).rows).toEqual([{ nas: true, structure_only: false }]);
    expect((await m.query(`SELECT coalesce(string_agg(a, ' '), '') AS a FROM ops.pg_dump_args() a`)).rows[0].a).not.toMatch(/messenger\.(message|channel|conversation)/);
    expect((await m.query(`SELECT to_regclass('messenger.todo') AS t`)).rows[0].t).toBeNull();
  });
});
