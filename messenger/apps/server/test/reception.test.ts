// 접수 → 원장 동선(원장님 2026-10-31 21:31·22:24). 환자 이름은 모두 가짜(홍길동 등).
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { TodoStore } from '../src/todo/store.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const KIM = '00000000-0000-4000-8000-00000000a002';
const chair3 = cookie(null, DEVICE.chair3);
const owner = cookie('tokenOwner0000000000');
const desk = cookie('tokenDeskA0000000000');
const R = '/messenger/api/reception';
const T = '/messenger/api/todo';

async function setup(store = new TodoStore(), logStream?: NodeJS.WritableStream) {
  const config = { env: 'test' as const, logLevel: (logStream ? 'trace' : 'silent') as 'trace' | 'silent', webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };
  const a = await buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo: store, ...(logStream ? { logStream } : {}) });
  const add = async (patientName: string, note: string) => (await a.inject({ method: 'POST', url: R, headers: desk, payload: { patientName, note } })).json().item as { id: string };
  const waiting = async (h = chair3) => (await a.inject({ method: 'GET', url: R, headers: h })).json();
  const rounds = async () => (await a.inject({ method: 'GET', url: `${T}/rounds`, headers: chair3 })).json().items as { id: string; chair: string; text: string; patientName?: string; doctorStaffId: string | null }[];
  const assign = (id: string, chair: string, doctorStaffId?: string | null, h = chair3) => a.inject({ method: 'POST', url: `${R}/${id}/assign`, headers: h, payload: { chair, doctorStaffId } });
  return { a, add, waiting, rounds, assign, store };
}

describe('접수 → 체어 배정', () => {
  it('데스크가 이름 + 메모로 접수, 모든 PC 가 전체 이름을 본다', async () => {
    const { a, add, waiting } = await setup();
    await add(' 홍길동 ', '2차프렙 스캔');
    for (const h of [chair3, owner, desk]) expect((await waiting(h)).items).toMatchObject([{ patientName: '홍길동', note: '2차프렙 스캔' }]);
    expect((await waiting()).available).toBe(true);
    // 체어 PC 는 접수 입력 못 함, 이름 규칙
    expect((await a.inject({ method: 'POST', url: R, headers: chair3, payload: { patientName: '김철수', note: '' } })).statusCode).toBe(403);
    for (const patientName of ['', '   ', '가'.repeat(21), '홍\n길동']) expect((await a.inject({ method: 'POST', url: R, headers: desk, payload: { patientName, note: '' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: R, headers: desk, payload: { patientName: '이영희', note: '가'.repeat(61) } })).statusCode).toBe(400);
  });

  it('기공사 PC 는 대기 목록을 못 본다', async () => {
    const { a, waiting } = await setup();
    await a.inject({ method: 'PUT', url: `${T}/settings`, headers: owner, payload: { deviceKinds: { 'dev-chair3': '기공사' } } });
    expect((await a.inject({ method: 'GET', url: R, headers: chair3 })).statusCode).toBe(403);
    expect((await waiting(desk)).available).toBe(true);
  });

  it('2탭: 환자 → 체어 = 동선 맨 아래에 이름 · 메모, 카드는 빠짐. 되돌리기로 원래대로', async () => {
    const { a, add, waiting, rounds, assign } = await setup();
    await a.inject({ method: 'POST', url: `${T}/rounds`, headers: chair3, payload: { chair: '1번', text: '체크' } });
    const p = await add('홍길동', '2차프렙 스캔');
    const r = await assign(p.id, '3번');
    expect(r.statusCode).toBe(201);
    expect(r.json().item).toMatchObject({ chair: '3번', text: '2차프렙 스캔', patientName: '홍길동', receptionId: p.id, doctorStaffId: null });
    expect((await rounds()).map((x) => x.chair)).toEqual(['1번', '3번']);
    expect((await waiting()).items).toEqual([]);
    expect((await assign(p.id, '4번')).statusCode).toBe(409);
    expect((await assign(p.id, '없는체어')).statusCode).toBe(400);
    // 되돌리기
    expect((await a.inject({ method: 'DELETE', url: `${R}/${p.id}/assign`, headers: chair3 })).statusCode).toBe(200);
    expect((await rounds()).map((x) => x.chair)).toEqual(['1번']);
    expect((await waiting()).items).toMatchObject([{ id: p.id, patientName: '홍길동' }]);
    expect((await a.inject({ method: 'DELETE', url: `${R}/${p.id}/assign`, headers: chair3 })).statusCode).toBe(404);
    // 메모 없이 접수 → 동선 글은 '접수'
    const q = await add('김철수', '');
    expect((await assign(q.id, '수술실')).json().item).toMatchObject({ text: '접수', patientName: '김철수' });
  });

  it('두 사람이 동시에 배정하면 하나만 되고 나머지는 409', async () => {
    const { add, rounds, assign } = await setup();
    const p = await add('홍길동', '체크');
    const res = await Promise.all([assign(p.id, '2번', null, chair3), assign(p.id, '5번', null, owner), assign(p.id, '6번', null, desk)]);
    expect(res.map((x) => x.statusCode).sort()).toEqual([201, 409, 409]);
    expect((await rounds()).length).toBe(1);
  });

  it('2인 진료일: 화면이 보낸 원장 열로(설정된 2번째 원장만)', async () => {
    const { a, add, rounds, assign } = await setup();
    const p = await add('이영희', '신경치료');
    expect((await assign(p.id, '6번', '00000000-0000-4000-8000-00000000ffff')).statusCode).toBe(400);
    await a.inject({ method: 'PUT', url: `${T}/settings`, headers: owner, payload: { secondDoctorStaffId: KIM, chairDefaultDoctor: { '6번': KIM } } });
    expect((await assign(p.id, '6번', KIM)).statusCode).toBe(201);
    expect((await rounds())[0]).toMatchObject({ doctorStaffId: KIM, patientName: '이영희' });
  });

  it('환자 이름은 자주 쓰는 말·연관 문구로 배우지 않는다(메모만 배움)', async () => {
    let now = Date.parse('2026-10-01T01:00:00Z');
    const store = new TodoStore({ now: () => now });
    const { a, add, assign } = await setup(store);
    for (let d = 0; d < 4; d++) {
      const p = await add('홍길동', '임프 체크');
      await assign(p.id, '1번');
      const q = await add('홍길동 김철수', '');
      await assign(q.id, '2번');
      now += 86_400_000;
    }
    const labels = (await a.inject({ method: 'GET', url: `${T}/chips`, headers: chair3 })).json().chips.map((c: { label: string }) => c.label);
    expect(labels).toContain('임프');
    for (const n of ['홍길동', '김철수']) expect(labels).not.toContain(n);
    const next = (await a.inject({ method: 'GET', url: `${T}/chips/next?after=${encodeURIComponent('임프')}`, headers: chair3 })).json().words;
    expect(next).not.toContain('홍길동');
    expect(next).toContain('체크');
  });

  it('서버 로그에 환자 이름이 남지 않는다', async () => {
    const lines: string[] = [];
    const stream = new Writable({ write(c, _e, cb) { lines.push(String(c)); cb(); } });
    const { add, assign, a } = await setup(new TodoStore(), stream);
    const p = await add('홍길동', '스캔');
    await assign(p.id, '3번');
    await assign(p.id, '3번');
    await a.inject({ method: 'POST', url: R, headers: desk, payload: { patientName: '박민수'.repeat(10), note: '' } });
    await a.close();
    const text = lines.join('');
    expect(text).toContain('/messenger/api/reception');
    for (const n of ['홍길동', '박민수']) expect(text).not.toContain(n);
  });

  it('DB 에 표가 없으면(available=false) 기능을 숨긴다', async () => {
    const store = new TodoStore();
    store.receptionAvailable = () => false;
    const { a, waiting } = await setup(store);
    expect(await waiting()).toEqual({ available: false, items: [] });
    expect((await a.inject({ method: 'POST', url: R, headers: desk, payload: { patientName: '홍길동', note: '' } })).statusCode).toBe(404);
  });
});
