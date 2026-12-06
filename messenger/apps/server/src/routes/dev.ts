// [개발 전용] 포털 로그인 화면이 없는 개발 PC에서 가짜 포털 쿠키(dco_session·dco_device)를 넣고 빼는 도구.
// DEV_TOOLS=true 이고 NODE_ENV 가 production 이 아닐 때만 등록된다(설정이 운영에서는 거부).
// 토큰은 npm run dev:session 이 가짜 포털에 등록한 것이다. 쿠키는 포털과 같게 HttpOnly·Secure·SameSite=Strict
// (Secure 쿠키는 http://localhost 에서도 브라우저가 받아 준다). 요청 로그에는 ?token=… 이 남지 않는다(app.ts).
import type { FastifyInstance, FastifyReply } from 'fastify';
import { PORTAL_DEVICE_COOKIE, PORTAL_SESSION_COOKIE } from '../auth/cookies.js';
import { isPlausibleToken } from '../auth/session-verifier.js';

const ATTRS = 'Path=/; HttpOnly; Secure; SameSite=Strict';

function setCookies(reply: FastifyReply, cookies: [name: string, value: string | null][]) {
  reply.header(
    'set-cookie',
    cookies.map(([name, value]) => (value === null ? `${name}=; ${ATTRS}; Max-Age=0` : `${name}=${value}; ${ATTRS}; Max-Age=43200`)),
  );
}

export async function devRoutes(app: FastifyInstance, opts: { basePath: string }) {
  /** ?device=<기기 토큰>[&token=<세션 토큰>] — token 이 없으면 기기 쿠키만(세션 쿠키는 지움) */
  app.get<{ Querystring: { token?: string; device?: string } }>('/session', async (req, reply) => {
    const { token, device } = req.query;
    if (!device || !isPlausibleToken(device) || (token !== undefined && !isPlausibleToken(token))) {
      return reply.code(400).send({ error: 'bad_token', message: '토큰 모양이 맞지 않습니다.' });
    }
    setCookies(reply, [
      [PORTAL_DEVICE_COOKIE, device],
      [PORTAL_SESSION_COOKIE, token ?? null],
    ]);
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    return reply.redirect(`${opts.basePath}/`);
  });
  /** 로그아웃 흉내: 세션 쿠키만 지운다(기기 등록은 그대로) */
  app.get('/logout', async (_req, reply) => {
    setCookies(reply, [[PORTAL_SESSION_COOKIE, null]]);
    return reply.redirect(`${opts.basePath}/`);
  });
}
