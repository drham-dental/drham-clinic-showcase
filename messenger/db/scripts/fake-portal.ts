// [개발 전용] 가짜 포털 세션 확인 API — 포털 ADR 006 §7.1·§7.3 확정 규격을 그대로 흉내 낸다.
// 운영에는 절대 쓰지 않는다. 포털 없이 메신저를 개발·시험하기 위한 '가짜 응답' 서버다.
//
//   POST /internal/session/introspect   Authorization: Bearer <PORTAL_INTROSPECT_TOKEN>
//   본문(JSON, 2048바이트 이하) {token?, device_token?, touch?(기본 true)}
//   - 판정 순서: ① token 없음 → 기기만(display·station → kind:'device') ② 유효한 사람 세션 → 같은 기기면 kind:'person',
//     다른 기기면 {active:false} ③ 끝난 세션 → 다른 기기의 것이면 {active:false}, 아니면 공용 기기(display·station)는 kind:'device'
//   - 사람 세션: {active:true, kind:'person', account_id, staff_id, name, role, device_id, device_purpose, location,
//                expires_at, idle_expires_at(무조작 0 이면 null), is_portal_admin}
//   - 공용 상태: {active:true, kind:'device', device_id, device_purpose(display|station), location, 사람 칸 null, is_portal_admin:false}
//   - 오류 {code,message}: 400·401·404·413·415·429(Retry-After)·503·500
//   - 요청 제한(1분 창): 1200회, 인증 실패 10회 — 넘으면 그 창이 끝날 때까지 맞는 토큰도 429
//
// 답은 가짜 세션 파일(.dev/fake-portal-sessions.json, npm run dev:session 이 씀)에서만 찾는다. DB·키를 쓰지 않는다.
// touch:true 로 연장한 '마지막 사용 시각'은 이 프로세스 메모리에만 둔다(파일은 읽기만).
// node 로 바로 실행할 수 있게 node: 모듈만 쓴다(Node 22.18+ 는 .ts 를 그대로 실행).
import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const INTROSPECT_PATH = '/internal/session/introspect';
export const DEFAULT_SESSIONS_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.dev/fake-portal-sessions.json');

const SESSION_MAX_MS = 12 * 3600_000;
const BODY_LIMIT = 2048;
const RATE_WINDOW_MS = 60_000;
/** 기기만으로(공용 상태) 통과하는 용도 — 포털 internal.ts DEVICE_ONLY_PURPOSES 와 같음 */
const SHARED_PURPOSES = new Set(['display', 'station']);

/** 가짜 세션 한 건(세션 토큰 → 기록) */
export type FakeSessionRecord = {
  account_id: string;
  staff_id: string | null;
  name: string | null;
  role: string;
  device_id: string;
  /** 이 세션이 묶인 기기의 기기 토큰 */
  device_token: string;
  is_portal_admin: boolean;
  issued_at: string;
  /** 기기 용도별 포털 무조작 시간(초) */
  idle_seconds: number;
  /** 포털이 받아 주지 않을 세션이면 이유(퇴사·잠금·기기 해제 …) → 늘 {active:false} */
  ended?: string;
  note?: string;
};

/** 가짜 기기 한 대(기기 토큰 → 기록) */
export type FakeDeviceRecord = { device_id: string; device_purpose: string; location: string | null; revoked?: boolean; name?: string };

export type FakePortalFile = { sessions: Record<string, FakeSessionRecord>; devices: Record<string, FakeDeviceRecord> };

export type FakePortalOptions = {
  bearerToken: string;
  sessionsFile: string;
  host?: string;
  port?: number;
  now?: () => number;
  /** 시험용: 요청 제한 값 바꾸기 */
  limits?: { requestsPerMinute?: number; authFailuresPerMinute?: number };
};

export type FakePortal = {
  server: Server;
  url: string;
  /** 시험용: 다음 요청들에 이 오류로 답하기(null 이면 원래대로) */
  simulate(error: { status: number; code: string; retryAfter?: number } | null): void;
  /** 시험용: 지금까지 받은 요청 본문(토큰 포함 — 시험에서만 씀) */
  received: { touch: boolean | undefined; hasToken: boolean; hasDevice: boolean }[];
  close(): Promise<void>;
};

export function readFakePortalFile(file: string): FakePortalFile {
  if (!existsSync(file)) return { sessions: {}, devices: {} };
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FakePortalFile>;
    return { sessions: raw.sessions ?? {}, devices: raw.devices ?? {} };
  } catch {
    return { sessions: {}, devices: {} };
  }
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const isTokenField = (v: unknown) => typeof v === 'string' && v.length >= 1 && v.length <= 512;

export function startFakePortal(opts: FakePortalOptions): Promise<FakePortal> {
  const now = opts.now ?? Date.now;
  const lastSeen = new Map<string, number>(); // 세션 토큰 → touch 로 연장한 마지막 사용 시각
  const requestsPerMinute = opts.limits?.requestsPerMinute ?? 1200;
  const authFailuresPerMinute = opts.limits?.authFailuresPerMinute ?? 10;
  let windowStart = now();
  let requests = 0;
  let authFailures = 0;
  let simulated: { status: number; code: string; retryAfter?: number } | null = null;
  const received: FakePortal['received'] = [];

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };
  const fail = (res: ServerResponse, status: number, code: string, headers: Record<string, string> = {}) =>
    send(res, status, { code, message: code }, headers);

  async function readBody(req: IncomingMessage): Promise<string | null> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > BODY_LIMIT) return null;
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /** 사람 세션이 지금 유효한지(기기 묶음은 따로 본다). 유효하면 응답 본문, 아니면 null */
  function validPerson(file: FakePortalFile, token: string, touch: boolean) {
    const s = file.sessions[token];
    if (!s || s.ended) return null;
    const device = Object.values(file.devices).find((d) => d.device_id === s.device_id);
    if (!device || device.revoked) return null;
    const issued = Date.parse(s.issued_at);
    const t = now();
    const expires = issued + SESSION_MAX_MS;
    const seen = lastSeen.get(token) ?? issued;
    // 무조작 시간 0 = 무조작 자동 로그아웃 없음(포털 0019) → idle_expires_at null
    const idleMs = s.idle_seconds * 1000;
    if (t >= expires || (idleMs > 0 && t >= seen + idleMs)) return null;
    const newSeen = touch ? t : seen;
    if (touch) lastSeen.set(token, t);
    return {
      active: true,
      kind: 'person',
      account_id: s.account_id,
      staff_id: s.staff_id,
      name: s.name,
      role: s.role,
      device_id: s.device_id,
      device_purpose: device.device_purpose,
      location: device.location,
      expires_at: new Date(expires).toISOString(),
      idle_expires_at: idleMs > 0 ? new Date(Math.min(expires, newSeen + idleMs)).toISOString() : null,
      is_portal_admin: s.is_portal_admin,
    };
  }

  /** 공용 상태(기기만): display·station 만(포털 DEVICE_ONLY_PURPOSES). 만료 칸 없음 */
  function sharedDevice(file: FakePortalFile, deviceToken: string | undefined) {
    const d = deviceToken === undefined ? undefined : file.devices[deviceToken];
    if (!d || d.revoked || !SHARED_PURPOSES.has(d.device_purpose)) return { active: false };
    return {
      active: true,
      kind: 'device',
      device_id: d.device_id,
      device_purpose: d.device_purpose,
      location: d.location,
      account_id: null,
      staff_id: null,
      name: null,
      role: null,
      is_portal_admin: false,
    };
  }

  /**
   * 판정 순서(ADR 006 §7.1, 원장님 2026-10-24 22:08):
   *   ① token 없음 → 기기만 확인(display·station 만 kind:'device')
   *   ② token 이 유효한 사람 세션 → device_token 이 없거나 같은 기기면 kind:'person'(사람 우선), 다른 기기면 {active:false}
   *   ③ token 의 세션이 없음·끝남 → 끝난 세션이 다른 기기의 것이면 {active:false}(불일치 유지),
   *      아니면 device_token 의 기기가 display·station 일 때 kind:'device'(공용 상태로 돌아감), 그 밖 {active:false}
   */
  function decide(file: FakePortalFile, token: string | undefined, deviceToken: string | undefined, touch: boolean) {
    if (token === undefined) return sharedDevice(file, deviceToken);
    const known = file.sessions[token];
    if (known && deviceToken !== undefined && known.device_token !== deviceToken) return { active: false };
    const person = validPerson(file, token, touch);
    if (person) return person;
    return sharedDevice(file, deviceToken);
  }

  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== INTROSPECT_PATH) return fail(res, 404, 'not_found');

    // 부르는 쪽 인증·제한은 본문을 읽기 전에(규격)
    const t = now();
    if (t - windowStart >= RATE_WINDOW_MS) {
      windowStart = t;
      requests = 0;
      authFailures = 0;
    }
    const retryAfter = String(Math.max(1, Math.ceil((windowStart + RATE_WINDOW_MS - t) / 1000)));
    requests++;
    if (requests > requestsPerMinute || authFailures >= authFailuresPerMinute) return fail(res, 429, 'rate_limited', { 'retry-after': retryAfter });
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ') || !sameSecret(auth.slice(7), opts.bearerToken)) {
      authFailures++;
      return fail(res, 401, 'unauthorized');
    }
    if (simulated) {
      const extra: Record<string, string> = simulated.retryAfter ? { 'retry-after': String(simulated.retryAfter) } : {};
      return fail(res, simulated.status, simulated.code, extra);
    }

    if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return fail(res, 415, 'unsupported_media_type');
    const raw = await readBody(req);
    if (raw === null) return fail(res, 413, 'payload_too_large');
    let body: { token?: unknown; device_token?: unknown; touch?: unknown };
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      return fail(res, 400, 'bad_request');
    }
    if (!body || typeof body !== 'object') return fail(res, 400, 'bad_request');
    const hasToken = body.token !== undefined;
    const hasDevice = body.device_token !== undefined;
    if ((!hasToken && !hasDevice) || (hasToken && !isTokenField(body.token)) || (hasDevice && !isTokenField(body.device_token))) {
      return fail(res, 400, 'bad_request');
    }
    if (body.touch !== undefined && typeof body.touch !== 'boolean') return fail(res, 400, 'bad_request');
    received.push({ touch: body.touch as boolean | undefined, hasToken, hasDevice });

    const file = readFakePortalFile(opts.sessionsFile);
    const answer = decide(file, body.token as string | undefined, body.device_token as string | undefined, body.touch !== false);
    return send(res, 200, answer);
  });

  return new Promise((resolve) => {
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : opts.port;
      const host = !opts.host || opts.host === '0.0.0.0' ? '127.0.0.1' : opts.host;
      resolve({
        server,
        url: `http://${host}:${port}${INTROSPECT_PATH}`,
        simulate: (e) => {
          simulated = e;
        },
        received,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV === 'production') {
    console.error('중단: 가짜 포털은 개발 전용입니다(NODE_ENV=production).');
    process.exit(1);
  }
  const bearerToken = process.env.PORTAL_INTROSPECT_TOKEN?.trim();
  if (!bearerToken) {
    console.error('중단: PORTAL_INTROSPECT_TOKEN 이 비어 있습니다. 먼저 npm run env:init 을 실행하세요.');
    process.exit(1);
  }
  const { url } = await startFakePortal({
    bearerToken,
    sessionsFile: process.env.FAKE_PORTAL_SESSIONS_FILE || DEFAULT_SESSIONS_FILE,
    host: process.env.FAKE_PORTAL_HOST || '127.0.0.1',
    port: Number(process.env.FAKE_PORTAL_PORT || 8081),
  });
  console.log(`[가짜 포털] 세션 확인 API 대기 중: ${url} (개발 전용)`);
}
