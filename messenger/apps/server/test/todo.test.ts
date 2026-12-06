// M4 할 일(원장 동선·할 일 보내기·자주 쓰는 말). 이름·자리는 모두 가짜.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { toContext } from '../src/auth/context.js';
import { kindOf, targetOf } from '../src/routes/todo.js';
import { clinicDay, TodoStore, wordsOf } from '../src/todo/store.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const config = { env: 'test' as const, logLevel: 'silent' as const, webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } };
async function app(store = new TodoStore()) {
  return buildApp({ config, checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE, todo: store });
}
const chair3 = cookie(null, DEVICE.chair3);
const desk = cookie('tokenDeskA0000000000');
const owner = cookie('tokenOwner0000000000');

describe('원장 동선', () => {
  it('추가 → 순서 바꾸기 → 체크하면 끝난 줄은 아래로', async () => {
    const a = await app();
    const add = async (chair: string, text: string) =>
      (await a.inject({ method: 'POST', url: '/messenger/api/todo/rounds', headers: chair3, payload: { chair, text } })).json().item.id as string;
    const x = await add('3번', '마취 후 발치');
    await add('5번', '스케일링 확인');
    const z = await add('7번', '임시치아 세팅');
    let r = await a.inject({ method: 'POST', url: `/messenger/api/todo/rounds/${z}/move`, headers: desk, payload: { toIndex: 0 } });
    expect(r.json().items.map((i: { chair: string }) => i.chair)).toEqual(['7번', '3번', '5번']);
    r = await a.inject({ method: 'POST', url: `/messenger/api/todo/rounds/${z}/done`, headers: owner, payload: { done: true } });
    expect(r.json().items.map((i: { chair: string; done: boolean }) => [i.chair, i.done])).toEqual([['3번', false], ['5번', false], ['7번', true]]);
    expect(r.json().items[0].id).toBe(x);
    await a.close();
  });

  it('빈 글·너무 긴 글은 400, 대기실 TV 는 403', async () => {
    const a = await app();
    expect((await a.inject({ method: 'POST', url: '/messenger/api/todo/rounds', headers: chair3, payload: { text: '  ' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/messenger/api/todo/rounds', headers: chair3, payload: { text: '가'.repeat(61) } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/rounds', headers: cookie(null, DEVICE.tv) })).statusCode).toBe(403);
    await a.close();
  });

  it('병원 날짜(Asia/Seoul)가 바뀌면 모두 지운다', () => {
    let now = Date.parse('2026-10-31T14:59:00Z'); // 서울 23:59
    const s = new TodoStore({ now: () => now });
    s.addRound({ chair: '1번', text: '체크' });
    expect(s.listRounds()).toHaveLength(1);
    now = Date.parse('2026-10-31T15:00:30Z'); // 서울 11/1 00:00
    expect(clinicDay(now)).toBe('2026-11-01');
    expect(s.purgeIfNewDay()).toBe(1);
    expect(s.listRounds()).toHaveLength(0);
  });
});

describe('자주 쓰는 말', () => {
  it('체어 이름(기본 1~7번·수술실) + 기본 말, 14일 안에 서로 다른 3일 이상 쓴 낱말만 버튼', () => {
    let now = Date.parse('2026-10-01T01:00:00Z');
    const s = new TodoStore({ now: () => now });
    const day = (n: number) => (now = Date.parse('2026-10-01T01:00:00Z') + n * 86_400_000);
    s.addRound({ chair: '1번', text: '가나다 크라운 세팅' }); // 가짜 이름 '가나다'
    s.addRound({ chair: '1번', text: '가나다 크라운' }); // 같은 날 여러 번 = 하루
    day(1);
    s.addRound({ chair: '2번', text: '크라운 세팅' });
    let labels = s.chips().map((c) => c.label);
    expect(labels.slice(0, 8)).toEqual(['1번', '2번', '3번', '4번', '5번', '6번', '7번', '수술실']);
    expect(labels).toContain('마취');
    expect(labels).not.toContain('크라운'); // 2일뿐
    expect(labels).not.toContain('가나다');
    day(5);
    s.addRound({ chair: '3번', text: '크라운' });
    labels = s.chips().map((c) => c.label);
    expect(labels).toContain('크라운');
    expect(labels).not.toContain('가나다');
    expect(labels.indexOf('크라운')).toBeLessThan(labels.indexOf('마취'));
    day(19); // 14일 안 쓰면 기록째 사라짐
    expect(s.chips().map((c) => c.label)).not.toContain('크라운');
    s.addRound({ chair: null, text: '크라운' });
    expect(s.chips().map((c) => c.label)).not.toContain('크라운');
    s.removeChip('마취');
    expect(s.chips().map((c) => c.label)).not.toContain('마취');
    expect(wordsOf('3번 체어 – 마취, 발치 2회')).toEqual(['마취', '발치']);
  });

  it('연관 문구: 첫 말 → 다음 말 → 그다음 말(3단계), 3일/14일 규칙·지운 말 제외', async () => {
    let now = Date.parse('2026-10-01T01:00:00Z');
    const s = new TodoStore({ now: () => now });
    const day = (n: number) => (now = Date.parse('2026-10-01T01:00:00Z') + n * 86_400_000);
    // 기본값: 처음부터 2차프렙 → 스캔·임프
    expect(s.nextWords(['2차프렙'])).toEqual({ level: 2, words: ['스캔', '임프'] });
    expect(s.nextWords([]).words).toContain('2차프렙');
    // 이력 없는 말 → 일반 자주 쓰는 말
    expect(s.nextWords(['라마바']).level).toBe(1);
    for (const n of [0, 1]) {
      day(n);
      s.addRound({ chair: '3번', text: '2차프렙 임프 가나다' }); // 가짜 이름
      s.addRound({ chair: '4번', text: '2차프렙 스캔 확인' });
    }
    expect(s.nextWords(['2차프렙', '스캔']).level).not.toBe(3); // 2일뿐
    day(2);
    s.addRound({ chair: '3번', text: '2차프렙 임프 가나다' });
    s.addRound({ chair: '4번', text: '2차프렙 스캔 확인' });
    expect(s.nextWords(['2차프렙']).words.slice(0, 2).sort()).toEqual(['스캔', '임프']);
    expect(s.nextWords(['2차프렙', '스캔'])).toEqual({ level: 3, words: ['확인'] });
    expect(s.nextWords(['2차프렙', '임프'])).toEqual({ level: 3, words: ['가나다'] });
    // ×로 지우면 연관 문구에서도 빠짐
    s.removeChip('가나다');
    expect(s.nextWords(['2차프렙', '임프']).words).not.toContain('가나다');
    // 3번 누른 뒤에는 처음으로
    expect(s.nextWords(['2차프렙', '스캔', '확인']).level).toBe(1);
    // 14일 지나면 배운 연관 문구는 사라지고 기본값만
    day(20);
    expect(s.nextWords(['2차프렙', '스캔']).level).not.toBe(3);
    expect(wordsOf('2차프렙 3번 2회')).toEqual(['2차프렙']);
    const a = await app();
    const r = await a.inject({ method: 'GET', url: '/messenger/api/todo/chips/next?after=' + encodeURIComponent('발치'), headers: chair3 });
    expect(r.json()).toEqual({ level: 2, words: ['봉합', '소독'] });
    await a.close();
  });

  it('PC 종류 API: 기본 진료실 → 원장이 체어로 바꾸면 할 일 칸 없음', async () => {
    const a = await app();
    const kind = async () => (await a.inject({ method: 'GET', url: '/messenger/api/todo/kind', headers: chair3 })).json().kind;
    expect(await kind()).toBe('진료실');
    expect((await a.inject({ method: 'PUT', url: '/messenger/api/todo/settings', headers: desk, payload: { deviceKinds: { 'dev-chair3': '체어' } } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'PUT', url: '/messenger/api/todo/settings', headers: owner, payload: { deviceKinds: { 'dev-chair3': '사장' } } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'PUT', url: '/messenger/api/todo/settings', headers: owner, payload: { deviceKinds: { 'dev-chair3': '체어' } } })).statusCode).toBe(200);
    expect(await kind()).toBe('체어');
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: chair3 })).statusCode).toBe(403);
    expect((await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: chair3, payload: { target: '데스크', text: 'x' } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/rounds', headers: chair3 })).statusCode).toBe(200);
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/kind', headers: owner })).json().kind).toBe('원장');
    await a.close();
  });

  it('원장 설정에서 체어 이름을 바꾼다(원장만)', async () => {
    const a = await app();
    expect((await a.inject({ method: 'PUT', url: '/messenger/api/todo/settings', headers: desk, payload: { chairs: ['A'] } })).statusCode).toBe(403);
    const r = await a.inject({ method: 'PUT', url: '/messenger/api/todo/settings', headers: owner, payload: { chairs: ['1번', '수술실'] } });
    expect(r.json().settings.chairs).toEqual(['1번', '수술실']);
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/chips', headers: chair3 })).json().chips.slice(0, 2).map((c: { label: string }) => c.label)).toEqual(['1번', '수술실']);
    await a.close();
  });
});

describe('할 일 보내기', () => {
  it('데스크 → 기공사가 아닌 원장에게, 원장이 체크하면 데스크에 완료가 보임. 받은 곳이 아니면 403', async () => {
    const a = await app();
    const t = (await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '원장', text: '내일 오전 보철 확인' } })).json().task;
    expect((await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${t.id}/done`, headers: chair3, payload: { done: true } })).statusCode).toBe(403);
    const mine = (await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: owner })).json();
    expect(mine.me).toBe('원장');
    expect(mine.received.map((x: { id: string }) => x.id)).toEqual([t.id]);
    expect((await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${t.id}/done`, headers: owner, payload: { done: true } })).statusCode).toBe(200);
    const sent = (await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: desk })).json().sent;
    expect(sent[0]).toMatchObject({ id: t.id, done: true, doneBy: '대표원장' });
    expect((await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '간호사', text: 'x' } })).statusCode).toBe(400);
    await a.close();
  });

  it('완료 7일 뒤 지움, 전체 할 일은 모든 자리에 보이고 누구나 완료', () => {
    let now = Date.parse('2026-10-01T01:00:00Z');
    const s = new TodoStore({ now: () => now });
    const t = s.sendTask({ target: '데스크', text: '전화', from: '1번' });
    const all = s.sendTask({ target: '전체', text: '소독 점검', from: '원장실' });
    expect(s.listTasks({ target: '진료실', from: 'x' }).all.map((x) => x.id)).toEqual([all.id]);
    expect(s.setTaskDone(all.id, true, '1번', '진료실')).toBe('ok');
    expect(s.setTaskDone(t.id, true, '데스크', '데스크')).toBe('ok');
    now += 6 * 86_400_000;
    expect(s.listTasks({ target: '데스크', from: 'x' }).received).toHaveLength(1);
    now += 86_400_000;
    expect(s.listTasks({ target: '데스크', from: 'x' }).received).toHaveLength(0);
  });


  it('보낸 기기는 할 일을 고치고 지운다. 다른 자리는 403, 원장은 지울 수 있다', async () => {
    const a = await app();
    const t = (await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '원장', text: '보철 확인' } })).json().task;
    expect((await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${t.id}/text`, headers: chair3, payload: { text: '가로채기' } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'DELETE', url: `/messenger/api/todo/tasks/${t.id}`, headers: chair3 })).statusCode).toBe(403);
    const edit = await a.inject({ method: 'POST', url: `/messenger/api/todo/tasks/${t.id}/text`, headers: desk, payload: { text: '보철 확인 수정' } });
    expect(edit.statusCode).toBe(200);
    const listed = (await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: desk })).json().sent[0];
    expect(listed).toMatchObject({ id: t.id, text: '보철 확인 수정', canManage: true });
    expect((await a.inject({ method: 'DELETE', url: `/messenger/api/todo/tasks/${t.id}`, headers: desk })).statusCode).toBe(200);
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/tasks', headers: desk })).json().sent).toHaveLength(0);
    const t2 = (await a.inject({ method: 'POST', url: '/messenger/api/todo/tasks', headers: desk, payload: { target: '원장', text: '원장이 지움' } })).json().task;
    expect((await a.inject({ method: 'DELETE', url: `/messenger/api/todo/tasks/${t2.id}`, headers: owner })).statusCode).toBe(200);
    await a.close();
  });

  it('동선 줄 DELETE 는 목록에서 없앤다', async () => {
    const a = await app();
    const id = (await a.inject({ method: 'POST', url: '/messenger/api/todo/rounds', headers: desk, payload: { chair: '1번', text: '잘못 넣은 줄' } })).json().item.id as string;
    const r = await a.inject({ method: 'DELETE', url: `/messenger/api/todo/rounds/${id}`, headers: desk });
    expect(r.statusCode).toBe(200);
    expect(r.json().items.find((x: { id: string }) => x.id === id)).toBeUndefined();
    await a.close();
  });

  it('PC 종류: 원장 설정 > 포털 용도 기본값, 원장 로그인=원장, 체어는 할 일 없음, 예전 기공실 설정 옮김', () => {
    const lab = toContext({ kind: 'device', device: { deviceId: 'lab1', devicePurpose: 'desk', location: '기공실' } })!;
    expect(kindOf(lab, { deviceKinds: { lab1: '기공사' } })).toBe('기공사');
    expect(targetOf(lab, { deviceKinds: { lab1: '기공사' } })).toBe('기공사');
    expect(kindOf(lab, { deviceKinds: {} })).toBe('데스크');
    const named = toContext({ kind: 'device', device: { deviceId: 'x', devicePurpose: 'station', location: '기공실 캐드' } })!;
    expect(kindOf(named, { deviceKinds: {} })).toBe('진료실');
    expect(targetOf(named, { deviceKinds: { x: '체어' } })).toBeNull();
    const d = toContext({ kind: 'device', device: { deviceId: 'd', devicePurpose: 'desk', location: null } })!;
    expect(d.placeLabel).toBe('데스크');
    const o = toContext({ kind: 'device', device: { deviceId: 'd', devicePurpose: 'owner', location: '' } })!;
    expect(o.placeLabel).toBe('원장실');
    expect(kindOf(o, { deviceKinds: {} })).toBe('원장');
    expect(new TodoStore({ settings: { labDeviceIds: ['lab1'] } }).getSettings().deviceKinds).toEqual({ lab1: '기공사' });
  });

});

describe('체어 이름 규칙(포털 0031 과 같음)', () => {
  it('1~12자, 앞뒤 공백·줄바꿈 거부, 목록은 다듬어 중복 제거', async () => {
    const { isChairName, cleanChairs } = await import('../src/todo/store.js');
    expect(['1', '수술실', '1번 체어', '가'.repeat(12)].every(isChairName)).toBe(true);
    expect([' 1', '1 ', '', '가'.repeat(13), '가\n나', '가\t나', '가\u0007나', '가\u007f'].some(isChairName)).toBe(false);
    expect(isChairName('수술 실 2')).toBe(true);
    expect(cleanChairs([' 1번 ', '1번', ''])).toEqual(['1번']);
    expect(cleanChairs([''])).toBeNull();
  });
});
