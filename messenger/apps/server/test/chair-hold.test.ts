// 체어 '진료 중 · 정리 금지' 표시(원장님 2026-11-02 14:43). 데이터는 모두 가짜.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { ChatHub } from '../src/chat/hub.js';
import { ChairHoldStore } from '../src/hold/store.js';
import { TodoStore } from '../src/todo/store.js';
import { currentPatient } from '../src/routes/hold.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const chair3 = cookie(null, DEVICE.chair3);
const chair1 = cookie(null, DEVICE.chair1); // 위치 '1번'(체어 이름)
const owner = cookie('tokenOwner0000000000');
const desk = cookie('tokenDeskA0000000000');
const tv = cookie(null, DEVICE.tv);
const H = '/messenger/api/holds';
const T = '/messenger/api/todo';
const u = (c: string) => `${H}/${encodeURIComponent(c)}`;

async function setup(now = () => Date.parse('2026-11-02T05:00:00Z')) {
  const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };
  const holds = new ChairHoldStore(now);
  const todo = new TodoStore({ settings: { chairs: ['1번', '3번', '수술실'] } });
  const a = await buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo, holds });
  const list = async (h = chair3) => (await a.inject({ method: 'GET', url: H, headers: h })).json();
  return { a, holds, list, todo };
}

describe('체어 정리 금지 표시', () => {
  it('켜면 모든 PC 가 보고, 다시 눌러도 처음 시각 그대로, 끄면 사라진다', async () => {
    const { a, list } = await setup();
    await a.inject({ method: 'PUT', url: `${T}/settings`, headers: owner, payload: { deviceKinds: { 'dev-chair3': '체어' } } });
    const r = await a.inject({ method: 'PUT', url: u('3번'), headers: chair3 });
    expect(r.statusCode).toBe(200);
    expect(r.json().hold).toEqual({ chair: '3번', since: '2026-11-02T05:00:00.000Z' });
    expect((await a.inject({ method: 'PUT', url: u('3번'), headers: chair3 })).json().hold.since).toBe('2026-11-02T05:00:00.000Z');
    for (const h of [chair3, owner, desk]) expect((await list(h)).holds).toEqual([{ chair: '3번', since: '2026-11-02T05:00:00.000Z' }]);
    expect((await list(chair3)).canSet).toBe(true);
    expect((await list(desk)).canSet).toBe(false);
    // 원장 PC 도 끌 수 있다
    expect((await a.inject({ method: 'DELETE', url: u('3번'), headers: owner })).json().holds).toEqual([]);
    expect((await list()).holds).toEqual([]);
  });

  it('데스크·기공사 PC 는 못 바꾸고, 대기실 TV 는 못 본다, 설정에 없는 체어는 400', async () => {
    const { a } = await setup();
    expect((await a.inject({ method: 'PUT', url: u('3번'), headers: desk })).statusCode).toBe(403);
    expect((await a.inject({ method: 'GET', url: H, headers: tv })).statusCode).toBeGreaterThanOrEqual(401);
    expect((await a.inject({ method: 'PUT', url: u('9번'), headers: chair3 })).statusCode).toBe(400);
    await a.inject({ method: 'PUT', url: `${T}/settings`, headers: owner, payload: { deviceKinds: { 'dev-chair3': '기공사' } } });
    expect((await a.inject({ method: 'PUT', url: u('3번'), headers: chair3 })).statusCode).toBe(403);
  });

  it('바뀌면 실시간 연결에 hold.changed 를 보낸다(바뀌지 않으면 안 보냄)', async () => {
    const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };
    const hub = new ChatHub();
    const got: unknown[] = [];
    hub.add({ viewer: { mode: 'place', deviceId: 'x', placeLabel: 'x', person: null }, channelIds: new Set(), send: (d) => got.push(d) });
    const a = await buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo: new TodoStore({ settings: { chairs: ['3번'] } }), chat: { hub } as never });
    await a.inject({ method: 'PUT', url: u('3번'), headers: chair3 });
    await a.inject({ method: 'PUT', url: u('3번'), headers: chair3 });
    await a.inject({ method: 'DELETE', url: u('3번'), headers: chair3 });
    await a.inject({ method: 'DELETE', url: u('3번'), headers: chair3 });
    expect(got.filter((d) => (d as { type: string }).type === 'hold.changed')).toHaveLength(2);
  });

  it('자정(Asia/Seoul)이 지나면 지워진다', () => {
    let now = Date.parse('2026-11-02T14:50:00Z'); // 23:50 KST
    const s = new ChairHoldStore(() => now);
    s.set('1번');
    now = Date.parse('2026-11-02T14:59:00Z');
    expect(s.list()).toHaveLength(1);
    now = Date.parse('2026-11-02T15:01:00Z'); // 다음 날 00:01 KST
    expect(s.purgeIfNewDay()).toBe(1);
    expect(s.list()).toEqual([]);
  });

  it('그 체어 동선의 첫 접수 환자 이름·메모를 켤 때 담아 모든 PC 에 보인다(가짜 이름)', async () => {
    const { a, todo, list } = await setup();
    const p1 = todo.addReception({ patientName: '홍길동', note: '2차프렙 스캔', deviceId: null });
    const p2 = todo.addReception({ patientName: '김철수', note: '', deviceId: null });
    todo.assignReception(p1.id, { chair: '3번', doctorStaffId: null, deviceId: null });
    todo.assignReception(p2.id, { chair: '1번', doctorStaffId: null, deviceId: null });
    todo.addRound({ chair: '수술실', text: '임플란트', doctorStaffId: null }); // 접수 연결 없음
    expect((await a.inject({ method: 'PUT', url: u('3번'), headers: chair3 })).json().hold).toEqual({ chair: '3번', since: '2026-11-02T05:00:00.000Z', patientName: '홍길동', note: '2차프렙 스캔' });
    await a.inject({ method: 'PUT', url: u('1번'), headers: owner });
    await a.inject({ method: 'PUT', url: u('수술실'), headers: owner });
    const hs = (await list(desk)).holds;
    expect(hs.find((h: { chair: string }) => h.chair === '1번')).toMatchObject({ patientName: '김철수', note: '' });
    expect(hs.find((h: { chair: string }) => h.chair === '수술실')).toEqual({ chair: '수술실', since: '2026-11-02T05:00:00.000Z' });
  });

  it('currentPatient: 끝난 줄·연결 없는 줄은 건너뛰고 동선 순서상 첫 줄', () => {
    const base = { text: '', done: false, createdAt: '', doctorStaffId: null };
    const rounds = [
      { ...base, id: 'a', chair: '3번', text: '스캔', receptionId: 'r0', patientName: '이영희', done: true },
      { ...base, id: 'b', chair: '3번', text: '체크' },
      { ...base, id: 'c', chair: '3번', text: '접수', receptionId: 'r1', patientName: '홍길동' },
      { ...base, id: 'd', chair: '3번', text: '세팅', receptionId: 'r2', patientName: '김철수' },
    ];
    expect(currentPatient(rounds, '3번')).toEqual({ patientName: '홍길동', note: '' });
    expect(currentPatient(rounds, '1번')).toBeNull();
    const s = new ChairHoldStore(() => 0);
    s.set('3번');
    expect(s.set('3번', { patientName: '홍길동', note: '' }).changed).toBe(true);
    expect(s.set('3번', { patientName: '김철수', note: '' }).hold.patientName).toBe('홍길동');
  });

  it('위치가 체어 이름인 station 은 처음부터 체어 PC, 자기 체어만 켜고 끔(원장님 2026-11-02 19:18)', async () => {
    const { a, list } = await setup();
    expect((await a.inject({ method: 'GET', url: `${T}/kind`, headers: chair1 })).json().kind).toBe('체어');
    expect((await a.inject({ method: 'GET', url: `${T}/kind`, headers: chair3 })).json().kind).toBe('진료실'); // '체어 3' 은 설정 체어 이름 아님
    expect(await list(chair1)).toMatchObject({ canSet: true, myChair: '1번' });
    expect((await list(chair3)).myChair).toBeNull();
    expect((await a.inject({ method: 'PUT', url: u('3번'), headers: chair1 })).statusCode).toBe(403);
    expect((await a.inject({ method: 'PUT', url: u('1번'), headers: chair1 })).statusCode).toBe(200);
    // 진료실 PC 는 아무 체어나 해제
    expect((await a.inject({ method: 'DELETE', url: u('1번'), headers: chair3 })).json().holds).toEqual([]);
    // 원장 설정이 이긴다
    await a.inject({ method: 'PUT', url: `${T}/settings`, headers: owner, payload: { deviceKinds: { 'dev-chair1': '진료실' } } });
    expect((await a.inject({ method: 'GET', url: `${T}/kind`, headers: chair1 })).json().kind).toBe('진료실');
    expect((await list(chair1)).myChair).toBeNull();
    expect((await a.inject({ method: 'PUT', url: u('3번'), headers: chair1 })).statusCode).toBe(200);
  });
});
