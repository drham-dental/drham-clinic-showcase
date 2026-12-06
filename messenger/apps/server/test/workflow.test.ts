// 연결 할 일. 이름·자리는 가짜. 한 업무는 카드 하나.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { doneLabel, TodoStore } from '../src/todo/store.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };
async function app(store = new TodoStore()) {
  return buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo: store });
}
const desk = cookie('tokenDeskA0000000000');
const owner = cookie('tokenOwner0000000000');

type Card = { id: string; text: string; target: string; done: boolean; chain?: { steps: { title: string; state: string; note: string }[] } };

describe('완료 표시', () => {
  it('해주세요·하기는 완료로, 나머지는 ·완료', () => {
    expect(doneLabel('재료 주문해주세요')).toBe('재료 주문 완료');
    expect(doneLabel('주문하기')).toBe('주문 완료');
    expect(doneLabel('야간 소독기 점검')).toBe('야간 소독기 점검·완료');
  });
});

describe('연결 할 일', () => {
  it('체크하면 같은 카드의 차례만 넘어가고, 남의 차례는 거절한다', async () => {
    const a = await app();
    const made = await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '데스크', text: '임플란트 픽스처', workflowKey: 'supply-order' } });
    expect(made.statusCode).toBe(201);
    const first = made.json().task as Card;
    expect(first.target).toBe('원장');
    expect(first.text).toBe('임플란트 픽스처');
    expect(first.done).toBe(false);
    expect(first.chain?.steps.find((s) => s.state === 'now')?.title).toBe('주문하기');

    const early = await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${first.id}/done`, headers: desk, payload: { done: true } });
    expect(early.statusCode).toBe(403);

    const moved = await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${first.id}/done`, headers: owner, payload: { done: true, note: '오후에 주문' } });
    expect(moved.statusCode).toBe(200);
    const ownerList = (await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: owner })).json() as { received: Card[]; sent: Card[] };
    const still = [...ownerList.received, ...ownerList.sent].filter((t) => t.id === first.id);
    expect(still).toHaveLength(1);
    expect(still[0]?.done).toBe(false);
    expect(still[0]?.target).toBe('데스크');
    expect(still[0]?.chain?.steps.find((s) => s.title === '주문하기')).toMatchObject({ state: 'done', note: '오후에 주문' });

    const deskList = (await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: desk })).json() as { received: Card[] };
    expect(deskList.received.filter((t) => t.text === '임플란트 픽스처')).toHaveLength(1);
    const notMine = await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${first.id}/done`, headers: owner, payload: { done: true } });
    expect(notMine.statusCode).toBe(403);
    await a.close();
  });

  it('마지막 단계까지 끝나면 그 카드가 완료다', async () => {
    const a = await app();
    const first = (await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '데스크', text: '픽스처', workflowKey: 'supply-order' } })).json().task as Card;
    await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${first.id}/done`, headers: owner, payload: { done: true } });
    const last = await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${first.id}/done`, headers: desk, payload: { done: true, note: '수령함' } });
    expect(last.statusCode).toBe(200);
    const deskList = (await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: desk })).json() as { received: Card[]; sent: Card[] };
    const card = [...deskList.received, ...deskList.sent].find((t) => t.id === first.id);
    expect(card?.done).toBe(true);
    expect(card?.chain?.steps.filter((s) => s.state === 'now')).toHaveLength(0);
    expect(card?.chain?.steps.every((s) => s.state === 'done')).toBe(true);
    const back = await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${first.id}/done`, headers: owner, payload: { done: false } });
    expect(back.statusCode).toBe(409);
    await a.close();
  });

  it('표가 없으면 단계만 숨기고 일반 할 일은 된다', async () => {
    const a = await app(new TodoStore({ workflows: false }));
    const flows = await a.inject({ method: 'GET', url: '/messenger/api/todo/workflows', headers: desk });
    expect(flows.json()).toEqual({ available: false, items: [] });
    const blocked = await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '원장', text: '픽스처', workflowKey: 'supply-order' } });
    expect(blocked.statusCode).toBe(503);
    const plain = await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '원장', text: '진단서 서명' } });
    expect(plain.statusCode).toBe(201);
    expect(plain.json().task.chain).toBeUndefined();
    await a.close();
  });

  it('대기실 TV 는 연결 할 일을 못 본다', async () => {
    const a = await app();
    const res = await a.inject({ method: 'GET', url: '/messenger/api/todo/workflows', headers: cookie(null, DEVICE.tv) });
    expect(res.statusCode).toBe(403);
    await a.close();
  });
});
