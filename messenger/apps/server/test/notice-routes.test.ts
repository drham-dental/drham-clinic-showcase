// M3 공지 API — 요청 검사·권한·오류 처리·실시간 알림. 가짜 저장소로(DB 없음, 실DB 시험은 db/test/notice.test.ts). 값은 모두 가짜.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { ChatHub } from '../src/chat/hub.js';
import type { ChatStore } from '../src/chat/store.js';
import type { NoticeStore, NoticeView } from '../src/notice/store.js';
import { cookie, DEVICE, fakeVerifier } from './helpers/fake-app.js';

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
});

const N = '01900000-0000-7000-8000-0000000000f1';
const view: NoticeView = {
  id: N, title: '가짜 공지', body: '내용', pinned: false, authorLabel: '데스크 직원 A', createdAt: new Date().toISOString(),
  archivedAt: null, replacesId: null, ackedHereAt: null, acks: { acked: 1, total: 14 },
};

async function appWith(notices: Partial<NoticeStore>, hub = new ChatHub()) {
  const app = await buildApp({
    config: { env: 'test', logLevel: 'silent', webDistDir: '/nonexistent-web-dist', devTools: false, session: { loginUrl: '/' } },
    checkDb: async () => {},
    verifier: fakeVerifier(),
    readDisplayQueue: async () => [],
    chat: { store: {} as ChatStore, hub, notices: notices as NoticeStore },
  });
  apps.push(app);
  return app;
}

const post = (app: Awaited<ReturnType<typeof appWith>>, body: unknown, who = cookie('tokenDeskA0000000000')) =>
  app.inject({ method: 'POST', url: '/messenger/api/notices', headers: { ...who, 'content-type': 'application/json' }, payload: JSON.stringify(body) });

describe('공지 올리기 — 요청 검사', () => {
  it('제목·내용이 비었거나 길면 400(저장소까지 가지 않음)', async () => {
    const store = { post: vi.fn() };
    const app = await appWith(store);
    expect((await post(app, { title: '  ', body: '내용' })).json().error).toBe('empty_title');
    expect((await post(app, { title: '가'.repeat(41), body: '내용' })).json()).toMatchObject({ error: 'title_too_long', max: 40, length: 41 });
    expect((await post(app, { title: '제목', body: ' \n ' })).json().error).toBe('empty_body');
    expect((await post(app, { title: '제목', body: '가'.repeat(1001) })).json()).toMatchObject({ error: 'too_long', max: 1000 });
    expect((await post(app, { title: 1, body: '내용' })).statusCode).toBe(400);
    expect(store.post).not.toHaveBeenCalled();
  });

  it('제목·내용 1000자(이모지도 한 글자)까지는 저장소로, 제목 앞뒤 공백은 지운다', async () => {
    const store = { post: vi.fn(async () => ({ notice: view, created: true, replaced: null })) };
    const app = await appWith(store);
    const res = await post(app, { title: '  휴진 안내  ', body: '가'.repeat(999) + '😀', pinned: true });
    expect(res.statusCode).toBe(201);
    expect(store.post).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ title: '휴진 안내', pinned: true, sensitiveConfirmed: false }));
  });

  it('전화·주민번호 형태(제목 포함)는 422 로 먼저 확인, 확인하고 보내면 기록 표시', async () => {
    const store = { post: vi.fn(async () => ({ notice: view, created: true, replaced: null })) };
    const app = await appWith(store);
    const first = await post(app, { title: '010-1234-5678 로 연락', body: '보호자 연락' });
    expect(first.statusCode).toBe(422);
    expect(first.json()).toMatchObject({ error: 'sensitive_pattern', kinds: ['phone'] });
    expect(store.post).not.toHaveBeenCalled();
    expect((await post(app, { title: '010-1234-5678 로 연락', body: '보호자 연락', confirmSensitive: true })).statusCode).toBe(201);
    expect(store.post).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ sensitiveConfirmed: true }));
  });

  it('같은 clientId 로 다시 오면 200(새로 만들지 않음), 알림도 보내지 않음', async () => {
    const hub = new ChatHub();
    const sent: unknown[] = [];
    hub.add({ viewer: {} as never, channelIds: new Set(), send: (d) => sent.push(d) });
    const app = await appWith({ post: async () => ({ notice: view, created: false, replaced: null }) }, hub);
    expect((await post(app, { title: '제목', body: '내용', clientId: '01900000-0000-7000-8000-0000000c1d02' })).statusCode).toBe(200);
    expect(sent).toHaveLength(0);
  });
});

describe('실시간 알림 — 모든 연결에 notice.changed', () => {
  it('올리면서 옛 공지를 내리면 두 공지 모두 알린다, 확인은 처음 한 번만 알린다', async () => {
    const hub = new ChatHub();
    const sent: unknown[] = [];
    hub.add({ viewer: {} as never, channelIds: new Set(), send: (d) => sent.push(d) });
    const OLD = '01900000-0000-7000-8000-0000000000f0';
    let acked = false;
    const app = await appWith(
      {
        post: async () => ({ notice: view, created: true, replaced: OLD }),
        ack: async () => {
          const created = !acked;
          acked = true;
          return { notice: view, created };
        },
      },
      hub,
    );
    await post(app, { title: '새 안내', body: '바뀐 내용', replacesId: OLD });
    expect(sent).toEqual([{ type: 'notice.changed', noticeId: N }, { type: 'notice.changed', noticeId: OLD }]);
    sent.length = 0;
    const ack = () => app.inject({ method: 'POST', url: `/messenger/api/notices/${N}/ack`, headers: cookie(null, DEVICE.chair3) });
    expect((await ack()).statusCode).toBe(200);
    expect((await ack()).statusCode).toBe(200);
    expect(sent).toEqual([{ type: 'notice.changed', noticeId: N }]);
  });
});

describe('오류 처리·막기', () => {
  it('DB 가 고치기를 거절(23514)하면 409 — DB 문구는 내보내지 않음', async () => {
    const pgError = Object.assign(new Error('공지는 고칠 수 없습니다(DB 문구).'), { code: '23514' });
    const app = await appWith({ setPinned: async () => Promise.reject(pgError) });
    const res = await app.inject({
      method: 'POST', url: `/messenger/api/notices/${N}/pin`,
      headers: { ...cookie('tokenDeskA0000000000'), 'content-type': 'application/json' }, payload: JSON.stringify({ pinned: true }),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'conflict' });
    expect(res.body).not.toContain('DB 문구');
  });

  it('id 가 UUID 가 아니면 400, pin 은 pinned(참·거짓)가 꼭 있어야 함', async () => {
    const app = await appWith({ setPinned: vi.fn() });
    expect((await app.inject({ method: 'POST', url: '/messenger/api/notices/abc/ack', headers: cookie('tokenDeskA0000000000') })).statusCode).toBe(400);
    const res = await app.inject({
      method: 'POST', url: `/messenger/api/notices/${N}/pin`,
      headers: { ...cookie('tokenDeskA0000000000'), 'content-type': 'application/json' }, payload: JSON.stringify({ pinned: 'yes' }),
    });
    expect(res.statusCode).toBe(400);
  });

  it('대기실 TV 는 공지 API 를 쓸 수 없다(훅 허용 목록 밖, 403)', async () => {
    const app = await appWith({ list: vi.fn() });
    const res = await app.inject({ url: '/messenger/api/notices', headers: cookie(null, DEVICE.tv) });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('display_read_only');
  });

  it('다른 사이트에서 보낸 공지 올리기는 403(cross_origin)', async () => {
    const store = { post: vi.fn() };
    const app = await appWith(store);
    const res = await app.inject({
      method: 'POST', url: '/messenger/api/notices',
      headers: { ...cookie('tokenDeskA0000000000'), 'content-type': 'application/json', origin: 'https://evil.example', host: 'localhost' },
      payload: JSON.stringify({ title: '제목', body: '내용' }),
    });
    expect(res.statusCode).toBe(403);
    expect(store.post).not.toHaveBeenCalled();
  });
});
