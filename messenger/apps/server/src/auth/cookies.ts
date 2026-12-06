// 포털과 같은 Caddy 아래에서 받는 포털 쿠키 읽기(포털 http.ts 와 같은 이름·규칙, docs/portal-reference).
// 쿠키 값은 서버에서만 읽는다: 포털이 HttpOnly·Secure·SameSite=Strict 로 만들어 화면 JS 는 읽을 수 없고,
// 메신저도 로그에 남기지 않는다(app.ts 의 로그 가림·주소 자르기).
import type { FastifyRequest } from 'fastify';

/** 포털 세션 쿠키(사람 로그인) */
export const PORTAL_SESSION_COOKIE = 'dco_session';
/** 포털 기기 쿠키(등록된 병원 기기) */
export const PORTAL_DEVICE_COOKIE = 'dco_device';

export function readCookie(req: FastifyRequest, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try {
      const value = decodeURIComponent(part.slice(eq + 1).trim());
      return value === '' ? null : value;
    } catch {
      return null; // 깨진 쿠키는 없는 것으로 본다
    }
  }
  return null;
}
