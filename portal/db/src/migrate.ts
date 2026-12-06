// 마이그레이션 실행기 (ToDo 3.2).
//
// - db/migrations/0001_설명.sql 처럼 순번이 붙은 SQL 파일을 번호 순서대로 실행한다.
// - 파일 하나 = 트랜잭션 하나. 중간에 하나라도 틀리면 그 파일 전체가 되돌아가고 DB 버전은 그대로다(O1).
// - 앞으로만 진행(전진형): 되돌리는 파일은 없다. 이미 적용한 파일의 내용이 바뀌면 실행을 거부한다.
// - 여러 곳에서 동시에 실행해도 한 번만 돌도록 잠금(advisory lock)을 건다.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ClientBase } from 'pg';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const LOCK_KEY = 7_302_026; // 아무 숫자. 이 앱의 마이그레이션 잠금 번호

export interface MigrationFile {
  version: number;
  name: string;
  file: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
  applied_at: Date;
}

/** 원장님이 읽는 쉬운 한국어 오류. */
export class MigrationError extends Error {
  override name = 'MigrationError';
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): MigrationFile[] {
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const out: MigrationFile[] = [];
  for (const file of files) {
    const m = /^(\d{4})_([a-z0-9_]+)\.sql$/.exec(file);
    if (!m) throw new MigrationError(`마이그레이션 파일 이름이 규칙(0001_설명.sql)에 맞지 않습니다: ${file}`);
    const sql = readFileSync(join(dir, file), 'utf8');
    if (/\bCONCURRENTLY\b/i.test(sql)) {
      throw new MigrationError(`${file}: CONCURRENTLY는 트랜잭션 안에서 실행할 수 없어 쓸 수 없습니다.`);
    }
    const version = Number(m[1]);
    if (out.some((x) => x.version === version)) throw new MigrationError(`마이그레이션 번호가 겹칩니다: ${file}`);
    out.push({ version, name: m[2]!, file, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  return out;
}

async function ensureTable(client: ClientBase): Promise<void> {
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS meta;
    CREATE TABLE IF NOT EXISTS meta.schema_migrations (
      version    integer PRIMARY KEY,
      name       text NOT NULL,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now(),
      applied_by text NOT NULL DEFAULT current_user
    );`);
}

export async function appliedMigrations(client: ClientBase): Promise<AppliedMigration[]> {
  const exists = await client.query(`SELECT to_regclass('meta.schema_migrations') IS NOT NULL AS ok`);
  if (!exists.rows[0].ok) return [];
  const r = await client.query<AppliedMigration>(
    'SELECT version, name, checksum, applied_at FROM meta.schema_migrations ORDER BY version',
  );
  return r.rows;
}

/** 현재 DB 버전(마지막으로 적용한 번호). 하나도 없으면 0. */
export async function currentVersion(client: ClientBase): Promise<number> {
  const applied = await appliedMigrations(client);
  return applied.at(-1)?.version ?? 0;
}

export interface MigrateResult {
  before: number;
  after: number;
  applied: string[];
}

/**
 * 아직 적용하지 않은 마이그레이션을 차례로 적용한다. 반드시 migrator 역할로 접속한 연결을 넘긴다.
 * 실패하면 MigrationError를 던지며, 그 파일의 변경은 모두 되돌아간다.
 */
export async function migrate(client: ClientBase, dir: string = MIGRATIONS_DIR): Promise<MigrateResult> {
  const files = loadMigrations(dir);
  await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    await ensureTable(client);
    const applied = await appliedMigrations(client);
    const before = applied.at(-1)?.version ?? 0;

    for (const a of applied) {
      const f = files.find((x) => x.version === a.version);
      if (!f) throw new MigrationError(`DB에는 ${a.version}번(${a.name})이 적용돼 있는데 파일이 없습니다. 파일을 지우면 안 됩니다.`);
      if (f.checksum !== a.checksum) {
        throw new MigrationError(
          `이미 적용한 마이그레이션 파일(${f.file})의 내용이 바뀌었습니다. 적용한 파일은 고치지 말고 새 번호 파일을 추가하세요.`,
        );
      }
    }

    const missing = files.filter((x) => x.version < before && !applied.some((a) => a.version === x.version));
    if (missing.length > 0) {
      throw new MigrationError(`이미 지난 번호의 새 파일이 있습니다(${missing.map((m) => m.file).join(', ')}). 새 파일은 마지막 번호보다 커야 합니다.`);
    }

    const done: string[] = [];
    for (const f of files.filter((x) => x.version > before)) {
      await client.query('BEGIN');
      try {
        await client.query(f.sql);
        await client.query('INSERT INTO meta.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
          f.version,
          f.name,
          f.checksum,
        ]);
        await client.query('COMMIT');
        done.push(f.file);
      } catch (error) {
        await client.query('ROLLBACK');
        const version = done.length > 0 ? files.find((x) => x.file === done.at(-1))!.version : before;
        throw new MigrationError(
          `${f.file} 적용 중 오류가 나서 이 파일의 변경을 모두 되돌렸습니다(DB 버전 ${version} 그대로). 원인: ${(error as Error).message}`,
        );
      }
    }
    return { before, after: done.length > 0 ? files.find((x) => x.file === done.at(-1))!.version : before, applied: done };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
}
