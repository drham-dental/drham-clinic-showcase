// 내부 전용 리스너: 세션 확인(introspection) — 2026-10-24 원장 결정 A, ADR 006 §7.
//
// 메신저 봇은 SESSION_SECRET을 받지 않는다(이 키로 TOTP 봉인 열쇠·연차 기록 해시 열쇠도 만들기 때문).
// 대신 메신저가 받은 포털 세션 쿠키 원본을 여기로 보내면, 포털이 tokenDigest(SESSION_SECRET, …)를 직접 계산해
// core.session_introspect(0017)로 확인한다.
//
// - 공개 서버(PORT 3000, Caddy 뒤)와 다른 Fastify 인스턴스·다른 포트(INTERNAL_PORT, 기본 8081). compose는 이 포트를 바깥에 열지 않고
//   Caddy는 /internal/*를 404로 끝낸다(공개 서버도 /internal/*는 404).
// - 부르는 쪽 인증: Authorization: Bearer <토큰>. 포털은 토큰의 SHA-256만 갖고 있고 상수 시간으로 비교한다.
// - 토큰(부르는 쪽·세션·기기)은 로그에 남기지 않는다(요청 본문은 로그에 없음, authorization 헤더는 가림).
// - 간단한 요청 수 제한(IP별 1분 창)과 본문 크기 제한(2KB).
import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { tokenDigest } from '@dental/security';
import type { AppDeps, DevicePurpose } from './auth.ts';
import { sha256Hex, type AppConfig, type IntrospectClient } from './config.ts';
import { inTx, type Db, type Trx } from './db/index.ts';
import { REDACT_PATHS } from './logging.ts';

export const INTROSPECT_PATH = '/internal/session/introspect';
export const INTERNAL_BODY_LIMIT = 2048;
/** 세션 쿠키·기기 쿠키 값 최대 길이(실제는 43자 base64url). 넘으면 400 */
const MAX_TOKEN_LENGTH = 512;

export interface RateLimit {
  /** 1분 창에서 IP별 허용 요청 수(인증 성공·실패 모두 셈) */
  perMinute: number;
  /** 1분 창에서 IP별 허용 인증 실패 수. 넘으면 그 창이 끝날 때까지 모든 요청 429 */
  failuresPerMinute: number;
}
export const DEFAULT_RATE_LIMIT: RateLimit = { perMinute: 1200, failuresPerMinute: 10 };

export interface InternalDeps {
  db: Db;
  clock?: () => Date;
  logStream?: NodeJS.WritableStream;
  rateLimit?: RateLimit;
}

/**
 * 기기만 확인(공용 상태)을 허용하는 기기 용도 — **바꿀 곳은 여기 한 곳**(설정 없음, ADR 006 §7.3).
 * - display(대기실 TV): 로그인 없이 표시만 하는 기기라 사람 세션이 없다.
 * - station(진료실·체어 공용 PC): 2026-10-24 22:08 원장 결정 — "연차 신청할 때는 개인 로그인 / 체어 PC·진료실 PC는 공용 상태 로그인".
 *   사람이 PIN으로 로그인해 있으면 kind:'person', 로그아웃·만료되면 기기만 확인(kind:'device')으로 공용 상태.
 * - desk·owner(데스크·원장실 PC): 2026-10-31 원장 결정 — 로그인 없이도 메신저가 바로 열린다(자리 메시지). 사람이 로그인해 있으면 person.
 *   (리뷰 수정 1차 PR-2: 이 목록에서 desk·owner 를 빼면 데스크·원장실 자리의 메신저가 로그인 화면으로 바뀌어 깨진다.
 *    introspect 시험 'desk·owner 기기만 → kind device'가 그 동작을 지킨다. 그래서 코드는 두고 이 주석을 코드에 맞췄다.)
 * kiosk(출퇴근 태블릿)만 사람 세션으로만 확인한다.
 */
export const DEVICE_ONLY_PURPOSES: readonly DevicePurpose[] = ['display', 'station', 'desk', 'owner'];

export type IntrospectResponse =
  | { active: false }
  | {
      active: true;
      kind: 'device';
      device_id: string;
      device_purpose: DevicePurpose;
      location: string | null;
      account_id: null;
      staff_id: null;
      name: null;
      role: null;
      is_portal_admin: false;
    }
  | {
      active: true;
      kind: 'person';
      account_id: string;
      staff_id: string | null;
      name: string | null;
      role: 'owner' | 'desk' | 'staff';
      device_id: string;
      device_purpose: 'kiosk' | 'desk' | 'owner' | 'station';
      location: string | null;
      expires_at: string;
      idle_expires_at: string | null;
      is_portal_admin: boolean;
    };

interface Row {
  session_id: string;
  account_id: string;
  staff_id: string | null;
  name: string | null;
  role: 'owner' | 'desk' | 'staff';
  device_id: string;
  device_purpose: 'kiosk' | 'desk' | 'owner' | 'station';
  location: string | null;
  expires_at: Date;
  idle_expires_at: Date | null;
  is_portal_admin: boolean;
}

/**
 * 세션 확인. 규칙은 core.session_introspect(= messenger_session) 하나.
 * 판단 순서(ADR 006 §7.1):
 *   1) token 없음 → device_token만으로 기기만 확인(DEVICE_ONLY_PURPOSES).
 *   2) token의 사람 세션이 유효 → device_token이 있으면 세션의 기기와 같아야 kind:'person', 다르면 {active:false}(불일치).
 *   3) token의 사람 세션이 없음·만료·로그아웃 → device_token이 있으면 기기만 확인으로 폴백(공용 상태).
 *      단 그 token이 **다른 기기**에서 만든 세션이면(만료됐어도) 불일치로 보고 {active:false}. device_token이 없으면 {active:false}.
 * touch=true(기본): 보통 /api 요청처럼 마지막 사용 시각(last_seen_at)을 지금으로 — 무조작 자동 로그아웃 시계가 다시 시작된다.
 *   최대 시각(expires_at, 로그인 + 12시간)은 보통 요청과 같이 늘리지 않는다.
 * touch=false: 읽기만(메신저의 백그라운드 확인용 — 사람이 쓰지 않는데 세션이 계속 살아 있지 않게).
 * deviceToken: 주면 세션의 기기와 같은 기기 쿠키인지도 확인한다(보통 요청과 같은 기기 묶음).
 */
export async function introspectSession(
  deps: Pick<AppDeps, 'db' | 'config' | 'clock'>,
  token: string | undefined,
  opts: { touch: boolean; deviceToken?: string | undefined },
): Promise<IntrospectResponse> {
  if (token === undefined) {
    return opts.deviceToken === undefined ? { active: false } : introspectDevice(deps, opts.deviceToken);
  }
  const now = deps.clock();
  return inTx(deps.db, { role: null }, async (trx) => {
    const hash = tokenDigest(deps.config.secrets.SESSION_SECRET, token);
    const { rows } = await sql<Row>`SELECT * FROM core.session_introspect(${hash}, ${now})`.execute(trx);
    const r = rows[0];
    if (!r) {
      if (opts.deviceToken === undefined) return { active: false };
      // 폴백 전에 불일치 확인: 이 token으로 만든 세션(만료·로그아웃 포함)이 있으면 그 기기와 device_token 기기가 같아야 한다
      const stale = await trx.selectFrom('core.session').select('device_id').where('token_hash', '=', hash).executeTakeFirst();
      if (stale) {
        const same = await trx
          .selectFrom('core.device')
          .select('id')
          .where('id', '=', stale.device_id)
          .where('token_hash', '=', tokenDigest(deps.config.secrets.DEVICE_TOKEN_KEY, opts.deviceToken))
          .executeTakeFirst();
        if (!same) return { active: false };
      }
      return deviceOnly(trx, deps, opts.deviceToken);
    }
    if (opts.deviceToken !== undefined) {
      const d = await trx
        .selectFrom('core.device')
        .select('id')
        .where('id', '=', r.device_id)
        .where('token_hash', '=', tokenDigest(deps.config.secrets.DEVICE_TOKEN_KEY, opts.deviceToken))
        .executeTakeFirst();
      if (!d) return { active: false };
    }
    let idleExpires = r.idle_expires_at;
    if (opts.touch) {
      await trx.updateTable('core.session').set({ last_seen_at: now }).where('id', '=', r.session_id).execute();
      // 연장 뒤 무조작 만료 시각 = 지금 + 기기 용도별 자동 로그아웃 시간(같은 함수로 다시 읽음)
      const again = await sql<Row>`SELECT * FROM core.session_introspect(${hash}, ${now})`.execute(trx);
      if (again.rows[0]) idleExpires = again.rows[0].idle_expires_at;
    }
    return {
      active: true,
      kind: 'person',
      account_id: r.account_id,
      staff_id: r.staff_id,
      name: r.name,
      role: r.role,
      device_id: r.device_id,
      device_purpose: r.device_purpose,
      location: r.location,
      expires_at: r.expires_at.toISOString(),
      idle_expires_at: idleExpires ? idleExpires.toISOString() : null,
      is_portal_admin: r.is_portal_admin,
    };
  });
}

/**
 * 기기만 확인: 등록되어 있고 해제되지 않았으며 용도가 DEVICE_ONLY_PURPOSES(display·station·desk·owner)인 기기만 active.
 * 그 밖의 용도(kiosk·desk·owner)·모르는 기기·해제된 기기는 모두 같은 {active:false}. 세션이 없으니 아무것도 바꾸지 않는다(touch 무시).
 */
async function introspectDevice(deps: Pick<AppDeps, 'db' | 'config'>, deviceToken: string): Promise<IntrospectResponse> {
  return inTx(deps.db, { role: null }, (trx) => deviceOnly(trx, deps, deviceToken));
}

async function deviceOnly(trx: Trx, deps: Pick<AppDeps, 'config'>, deviceToken: string): Promise<IntrospectResponse> {
  const d = await trx
    .selectFrom('core.device')
    .select(['id', 'purpose', 'location'])
    .where('token_hash', '=', tokenDigest(deps.config.secrets.DEVICE_TOKEN_KEY, deviceToken))
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  const purpose = d?.purpose as DevicePurpose | undefined;
  if (!d || !purpose || !DEVICE_ONLY_PURPOSES.includes(purpose)) return { active: false };
  return {
    active: true,
    kind: 'device',
    device_id: d.id,
    device_purpose: purpose,
    location: d.location,
    account_id: null,
    staff_id: null,
    name: null,
    role: null,
    is_portal_admin: false,
  };
}

type Failure = { status: number; code: string; message: string };
const FAIL = {
  unauthorized: { status: 401, code: 'unauthorized', message: 'client token missing or invalid' },
  notConfigured: { status: 503, code: 'introspect_not_configured', message: 'introspection client keys are not installed' },
  rateLimited: { status: 429, code: 'rate_limited', message: 'too many requests' },
  badRequest: { status: 400, code: 'bad_request', message: 'body must be JSON {"token": string} or {"device_token": string}' },
  tooLarge: { status: 413, code: 'payload_too_large', message: `body larger than ${INTERNAL_BODY_LIMIT} bytes` },
  unsupported: { status: 415, code: 'unsupported_media_type', message: 'content-type must be application/json' },
  notFound: { status: 404, code: 'not_found', message: 'not found' },
  server: { status: 500, code: 'server_error', message: 'internal error' },
} satisfies Record<string, Failure>;

/** 부르는 쪽 토큰 확인: SHA-256을 상수 시간으로 비교. 맞으면 부르는 쪽 이름 */
export function matchClient(header: string | undefined, clients: Partial<Record<IntrospectClient, string>>): IntrospectClient | null {
  const m = /^Bearer ([\x21-\x7e]{1,512})$/.exec(header ?? '');
  const presented = Buffer.from(sha256Hex(m?.[1] ?? ''), 'hex');
  let found: IntrospectClient | null = null;
  for (const [client, expectedHex] of Object.entries(clients) as [IntrospectClient, string][]) {
    const expected = Buffer.from(expectedHex, 'hex');
    // 모든 부르는 쪽과 끝까지 비교한다(어느 쪽에서 맞았는지 시간으로 드러나지 않게)
    if (expected.length === presented.length && timingSafeEqual(expected, presented) && m) found = client;
  }
  return found;
}

/** IP별 1분 고정 창 */
class WindowCounter {
  private windowStart = 0;
  private counts = new Map<string, { total: number; failures: number }>();
  private readonly limit: RateLimit;
  private readonly clock: () => Date;
  constructor(limit: RateLimit, clock: () => Date) {
    this.limit = limit;
    this.clock = clock;
  }
  private entry(ip: string) {
    const t = this.clock().getTime();
    if (t - this.windowStart >= 60_000) {
      this.windowStart = t;
      this.counts.clear();
    }
    let e = this.counts.get(ip);
    if (!e) {
      e = { total: 0, failures: 0 };
      this.counts.set(ip, e);
    }
    return e;
  }
  /** 이 요청을 세고, 막아야 하면 true */
  hit(ip: string): boolean {
    const e = this.entry(ip);
    e.total += 1;
    return e.total > this.limit.perMinute || e.failures >= this.limit.failuresPerMinute;
  }
  fail(ip: string): void {
    this.entry(ip).failures += 1;
  }
  retryAfterSeconds(): number {
    return Math.max(1, Math.ceil((this.windowStart + 60_000 - this.clock().getTime()) / 1000));
  }
}

function sendFailure(reply: FastifyReply, f: Failure) {
  return reply.status(f.status).send({ code: f.code, message: f.message });
}

/** 내부 리스너(INTERNAL_PORT). 세션 확인 한 경로만 있다 */
export function buildInternalServer(config: AppConfig, deps: InternalDeps): FastifyInstance {
  const clock = deps.clock ?? (() => new Date());
  const app = Fastify({
    logger: {
      level: config.logLevel,
      redact: { paths: REDACT_PATHS, censor: '[가림]' },
      ...(deps.logStream ? { stream: deps.logStream } : {}),
    },
    bodyLimit: INTERNAL_BODY_LIMIT,
    // Caddy를 거치지 않는다: X-Forwarded-For를 믿지 않고 실제 연결 주소로 센다
    trustProxy: false,
  });
  const counter = new WindowCounter(deps.rateLimit ?? DEFAULT_RATE_LIMIT, clock);
  const clients = config.introspectClients;

  // 인증은 본문을 읽기 전에(onRequest): 토큰 없는 쪽은 본문 크기·형식과 상관없이 401
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.split('?')[0] !== INTROSPECT_PATH || req.method !== 'POST') return sendFailure(reply, FAIL.notFound);
    if (counter.hit(req.ip)) {
      reply.header('retry-after', String(counter.retryAfterSeconds()));
      return sendFailure(reply, FAIL.rateLimited);
    }
    if (!clients || Object.keys(clients).length === 0) return sendFailure(reply, FAIL.notConfigured);
    const client = matchClient(req.headers.authorization, clients);
    if (!client) {
      counter.fail(req.ip);
      req.log.warn({ ip: req.ip }, '내부 세션 확인: 부르는 쪽 토큰 없음·틀림');
      return sendFailure(reply, FAIL.unauthorized);
    }
    return undefined;
  });

  // JSON만 받는다(text/plain 등은 415)
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: INTERNAL_BODY_LIMIT }, (_req, body, done) => {
    try {
      done(null, JSON.parse(String(body)));
    } catch {
      const e = new Error('bad json') as Error & { statusCode: number };
      e.statusCode = 400;
      done(e, undefined);
    }
  });

  app.post(INTROSPECT_PATH, async (req: FastifyRequest, reply) => {
    const body = req.body as Record<string, unknown> | null;
    const token = body?.token;
    const deviceToken = body?.device_token;
    const touch = body?.touch;
    const okString = (v: unknown) => typeof v === 'string' && v.length >= 1 && v.length <= MAX_TOKEN_LENGTH;
    if (
      !body || typeof body !== 'object' || Array.isArray(body) ||
      (token !== undefined && !okString(token)) || (deviceToken !== undefined && !okString(deviceToken)) ||
      (token === undefined && deviceToken === undefined) || (touch !== undefined && typeof touch !== 'boolean')
    ) {
      return sendFailure(reply, FAIL.badRequest);
    }
    reply.header('cache-control', 'no-store');
    // token 없이 device_token만, 또는 사람 세션이 없을 때 → 기기만 확인(대기실 TV·공용 PC, DEVICE_ONLY_PURPOSES)
    return introspectSession({ db: deps.db, config, clock }, token as string | undefined, {
      touch: touch !== false,
      deviceToken: deviceToken as string | undefined,
    });
  });

  app.setNotFoundHandler((_req, reply) => sendFailure(reply, FAIL.notFound));
  app.setErrorHandler((error, req, reply) => {
    const fe = error as { statusCode?: number; code?: string };
    if (fe.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || fe.statusCode === 413) return sendFailure(reply, FAIL.tooLarge);
    if (fe.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' || fe.statusCode === 415) return sendFailure(reply, FAIL.unsupported);
    if (fe.statusCode && fe.statusCode < 500) return sendFailure(reply, FAIL.badRequest);
    // 메시지에 토큰이 들어갈 수 있는 입력은 없지만, 오류 이름만 남긴다
    req.log.error({ err: { name: (error as Error).name } }, '내부 세션 확인 처리 중 오류');
    return sendFailure(reply, FAIL.server);
  });
  return app;
}
