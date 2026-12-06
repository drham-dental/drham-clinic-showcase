// 두 원장 동선(원장님 2026-10-31 21:04·21:19). 사람·자리·staff id 는 모두 가짜.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { TodoStore } from '../src/todo/store.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };
const KIM = '00000000-0000-4000-8000-00000000a002';
const chair3 = cookie(null, DEVICE.chair3);
const owner = cookie('tokenOwner0000000000');
const desk = cookie('tokenDeskA0000000000');
const U = '/messenger/api/todo';

async function setup(store = new TodoStore()) {
  const a = await buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo: store });
  const add = async (chair: string, text: string, doctorStaffId?: string | null) =>
    (await a.inject({ method: 'POST', url: `${U}/rounds`, headers: chair3, payload: { chair, text, doctorStaffId } })).json().item as { id: string; doctorStaffId: string | null };
  const cols = (items: { chair: string; doctorStaffId: string | null; done: boolean }[]) => ({
    primary: items.filter((i) => !i.done && i.doctorStaffId === null).map((i) => i.chair),
    second: items.filter((i) => !i.done && i.doctorStaffId === KIM).map((i) => i.chair),
  });
  return { a, add, cols };
}

describe('두 원장 동선', () => {
  it('2번째 원장·체어 기본 원장은 원장만 설정, 이 PC 기본 원장(myDoctor)', async () => {
    const { a } = await setup();
    expect((await a.inject({ method: 'PUT', url: `${U}/settings`, headers: desk, payload: { secondDoctorStaffId: KIM } })).statusCode).toBe(403);
    const put = (payload: object) => a.inject({ method: 'PUT', url: `${U}/settings`, headers: owner, payload });
    expect((await put({ chairDefaultDoctor: 'second' })).statusCode).toBe(400);
    expect((await put({ chairDefaultDoctor: { '6번': 'kim' } })).statusCode).toBe(400);
    expect((await put({ chairDefaultDoctor: { ' 6번': KIM } })).statusCode).toBe(400);
    expect((await put({ secondDoctorStaffId: 'fake-staff' })).statusCode).toBe(400);
    const r = await put({ secondDoctorStaffId: KIM, chairDefaultDoctor: { '6번': KIM, '1번': 'owner' } });
    expect(r.json().settings).toMatchObject({ secondDoctorStaffId: KIM, chairDefaultDoctor: { '6번': KIM, '1번': 'owner' } });
    const get = async (h: Record<string, string>) => (await a.inject({ method: 'GET', url: `${U}/settings`, headers: h })).json();
    // 기기 기본값은 대표원장. 체어별 기본 원장은 화면이 체어를 고를 때 쓴다
    expect((await get(chair3)).myDoctor).toBeNull();
    expect((await get(owner)).myDoctor).toBeNull();
    expect((await put({ secondDoctorStaffId: null })).json().settings.secondDoctorStaffId).toBeNull();
    await a.close();
  });

  it('원장 없이 추가 = 대표원장(null). 설정되지 않은 원장 id 는 400', async () => {
    const { a, add } = await setup();
    expect((await add('1번', '크라운 세팅')).doctorStaffId).toBeNull();
    expect((await a.inject({ method: 'POST', url: `${U}/rounds`, headers: chair3, payload: { text: 'x', doctorStaffId: KIM } })).statusCode).toBe(400);
    await a.inject({ method: 'PUT', url: `${U}/settings`, headers: owner, payload: { secondDoctorStaffId: KIM } });
    expect((await add('6번', '근관치료 2회차', KIM)).doctorStaffId).toBe(KIM);
    await a.close();
  });

  it('→ 다른 원장: 그 목록 맨 아래로, 되돌리기는 원래 원장·자리로. 순서 바꾸기는 같은 원장 목록 안에서', async () => {
    const { a, add, cols } = await setup();
    await a.inject({ method: 'PUT', url: `${U}/settings`, headers: owner, payload: { secondDoctorStaffId: KIM } });
    await add('3번', '2차프렙 스캔');
    const five = await add('5번', '마취 → 발치');
    await add('6번', '근관치료 2회차', KIM);
    await add('1번', '크라운 세팅');
    await add('2번', '레진 충전', KIM);
    let r = await a.inject({ method: 'POST', url: `${U}/rounds/${five.id}/doctor`, headers: desk, payload: { doctorStaffId: KIM } });
    expect(cols(r.json().items)).toEqual({ primary: ['3번', '1번'], second: ['6번', '2번', '5번'] });
    // 5초 되돌리기: 원래 원장(null) + 원래 자리(1)
    r = await a.inject({ method: 'POST', url: `${U}/rounds/${five.id}/doctor`, headers: desk, payload: { doctorStaffId: null, toIndex: 1 } });
    expect(cols(r.json().items)).toEqual({ primary: ['3번', '5번', '1번'], second: ['6번', '2번'] });
    // 대표원장 목록 안에서 맨 위로 — 김원장 목록은 그대로
    r = await a.inject({ method: 'POST', url: `${U}/rounds/${five.id}/move`, headers: desk, payload: { toIndex: 0 } });
    expect(cols(r.json().items)).toEqual({ primary: ['5번', '3번', '1번'], second: ['6번', '2번'] });
    expect((await a.inject({ method: 'POST', url: `${U}/rounds/${five.id}/doctor`, headers: desk, payload: { doctorStaffId: 'other' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: `${U}/rounds/nope/doctor`, headers: desk, payload: { doctorStaffId: KIM } })).statusCode).toBe(404);
    await a.close();
  });

  it('보낸 할 일은 보낸 기기로 짝을 맞춘다(같은 이름 다른 기기는 안 보임)', async () => {
    const store = new TodoStore();
    store.sendTask({ target: '원장', text: '가짜 A', from: '데스크', fromDeviceId: 'dev-a' });
    store.sendTask({ target: '원장', text: '가짜 B', from: '데스크', fromDeviceId: 'dev-b' });
    store.sendTask({ target: '원장', text: '가짜 C', from: '데스크' });
    const sent = (d: string | null) => store.listTasks({ target: '데스크', from: '데스크', deviceId: d }).sent.map((t) => t.text).sort();
    expect(sent('dev-a')).toEqual(['가짜 A', '가짜 C']);
    expect(sent('dev-b')).toEqual(['가짜 B', '가짜 C']);
  });
});
