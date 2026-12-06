// 모든 /messenger/api 요청에 거는 세션 확인. 기본은 막힘: 아래 PUBLIC 경로만 세션 없이 열린다.
//
// 순서(포털 보통 요청과 같은 생각):
//   ① 기기 쿠키(dco_device)가 없으면 등록되지 않은 기기 → 403
//   ② 포털에 {token(세션 쿠키가 있으면), device_token} 을 늘 함께 묻는다. touch 는 사람 조작일 때만 true
//   ③ kind:'person' → 개인 모드 / kind:'device' → 공용 상태(station=장소 모드, display=TV) / {active:false} → 로그인 안내
//      (판정 순서는 포털이 정한다: 사람 우선 → 끝난 세션이면 공용 기기는 공용 상태로 → 그 밖은 active:false)
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { DENTWEB_INGRESS_PATH } from '../dentweb/contract.js';
import { toContext, type MessengerContext } from './context.js';
import { PORTAL_DEVICE_COOKIE, PORTAL_SESSION_COOKIE, readCookie } from './cookies.js';
import { PortalError, type SessionVerifier, type VerifyResult } from './session-verifier.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** 확인된 포털 세션·기기와 메신저 모드. 세션 확인 훅을 지난 API 라우트에서는 항상 있다 */
    messenger: MessengerContext | null;
  }
}

export type AuthHookOptions = {
  apiPrefix: string;
  verifier: SessionVerifier;
  loginUrl: string;
};

type Route = readonly [method: string, path: string];

/** 화면이 '사람이 직접 한 조작'이라고 알리는 머리글. 없으면 백그라운드 확인(touch:false)으로 본다 */
export const INTERACTION_HEADER = 'x-messenger-interaction';

/**
 * 포털 세션을 연장(touch:true)할 요청인가?
 * - 쓰기 요청(POST·PATCH·DELETE …)은 늘 사람의 조작.
 * - GET 은 화면이 `X-Messenger-Interaction: user` 를 붙였을 때만(첫 화면 열기·'다시 확인' 누르기 등).
 * - 그 밖(주기 점검·창을 다시 볼 때 확인)은 touch:false — 기본값을 false 로 두어, 빠뜨려도 자동 로그아웃이 살아 있게 한다.
 */
export function isUserInteraction(req: FastifyRequest): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return true;
  return req.headers[INTERACTION_HEADER] === 'user';
}

function sameOrigin(origin: string, host: string | undefined): boolean {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

function deny(reply: FastifyReply, status: number, error: string, message: string, extra: Record<string, unknown> = {}) {
  return reply.code(status).header('cache-control', 'no-store').send({ error, message, ...extra });
}

export function registerAuthHook(app: FastifyInstance, { apiPrefix, verifier, loginUrl }: AuthHookOptions): void {
  /** 세션 없이 열리는 경로 */
  const PUBLIC: Route[] = [
    ['GET', `${apiPrefix}/health`],
    // 토큰이 없으면 라우트 자체가 없다(404). 세션 쿠키를 요구하면 안 되므로 항상 이 목록에 둔다.
    ['POST', DENTWEB_INGRESS_PATH],
  ];
  /** 대기실 TV(표시 전용)가 쓸 수 있는 경로 — 가린 대기 현황뿐. 새 경로가 생겨도 여기에 넣기 전에는 막힌다 */
  const DISPLAY_ALLOWED: Route[] = [
    ['GET', `${apiPrefix}/me`],
    ['GET', `${apiPrefix}/display/queue`],
  ];
  const has = (list: Route[], req: FastifyRequest, path: string) =>
    list.some(([m, p]) => (m === req.method || (m === 'GET' && req.method === 'HEAD')) && p === path);

  app.decorateRequest('messenger', null);

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0] ?? '';
    const isApi = (p: string | undefined) => !!p && (p === apiPrefix || p.startsWith(`${apiPrefix}/`));
    // 받은 주소(raw)뿐 아니라 라우터가 풀어서 고른 라우트(routeOptions.url)도 본다 — 둘 중 하나라도 API 면 확인한다
    if (!isApi(path) && !isApi(req.routeOptions.url)) return;
    if (has(PUBLIC, req, path)) return;

    // 다른 사이트에서 보낸 쓰기 요청·실시간 연결(WebSocket) 거부(포털과 같은 규칙 + 교차 사이트 WebSocket 막기)
    const origin = req.headers.origin;
    const isUpgrade = String(req.headers.upgrade ?? '').toLowerCase() === 'websocket';
    if ((isUpgrade || (req.method !== 'GET' && req.method !== 'HEAD')) && origin && !sameOrigin(origin, req.headers.host)) {
      return deny(reply, 403, 'cross_origin', '다른 사이트에서 보낸 요청은 받지 않습니다.');
    }

    const deviceToken = readCookie(req, PORTAL_DEVICE_COOKIE);
    if (!deviceToken) {
      return deny(reply, 403, 'unregistered_device', '등록되지 않은 기기입니다. 원장님께 기기 등록을 요청하세요.');
    }
    const token = readCookie(req, PORTAL_SESSION_COOKIE);

    let result: VerifyResult;
    try {
      result = await verifier.verify({ token, deviceToken, touch: token !== null && isUserInteraction(req) });
    } catch (err) {
      const e = err instanceof PortalError ? err : new PortalError('unexpected', '세션 확인 중 알 수 없는 오류');
      req.log.error({ code: e.code, retryAfterSeconds: e.retryAfterSeconds }, `포털 세션 확인 실패: ${e.message}`);
      if (e.retryAfterSeconds) reply.header('retry-after', String(e.retryAfterSeconds));
      return deny(reply, 503, 'session_check_unavailable', '잠시 로그인 상태를 확인할 수 없습니다. 잠시 후 다시 시도해 주세요.', {
        ...(e.retryAfterSeconds ? { retryAfterSeconds: e.retryAfterSeconds } : {}),
      });
    }

    if (result.kind === 'inactive') {
      if (token) {
        return deny(reply, 401, 'session_ended', '로그인이 끝났습니다(자동 로그아웃·잠금·기기 해제 등). 포털에서 다시 로그인해 주세요.', {
          loginUrl,
        });
      }
      // 세션 쿠키 없이 공용 기기가 아닌 곳(데스크·원장실 PC 등) — 개인 로그인이 필요하다
      return deny(reply, 401, 'login_required', '통합 전산(포털)에서 로그인해 주세요.', { loginUrl });
    }

    const ctx = toContext(result);
    if (!ctx) return deny(reply, 403, 'device_not_allowed', '이 기기(출퇴근 태블릿)에서는 메신저를 쓸 수 없습니다.');
    if (ctx.mode === 'display' && !has(DISPLAY_ALLOWED, req, path)) {
      return deny(reply, 403, 'display_read_only', '대기실 TV는 표시 전용 기기라 이 기능을 쓸 수 없습니다.');
    }
    req.messenger = ctx;
  });

  // 세션에 따라 달라지는 응답은 브라우저·중간 저장소에 남기지 않는다
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.messenger) reply.header('cache-control', 'no-store');
    return payload;
  });
}
