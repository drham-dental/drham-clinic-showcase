// 개발·테스트 DB 스크립트 공통: .env 읽기 + "운영 DB를 건드리지 않는다" 안전장치.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import type { ClientConfig } from 'pg';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export class DevDbError extends Error {
  override name = 'DevDbError';
}

export type DevDbEnv = {
  host: string;
  port: number;
  database: string;
  appUser: string;
  appPassword: string;
  adminUser: string;
  adminPassword: string;
};

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'db']);

/** .env(또는 이미 있는 환경 변수)에서 개발 DB 정보를 읽고, 안전 조건을 확인한다. */
export function readDevDbEnv(env: Record<string, string | undefined> = process.env): DevDbEnv {
  const file = path.join(repoRoot, '.env');
  const fromFile = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  const get = (k: string) => (env[k]?.trim() ? env[k]!.trim() : (fromFile as Record<string, string>)[k]?.trim() || undefined);

  const required = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'POSTGRES_PASSWORD'];
  const missing = required.filter((k) => !get(k));
  if (missing.length) {
    throw new DevDbError(`비어 있는 항목: ${missing.join(', ')}\n먼저 npm run env:init 으로 .env 를 만드세요.`);
  }
  const v = Object.fromEntries(required.map((k) => [k, get(k)!])) as Record<string, string>;

  // ── 안전장치: 이 스크립트들은 DB를 통째로 지우고 다시 만든다 ──
  if (get('NODE_ENV') === 'production') {
    throw new DevDbError('NODE_ENV=production 에서는 실행하지 않습니다. 운영 DB는 포털 마이그레이션이 관리합니다.');
  }
  if (!/_(dev|test)$/.test(v.DB_NAME!)) {
    throw new DevDbError(`DB_NAME 은 _dev 또는 _test 로 끝나야 합니다(지금: ${v.DB_NAME}). 운영 DB 보호용 규칙입니다.`);
  }
  if (!LOCAL_HOSTS.has(v.DB_HOST!)) {
    throw new DevDbError(`DB_HOST 는 이 PC의 개발 DB(localhost·127.0.0.1·db)만 됩니다(지금: ${v.DB_HOST}).`);
  }
  const port = Number(v.DB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new DevDbError('DB_PORT 는 1~65535 사이 숫자여야 합니다.');

  return {
    host: v.DB_HOST!,
    port,
    database: v.DB_NAME!,
    appUser: v.DB_USER!,
    appPassword: v.DB_PASSWORD!,
    adminUser: get('POSTGRES_USER') ?? 'postgres',
    adminPassword: v.POSTGRES_PASSWORD!,
  };
}

export function adminClientConfig(e: DevDbEnv, database = e.database): ClientConfig {
  return { host: e.host, port: e.port, user: e.adminUser, password: e.adminPassword, database, application_name: 'messenger-dev-tools' };
}

export function appClientConfig(e: DevDbEnv): ClientConfig {
  return { host: e.host, port: e.port, user: e.appUser, password: e.appPassword, database: e.database, application_name: 'messenger-dev-tools' };
}

/** 스크립트 진입점 공통 처리: 알려진 오류는 짧은 한국어 문구로, 나머지는 그대로 */
export async function runMain(main: () => Promise<void>) {
  try {
    await main();
  } catch (err) {
    if (err instanceof DevDbError) {
      console.error(`중단: ${err.message}`);
    } else if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ECONNREFUSED') {
      console.error('중단: 개발 DB에 연결할 수 없습니다. 먼저 npm run db:dev:up 으로 DB를 켜 주세요.');
    } else {
      console.error(err);
    }
    process.exitCode = 1;
  }
}
