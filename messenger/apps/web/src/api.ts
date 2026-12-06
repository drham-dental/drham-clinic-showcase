// 서버 API 호출. 주소는 화면과 같은 /messenger/api 아래.
// 포털 쿠키(dco_session·dco_device)는 HttpOnly 라 이 코드가 읽을 수 없고 읽지도 않는다 — 브라우저가 같은 사이트 요청에 붙일 뿐이다.
export type Health = {
  status: 'ok' | 'error';
  service: string;
  version: string;
  checks: { db: 'ok' | 'down' };
  time: string;
};

export async function fetchHealth(signal?: AbortSignal): Promise<Health> {
  const res = await fetch('/messenger/api/health', { signal: signal ?? null, cache: 'no-store' });
  // 503(DB 끊김)도 본문에 상태가 들어 있으므로 그대로 읽는다.
  if (res.status !== 200 && res.status !== 503) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Health;
}

export type Me = {
  mode: 'place' | 'person' | 'display';
  place: { label: string; purpose: string };
  person: { name: string } | null;
  role: 'owner' | 'desk' | 'staff' | null;
  isAdmin: boolean;
  /** 포털 세션의 이른 만료 시각(ISO). 이 시각이 지나면 다시 확인. TV 는 null */
  recheckAt: string | null;
  /** 첫 PIN 을 바꿔야 함 → 포털 PIN 바꾸기로 */
  pinChangeRequired?: boolean;
  deviceId: string;
};

/**
 * 사람이 직접 한 조작(화면 처음 열기·'다시 확인' 누르기)이면 true → 서버가 포털에 touch:true(세션 연장).
 * 주기 점검·창을 다시 볼 때 확인은 false(기본) → touch:false. 백그라운드 확인이 세션을 늘리면 자동 로그아웃이 안 된다.
 */
export type CallKind = { interaction: boolean };
const interactionHeaders = (k: CallKind): Record<string, string> => (k.interaction ? { 'x-messenger-interaction': 'user' } : {});

export type MeResult =
  | { kind: 'ok'; me: Me }
  /** 세션 없음(login_required) 또는 끝남(session_ended) → 포털에서 로그인 */
  | { kind: 'login'; reason: 'login_required' | 'session_ended'; loginUrl: string }
  /** 이 기기에서 쓸 수 없음 등 */
  | { kind: 'denied'; message: string }
  /** 409 pin_change_required → 포털 PIN 바꾸기로 */
  | { kind: 'pin_change' }
  /** 포털 세션 확인 API 가 응답하지 않음(메신저 서버는 정상). 포털이 기다리라고 한 초가 있으면 함께 */
  | { kind: 'portal_unavailable'; retryAfterSeconds: number | null };

export async function fetchMe(kind: CallKind, signal?: AbortSignal): Promise<MeResult> {
  const res = await fetch('/messenger/api/me', {
    signal: signal ?? null,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: interactionHeaders(kind),
  });
  if (res.ok) return { kind: 'ok', me: (await res.json()) as Me };
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string; loginUrl?: string; retryAfterSeconds?: number };
  if (res.status === 401) {
    return {
      kind: 'login',
      reason: body.error === 'session_ended' ? 'session_ended' : 'login_required',
      loginUrl: typeof body.loginUrl === 'string' && body.loginUrl.startsWith('/') ? body.loginUrl : '/',
    };
  }
  if (res.status === 409 && body.error === 'pin_change_required') return { kind: 'pin_change' };
  if (res.status === 403) return { kind: 'denied', message: body.message ?? '이 기기에서는 쓸 수 없습니다.' };
  if (res.status === 503 && body.error === 'session_check_unavailable') {
    const s = Number(res.headers.get('retry-after') ?? body.retryAfterSeconds);
    return { kind: 'portal_unavailable', retryAfterSeconds: Number.isFinite(s) && s > 0 ? s : null };
  }
  throw new Error(`HTTP ${res.status}`);
}
