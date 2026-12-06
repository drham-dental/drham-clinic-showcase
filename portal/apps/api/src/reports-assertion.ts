// 포털 세션·지정 좌석 → 덴트웹 보고서로 넘기는 짧은 HMAC 단언.
// 브라우저가 붙인 헤더·쿠키·쿼리 토큰은 단언이 아니다. 열쇠는 사용자 비밀번호가 아니다.
// 칸은 원장과 같다. 역할만 owner|lab|desk|staff 로 넓어진다. 추가 칸은 넣지 않는다.
// 원장이 아닌 역할은 수술일정·기공장부, 그리고 데스크·직원(staff)의 오늘 예약 GET 한 주소만 받는다. lab 는 그 주소가 없다.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const REPORTS_ASSERTION_AUD = 'dentweb-reports';
export const REPORTS_ASSERTION_TTL_SEC = 60;
export const REPORTS_ASSERTION_MAX_TTL_SEC = 120;
export const REPORTS_ASSERTION_SKEW_SEC = 5;
/** 기기 자격 sid 의 UUIDv5 네임스페이스. 토큰 원문·해시는 단언에 넣지 않는다. */
export const REPORTS_DEVICE_SID_NAMESPACE = 'b7e1a9c4-3d20-5f18-9a6e-4c8b2d1e0f73';
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
const ROLES = ['owner', 'lab', 'desk', 'staff'] as const;
export type ReportsAssertionRole = (typeof ROLES)[number];

export interface ReportsTarget {
  method: string;
  path: string;
}

export type AssertionReason = 'malformed' | 'mac' | 'claims' | 'expired' | 'audience' | 'role' | 'method' | 'path' | 'lifetime';

export function reportsTarget(method: string, path: string): ReportsTarget | null {
  const m = method.toUpperCase();
  if (!METHODS.includes(m as (typeof METHODS)[number])) return null;
  if (path.length < '/reports'.length || path.length > 2048) return null;
  if (path !== '/reports' && !path.startsWith('/reports/') && !path.startsWith('/reports?')) return null;
  if (path.includes('..') || path.includes('\\') || path.includes('//')) return null;
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || path[i] === '"') return null;
  }
  return { method: m, path };
}

/** 원장이 아닌 역할이 열 수 있는 수술일정 주소. 경로와 쿼리 원문에서 쿼리만 떼고 비교한다. */
export function surgeryReportsAllowed(method: string, path: string): boolean {
  const q = path.indexOf('?');
  const pathname = q === -1 ? path : path.slice(0, q);
  const m = method.toUpperCase();
  if (pathname === '/reports/surgery') return true;
  if (m === 'GET' && pathname === '/reports/api/surgery') return true;
  if (m === 'POST' && pathname === '/reports/api/surgery/check') return true;
  return pathname.startsWith('/reports/static/') && pathname.length > '/reports/static/'.length;
}

const LAB_LEDGER_FIXTURE = '/reports/api/lab-ledger/fixture';

/**
 * 픽스처 기록 저장. POST /reports/api/lab-ledger/fixture 와 그 아래만.
 * 쿼리는 떼고 경로 원문과 비교한다. 대소문자·`..`·`//`·`%2e`·`%2f`·`%5c` 는 다른 주소다.
 */
function labLedgerFixturePost(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== 'POST') return false;
  if (pathname !== LAB_LEDGER_FIXTURE && !pathname.startsWith(`${LAB_LEDGER_FIXTURE}/`)) return false;
  if (pathname.includes('..') || pathname.includes('//') || pathname.includes('\\')) return false;
  const lowered = pathname.toLowerCase();
  return !lowered.includes('%2e') && !lowered.includes('%2f') && !lowered.includes('%5c');
}

/**
 * 기공장부. GET 두 주소, 제작완료·메모·픽스처 POST, 정적 파일만. 쿼리는 떼고 비교한다.
 * 픽스처는 POST /fixture 와 그 아래만. 내보내기(/reports/api/lab-ledger/export)와 건수·비용(/reports/lab-stats), /reports/ 경영, 수술일정, 그 밖 POST 는 여기 없다.
 */
export function labLedgerReportsAllowed(method: string, path: string): boolean {
  const q = path.indexOf('?');
  const pathname = q === -1 ? path : path.slice(0, q);
  const m = method.toUpperCase();
  if (m === 'GET' && (pathname === '/reports/lab-ledger' || pathname === '/reports/api/lab-ledger')) return true;
  if (m === 'POST' && (pathname === '/reports/api/lab-ledger/check' || pathname === '/reports/api/lab-ledger/note')) return true;
  if (labLedgerFixturePost(m, pathname)) return true;
  return pathname.startsWith('/reports/static/') && pathname.length > '/reports/static/'.length;
}

/**
 * 오늘 예약. GET 한 주소만. 쿼리는 떼고 경로 원문과 한 글자까지 비교한다.
 * 끝 슬래시, `..`, 퍼센트 인코딩, 대소문자 변경은 다른 주소다. 다른 메서드는 없다.
 */
export function todayAppointmentsReportsAllowed(method: string, path: string): boolean {
  const q = path.indexOf('?');
  const pathname = q === -1 ? path : path.slice(0, q);
  return method.toUpperCase() === 'GET' && pathname === '/reports/api/today-appointments';
}

/** 원장이 아닌 단언이 받을 수 있는 주소. 수술일정·기공장부, 또는 데스크·직원의 오늘 예약 GET. lab 는 오늘 예약이 없다. */
export function nonOwnerReportsAllowed(method: string, path: string, role?: ReportsAssertionRole): boolean {
  if (surgeryReportsAllowed(method, path) || labLedgerReportsAllowed(method, path)) return true;
  return (role === 'desk' || role === 'staff') && todayAppointmentsReportsAllowed(method, path);
}

/**
 * 지정 좌석 단언의 sid. 기기 id와 토큰 해시로만 정해 요청마다 같다.
 * 토큰을 바꾸면(해시가 바뀌면) sid도 바뀐다. 토큰 원문은 넣지 않는다.
 */
export function deviceReportsSid(deviceId: string, tokenHash: Buffer): string {
  return uuidv5(`${deviceId}:${Buffer.from(tokenHash).toString('hex')}`, REPORTS_DEVICE_SID_NAMESPACE);
}

function uuidv5(name: string, namespace: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  if (ns.length !== 16) throw new Error('단언 sid 네임스페이스가 올바르지 않습니다.');
  const hash = createHash('sha1').update(ns).update(name, 'utf8').digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function b64url(data: Buffer): string {
  return data.toString('base64url');
}

function b64urlDecode(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  let raw: Buffer;
  try {
    raw = Buffer.from(text, 'base64url');
  } catch {
    return null;
  }
  // 마지막 글자의 안 쓰는 비트만 다른 base64url은 같은 바이트로 풀리므로 거부한다.
  if (raw.toString('base64url') !== text) return null;
  return raw;
}

/** 서명한 본문. 필드 순서는 계약과 같다. 알 수 없는 필드는 서명에 포함되면 검증 때 무시한다. */
export function signReportsPayload(key: string, payload: Record<string, unknown>): string {
  const mid = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const mac = createHmac('sha256', key).update(mid).digest();
  return `v1.${mid}.${b64url(mac)}`;
}

export function issueReportsAssertion(
  key: string,
  claims: { sub: string; sid: string; role?: ReportsAssertionRole; method: string; path: string; now: number },
): string {
  const target = reportsTarget(claims.method, claims.path);
  if (!target) throw new Error('보고서 단언 대상이 올바르지 않습니다.');
  const role = claims.role ?? 'owner';
  if (!ROLES.includes(role)) throw new Error('보고서 단언 역할이 올바르지 않습니다.');
  if (role !== 'owner' && !nonOwnerReportsAllowed(target.method, target.path, role)) throw new Error('보고서 단언 대상이 올바르지 않습니다.');
  const iat = claims.now;
  return signReportsPayload(key, {
    v: 1,
    aud: REPORTS_ASSERTION_AUD,
    sub: claims.sub,
    sid: claims.sid,
    role,
    iat,
    exp: iat + REPORTS_ASSERTION_TTL_SEC,
    method: target.method,
    path: target.path,
  });
}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

export function verifyReportsAssertion(
  key: string,
  token: string,
  expect: { method: string; path: string; now: number },
): { ok: true; sub: string; sid: string } | { ok: false; reason: AssertionReason } {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) return { ok: false, reason: 'malformed' };
  const mac = b64urlDecode(parts[2]);
  if (!mac) return { ok: false, reason: 'malformed' };
  const expectMac = createHmac('sha256', key).update(parts[1]).digest();
  if (mac.length !== expectMac.length || !timingSafeEqual(mac, expectMac)) return { ok: false, reason: 'mac' };
  const raw = b64urlDecode(parts[1]);
  if (!raw) return { ok: false, reason: 'malformed' };
  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'claims' };
    payload = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'claims' };
  }
  if (payload.v !== 1) return { ok: false, reason: 'claims' };
  if (payload.aud !== REPORTS_ASSERTION_AUD) return { ok: false, reason: 'audience' };
  if (typeof payload.role !== 'string' || !ROLES.includes(payload.role as ReportsAssertionRole)) return { ok: false, reason: 'role' };
  if (payload.role !== 'owner' && !nonOwnerReportsAllowed(expect.method, expect.path, payload.role as ReportsAssertionRole)) return { ok: false, reason: 'role' };
  if (!uuid(payload.sub) || !uuid(payload.sid)) return { ok: false, reason: 'claims' };
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number' || !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)) {
    return { ok: false, reason: 'claims' };
  }
  const life = payload.exp - payload.iat;
  if (life < 1 || life > REPORTS_ASSERTION_MAX_TTL_SEC) return { ok: false, reason: 'lifetime' };
  if (expect.now + REPORTS_ASSERTION_SKEW_SEC < payload.iat || expect.now >= payload.exp) return { ok: false, reason: 'expired' };
  if (typeof payload.method !== 'string' || payload.method !== expect.method.toUpperCase()) return { ok: false, reason: 'method' };
  if (typeof payload.path !== 'string' || payload.path !== expect.path) return { ok: false, reason: 'path' };
  return { ok: true, sub: payload.sub, sid: payload.sid };
}
