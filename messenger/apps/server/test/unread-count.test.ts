// GET /messenger/api/unread-count. 숫자는 가짜 배지 합. 이름·본문은 응답에 없다.
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ChatHub } from '../src/chat/hub.js';
import type { ChatStore, ConversationView } from '../src/chat/store.js';
import { unreadTotal } from '../src/routes/chat.js';
import { cookie, DEVICE, fakeVerifier } from './helpers/fake-app.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

const row = (unread: number, title: string): ConversationView => ({
  id: `c-${unread}-${title}`,
  kind: 'channel',
  title,
  channel: null,
  peer: null,
  lastMessage: { senderLabel: '김테스트', preview: '이샘플 본문', createdAt: '2026-11-15T00:00:00.000Z', deleted: false },
  unread,
});

async function appWith(list: () => Promise<ConversationView[]>) {
  const app = await buildApp({
    config: { env: 'test', logLevel: 'silent', webDistDir: '/nonexistent-web-dist', devTools: false, session: { loginUrl: '/' } },
    checkDb: async () => {},
    verifier: fakeVerifier(),
    readDisplayQueue: async () => [],
    chat: { store: { list } as unknown as ChatStore, hub: new ChatHub() },
  });
  apps.push(app);
  return app;
}

describe('unreadTotal', () => {
  it('배지 수를 더한다', () => {
    expect(unreadTotal([{ unread: 2 }, { unread: 0 }, { unread: 5 }])).toBe(7);
    expect(unreadTotal([])).toBe(0);
  });
});

describe('GET /messenger/api/unread-count', () => {
  it('지금 세션이 보는 안 읽은 합만 주고, Cache-Control 은 no-store', async () => {
    const app = await appWith(async () => [row(2, '진료실 전체'), row(0, '데스크'), row(5, '기공실')]);
    const res = await app.inject({ method: 'GET', url: '/messenger/api/unread-count', headers: cookie('tokenDeskA0000000000') });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ count: 7 });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).not.toContain('김테스트');
    expect(res.body).not.toContain('이샘플');
    expect(res.body).not.toContain('진료실');
  });

  it('보이는 대화가 없으면 0', async () => {
    const app = await appWith(async () => []);
    const res = await app.inject({ method: 'GET', url: '/messenger/api/unread-count', headers: cookie('tokenOwner0000000000') });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ count: 0 });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('세션 쿠키가 없으면 401 이고 목록을 읽지 않는다', async () => {
    let called = false;
    const app = await appWith(async () => {
      called = true;
      return [row(3, '비밀')];
    });
    const res = await app.inject({ method: 'GET', url: '/messenger/api/unread-count', headers: cookie(null, DEVICE.desk) });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('login_required');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).not.toContain('count');
    expect(called).toBe(false);
  });
});
