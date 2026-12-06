// npm run seed:fake — 개발 DB에 가짜 직원·원장 계정과 기기 15대(PC 14 + TV 1), 채널 구성원(포털 0021/0022 channel_device),
// 사람 표시 라벨(포털 0022 core.person_label — 운영에서는 원장이 포털 화면에서 정함), 가짜 공지 하나(포털 0023 messenger.notice)를 넣는다.
// 이미 가짜 데이터가 있으면 아무것도 하지 않는다. 운영 데이터 표시(data_kind=production)가 있으면 거부한다.
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { adminClientConfig, DevDbError, type DevDbEnv, readDevDbEnv, runMain } from './dev-env.js';
import { FAKE_CHANNEL_MEMBERS, FAKE_DEVICES, FAKE_HASH, FAKE_NOTICE, FAKE_OWNER, FAKE_STAFF, placeKind } from './fake-data.js';

export type SeedResult = 'seeded' | 'already';

export async function seedFake(e: DevDbEnv, log: (msg: string) => void = console.log): Promise<SeedResult> {
  const db = new pg.Client(adminClientConfig(e));
  await db.connect();
  try {
    await db.query('BEGIN');
    const kind = await db.query<{ v: string }>(`SELECT value #>> '{}' AS v FROM core.setting WHERE key = 'data_kind' FOR UPDATE`);
    const dataKind = kind.rows[0]?.v;
    if (dataKind === 'production') throw new DevDbError('이 DB는 운영 데이터로 표시되어 있습니다. 가짜 데이터를 넣지 않습니다.');
    if (dataKind === 'fake') {
      await db.query('ROLLBACK');
      log('이미 가짜 데이터가 들어 있습니다. 처음부터 다시 하려면 npm run db:dev:reset 후 다시 실행하세요.');
      return 'already';
    }
    const existing = await db.query<{ n: number }>(`SELECT (SELECT count(*) FROM core.staff) + (SELECT count(*) FROM core.device) AS n`);
    if (Number(existing.rows[0]?.n) > 0) throw new DevDbError('직원·기기 표가 비어 있지 않습니다. npm run db:dev:reset 후 다시 실행하세요.');

    // 원장 계정: 직원 기록에 연결하지 않음(포털 0022 사람 목록 '대표원장' 경로), 첫 설치 완료(core.messenger_session 조건)
    await db.query(
      `INSERT INTO core.account (staff_id, role, login_id, password_hash, setup_completed_at, pin_is_initial) VALUES (NULL, 'owner', $1, $2, now(), false)`,
      [FAKE_OWNER.login, FAKE_HASH],
    );
    const hasLabel = (await db.query(`SELECT to_regclass('core.person_label') IS NOT NULL AS ok`)).rows[0]?.ok === true;
    let accountCount = 0;
    for (const s of FAKE_STAFF) {
      const staff = await db.query<{ id: string }>(
        `INSERT INTO core.staff (name, job_title, hire_date, status, last_work_date) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [s.name, s.jobTitle, s.hireDate, s.retiredOn ? 'retired' : 'active', s.retiredOn ?? null],
      );
      // 포털 계정(가짜 해시). 원장은 첫 설치 완료, 데스크는 첫 비밀번호 변경 완료로 둔다(core.messenger_session 조건)
      for (const role of s.accounts) {
        const login = role === 'staff' ? null : `fake-${role}-${accountCount}`;
        await db.query(
          `INSERT INTO core.account (staff_id, role, login_id, password_hash, pin_hash, setup_completed_at, pin_is_initial)
           VALUES ($1, $2, $3, $4, $5, $6, false)`,
          [staff.rows[0]!.id, role, login, role === 'staff' ? null : FAKE_HASH, role === 'staff' ? FAKE_HASH : null,
           role === 'owner' ? new Date() : null],
        );
        accountCount++;
      }
      // 표시 라벨(0022): '팀장' 접두어, '보존과 원장' 표시 이름
      if (s.label && hasLabel) {
        await db.query(`INSERT INTO core.person_label (staff_id, display_prefix, display_name) VALUES ($1, $2, $3)`, [
          staff.rows[0]!.id,
          s.label.prefix ?? null,
          s.label.displayName ?? null,
        ]);
      }
    }
    for (const d of FAKE_DEVICES) {
      // 기기 증명 토큰은 아무도 모르는 임의 값의 해시만 넣는다(이 기기로는 로그인 불가). 실제 등록 흐름은 M1.
      await db.query(`INSERT INTO core.device (name, purpose, location, token_hash) VALUES ($1, $2, $3, $4)`, [
        d.name,
        d.purpose,
        d.location,
        randomBytes(32),
      ]);
    }
    // 채널을 보는 기기와 알림 강도(0021/0022 channel_device, device_id 는 core.device 외래키 — 방금 넣은 실제 기기 id 만)
    const hasChat = await db.query(`SELECT to_regclass('messenger.channel_device') IS NOT NULL AS ok`);
    if (hasChat.rows[0]?.ok) {
      for (const d of FAKE_DEVICES) {
        const kind = placeKind(d.location);
        if (!kind) continue;
        for (const [key, levels] of Object.entries(FAKE_CHANNEL_MEMBERS)) {
          const level = levels[kind];
          if (level === undefined) continue;
          await db.query(
            `INSERT INTO messenger.channel_device (channel_id, device_id, notify_level)
             SELECT c.id, d.id, $3 FROM messenger.channel c, core.device d WHERE c.key = $1 AND d.name = $2`,
            [key, d.name, level],
          );
        }
      }
    }
    // 가짜 공지 하나(0023)(대표원장이 원장실 PC에서 올리고 고정) — 화면 S6 을 바로 볼 수 있게. 원장실 PC는 올리면서 확인한 것으로
    const hasNotice = await db.query(`SELECT to_regclass('messenger.notice') IS NOT NULL AS ok`);
    if (hasNotice.rows[0]?.ok) {
      const n = await db.query<{ id: string }>(
        `INSERT INTO messenger.notice (title, body, pinned, author_device_id, author_person_id, author_account_id, author_label)
         SELECT $1, $2, true, d.id, a.id, a.id, '대표원장' FROM core.device d, core.account a
          WHERE d.name = '원장실 PC' AND a.role = 'owner' AND a.staff_id IS NULL RETURNING id`,
        [FAKE_NOTICE.title, FAKE_NOTICE.body],
      );
      await db.query(`INSERT INTO messenger.notice_ack (notice_id, device_id) SELECT $1, id FROM core.device WHERE name = '원장실 PC'`, [n.rows[0]!.id]);
    }
    await db.query(`UPDATE core.setting SET value = '"fake"' WHERE key = 'data_kind'`);
    await db.query(`UPDATE core.setting SET value = '"닥터함치과 (가짜 데이터)"' WHERE key = 'clinic_name'`);
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
  const pcs = FAKE_DEVICES.filter((d) => d.purpose !== 'display').length;
  const accounts = FAKE_STAFF.reduce((n, s) => n + s.accounts.length, 1); // + 원장 계정
  log(`가짜 데이터를 넣었습니다: 직원 ${FAKE_STAFF.length}명(퇴사 1명 포함), 포털 계정 ${accounts}개(로그인 불가 가짜 해시), 기기 ${FAKE_DEVICES.length}대(PC ${pcs}대 + 대기실 TV 1대).`);
  return 'seeded';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMain(async () => {
    await seedFake(readDevDbEnv());
  });
}
