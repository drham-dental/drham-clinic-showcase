// 개발·테스트 DB를 지우고 다시 만든다: 포털 스키마 사본(docs/portal-schema) + 개발 전용 보충 파일을 순서대로 적용.
// 운영 DB에는 절대 쓰지 않는다(이 저장소는 운영 마이그레이션을 돌리지 않음 — 포털이 만든다).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { adminClientConfig, DevDbError, type DevDbEnv, readDevDbEnv, repoRoot, runMain } from './dev-env.js';

const portalDir = path.join(repoRoot, 'docs/portal-schema');
const dev = (f: string) => path.join(repoRoot, 'db/dev', f);

/**
 * 적용 순서: 포털 마이그레이션 사본 전체(0001~)를 번호 순서대로, 고치지 않고 그대로 쓴다.
 * 포털처럼 migrator 역할로 돌린다(0001 머리말 "이 파일은 migrator 역할로 실행된다") — 표·뷰·함수의 주인이 운영과 같아지고,
 * 뷰·SECURITY DEFINER 함수가 슈퍼유저가 아닌 주인 권한으로 도는 것까지 개발·시험 DB에서 확인된다.
 */
export const MIGRATION_FILES = [
  ...readdirSync(portalDir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort()
    .map((f) => path.join(portalDir, f)),
];

export async function resetDevDb(e: DevDbEnv, log: (msg: string) => void = console.log) {
  if (e.appUser !== 'messenger_app') {
    throw new DevDbError(`DB_USER 는 messenger_app 이어야 합니다(포털이 메신저에 준 DB 역할, 지금: ${e.appUser}).`);
  }

  const admin = new pg.Client(adminClientConfig(e, 'postgres'));
  await admin.connect();
  try {
    const { rows } = await admin.query<{ v: number }>(`SELECT current_setting('server_version_num')::int AS v`);
    if ((rows[0]?.v ?? 0) < 180000) throw new DevDbError('PostgreSQL 18 이상이 필요합니다(uuidv7). npm run db:dev:up 의 DB를 쓰세요.');

    await admin.query(readFileSync(dev('00_roles.sql'), 'utf8'));
    await admin.query(`ALTER ROLE messenger_app LOGIN PASSWORD ${admin.escapeLiteral(e.appPassword)}`);
    await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(e.database)} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(e.database)} TEMPLATE template0 ENCODING 'UTF8'`);
    log(`개발 DB "${e.database}" 를 새로 만들었습니다.`);
  } finally {
    await admin.end();
  }

  const db = new pg.Client(adminClientConfig(e));
  await db.connect();
  try {
    await db.query(`REVOKE ALL ON DATABASE ${db.escapeIdentifier(e.database)} FROM PUBLIC`);
    await db.query(`GRANT CONNECT ON DATABASE ${db.escapeIdentifier(e.database)} TO messenger_app`);
    // migrator 는 이 DB에 스키마를 만들 수 있어야 한다(포털 설치 과정과 같은 권한). 확장(btree_gist)은 trusted 라 DB 권한으로 설치된다
    await db.query(`GRANT CREATE ON DATABASE ${db.escapeIdentifier(e.database)} TO migrator`);
    await db.query(`GRANT CREATE ON SCHEMA public TO migrator`);
    for (const file of MIGRATION_FILES) {
      const name = path.relative(repoRoot, file);
      try {
        await db.query('BEGIN');
        await db.query('SET LOCAL ROLE migrator');
        await db.query(readFileSync(file, 'utf8'));
        await db.query('COMMIT');
      } catch (err) {
        await db.query('ROLLBACK');
        throw new DevDbError(`${name} 적용 실패: ${(err as Error).message}`);
      }
      log(`  적용: ${name}`);
    }
  } finally {
    await db.end();
  }
  log('완료. 이어서 npm run seed:fake 로 가짜 직원·기기를 넣으세요.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMain(() => resetDevDb(readDevDbEnv()));
}
