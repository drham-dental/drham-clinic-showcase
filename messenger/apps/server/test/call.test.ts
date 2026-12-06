import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ChatHub } from '../src/chat/hub.js';
import { TodoStore } from '../src/todo/store.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };

describe('빠른 호출', () => {
  it('체어로 호출하면 모든 연결에 call.ring 이 간다', async () => {
    const hub = new ChatHub();
    const got: unknown[] = [];
    hub.add({
      viewer: { mode: 'place', deviceId: 'dev-chair3', placeLabel: '3번', person: null },
      channelIds: new Set(),
      send: (d) => got.push(d),
    });
    const todo = new TodoStore();
    const a = await buildApp({
      config,
      checkDb: async () => {},
      verifier: fakeVerifier(),
      readDisplayQueue: async () => FAKE_QUEUE,
      todo,
      chat: { store: { places: async () => [{ deviceId: 'dev-chair3', location: '3번', purpose: 'station' as const }] } as never, hub },
    });
    const desk = cookie('tokenDeskA0000000000');
    const r = await a.inject({ method: 'POST', url: '/messenger/api/calls', headers: desk, payload: { text: '와주세요', chair: '3번' } });
    expect(r.statusCode).toBe(201);
    expect(r.json().call).toMatchObject({ text: '와주세요', chair: '3번' });
    expect(got.some((x) => (x as { type: string }).type === 'call.ring')).toBe(true);
    expect((await a.inject({ method: 'POST', url: '/messenger/api/calls', headers: desk, payload: { text: 'x' } })).statusCode).toBe(400);
    await a.close();
  });
});
