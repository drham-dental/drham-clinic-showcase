// 미리보기용 DB 한 번에 만들기: 역할·DB 만들기 → 마이그레이션 → 가짜 데이터.
//   pnpm db:up        (개발용 PostgreSQL 18 켜기, Docker 필요)
//   pnpm db:preview   (이 파일)
// 개발용 DB(127.0.0.1:55432)에만 쓴다. 비밀번호는 개발 전용 고정값이며 운영 서버와 무관하다.
import pg from 'pg';
import { d, Temporal, todayInSeoul } from '@dental/engine';
import { bootstrap, DEV_ONLY_PASSWORDS } from './bootstrap.ts';
import { migrate } from './migrate.ts';
import { seedDatabase } from '../seed/seed.ts';

if (process.env.PRODUCTION === '1') {
  console.error('[거부] 운영 모드(PRODUCTION=1)에서는 미리보기 DB를 만들지 않습니다.');
  process.exit(1);
}

const ADMIN_URL = process.env.DATABASE_ADMIN_URL ?? 'postgres://postgres:devonly@127.0.0.1:55432/postgres';
const DATABASE = 'dental_preview';
const DEV_PASSWORDS = DEV_ONLY_PASSWORDS;

const admin = new pg.Client({ connectionString: ADMIN_URL });
try {
  await admin.connect();
} catch (error) {
  console.error(`[중단] 개발용 DB에 접속하지 못했습니다: ${(error as Error).message}\n먼저 "pnpm db:up"을 실행하세요.`);
  process.exit(1);
}
const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [DATABASE]);
if (exists.rowCount && process.argv.includes('--reset')) {
  await admin.query(`DROP DATABASE ${DATABASE} WITH (FORCE)`);
  console.log(`[1/4] 기존 ${DATABASE}를 지웠습니다(--reset).`);
} else if (exists.rowCount) {
  console.error(`[중단] ${DATABASE}가 이미 있습니다. 새로 만들려면 "pnpm db:preview --reset".`);
  await admin.end();
  process.exit(1);
}
await admin.end();

await bootstrap({ adminUrl: ADMIN_URL, database: DATABASE, passwords: DEV_PASSWORDS });
console.log('[2/4] 역할과 데이터베이스를 만들었습니다.');

const url = new URL(ADMIN_URL);
url.pathname = `/${DATABASE}`;
url.username = 'migrator';
url.password = DEV_PASSWORDS.migrator;
const m = new pg.Client({ connectionString: url.toString() });
await m.connect();
try {
  const r = await migrate(m);
  console.log(`[3/4] 마이그레이션 ${r.applied.length}개 적용 — DB 버전 ${r.after}`);
  const i = process.argv.indexOf('--today');
  const today = i > 0 ? d(process.argv[i + 1]!) : todayInSeoul(Temporal.Now.instant());
  const s = await seedDatabase(m, today);
  console.log(`[4/4] 가짜 데이터: 직원 ${s.staff}명, 연차 신청 ${s.requests}건, 통장 기록 ${s.ledgerEntries}건, 출퇴근 ${s.punches}건 (기준일 ${today})`);
  console.log(`[완료] 미리보기 DB "${DATABASE}"가 준비됐습니다. 접속(읽기 확인용): postgres://migrator:${DEV_PASSWORDS.migrator}@${url.host}/${DATABASE}`);
} finally {
  await m.end();
}
