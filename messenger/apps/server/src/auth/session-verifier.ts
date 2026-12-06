// 포털 세션 확인 — 메신저에서 "이 요청이 누구·어느 기기인가"를 정하는 곳은 여기 한 곳뿐이다.
//
// 규격: 포털 ADR 006 §7.1·§7.3 (docs/portal-reference/006-messenger-display-queue.md, README '세션 확인 API 확정 규격')
//   POST http://app:8081/internal/session/introspect   (Docker 내부망 전용. 공개 3000·Caddy 의 /internal 은 404)
//   Authorization: Bearer <PORTAL_INTROSPECT_TOKEN>    (운영: /etc/dental/runtime/messenger-portal-client.env 사본)
//   본문 {token(있으면), device_token, touch}  — token = dco_session 쿠키 값, device_token = dco_device 쿠키 값(늘 함께)
//     touch:true  = 사람이 메신저를 조작함 → 포털 세션의 무조작 시계를 다시 시작
//     touch:false = 백그라운드 확인(주기 점검 등) → 읽기만. **백그라운드는 반드시 false**(아니면 자동 로그아웃이 안 됨)
//   포털 판정 순서(ADR 006 §7.1·§7.3, 원장님 2026-10-24 22:08):
//     ① token 없음 → 기기만 확인: display·station 이면 kind:'device'(공용 상태)
//     ② token 이 유효한 사람 세션 → 같은 기기면 kind:'person'(사람 우선), 다른 기기면 {active:false}
//     ③ token 이 끝난 세션 → 그 기기가 display·station 이면 kind:'device'(공용 상태로 돌아감), 그 밖은 {active:false}
//   idle_expires_at 은 null 일 수 있다(= 무조작 자동 로그아웃 없음, 포털 0019). kind:'device' 는 만료 칸이 없다.
//
// - 메신저는 토큰 해시를 계산하지 않고(SESSION_SECRET 은 포털에만), DB의 세션 함수도 부르지 않는다.
// - 해제·만료·무조작·기기 묶음·잠금·퇴사·첫 설치 판단은 모두 포털이 한다. 메신저는 결과만 쓴다.
// - 토큰·기기 토큰·bearer 토큰은 오류 문구·로그에 절대 넣지 않는다.
import { createHash } from 'node:crypto';
import { z } from 'zod';

export type AccountRole = 'owner' | 'desk' | 'staff';
/** core.device.purpose. kiosk=출퇴근 태블릿, station=진료실·체어·기공실 공용 PC, display=대기실 TV */
export type DevicePurpose = 'kiosk' | 'desk' | 'owner' | 'station' | 'display';

/** 확인된 사람 세션(kind:'person') — 칸 이름은 포털 응답 그대로의 뜻 */
export type PortalSession = {
  accountId: string;
  staffId: string | null;
  /** 포털이 준 직원 이름(직원에 연결되지 않은 원장 admin 은 null) */
  name: string | null;
  role: AccountRole;
  deviceId: string;
  devicePurpose: DevicePurpose;
  location: string | null;
  /** 세션 최대 시각(로그인 + 12시간, 늘지 않음, 늘 있음) */
  expiresAt: Date;
  /** 무조작 자동 로그아웃 시각(touch:true 면 연장된 값). null = 무조작으로는 끝나지 않음(포털 설정 0) */
  idleExpiresAt: Date | null;
  /** 첫 설치를 마친 원장 세션일 때만 true — 메신저 관리자 판단의 유일한 근거 */
  isPortalAdmin: boolean;
  /** 첫 PIN 을 아직 안 바꿈(포털이 알려 줄 때만 true) */
  pinIsInitial?: boolean;
};

/** 공용 기기(kind:'device') — 진료실·체어·상담실 PC(station, 공용 상태)와 대기실 TV(display). 만료 없음 */
export type SharedDevice = { deviceId: string; devicePurpose: 'station' | 'display' | 'desk' | 'owner'; location: string | null };

export type VerifyResult =
  | { kind: 'person'; session: PortalSession }
  | { kind: 'device'; device: SharedDevice }
  /** 모르는·끝난 세션(공용 기기가 아님), 기기 불일치, kiosk·desk·owner 기기만 — 이유는 포털이 알려 주지 않는다 */
  | { kind: 'inactive' };

/** 사람 세션이 끝나는 이른 시각(무조작 만료가 없으면 최대 시각) */
export function earliestExpiry(s: Pick<PortalSession, 'expiresAt' | 'idleExpiresAt'>): number {
  return Math.min(s.expiresAt.getTime(), s.idleExpiresAt?.getTime() ?? Number.POSITIVE_INFINITY);
}

export type VerifyInput = {
  /** dco_session 쿠키 값. null 이면 기기만 확인 */
  token: string | null;
  /** dco_device 쿠키 값 */
  deviceToken: string;
  /** 사람 조작이면 true, 백그라운드 확인이면 false */
  touch: boolean;
};

export interface SessionVerifier {
  /** 포털에 물을 수 없으면 PortalError 를 던진다(훅이 503 으로 답함) */
  verify(input: VerifyInput): Promise<VerifyResult>;
}

/** 포털 세션 확인 실패. code 는 포털 오류 code 또는 unreachable·bad_response */
export class PortalError extends Error {
  override name = 'PortalError';
  constructor(
    readonly code: string,
    message: string,
    /** 다시 물어도 되는 때까지 남은 초(429·잠시 멈춤) */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

/** 포털 규격: token·device_token 은 1~512자. 쿠키 모양으로 미리 걸러 포털에 엉터리를 보내지 않는다 */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,512}$/;
export function isPlausibleToken(token: string): boolean {
  return TOKEN_SHAPE.test(token);
}

// ── 응답 규격(ADR 006 §7.1). 모르는 칸은 무시(zod object 는 기본으로 버림) ──────────
const uuid = z.string().uuid();
const isoTime = z.string().datetime({ offset: true });
const personResponse = z.object({
  active: z.literal(true),
  kind: z.literal('person').optional(), // 덧붙임 전 응답에는 없을 수 있음
  account_id: uuid,
  staff_id: uuid.nullable(),
  name: z.string().nullable(),
  role: z.string(),
  device_id: uuid,
  device_purpose: z.string(),
  location: z.string().nullable(),
  expires_at: isoTime,
  idle_expires_at: isoTime.nullable(),
  is_portal_admin: z.boolean(),
  // 첫 PIN(초기값)을 아직 안 바꿈 → PIN 바꾸기 화면으로 [확인 필요 — 포털 칸 이름]
  pin_is_initial: z.boolean().optional(),
});
const deviceResponse = z.object({
  active: z.literal(true),
  kind: z.literal('device'),
  device_id: uuid,
  device_purpose: z.string(),
  location: z.string().nullable(),
  is_portal_admin: z.literal(false),
});
const inactiveResponse = z.object({ active: z.literal(false) });

const ROLES = new Set<string>(['owner', 'desk', 'staff']);
const PERSON_PURPOSES = new Set<string>(['kiosk', 'desk', 'owner', 'station']);
/** 포털이 기기만으로(공용 상태) 통과시키는 용도 — 포털 internal.ts DEVICE_ONLY_PURPOSES 와 같음 */
// 2026-10-28 자리 PC 첫 화면(로그인 없음): 데스크·원장실 컴퓨터도 기기만으로 열릴 수 있다 [확인 필요 — 포털 DEVICE_ONLY_PURPOSES 에 desk·owner 가 들어갔는지]
const SHARED_PURPOSES = new Set<string>(['station', 'display', 'desk', 'owner']);

export type IntrospectOptions = {
  url: string;
  bearerToken: string;
  timeoutMs?: number;
  /** 백그라운드 확인(touch:false) 결과를 다시 쓰는 최대 시간. 만료 시각이 더 이르면 그때까지 */
  backgroundCacheMs?: number;
  /** 401(부르는 쪽 토큰 틀림) 뒤 잠시 묻지 않는 시간 — 포털의 '인증 실패 분당 10회' 잠금을 피한다 */
  unauthorizedPauseMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
};

const MAX_CACHE_ENTRIES = 1000;
const DEFAULT_RETRY_AFTER_S = 60;
const MAX_RETRY_AFTER_S = 600;

/** Retry-After: 초 또는 HTTP 날짜. 없거나 이상하면 60초, 최대 10분 */
export function parseRetryAfter(value: string | null, nowMs: number): number {
  if (!value) return DEFAULT_RETRY_AFTER_S;
  const seconds = /^\d+$/.test(value.trim()) ? Number(value) : Math.ceil((Date.parse(value) - nowMs) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return DEFAULT_RETRY_AFTER_S;
  return Math.min(Math.max(seconds, 1), MAX_RETRY_AFTER_S);
}

export class PortalIntrospectVerifier implements SessionVerifier {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  /** 키: 토큰들의 SHA-256(원문은 메모리에도 키로 두지 않음) */
  private readonly cache = new Map<string, { result: VerifyResult; validUntil: number }>();
  private pausedUntil = 0;
  private pauseCode = '';

  constructor(private readonly opts: IntrospectOptions) {
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  async verify(input: VerifyInput): Promise<VerifyResult> {
    if (!isPlausibleToken(input.deviceToken)) return { kind: 'inactive' };
    if (input.token !== null && !isPlausibleToken(input.token)) return { kind: 'inactive' };

    const key = createHash('sha256').update(`${input.token ?? ''}\n${input.deviceToken}`).digest('base64url');
    // 백그라운드 확인만 잠깐 다시 쓴다. 사람 조작(touch:true)은 늘 포털에 물어 세션을 연장한다.
    // 공용 상태(kind:'device')는 만료 칸이 없으므로 다시 쓰지 않는다(화면을 그릴 때마다 확인, ADR 006 §7.1).
    if (!input.touch && input.token !== null) {
      const hit = this.cache.get(key);
      if (hit && this.now() < hit.validUntil) return hit.result;
    }

    const result = await this.ask(input);
    if (result.kind === 'person') {
      const earliest = earliestExpiry(result.session);
      this.remember(key, result, Math.min(earliest, this.now() + (this.opts.backgroundCacheMs ?? 10_000)));
    } else {
      this.cache.delete(key);
    }
    return result;
  }

  private remember(key: string, result: VerifyResult, validUntil: number) {
    this.cache.delete(key);
    this.cache.set(key, { result, validUntil });
    if (this.cache.size > MAX_CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
  }

  private async ask(input: VerifyInput, retried = false): Promise<VerifyResult> {
    const now = this.now();
    if (now < this.pausedUntil) {
      throw new PortalError(this.pauseCode, '포털 세션 확인을 잠시 쉬는 중입니다', Math.ceil((this.pausedUntil - now) / 1000));
    }

    const body = input.token === null ? { device_token: input.deviceToken } : { token: input.token, device_token: input.deviceToken, touch: input.touch };
    let res: Response;
    try {
      res = await this.fetchFn(this.opts.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.bearerToken}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 2000),
        redirect: 'error',
      });
    } catch (err) {
      throw new PortalError('unreachable', `포털 세션 확인 API에 연결할 수 없습니다 (${(err as Error).name})`);
    }

    if (res.status === 200) return this.parse(await res.json().catch(() => undefined), input);

    const code = await res
      .json()
      .then((b: unknown) => (b && typeof b === 'object' && typeof (b as { code?: unknown }).code === 'string' ? (b as { code: string }).code : ''))
      .catch(() => '');
    switch (res.status) {
      case 429: {
        const wait = parseRetryAfter(res.headers.get('retry-after'), this.now());
        this.pause('rate_limited', wait * 1000);
        throw new PortalError('rate_limited', '포털 세션 확인 요청이 너무 많습니다', wait);
      }
      case 401: {
        const wait = (this.opts.unauthorizedPauseMs ?? 60_000) / 1000;
        this.pause('unauthorized', wait * 1000);
        throw new PortalError('unauthorized', '포털이 메신저의 세션 확인 요청을 거절했습니다(PORTAL_INTROSPECT_TOKEN 확인 필요)', wait);
      }
      case 500:
        if (!retried) return this.ask(input, true); // 포털 내부 오류는 한 번만 다시
        throw new PortalError('server_error', '포털 세션 확인 API 내부 오류');
      case 503:
        throw new PortalError(code || 'introspect_not_configured', '포털 세션 확인 API가 아직 준비되지 않았습니다(포털 열쇠 파일)');
      default:
        // 400·404·413·415: 메신저 쪽 설정·요청 문제(주소가 틀렸거나 요청 모양이 틀림)
        throw new PortalError(code || `http_${res.status}`, `포털 세션 확인 API가 요청을 받지 않았습니다 (HTTP ${res.status})`);
    }
  }

  private pause(code: string, ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, this.now() + ms);
    this.pauseCode = code;
  }

  private parse(json: unknown, input: VerifyInput): VerifyResult {
    if (inactiveResponse.safeParse(json).success) return { kind: 'inactive' };
    const isDeviceKind = !!json && typeof json === 'object' && (json as { kind?: unknown }).kind === 'device';

    if (input.token === null || isDeviceKind) {
      // 기기만 확인(①) 또는 끝난 세션의 공용 상태 폴백(③)
      const d = deviceResponse.safeParse(json);
      if (!d.success) throw new PortalError('bad_response', '포털 세션 확인 API 응답 모양이 예상과 다릅니다');
      if (!SHARED_PURPOSES.has(d.data.device_purpose)) return { kind: 'inactive' };
      return {
        kind: 'device',
        device: { deviceId: d.data.device_id, devicePurpose: d.data.device_purpose as SharedDevice['devicePurpose'], location: d.data.location },
      };
    }

    const p = personResponse.safeParse(json);
    if (!p.success) throw new PortalError('bad_response', '포털 세션 확인 API 응답 모양이 예상과 다릅니다');
    const r = p.data;
    // 메신저가 모르는 역할·용도는 들여보내지 않는다(기본은 막힘). display 기기에는 사람 세션이 없다(포털 0012)
    if (!ROLES.has(r.role) || !PERSON_PURPOSES.has(r.device_purpose)) return { kind: 'inactive' };
    const session: PortalSession = {
      accountId: r.account_id,
      staffId: r.staff_id,
      name: r.name,
      role: r.role as AccountRole,
      deviceId: r.device_id,
      devicePurpose: r.device_purpose as DevicePurpose,
      location: r.location,
      expiresAt: new Date(r.expires_at),
      idleExpiresAt: r.idle_expires_at === null ? null : new Date(r.idle_expires_at),
      isPortalAdmin: r.is_portal_admin,
      ...(r.pin_is_initial ? { pinIsInitial: true } : {}),
    };
    // 포털 시계와 어긋나 이미 지난 세션이면 다시 로그인하게 한다
    if (earliestExpiry(session) <= this.now()) return { kind: 'inactive' };
    return { kind: 'person', session };
  }
}
