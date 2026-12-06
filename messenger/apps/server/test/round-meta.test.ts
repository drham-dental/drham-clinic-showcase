// 동선 대기중·사유·담당 어시·귀가(원장님 2026-11-03). 환자·직원 이름은 모두 가짜.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { RoundMetaStore, DEFAULT_WAIT_REASONS, type ReasonPersist } from '../src/todo/round-meta.js';
import { TodoStore } from '../src/todo/store.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const chair3 = cookie(null, DEVICE.chair3);
const desk = cookie('tokenDeskA0000000000');
const T = '/messenger/api/todo';
const R = '/messenger/api/reception';
const STAFF = { staffId: '00000000-0000-4000-8000-00000000b001', name: '박보조' };

async function setup(opts: { persist?: ReasonPersist; now?: () => number } = {}) {
  const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };
  const roundMeta = new RoundMetaStore({ persist: opts.persist ?? null, ...(opts.now ? { now: opts.now } : {}) });
  const a = await buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo: new TodoStore(), roundMeta });
  const post = (url: string, payload: Record<string, unknown>) => a.inject({ method: 'POST', url, headers: chair3, payload });
  const rounds = async () => (await a.inject({ method: 'GET', url: `${T}/rounds`, headers: chair3 })).json().items as Record<string, unknown>[];
  const add = async (text: string) => (await post(`${T}/rounds`, { chair: '1번', text })).json().item.id as string;
  return { a, post, rounds, add, roundMeta };
}

describe('대기중 + 사유', () => {
  it('대기 켜기·사유 표시·끄기, 직접 적은 사유는 다음에 목록에', async () => {
    const { a, post, rounds, add } = await setup();
    const id = await add('체크');
    expect((await rounds())[0]).toMatchObject({ waiting: false, waitReason: null, assistant: null });
    expect((await post(`${T}/rounds/${id}/wait`, { waiting: true, reason: '약국 다녀오시는 중' })).statusCode).toBe(200);
    expect((await rounds())[0]).toMatchObject({ waiting: true, waitReason: '약국 다녀오시는 중' });
    await post(`${T}/rounds/${id}/wait`, { waiting: true, reason: '  사진 촬영  대기 ' });
    expect((await rounds())[0]).toMatchObject({ waitReason: '사진 촬영 대기' });
    const r = (await a.inject({ method: 'GET', url: `${T}/wait-reasons`, headers: chair3 })).json();
    expect(r.reasons).toEqual([...DEFAULT_WAIT_REASONS, '사진 촬영 대기']);
    await post(`${T}/rounds/${id}/wait`, { waiting: false });
    expect((await rounds())[0]).toMatchObject({ waiting: false, waitReason: null });
    // 사유 없이도 대기
    await post(`${T}/rounds/${id}/wait`, { waiting: true });
    expect((await rounds())[0]).toMatchObject({ waiting: true, waitReason: null });
    // 규칙
    expect((await post(`${T}/rounds/${id}/wait`, { waiting: true, reason: '가'.repeat(21) })).statusCode).toBe(400);
    expect((await post(`${T}/rounds/${id}/wait`, { waiting: true, reason: 'a\nb' })).statusCode).toBe(400);
    expect((await post(`${T}/rounds/00000000-0000-4000-8000-000000000000/wait`, { waiting: true })).statusCode).toBe(404);
    // 배운 사유 지우기(기본은 못 지움)
    const d = (await a.inject({ method: 'DELETE', url: `${T}/wait-reasons/${encodeURIComponent('사진 촬영 대기')}`, headers: chair3 })).json();
    expect(d.reasons).toEqual([...DEFAULT_WAIT_REASONS]);
  });

  it('끝난(V) 줄은 대기로 못 바꾸고, V 하면 대기 표시가 사라진다', async () => {
    const { post, rounds, add } = await setup();
    const id = await add('체크');
    await post(`${T}/rounds/${id}/wait`, { waiting: true, reason: '대기실' });
    await post(`${T}/rounds/${id}/done`, { done: true });
    expect((await rounds())[0]).toMatchObject({ done: true, waiting: false, waitReason: null });
    expect((await post(`${T}/rounds/${id}/wait`, { waiting: true })).statusCode).toBe(409);
  });

  it('사유 목록 저장소가 있으면 거기에 저장·읽기', async () => {
    let saved: string[] | null = ['예전 사유'];
    const persist = { loadWaitReasons: async () => saved, saveWaitReasons: async (l: string[]) => ((saved = l), true) };
    const { a, post, add } = await setup({ persist });
    const id = await add('체크');
    await post(`${T}/rounds/${id}/wait`, { waiting: true, reason: '새 사유' });
    expect(saved).toEqual(['새 사유', '예전 사유']);
    expect((await a.inject({ method: 'GET', url: `${T}/wait-reasons`, headers: chair3 })).json().reasons).toEqual([...DEFAULT_WAIT_REASONS, '새 사유', '예전 사유']);
  });

  it('저장소가 실패해도(포털 키 없음) 메모리로 동작', async () => {
    const persist = { loadWaitReasons: async () => { throw new Error('x'); }, saveWaitReasons: async () => false };
    const { a, post, add } = await setup({ persist });
    const id = await add('체크');
    expect((await post(`${T}/rounds/${id}/wait`, { waiting: true, reason: '새 사유' })).statusCode).toBe(200);
    expect((await a.inject({ method: 'GET', url: `${T}/wait-reasons`, headers: chair3 })).json().reasons).toContain('새 사유');
  });
});

describe('귀가', () => {
  it('끝난 줄만 귀가 → 목록에서 숨김(줄은 남음), 되돌리기', async () => {
    const { post, rounds, add, a } = await setup();
    const id = await add('체크');
    expect((await post(`${T}/rounds/${id}/home`, { home: true })).statusCode).toBe(409);
    await post(`${T}/rounds/${id}/done`, { done: true });
    const r = await post(`${T}/rounds/${id}/home`, { home: true });
    expect(r.json().items).toEqual([]);
    expect(await rounds()).toEqual([]);
    expect((await a.inject({ method: 'POST', url: `${T}/rounds/${id}/home`, headers: chair3, payload: { home: false } })).statusCode).toBe(200);
    expect((await rounds()).map((x) => x.id)).toEqual([id]);
  });

  it('자정이 지나면 상태가 지워진다', async () => {
    let t = Date.parse('2026-11-03T05:00:00Z');
    const m = new RoundMetaStore({ now: () => t });
    m.setWaiting('x', true, '대기실');
    expect(m.get('x').waiting).toBe(true);
    t += 24 * 3600_000;
    expect(m.get('x').waiting).toBe(false);
  });
});

describe('담당 어시', () => {
  it('체어 배정 때 함께 저장 → 카드에 보임, 나중에 바꾸기·빼기', async () => {
    const { a, rounds, post } = await setup();
    const p = (await a.inject({ method: 'POST', url: R, headers: desk, payload: { patientName: '홍길동', note: '체크' } })).json().item;
    const r = await post(`${R}/${p.id}/assign`, { chair: '3번', assistant: STAFF });
    expect(r.statusCode).toBe(201);
    expect(r.json().item).toMatchObject({ patientName: '홍길동', assistant: STAFF });
    const id = (await rounds())[0]!.id as string;
    expect((await rounds())[0]).toMatchObject({ assistant: STAFF });
    await post(`${T}/rounds/${id}/assistant`, { assistant: { staffId: STAFF.staffId, name: '최보조' } });
    expect((await rounds())[0]).toMatchObject({ assistant: { name: '최보조' } });
    await post(`${T}/rounds/${id}/assistant`, { assistant: null });
    expect((await rounds())[0]).toMatchObject({ assistant: null });
    expect((await post(`${T}/rounds/${id}/assistant`, { assistant: { staffId: 'x', name: '가' } })).statusCode).toBe(400);
  });

  it('건너뛰기: 어시 없이도 배정', async () => {
    const { a, post } = await setup();
    const p = (await a.inject({ method: 'POST', url: R, headers: desk, payload: { patientName: '홍길동', note: '' } })).json().item;
    expect((await post(`${R}/${p.id}/assign`, { chair: '3번' })).json().item).toMatchObject({ assistant: null });
  });

  it('뺄 사람: 서버 설정(env) + 원장이 고른 목록, 원장만 바꿈', async () => {
    const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' }, assistantExclude: [STAFF.staffId] };
    const a = await buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo: new TodoStore() });
    const owner = cookie('tokenOwner0000000000');
    const OTHER = '00000000-0000-4000-8000-00000000b002';
    expect((await a.inject({ method: 'GET', url: `${T}/assistants`, headers: chair3 })).json()).toEqual({ exclude: [STAFF.staffId], fixed: [STAFF.staffId], chosen: [], editable: true });
    expect((await a.inject({ method: 'PUT', url: `${T}/assistants/exclude`, headers: chair3, payload: { staffIds: [OTHER] } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'PUT', url: `${T}/assistants/exclude`, headers: owner, payload: { staffIds: ['x'] } })).statusCode).toBe(400);
    const r = await a.inject({ method: 'PUT', url: `${T}/assistants/exclude`, headers: owner, payload: { staffIds: [OTHER.toUpperCase()] } });
    expect(r.json()).toMatchObject({ exclude: [STAFF.staffId, OTHER], chosen: [OTHER] });
  });

  it('줄 내용 고치기: 모든 PC, 빈칸·없는 줄 거절', async () => {
    const { post, rounds, add } = await setup();
    const id = await add('체크');
    const r = await post(`${T}/rounds/${id}/text`, { text: '  임시   접착 ' });
    expect(r.statusCode).toBe(200);
    expect((await rounds())[0]).toMatchObject({ text: '임시 접착' });
    expect((await post(`${T}/rounds/${id}/text`, { text: ' ' })).statusCode).toBe(400);
    expect((await post(`${T}/rounds/00000000-0000-4000-8000-000000000000/text`, { text: 'a' })).statusCode).toBe(404);
  });
});

