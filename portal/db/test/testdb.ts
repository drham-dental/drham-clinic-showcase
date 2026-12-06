// DB 테스트용 임시 데이터베이스. 테스트 파일마다 새로 만들고 끝나면 지운다(가짜 데이터만).
// 기본 접속: pnpm db:up 으로 켠 개발용 PostgreSQL 18 (127.0.0.1:55432). 다른 곳이면 DATABASE_ADMIN_URL로 지정.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { bootstrap, DEV_ONLY_PASSWORDS, type LoginRole } from '../src/bootstrap.ts';
import { migrate } from '../src/migrate.ts';

export const ADMIN_URL = process.env.DATABASE_ADMIN_URL ?? 'postgres://postgres:devonly@127.0.0.1:55432/postgres';

/** 테스트 전용 비밀번호 = 개발용 고정값(미리보기 DB와 같아야 서로 덮어쓰지 않음). */
export const TEST_PASSWORDS: Record<LoginRole, string> = DEV_ONLY_PASSWORDS;

export interface TestDb {
  name: string;
  url(role: LoginRole | 'admin'): string;
  connect(role: LoginRole | 'admin'): Promise<pg.Client>;
  drop(): Promise<void>;
}

function urlFor(base: string, db: string, role?: LoginRole): string {
  const u = new URL(base);
  u.pathname = `/${db}`;
  if (role) {
    u.username = role;
    u.password = TEST_PASSWORDS[role];
  }
  return u.toString();
}

export async function createTestDb(opts: { migrate?: boolean } = {}): Promise<TestDb> {
  const name = `dental_t_${randomBytes(5).toString('hex')}`;
  try {
    await bootstrap({ adminUrl: ADMIN_URL, database: name, passwords: TEST_PASSWORDS });
  } catch (error) {
    throw new Error(
      `테스트용 PostgreSQL 18에 접속하지 못했습니다(${(error as Error).message}). ` +
        '먼저 "pnpm db:up"으로 개발용 DB를 켜거나 DATABASE_ADMIN_URL을 지정하세요.',
      { cause: error },
    );
  }
  const db: TestDb = {
    name,
    url: (role) => (role === 'admin' ? urlFor(ADMIN_URL, name) : urlFor(ADMIN_URL, name, role)),
    async connect(role) {
      const c = new pg.Client({ connectionString: db.url(role) });
      await c.connect();
      return c;
    },
    async drop() {
      const admin = new pg.Client({ connectionString: ADMIN_URL });
      await admin.connect();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
  if (opts.migrate !== false) {
    const m = await db.connect('migrator');
    try {
      await migrate(m);
    } finally {
      await m.end();
    }
  }
  return db;
}

/** 앱 서버처럼 한 트랜잭션 안에서 역할·사용자 문맥을 정하고 실행한다. 끝나면 되돌린다(ROLLBACK). */
export async function asRole<T>(
  app: pg.Client,
  role: 'r_owner' | 'r_desk' | 'r_staff',
  ctx: { accountId?: string; staffId?: string; deviceId?: string },
  fn: () => Promise<T>,
): Promise<T> {
  await app.query('BEGIN');
  try {
    await app.query(`SET LOCAL ROLE ${role}`);
    await app.query(
      "SELECT set_config('app.account_id', $1, true), set_config('app.staff_id', $2, true), set_config('app.device_id', $3, true)",
      [ctx.accountId ?? '', ctx.staffId ?? '', ctx.deviceId ?? ''],
    );
    return await fn();
  } finally {
    await app.query('ROLLBACK');
  }
}

/** SQL이 실패해야 하는 경우: 오류 메시지를 돌려준다(성공하면 테스트 실패). */
export async function expectSqlError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('SQL이 거부되어야 하는데 성공했습니다.');
}
