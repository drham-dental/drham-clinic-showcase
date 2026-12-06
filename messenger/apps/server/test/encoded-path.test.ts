// 보안 점검(2026-10-27, 포털 팀): 인코딩한 경로로 내부 주소·세션 확인 훅을 비켜 가지 못하는지.
// Caddy 는 경로를 한 번 풀어 /messenger/api/internal* 을 404 로 막는다. '%2569nternal' 은 Caddy 에게 '%69nternal' 로
// 보여 지나가고, 메신저(find-my-way)가 한 번 더 풀면 'internal' 이 된다 → 앱 입구(auth/path-guard.ts)에서 404.
// inject 는 주소를 정리(./ 등)하므로 실제 HTTP 소켓으로 보낸다.
import net from 'node:net';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerAuthHook } from '../src/auth/hook.js';
import { hasAmbiguousEncoding } from '../src/auth/path-guard.js';
import { cookie, fakeVerifier, makeApp } from './helpers/fake-app.js';

type App = Awaited<ReturnType<typeof makeApp>>;
const apps: App[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

/** 받은 그대로의 요청 줄(request-target)로 보낸다 — 클라이언트가 주소를 고치지 않게 */
async function raw(app: App, method: string, target: string, headers: Record<string, string> = {}) {
  const { port } = app.server.address() as net.AddressInfo;
  const body = method === 'GET' ? '' : '{}';
  const head = [`${method} ${target} HTTP/1.1`, 'Host: 127.0.0.1', 'Connection: close', 'Content-Type: application/json', `Content-Length: ${body.length}`]
    .concat(Object.entries(headers).map(([k, v]) => `${k}: ${v}`))
    .join('\r\n');
  const text = await new Promise<string>((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`${head}\r\n\r\n${body}`));
    let d = '';
    s.on('data', (c) => (d += c));
    s.on('end', () => resolve(d));
    s.on('error', reject);
  });
  return { status: Number(text.split(' ')[1]), body: text.split('\r\n\r\n').slice(1).join('\r\n\r\n') };
}

/** 앞으로 생길 내부 API(ToDo M5b)를 흉내 낸 라우트 — 불리면 hits 에 남는다 */
async function makeWithInternal() {
  const app = await makeApp();
  const hits: string[] = [];
  const internal = async (req: { url: string }) => {
    hits.push(req.url);
    return { internal: true };
  };
  app.get('/messenger/api/internal', internal);
  app.post('/messenger/api/internal/v1/notices', internal);
  app.get('/messenger/api/internal/v1/notices', internal);
  app.post('/internal/v1/notices', internal);
  await app.listen({ port: 0, host: '127.0.0.1' });
  apps.push(app);
  return { app, hits };
}

const DESK = cookie('tokenDeskA0000000000');

const ENCODED_INTERNAL = [
  // 한 번 풀면 internal (Caddy 뒤에서는 %2569nternal 이 이렇게 들어온다)
  '/messenger/api/%69nternal',
  '/messenger/api/%69nternal/v1/notices',
  '/messenger/api/%69nternal/dentweb/reports',
  '/messenger/api/%69NTERNAL/v1/notices',
  '/messenger/api/%49nternal/v1/notices',
  '/messenger/api/inte%72nal/v1/notices',
  '/messenger/api/internal/v1/%6Eotices',
  // 이중 인코딩 그대로
  '/messenger/api/%2569nternal',
  '/messenger/api/%2569nternal/v1/notices',
  '/messenger/api/%25%36%39nternal/v1/notices',
  // 구분자 속임수
  '/messenger/api%2Finternal/v1/notices',
  '/messenger/api%2finternal/v1/notices',
  '/messenger/api/internal%2Fv1%2Fnotices',
  '/messenger%2Fapi%2Finternal/v1/notices',
  '/messenger/api%5Cinternal/v1/notices',
  '/messenger/api/%2e/internal/v1/notices',
  '/messenger/api/%2e%2e/api/internal/v1/notices',
  // 접두사를 인코딩해 세션 확인 훅을 비켜 가기
  '/messenger/%61pi/internal/v1/notices',
  '/%6Dessenger/api/internal/v1/notices',
  '/messenger/%2561pi/internal/v1/notices',
  '/%69nternal/v1/notices',
];

describe('인코딩한 경로는 내부 라우트에 닿지 않는다', () => {
  it('시험 장치 확인: 인코딩 없는 주소는 흉내 라우트에 닿는다(실제로는 Caddy 가 404, M5b 는 자체 인증 필요)', async () => {
    const { app, hits } = await makeWithInternal();
    const res = await raw(app, 'POST', '/messenger/api/internal/v1/notices', DESK);
    expect(res.status).toBe(200);
    expect(hits).toHaveLength(1);
  });

  for (const target of ENCODED_INTERNAL) {
    it(`${target} → 404, 내부 처리기 안 불림`, async () => {
      const { app, hits } = await makeWithInternal();
      for (const method of ['GET', 'POST']) {
        for (const headers of [{}, DESK]) {
          const res = await raw(app, method, target, headers);
          expect(res.status, `${method} ${target}`).toBe(404);
          expect(JSON.parse(res.body)).toMatchObject({ error: 'not_found' });
        }
      }
      expect(hits).toEqual([]);
    });
  }
});

describe('인코딩한 접두사로 세션 확인 훅을 비켜 가지 못한다', () => {
  it.each(['/messenger/%61pi/me', '/%6Dessenger/api/me', '/messenger/%61pi/display/queue', '/messenger/api/%6De', '/messenger/api/%68ealth'])(
    '%s → 404 (예전: 훅을 건너뛰어 500/403)',
    async (target) => {
      const app = await makeApp();
      await app.listen({ port: 0, host: '127.0.0.1' });
      apps.push(app);
      for (const headers of [{}, DESK]) expect((await raw(app, 'GET', target, headers)).status).toBe(404);
    },
  );

  it('정상 주소는 그대로 동작한다', async () => {
    const app = await makeApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    apps.push(app);
    expect((await raw(app, 'GET', '/messenger/api/health')).status).toBe(200);
    expect((await raw(app, 'GET', '/messenger/api/me', DESK)).status).toBe(200);
    expect((await raw(app, 'GET', '/messenger/api/me?x=%2569nternal%2F', DESK)).status).toBe(200); // 질의 문자열은 상관없음
    expect((await raw(app, 'GET', '/messenger/api/me')).status).toBe(403);
  });

  it('입구 검사가 없더라도 훅은 라우터가 고른 라우트(풀어 읽은 경로)로 API 여부를 판단한다', async () => {
    const verifier = fakeVerifier();
    const app = Fastify();
    registerAuthHook(app, { apiPrefix: '/messenger/api', verifier, loginUrl: '/' });
    let reached = 0;
    app.get('/messenger/api/me', async () => ({ reached: ++reached }));
    await app.listen({ port: 0, host: '127.0.0.1' });
    apps.push(app as unknown as App);
    for (const target of ['/messenger/%61pi/me', '/%6Dessenger/api/me']) {
      expect((await raw(app as unknown as App, 'GET', target)).status).toBe(403); // unregistered_device — 훅이 돌았다
    }
    expect(reached).toBe(0);
  });
});

describe('hasAmbiguousEncoding', () => {
  it.each([
    ['/messenger/api/%69nternal', true],
    ['/messenger/api/%2569nternal', true],
    ['/messenger/api%2Fx', true],
    ['/messenger/api%5cx', true],
    ['/messenger/api/%7Ex', true],
    ['/messenger/api/me', false],
    ['/messenger/c/%EA%B0%80', false], // 한글은 인코딩이 정상
    ['/messenger/api/me?q=%25%69%2F', false], // 질의 문자열은 보지 않음
    ['/messenger/a%20b', false],
  ] as const)('%s → %s', (url, want) => {
    expect(hasAmbiguousEncoding(url)).toBe(want);
  });
});
