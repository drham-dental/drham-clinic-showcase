// 설정은 env 파일(또는 Docker가 넣어 주는 환경 변수)에서만 읽는다.
// 필수 항목이 하나라도 없거나 틀리면 서버를 시작하지 않는다(ToDo M0).
// 오류 문구에는 항목 이름만 적고, 값(특히 비밀번호)은 절대 적지 않는다.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
// src/ 와 dist/ 모두 apps/server 바로 아래에 있으므로 저장소 루트는 세 단계 위다.
const repoRoot = path.resolve(here, '../../..');

export const DEFAULT_ENV_FILE = path.join(repoRoot, '.env');
export const DEFAULT_WEB_DIST_DIR = path.resolve(here, '../../web/dist');

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const required = z.string().trim().min(1);
const port = z.coerce.number().int().min(1).max(65535);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  HOST: required,
  PORT: port,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']),
  DB_HOST: required,
  DB_PORT: port,
  DB_NAME: required,
  DB_USER: required,
  DB_PASSWORD: required,
  // 포털 세션 확인 API(Docker 내부망 전용, A안). 주소·포트는 포털이 알려 주면 정한다.
  PORTAL_INTROSPECT_URL: z.string().trim().url().refine((u) => /^https?:\/\//.test(u)),
  // 메신저 전용 bearer 토큰(운영: /etc/dental/messenger-portal-client.env, 포털 설치가 만듦). 개발은 dev-fake-…
  PORTAL_INTROSPECT_TOKEN: z.string().trim().min(32),
  // 세션이 없을 때 보내 줄 포털 로그인 주소(같은 Caddy 아래)
  PORTAL_LOGIN_URL: z.string().trim().startsWith('/').default('/'),
  // 개발 도구(가짜 세션 쿠키 넣기) 켜기. development 에서만 허용
  DEV_TOOLS: z.enum(['true', 'false']).default('false'),
  WEB_DIST_DIR: z.string().trim().min(1).optional(),
  // M4 할 일 저장소: memory = 서버 메모리(시험·개발, 다시 켜면 비워짐), db = 포털 0031 표
  TODO_STORE: z.enum(['memory', 'db']).default('memory'),
  // 원장 동선 담당 어시 목록에서 뺄 직원 staff_id(쉼표로). 포털 설정 키가 생기기 전 운영자가 넣음(예: 소독실·기공실장)
  ROUNDS_ASSISTANT_EXCLUDE_STAFF_IDS: z
    .string()
    .transform((s) => s.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))
    .refine((a) => a.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x)))
    .optional(),
  // 오늘 동선 엑셀 저장 폴더. 운영 컨테이너는 read_only 이라 이 경로에 쓰기 가능한 볼륨이 필요
  ROUNDS_EXPORT_DIR: z.string().trim().min(1).default('/var/lib/dental/exports'),
  // 덴트웹 수신 토큰. 없거나 빈 값이면 수신 경로를 열지 않는다(서버는 그대로 시작).
  DENTWEB_INGRESS_TOKEN: z.string().trim().min(32).optional(),
});

export const DEV_FAKE_KEY_PREFIX = 'dev-fake-';

/** 사람이 읽는 설명(값은 넣지 않음) */
const HINTS: Record<string, string> = {
  NODE_ENV: 'development | test | production 중 하나',
  PORT: '1~65535 사이 숫자',
  DB_PORT: '1~65535 사이 숫자',
  LOG_LEVEL: 'fatal | error | warn | info | debug | trace | silent 중 하나',
  PORTAL_INTROSPECT_URL: 'http:// 또는 https:// 로 시작하는 주소',
  PORTAL_INTROSPECT_TOKEN: '32자 이상',
  PORTAL_LOGIN_URL: '/ 로 시작하는 주소',
  DEV_TOOLS: 'true | false',
  TODO_STORE: 'memory | db',
  ROUNDS_ASSISTANT_EXCLUDE_STAFF_IDS: '쉼표로 나눈 staff_id(uuid) 목록',
  ROUNDS_EXPORT_DIR: '오늘 동선 엑셀을 둘 폴더 경로',
  DENTWEB_INGRESS_TOKEN: '32자 이상. 비우면 덴트웹 수신을 열지 않음',
};

export type Config = {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: z.infer<typeof schema>['LOG_LEVEL'];
  db: { host: string; port: number; database: string; user: string; password: string };
  session: { introspectUrl: string; introspectToken: string; loginUrl: string };
  devTools: boolean;
  webDistDir: string;
  /** M4 할 일 저장소 */
  todoStore: 'memory' | 'db';
  /** 담당 어시 목록에서 뺄 staff_id(운영자 env) */
  assistantExclude?: string[];
  /** 오늘 동선 엑셀 저장 폴더(원장만 내려받음) */
  exportDir: string;
  /** 덴트웹 수신 토큰. null 이면 수신 경로를 열지 않는다 */
  dentwebIngressToken: string | null;
};

type Env = Record<string, string | undefined>;

/**
 * env 파일을 읽어 아직 정해지지 않은 항목만 채운다(이미 있는 환경 변수가 우선).
 * - MESSENGER_ENV_FILE 이 있으면 그 파일을 반드시 읽는다(없으면 시작 거부).
 * - 없으면 저장소 루트의 .env 가 있을 때만 읽는다(Docker에서는 compose가 환경 변수로 넣어 줌).
 * 읽은 파일 경로를 돌려준다(없으면 null).
 */
export function loadEnvFile(env: Env = process.env, defaultFile = DEFAULT_ENV_FILE): string | null {
  const explicit = env.MESSENGER_ENV_FILE?.trim();
  const file = explicit || defaultFile;
  if (!existsSync(file)) {
    if (explicit) throw new ConfigError(`설정 파일을 찾을 수 없습니다: ${file} (MESSENGER_ENV_FILE)`);
    return null;
  }
  const values = parseEnv(readFileSync(file, 'utf8'));
  for (const [key, value] of Object.entries(values)) {
    if (env[key] === undefined || env[key] === '') env[key] = value;
  }
  return file;
}

export function parseConfig(env: Env): Config {
  // 빈 칸("KEY=")은 '없음'으로 본다.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const missing: string[] = [];
    const invalid: string[] = [];
    for (const issue of result.error.issues) {
      const key = String(issue.path[0]);
      if (cleaned[key] === undefined) missing.push(key);
      else invalid.push(HINTS[key] ? `${key} (${HINTS[key]})` : key);
    }
    const lines = ['설정이 올바르지 않아 서버를 시작하지 않습니다.'];
    if (missing.length) lines.push(`- 비어 있는 필수 항목: ${[...new Set(missing)].join(', ')}`);
    if (invalid.length) lines.push(`- 값이 잘못된 항목: ${[...new Set(invalid)].join(', ')}`);
    lines.push('README의 "설정 파일 만들기"를 참고해 .env(운영: /etc/dental/messenger.env)를 채워 주세요.');
    throw new ConfigError(lines.join('\n'));
  }
  const c = result.data;
  if (c.NODE_ENV === 'production') {
    const bad: string[] = [];
    if (c.PORTAL_INTROSPECT_TOKEN.startsWith(DEV_FAKE_KEY_PREFIX)) bad.push('PORTAL_INTROSPECT_TOKEN (개발용 가짜 토큰은 운영에서 쓸 수 없음)');
    if (c.DENTWEB_INGRESS_TOKEN?.startsWith(DEV_FAKE_KEY_PREFIX)) bad.push('DENTWEB_INGRESS_TOKEN (개발용 가짜 토큰은 운영에서 쓸 수 없음)');
    if (c.DEV_TOOLS === 'true') bad.push('DEV_TOOLS (운영에서는 false)');
    if (bad.length) throw new ConfigError(['설정이 올바르지 않아 서버를 시작하지 않습니다.', `- 운영에서 쓸 수 없는 값: ${bad.join(', ')}`].join('\n'));
  }
  return {
    env: c.NODE_ENV,
    host: c.HOST,
    port: c.PORT,
    logLevel: c.LOG_LEVEL,
    db: { host: c.DB_HOST, port: c.DB_PORT, database: c.DB_NAME, user: c.DB_USER, password: c.DB_PASSWORD },
    session: { introspectUrl: c.PORTAL_INTROSPECT_URL, introspectToken: c.PORTAL_INTROSPECT_TOKEN, loginUrl: c.PORTAL_LOGIN_URL },
    devTools: c.DEV_TOOLS === 'true',
    webDistDir: c.WEB_DIST_DIR ?? DEFAULT_WEB_DIST_DIR,
    todoStore: c.TODO_STORE,
    assistantExclude: c.ROUNDS_ASSISTANT_EXCLUDE_STAFF_IDS ?? [],
    exportDir: c.ROUNDS_EXPORT_DIR,
    dentwebIngressToken: c.DENTWEB_INGRESS_TOKEN ?? null,
  };
}
