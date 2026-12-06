// 주소 경로의 인코딩 속임수를 맨 앞에서 막는다(보안 점검 2026-10-27, 포털 팀 지적).
//
// Caddy 는 경로를 한 번 풀어(decode) 막을 주소(/messenger/api/internal*)를 고르고, Fastify(find-my-way)도
// 받은 경로를 한 번 더 풀어 라우트를 고른다. 그래서 '%2569nternal'(Caddy 가 '%69nternal' 로 봄)이나
// '/messenger/%61pi/…'(세션 확인 훅의 /messenger/api 접두사 비교를 비켜 감)처럼 두 쪽이 다르게 읽는 주소가 생긴다.
// 정상 화면·앱은 이런 글자를 인코딩하지 않으므로(RFC 3986 §2.3) 아래 경우는 라우팅 전에 404 로 끝낸다:
//   - 인코딩할 필요가 없는 글자(A–Z a–z 0–9 - . _ ~)를 %XX 로 쓴 경우 → 한 번 풀면 다른 경로 글자가 됨
//   - %25(퍼센트 자체) → 이중 인코딩
//   - %2F·%5C(/·\) → 경로 구분자 속임수
// 한글 등 그 밖의 %XX 는 그대로 통과한다.
import type { FastifyInstance } from 'fastify';

const UNRESERVED = /[A-Za-z0-9\-._~]/;

/** 경로 부분(? 앞)에 위 속임수 인코딩이 있으면 true */
export function hasAmbiguousEncoding(url: string): boolean {
  const q = url.search(/[?#]/);
  const path = q === -1 ? url : url.slice(0, q);
  for (const m of path.matchAll(/%([0-9A-Fa-f]{2})/g)) {
    const ch = String.fromCharCode(parseInt(m[1]!, 16));
    if (UNRESERVED.test(ch) || ch === '%' || ch === '/' || ch === '\\') return true;
  }
  return false;
}

export function registerPathGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    if (hasAmbiguousEncoding(req.url)) {
      return reply.code(404).header('cache-control', 'no-store').send({ error: 'not_found', message: '없는 주소입니다.' });
    }
  });
}
