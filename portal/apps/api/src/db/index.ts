// DB 접속과 '역할을 정한 트랜잭션' (Concept 부록 B3-18, ADR 003 §2·§3).
//
// 앱은 app_login으로 접속하고, 요청마다 트랜잭션 안에서 SET LOCAL ROLE r_owner | r_desk | r_staff 와
// 요청 문맥(app.account_id·staff_id·device_id)을 정한다. 그래서 앱 코드에 버그가 있어도 DB 권한·행 수준 보안이 막는다.
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import type { DB } from './schema.ts';

// 날짜(date)는 문자열 'YYYY-MM-DD' 그대로 받는다. JS Date로 바꾸면 자정 경계에서 하루가 밀릴 수 있다(Concept B2-5).
pg.types.setTypeParser(1082, (v) => v);

export type Db = Kysely<DB>;
export type Trx = Transaction<DB>;
export type DbRole = 'r_owner' | 'r_desk' | 'r_staff' | 'r_display';

export function createDb(databaseUrl: string): Db {
  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 10 }) }),
  });
}

export interface DbContext {
  /** null이면 app_login 그대로(로그인 전 단계·키오스크) */
  role: DbRole | null;
  accountId?: string | null;
  staffId?: string | null;
  deviceId?: string | null;
  /** 이 요청의 세션(app.session_id). 비밀번호·PIN·OTP를 바꿀 때 이 세션만 남기고 같은 계정의 다른 세션을 끝낸다(0050) */
  sessionId?: string | null;
}

const ROLES = new Set<DbRole>(['r_owner', 'r_desk', 'r_staff', 'r_display']);

/** 역할·문맥을 정한 한 트랜잭션 안에서 fn을 실행한다. 오류가 나면 전부 되돌린다. */
export function inTx<T>(db: Db, ctx: DbContext, fn: (trx: Trx) => Promise<T>): Promise<T> {
  return db.transaction().execute(async (trx) => {
    if (ctx.role) {
      if (!ROLES.has(ctx.role)) throw new Error(`알 수 없는 역할: ${ctx.role}`);
      await sql.raw(`SET LOCAL ROLE ${ctx.role}`).execute(trx);
    }
    await sql`SELECT set_config('app.account_id', ${ctx.accountId ?? ''}, true),
                     set_config('app.staff_id', ${ctx.staffId ?? ''}, true),
                     set_config('app.device_id', ${ctx.deviceId ?? ''}, true),
                     set_config('app.session_id', ${ctx.sessionId ?? ''}, true)`.execute(trx);
    return fn(trx);
  });
}

/** daterange 문자열 '[2025-03-02,2026-03-01)' → { start, endInclusive } (끝 없음 = null) */
export function parseDateRange(range: string): { start: string; end: string | null } {
  const m = /^\[([0-9-]+),([0-9-]*)\)$/.exec(range);
  if (!m) throw new Error(`기간 형식이 예상과 다릅니다: ${range}`);
  if (!m[2]) return { start: m[1]!, end: null };
  const d = new Date(`${m[2]}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return { start: m[1]!, end: d.toISOString().slice(0, 10) };
}
