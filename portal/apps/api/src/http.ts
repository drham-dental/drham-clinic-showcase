// 쿠키·IP 도우미 (외부 라이브러리 없이).
import type { FastifyReply, FastifyRequest } from 'fastify';

export const DEVICE_COOKIE = 'dco_device';
export const SESSION_COOKIE = 'dco_session';

export function readCookie(req: FastifyRequest, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

let secureCookies = true;

/** 쿠키 Secure 표시 켜기/끄기(서버 시작 때 설정에서 한 번). 운영은 항상 켬 */
export function configureCookies(secure: boolean): void {
  secureCookies = secure;
}

/** 보안 쿠키: Secure, HttpOnly, SameSite=Strict (부록 B3-19) */
export function setCookie(reply: FastifyReply, name: string, value: string, maxAgeSeconds: number): void {
  const cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly;${secureCookies ? ' Secure;' : ''} SameSite=Strict`;
  const prev = reply.getHeader('set-cookie');
  const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : [];
  reply.header('set-cookie', [...list, cookie]);
}

export function clearCookie(reply: FastifyReply, name: string): void {
  setCookie(reply, name, '', 0);
}

function ipv4ToInt(ip: string): number | null {
  const m = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

/** 업무망 IP 대역 확인(보조 수단). 127.0.0.1(서버 자신)은 항상 허용 */
export function ipAllowed(ip: string, cidrs: string[]): boolean {
  if (cidrs.length === 0) return true;
  const n = ipv4ToInt(ip);
  if (n === null) return ip === '::1';
  if (n >>> 24 === 127) return true;
  return cidrs.some((c) => {
    const [base, bits] = c.split('/');
    const b = ipv4ToInt(base!);
    const len = Number(bits);
    if (b === null) return false;
    const mask = len === 0 ? 0 : (~0 << (32 - len)) >>> 0;
    return (n & mask) === (b & mask);
  });
}
