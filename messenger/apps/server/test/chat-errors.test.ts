// 대화 API 오류 처리: DB 제약 거절(check_violation, 23514)은 500 이 아니라 409. 가짜 저장소로(DB 없음). 값은 가짜.
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ChatHub } from '../src/chat/hub.js';
import type { ChatStore } from '../src/chat/store.js';
import { cookie, fakeVerifier } from './helpers/fake-app.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

async function appWith(store: Partial<ChatStore>) {
  const app = await buildApp({
    config: { env: 'test', logLevel: 'silent', webDistDir: '/nonexistent-web-dist', devTools: false, session: { loginUrl: '/' } },
    checkDb: async () => {},
    verifier: fakeVerifier(),
    readDisplayQueue: async () => [],
    chat: { store: store as ChatStore, hub: new ChatHub() },
  });
  apps.push(app);
  return app;
}

const MSG = '01900000-0000-7000-8000-0000000000e1';

describe('DB 제약 거절 → 409', () => {
  it('지우기 중 트리거가 거절(check_violation)하면 409 conflict', async () => {
    const pgError = Object.assign(new Error('메시지는 고칠 수 없고 지우기(본문 지움)만 됩니다.'), { code: '23514' });
    const app = await appWith({ remove: async () => Promise.reject(pgError) });
    const res = await app.inject({ method: 'DELETE', url: `/messenger/api/messages/${MSG}`, headers: cookie('tokenDeskA0000000000') });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'conflict' });
    expect(res.body).not.toContain('지우기(본문 지움)만 됩니다'); // DB 문구를 그대로 내보내지 않음
  });

  it('그 밖의 DB 오류는 500 server_error', async () => {
    const app = await appWith({ remove: async () => Promise.reject(Object.assign(new Error('연결 끊김'), { code: '08006' })) });
    const res = await app.inject({ method: 'DELETE', url: `/messenger/api/messages/${MSG}`, headers: cookie('tokenDeskA0000000000') });
    expect(res.statusCode).toBe(500);
  });
});
