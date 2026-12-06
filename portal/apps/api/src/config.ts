// 기동 모드와 설정 (Concept 부록 B7-34, ToDo 1.3·4.1).
//
// - 미리보기(preview): 기본값. 가짜 데이터 전용. 접속할 수 있는 DB는 이름이 dental_preview… 또는 dental_t_…(테스트)인
//   개발용 DB뿐이고, 운영 DB 주소를 받는 설정 자체가 없다(P14). 비밀값도 미리보기 전용 고정값.
// - 운영(production): PRODUCTION=1 이고 서버 로컬 비밀값 파일이 있어야만 켜진다.
//   비밀값 파일은 install.sh가 서버에서 무작위로 만들고 root만 읽을 수 있다(ToDo 7.2).
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SECRETS_FILE = '/etc/dental/secrets.env';
export const REQUIRED_SECRET_KEYS = ['DB_PASSWORD', 'SESSION_SECRET', 'DEVICE_TOKEN_KEY'] as const;
/** 무작위 생성 비밀값의 최소 길이. 사람이 지어낸 짧은 값을 막는다. */
export const MIN_SECRET_LENGTH = 32;

export type SecretKey = (typeof REQUIRED_SECRET_KEYS)[number];

/**
 * 내부 세션 확인(POST /internal/session/introspect, ADR 006 §7)을 부르는 쪽 토큰의 SHA-256(원본 아님).
 * 운영: install.sh가 만든 /etc/dental/portal-introspect-clients.env(compose는 /etc/dental/runtime/ 아래 앱 계정용 사본을 연결).
 */
export const DEFAULT_INTROSPECT_CLIENTS_FILE = '/etc/dental/portal-introspect-clients.env';
export const INTROSPECT_CLIENT_KEYS = { messenger: 'INTROSPECT_CLIENT_MESSENGER_TOKEN_SHA256' } as const;
export type IntrospectClient = keyof typeof INTROSPECT_CLIENT_KEYS;
/** 미리보기 전용 고정 토큰(가짜 데이터 전용 서버에서 메신저 연동을 시험할 때). 운영은 install.sh가 무작위로 만든다 */
export const PREVIEW_INTROSPECT_TOKEN = 'preview-only-introspect-token-NOT-for-production-01';
export const DEFAULT_INTERNAL_PORT = 8081;

/**
 * 포털이 덴트웹 보고서에 넘기는 짧은 단언의 HMAC 열쇠 파일(한 줄, 16진수 64자).
 * 운영 컨테이너 안 기본 경로. 없거나 비어 있으면 앱은 켜지고, 보고서 문만 503(포털 헬스는 그대로).
 */
export const DEFAULT_REPORTS_ASSERTION_KEY_FILE = '/run/dental/reports-assertion.key';
/** 미리보기 전용. 운영 열쇠 파일에 이 값이 있으면 시작을 거부한다. */
export const PREVIEW_REPORTS_ASSERTION_KEY = 'preview-only-reports-assertion-key-NOT-for-production-01';

/**
 * 운영 Caddy 가 앱에 붙을 때 쓰는 주소(ops/compose.yml 의 proxy 망, caddy ipv4_address). 앱은 이 주소가 보낸
 * X-Forwarded-For 만 믿는다. Caddy 는 맨 앞이라 아무도 믿지 않고(trusted_proxies 없음) 받은 X-Forwarded-For 를 버린 뒤 실제 주소로 채운다.
 */
export const CADDY_PROXY_IP = '172.30.3.2';

/** 미리보기 DB 기본 주소(pnpm db:up + pnpm db:preview). 개발 전용 고정 비밀번호 */
export const PREVIEW_DATABASE_URL = 'postgres://app_login:dev-only-app-login@127.0.0.1:55432/dental_preview';
const PREVIEW_DB_NAME = /^dental_(preview|t_[a-z0-9_]+)$/;
const PREVIEW_SECRETS: Record<SecretKey, string> = {
  DB_PASSWORD: 'dev-only-app-login',
  SESSION_SECRET: 'preview-only-session-secret-NOT-for-production-0001',
  DEVICE_TOKEN_KEY: 'preview-only-device-token-key-NOT-for-production-01',
};

interface CommonConfig {
  host: string;
  port: number;
  /** app_login 역할의 접속 주소 */
  databaseUrl: string;
  secrets: Record<SecretKey, string>;
  /** 출퇴근 사진 파일을 두는 서버 내부 폴더(사진 참조 'photos/…'의 기준 위치) */
  dataDir: string;
  /** 업무망 IP 대역(보조 허용 목록, 부록 B3-20). 비어 있으면 검사하지 않음 */
  lanCidrs: string[];
  /**
   * X-Forwarded-For 를 믿을 앞단 주소(정확한 IPv4 하나하나, 대역 아님). 이 주소에서 온 연결만 헤더의 접속 주소를 쓴다.
   * 운영 기본은 Caddy 의 고정 주소 하나(CADDY_PROXY_IP, compose.yml 의 proxy 망). 미리보기 기본은 없음(아무도 믿지 않음).
   */
  trustedProxies: string[];
  logLevel: string;
  /** 화면(apps/web 빌드 결과) 폴더. 없으면 API만 */
  webDir: string | null;
  /** 쿠키 Secure 표시. 운영은 항상 켬(HTTPS). 미리보기를 http://내부주소 로 볼 때만 끌 수 있음 */
  cookieSecure: boolean;
  /** 내부 전용 리스너(세션 확인). compose가 바깥에 열지 않는 포트, Caddy도 /internal/*를 넘기지 않는다 */
  internalHost: string;
  internalPort: number;
  /** 부르는 쪽별 토큰 SHA-256(소문자 16진수 64자). 파일이 없으면 null → 내부 세션 확인은 503 */
  introspectClients: Partial<Record<IntrospectClient, string>> | null;
  /** 보고서 단언 HMAC 열쇠. 미리보기는 고정값, 운영은 열쇠 파일(없으면 null → 보고서 문만 503) */
  reportsAssertionKey: string | null;
  /** 자동 출석 유닉스 소켓 폴더. 없으면 소켓을 열지 않는다(공개 포트 아님). */
  lanPresenceDir: string | null;
  /** 호스트 도우미와 공유하는 토큰 파일. secrets.env에 넣지 않는다. */
  lanPresenceTokenFile: string | null;
  /** 준비 중 메뉴(재고 등)를 켠다. 기본 끔. 코드 변경 없이 NAV_SHOW_HIDDEN=1 */
  navShowHidden: boolean;
  /** 메신저가 다른 출처면 그 출처만 nav.js 를 읽게 한다. 비우면 같은 출처 */
  messengerOrigin: string | null;
  /**
   * 1이면 앱이 직접 공휴일을 받는다. 기본은 0. 운영은 호스트가 받아 둔 파일만 읽는다.
   */
  holidayFetchNetwork: boolean;
  /** 호스트가 쓴 공휴일 파일 폴더. 컨테이너 안에서는 읽기 전용. */
  holidayFeedDir: string;
  /**
   * holidayFetchNetwork 일 때만. 공공데이터포털 특일정보 키. 없으면 구글 달력.
   */
  holidayApiKey: string | null;
  /**
   * on일 때만 덴트웹 연차 표시 파일(desired.json·closed_days.json·history.json)을 쓴다. 기본 off.
   * 앱은 leave-marks로 접속하지 않는다. 쓰기는 호스트 중계가 파일을 읽어 한다.
   */
  dentwebLeaveSync: boolean;
  /** 컨테이너 안 폴더. 호스트 /var/lib/dental/leave-sync 와 같은 곳을 마운트한다 */
  dentwebLeaveSyncDir: string;
  /** history.json에 넣을 어제까지의 일수. 기본 100 */
  dentwebLeaveHistoryDays: number;
  /**
   * 직원 명부 파일(staff-roster.json) 폴더. 호스트의 기공장부(덴트웹 보고서, `dentweb` 계정)가 읽기만 한다.
   * 운영 기본 /var/lib/dental/staff-roster. 미리보기는 STAFF_ROSTER_DIR을 줄 때만. 빈 값이면 쓰지 않는다(null).
   */
  staffRosterDir: string | null;
  /** 명령을 넣은 뒤 호스트 실행기를 깨우는 폴더. 비우면 알림 파일을 만들지 않는다. */
  commandTriggerDir: string | null;
  /** 원장이 서버 상태를 열면 감시를 한 번 돌리게 하는 폴더. 비우면 만들지 않는다. */
  opsAgentTriggerDir: string | null;
  /** 감시가 새 줄을 남길 때까지 요청 안에서 기다리는 시간(밀리초). 0이면 파일만 만들고 바로 끝낸다. */
  opsAgentRefreshWaitMs: number;
}

export type AppConfig =
  | (CommonConfig & { mode: 'preview'; data: 'fake-only' })
  | (CommonConfig & { mode: 'production'; secretsFile: string });

/** 기동을 거부해야 하는 설정 오류. 메시지는 원장님이 읽는 쉬운 한국어로 쓴다. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

export interface ConfigDeps {
  readFile: (path: string) => string;
  /** 파일 권한 비트(예: 0o600). 파일이 없으면 null. */
  fileMode: (path: string) => number | null;
}

const nodeDeps: ConfigDeps = {
  readFile: (path) => readFileSync(path, 'utf8'),
  fileMode: (path) => {
    try {
      return statSync(path).mode & 0o777;
    } catch {
      return null;
    }
  },
};

const PREVIEW_DATA_DIR = fileURLToPath(new URL('../../../.preview-data/', import.meta.url));
const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../web/dist/', import.meta.url));

export function loadConfig(env: Record<string, string | undefined>, deps: ConfigDeps = nodeDeps): AppConfig {
  const port = parsePort(env.PORT);
  const internalPort = parsePort(env.INTERNAL_PORT, DEFAULT_INTERNAL_PORT, 'INTERNAL_PORT');
  if (internalPort === port) throw new ConfigError(`INTERNAL_PORT(${internalPort})는 PORT와 달라야 합니다.`);
  const lanCidrs = parseCidrs(env.LAN_CIDRS);
  const logLevel = env.LOG_LEVEL ?? 'info';
  const flag = env.PRODUCTION;

  if (flag === undefined || flag === '' || flag === '0') {
    // 미리보기: 운영 DB 설정(DATABASE_URL 등)은 읽지 않는다. 바꿀 수 있는 것은 개발용 DB 주소뿐이고 이름도 검사한다.
    const databaseUrl = env.PREVIEW_DATABASE_URL ?? PREVIEW_DATABASE_URL;
    const dbName = safeDbName(databaseUrl);
    if (!PREVIEW_DB_NAME.test(dbName)) {
      throw new ConfigError(
        `미리보기 모드는 미리보기·테스트용 DB(dental_preview…)에만 접속합니다. "${dbName}"에는 접속하지 않습니다.`,
      );
    }
    return {
      mode: 'preview',
      host: env.HOST ?? '127.0.0.1',
      port,
      data: 'fake-only',
      databaseUrl,
      secrets: PREVIEW_SECRETS,
      dataDir: env.PREVIEW_DATA_DIR ?? PREVIEW_DATA_DIR,
      lanCidrs,
      trustedProxies: parseTrustedProxies(env.TRUSTED_PROXY, []),
      logLevel,
      webDir: env.WEB_DIR ?? DEFAULT_WEB_DIR,
      // 미리보기만: PREVIEW_COOKIE_SECURE=0 이면 http://(내부 주소)에서도 로그인 쿠키가 저장된다. localhost·https는 그대로 둬도 됨
      cookieSecure: env.PREVIEW_COOKIE_SECURE !== '0',
      // 미리보기는 컨테이너 안에서도 바깥에 열지 않는다(compose.preview.yml은 3000만 연결)
      internalHost: env.INTERNAL_HOST ?? '127.0.0.1',
      internalPort,
      introspectClients: { messenger: sha256Hex(PREVIEW_INTROSPECT_TOKEN) },
      reportsAssertionKey: PREVIEW_REPORTS_ASSERTION_KEY,
      lanPresenceDir: env.LAN_PRESENCE_DIR || null,
      lanPresenceTokenFile: env.LAN_PRESENCE_TOKEN_FILE || null,
      navShowHidden: env.NAV_SHOW_HIDDEN === '1',
      messengerOrigin: parseMessengerOrigin(env.MESSENGER_ORIGIN),
      holidayFetchNetwork: holidayFetchNetwork(env),
      holidayFeedDir: holidayFeedDir(env),
      holidayApiKey: holidayApiKey(env),
      ...dentwebLeaveSync(env),
      // 미리보기(개발·시험)는 운영 폴더를 건드리지 않는다. 줄 때만 쓴다
      staffRosterDir: env.STAFF_ROSTER_DIR === undefined ? null : absDir(env.STAFF_ROSTER_DIR, DEFAULT_STAFF_ROSTER_DIR, 'STAFF_ROSTER_DIR'),
      ...hostWatch(env),
    };
  }
  if (flag !== '1') {
    throw new ConfigError(
      `PRODUCTION 값 "${flag}"은(는) 쓸 수 없습니다. 운영 모드는 PRODUCTION=1, 미리보기는 PRODUCTION 없이 실행하세요.`,
    );
  }

  const secretsFile = env.DENTAL_SECRETS_FILE ?? DEFAULT_SECRETS_FILE;
  const mode = deps.fileMode(secretsFile);
  if (mode === null) {
    throw new ConfigError(
      `운영 모드를 시작할 수 없습니다: 서버 비밀값 파일(${secretsFile})이 없습니다. ` +
        '이 파일은 설치 스크립트(install.sh)가 병원 서버에서만 만듭니다. 미리보기는 PRODUCTION 없이 실행하세요.',
    );
  }
  if ((mode & 0o077) !== 0) {
    throw new ConfigError(
      `운영 모드를 시작할 수 없습니다: 비밀값 파일(${secretsFile})을 다른 사용자도 읽을 수 있습니다. ` +
        '권한을 600(소유자만 읽기·쓰기)으로 바꾸세요.',
    );
  }

  const values = parseEnvFile(deps.readFile(secretsFile));
  const secrets = {} as Record<SecretKey, string>;
  const problems: string[] = [];
  for (const key of REQUIRED_SECRET_KEYS) {
    const value = values.get(key);
    if (!value) problems.push(`${key} 없음`);
    else if (value.length < MIN_SECRET_LENGTH) problems.push(`${key}가 너무 짧음(${MIN_SECRET_LENGTH}자 이상 필요)`);
    else secrets[key] = value;
  }
  if (problems.length > 0) {
    throw new ConfigError(`운영 모드를 시작할 수 없습니다: 비밀값 파일에 문제가 있습니다 — ${problems.join(', ')}.`);
  }

  const dbHost = env.DATABASE_HOST ?? 'db';
  const dbPort = env.DATABASE_PORT ?? '5432';
  const dbName = env.DATABASE_NAME ?? 'dental';
  const url = new URL(`postgres://${dbHost}:${dbPort}/${dbName}`);
  url.username = 'app_login';
  url.password = secrets.DB_PASSWORD;
  return {
    mode: 'production',
    host: env.HOST ?? '0.0.0.0',
    port,
    secretsFile,
    secrets,
    databaseUrl: url.toString(),
    dataDir: env.DATA_DIR ?? '/var/lib/dental/',
    lanCidrs,
    trustedProxies: parseTrustedProxies(env.TRUSTED_PROXY, [CADDY_PROXY_IP]),
    logLevel,
    webDir: env.WEB_DIR ?? DEFAULT_WEB_DIR,
    cookieSecure: true,
    // Docker 내부망(internal)에서 메신저 컨테이너가 app:8081로 부른다. compose는 이 포트를 바깥에 열지 않는다
    internalHost: env.INTERNAL_HOST ?? '0.0.0.0',
    internalPort,
    introspectClients: loadIntrospectClients(env.INTROSPECT_CLIENTS_FILE ?? DEFAULT_INTROSPECT_CLIENTS_FILE, deps),
    reportsAssertionKey: loadReportsAssertionKey(env.REPORTS_ASSERTION_KEY_FILE ?? DEFAULT_REPORTS_ASSERTION_KEY_FILE, deps),
    lanPresenceDir: env.LAN_PRESENCE_DIR || null,
    lanPresenceTokenFile: env.LAN_PRESENCE_TOKEN_FILE || null,
    navShowHidden: env.NAV_SHOW_HIDDEN === '1',
    messengerOrigin: parseMessengerOrigin(env.MESSENGER_ORIGIN),
    holidayFetchNetwork: holidayFetchNetwork(env),
    holidayFeedDir: holidayFeedDir(env),
    holidayApiKey: holidayApiKey(env),
    ...dentwebLeaveSync(env),
    staffRosterDir: absDir(env.STAFF_ROSTER_DIR, DEFAULT_STAFF_ROSTER_DIR, 'STAFF_ROSTER_DIR'),
    ...hostWatch(env),
  };
}

function holidayFetchNetwork(env: Record<string, string | undefined>): boolean {
  return env.HOLIDAY_FETCH_NETWORK === '1';
}

function holidayFeedDir(env: Record<string, string | undefined>): string {
  const value = env.HOLIDAY_FEED_DIR?.trim();
  return value || '/var/lib/dental/holidays';
}

function holidayApiKey(env: Record<string, string | undefined>): string | null {
  const value = env.KASI_HOLIDAY_API_KEY?.trim();
  return value ? value : null;
}

export const DEFAULT_LEAVE_HISTORY_DAYS = 100;
export const DEFAULT_LEAVE_SYNC_DIR = '/var/lib/dental/leave-sync';
export const DEFAULT_STAFF_ROSTER_DIR = '/var/lib/dental/staff-roster';
export const DEFAULT_COMMAND_TRIGGER_DIR = '/var/lib/dental/command-queue';
export const DEFAULT_OPS_AGENT_TRIGGER_DIR = '/var/lib/dental/ops-agent/trigger';
export const DEFAULT_OPS_REFRESH_WAIT_MS = 15_000;

function absDir(raw: string | undefined, fallback: string, name: string): string | null {
  if (raw === undefined) return fallback;
  const value = raw.trim();
  if (!value) return null;
  if (!value.startsWith('/') || value.includes('\0')) {
    throw new ConfigError(`${name} 값 "${value}"은(는) /로 시작하는 경로여야 합니다.`);
  }
  return value;
}

function opsAgentRefreshWaitMs(env: Record<string, string | undefined>): number {
  const raw = env.OPS_AGENT_REFRESH_WAIT_MS?.trim();
  if (!raw) return DEFAULT_OPS_REFRESH_WAIT_MS;
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms < 0 || ms > 60_000) {
    throw new ConfigError(`OPS_AGENT_REFRESH_WAIT_MS 값 "${raw}"은(는) 0~60000 사이 정수여야 합니다.`);
  }
  return ms;
}

function hostWatch(env: Record<string, string | undefined>): Pick<CommonConfig, 'commandTriggerDir' | 'opsAgentTriggerDir' | 'opsAgentRefreshWaitMs'> {
  return {
    commandTriggerDir: absDir(env.COMMAND_TRIGGER_DIR, DEFAULT_COMMAND_TRIGGER_DIR, 'COMMAND_TRIGGER_DIR'),
    opsAgentTriggerDir: absDir(env.OPS_AGENT_TRIGGER_DIR, DEFAULT_OPS_AGENT_TRIGGER_DIR, 'OPS_AGENT_TRIGGER_DIR'),
    opsAgentRefreshWaitMs: opsAgentRefreshWaitMs(env),
  };
}

function dentwebLeaveSync(env: Record<string, string | undefined>): {
  dentwebLeaveSync: boolean;
  dentwebLeaveSyncDir: string;
  dentwebLeaveHistoryDays: number;
} {
  return {
    dentwebLeaveSync: env.DENTWEB_LEAVE_SYNC === 'on',
    dentwebLeaveSyncDir: dentwebLeaveSyncDir(env),
    dentwebLeaveHistoryDays: dentwebLeaveHistoryDays(env),
  };
}

function dentwebLeaveSyncDir(env: Record<string, string | undefined>): string {
  const value = env.DENTWEB_LEAVE_SYNC_DIR?.trim();
  if (!value) return DEFAULT_LEAVE_SYNC_DIR;
  if (!value.startsWith('/') || value.includes('\0')) {
    throw new ConfigError(`DENTWEB_LEAVE_SYNC_DIR 값 "${value}"은(는) /로 시작하는 경로여야 합니다.`);
  }
  return value;
}

function dentwebLeaveHistoryDays(env: Record<string, string | undefined>): number {
  const raw = env.DENTWEB_LEAVE_HISTORY_DAYS?.trim();
  if (!raw) return DEFAULT_LEAVE_HISTORY_DAYS;
  const days = Number(raw);
  if (!Number.isInteger(days) || days < 1 || days > 3660) {
    throw new ConfigError(`DENTWEB_LEAVE_HISTORY_DAYS 값 "${raw}"은(는) 1~3660 사이 정수여야 합니다.`);
  }
  return days;
}

/** 비우면 같은 출처. http(s) 출처만. 경로·쿼리는 버린다 */
export function parseMessengerOrigin(raw: string | undefined): string | null {
  if (!raw || raw.trim() === '') return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ConfigError(`MESSENGER_ORIGIN 값 "${raw}"은(는) 올바른 주소가 아닙니다.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError(`MESSENGER_ORIGIN 은 http 또는 https 주소여야 합니다.`);
  }
  return url.origin;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** 없으면 null(내부 세션 확인 꺼짐 — selfcheck가 알려 줌). 있는데 권한·형식이 틀리면 시작 거부 */
function loadIntrospectClients(file: string, deps: ConfigDeps): Partial<Record<IntrospectClient, string>> | null {
  const mode = deps.fileMode(file);
  if (mode === null) return null;
  if ((mode & 0o077) !== 0) {
    throw new ConfigError(`운영 모드를 시작할 수 없습니다: 내부 세션 확인 열쇠 파일(${file})을 다른 사용자도 읽을 수 있습니다. 권한을 600으로 바꾸세요.`);
  }
  const values = parseEnvFile(deps.readFile(file));
  const clients: Partial<Record<IntrospectClient, string>> = {};
  for (const [client, key] of Object.entries(INTROSPECT_CLIENT_KEYS) as [IntrospectClient, string][]) {
    const value = values.get(key);
    if (value === undefined) continue;
    if (!/^[0-9a-f]{64}$/.test(value)) {
      throw new ConfigError(`운영 모드를 시작할 수 없습니다: ${file}의 ${key}는 SHA-256 16진수(소문자 64자)여야 합니다. install.sh --keys-only로 다시 만드세요.`);
    }
    clients[client] = value;
  }
  return clients;
}

/** 없거나 비어 있으면 null. 다른 사용자가 읽을 수 있거나 형식이 틀리면 시작 거부(그 열쇠로 서명하지 않음). */
function loadReportsAssertionKey(file: string, deps: ConfigDeps): string | null {
  const mode = deps.fileMode(file);
  if (mode === null) return null;
  if ((mode & 0o077) !== 0) {
    throw new ConfigError(
      `운영 모드를 시작할 수 없습니다: 보고서 단언 열쇠 파일(${file})을 다른 사용자도 읽을 수 있습니다. 권한을 600으로 바꾸세요.`,
    );
  }
  const text = deps.readFile(file).trim();
  if (text === '') return null;
  if (!/^[0-9a-f]{64}$/.test(text) || text === PREVIEW_REPORTS_ASSERTION_KEY) {
    throw new ConfigError(
      `운영 모드를 시작할 수 없습니다: 보고서 단언 열쇠 파일(${file})은 install.sh가 만든 16진수 64자여야 합니다.`,
    );
  }
  return text;
}

function safeDbName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  } catch {
    throw new ConfigError('미리보기 DB 주소 형식이 올바르지 않습니다.');
  }
}

function parsePort(raw: string | undefined, fallback = 3000, name = 'PORT'): number {
  if (raw === undefined || raw === '') return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`${name} 값 "${raw}"이(가) 올바르지 않습니다. 1~65535 사이 숫자를 쓰세요.`);
  }
  return port;
}

function parseCidrs(raw: string | undefined): string[] {
  if (!raw) return [];
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const c of list) {
    if (!/^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(c)) throw new ConfigError(`LAN_CIDRS 값 "${c}"이(가) 올바르지 않습니다(예: 192.0.2.0/24).`);
  }
  return list;
}

/** TRUSTED_PROXY: 쉼표로 나눈 정확한 IPv4 주소. 대역(/)·0.0.0.0·빈 값은 받지 않는다(누구나 믿게 되는 설정을 막음) */
export function parseTrustedProxies(raw: string | undefined, fallback: string[]): string[] {
  if (raw === undefined) return fallback;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const ip of list) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!m || m.slice(1).some((p) => Number(p) > 255) || ip === '0.0.0.0') {
      throw new ConfigError(`TRUSTED_PROXY 값 "${ip}"이(가) 올바르지 않습니다. 앞단(Caddy) 주소 하나를 정확히 적으세요(예: ${CADDY_PROXY_IP}, 대역 불가).`);
    }
  }
  return list;
}

/** KEY=VALUE 형식(빈 줄·# 주석 허용). 따옴표는 벗긴다. */
export function parseEnvFile(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
      value = value.slice(1, -1);
    }
    result.set(key, value);
  }
  return result;
}
