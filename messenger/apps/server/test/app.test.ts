import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { makeApp } from './helpers/fake-app.js';

const apps: Awaited<ReturnType<typeof makeApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

async function make(opts: { checkDb?: () => Promise<void>; webDistDir?: string } = {}) {
  const app = await makeApp(opts);
  apps.push(app);
  return app;
}

describe('GET /messenger/api/health', () => {
  it('DB가 응답하면 200 ok', async () => {
    const res = await (await make()).inject('/messenger/api/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', service: 'messenger', checks: { db: 'ok' } });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('DB가 응답하지 않으면 503 과 db: down', async () => {
    const app = await make({ checkDb: async () => Promise.reject(new Error('연결 거부')) });
    const res = await app.inject('/messenger/api/health');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: 'error', checks: { db: 'down' } });
  });
});

describe('화면 주소', () => {
  const dist = mkdtempSync(path.join(tmpdir(), 'msg-web-'));
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>원내 메신저</title><div id="root"></div>');

  it('/ 와 /messenger 는 /messenger/ 로 보낸다', async () => {
    const app = await make({ webDistDir: dist });
    for (const url of ['/', '/messenger']) {
      const res = await app.inject(url);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/messenger/');
    }
  });

  it('/messenger/ 와 화면 안 주소는 index.html 을 준다', async () => {
    const app = await make({ webDistDir: dist });
    for (const url of ['/messenger/', '/messenger/channels/desk', '/messenger/settings']) {
      const res = await app.inject(url);
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('id="root"');
    }
  });

  it('없는 API 주소는 JSON 404 (세션이 있을 때)', async () => {
    const res = await (await make({ webDistDir: dist })).inject({ url: '/messenger/api/nope', headers: { cookie: 'dco_device=deviceDesk0000000000; dco_session=tokenDeskA0000000000' } });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: 'not_found' });
  });

  it('manifest 는 /messenger/manifest.webmanifest 로 application/manifest+json 이고 Service-Worker-Allowed 는 없다', async () => {
    writeFileSync(path.join(dist, 'manifest.webmanifest'), '{"scope":"/","start_url":"/messenger/","id":"/messenger/"}');
    const res = await (await make({ webDistDir: dist })).inject('/messenger/manifest.webmanifest');
    expect(res.statusCode).toBe(200);
    expect(String(res.headers['content-type'])).toContain('application/manifest+json');
    expect(res.headers['service-worker-allowed']).toBeUndefined();
    expect(res.json()).toMatchObject({ scope: '/', start_url: '/messenger/', id: '/messenger/' });
  });

  it('화면 빌드가 없어도 서버는 동작하고 안내 문구를 준다', async () => {
    const res = await (await make()).inject('/messenger/');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('메신저 서버는 동작 중');
  });
});
