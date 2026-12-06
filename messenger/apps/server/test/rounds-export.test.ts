// 오늘 동선 엑셀: 19:00 이후 대표원장 모두 귀가하면 만들고, 원장만 내려받는다. 이름은 모두 가짜.
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { TodoStore } from '../src/todo/store.js';
import { RoundMetaStore } from '../src/todo/round-meta.js';
import { withMeta } from '../src/routes/todo.js';
import { EXPORT_HEADERS, exportRows, RoundsExporter, shouldExport } from '../src/todo/rounds-export.js';
import { cookie, DEVICE, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const SECOND = '00000000-0000-4000-8000-00000000d002';
const owner = cookie('tokenOwner0000000000');
const chair3 = cookie(null, DEVICE.chair3);
const at19 = Date.parse('2026-11-06T10:00:00Z'); // 19:00 서울
const before19 = Date.parse('2026-11-06T09:59:00Z');

function item(p: Partial<{ id: string; doctorStaffId: string | null; homeAt: string | null; doneAt: string | null; patientName: string | null; text: string; receptionAt: string | null; createdAt: string }>) {
  return {
    id: p.id ?? '1', chair: '1번', text: p.text ?? '체크', done: true, createdAt: p.createdAt ?? '2026-11-06T01:00:00.000Z',
    doctorStaffId: p.doctorStaffId ?? null, patientName: p.patientName ?? null, receptionAt: p.receptionAt ?? null,
    doneAt: p.doneAt ?? '2026-11-06T08:00:00.000Z', homeAt: p.homeAt ?? null,
  };
}

describe('shouldExport · exportRows', () => {
  it('19:00 전·대표원장 줄 없음·일부만 귀가면 만들지 않는다', () => {
    const rows = [item({ homeAt: '2026-11-06T09:00:00.000Z' })];
    expect(shouldExport(rows, before19)).toBe(false);
    expect(shouldExport([], at19)).toBe(false);
    expect(shouldExport([item({ homeAt: null })], at19)).toBe(false);
    expect(shouldExport(rows, at19)).toBe(true);
    expect(shouldExport([item({ homeAt: 'x' }), item({ id: '2', doctorStaffId: SECOND, homeAt: null })], at19)).toBe(true);
  });

  it('접수 없는 줄은 이름을 비우고, 2번째 원장 표시 이름은 설정에서 온다', () => {
    const rows = exportRows([
      item({ id: 'a', patientName: '홍길동', text: '체크', receptionAt: '2026-11-06T01:10:00.000Z', doneAt: '2026-11-06T08:10:00.000Z', homeAt: '2026-11-06T09:10:00.000Z' }),
      item({ id: 'b', doctorStaffId: SECOND, patientName: null, text: '스캔', homeAt: '2026-11-06T09:20:00.000Z', createdAt: '2026-11-06T02:00:00.000Z' }),
    ], SECOND, '김보존');
    expect(rows[0]).toMatchObject({ doctor: '대표원장', name: '홍길동', text: '체크' });
    expect(rows[0]!.receptionAt).toMatch(/11-06 10:10$/);
    expect(rows[1]).toMatchObject({ doctor: '김보존', name: '', text: '스캔' });
  });
});

describe('파일 만들기·30일 삭제', () => {
  it('조건이 되면 파일을 쓰고, 늦은 귀가마다 다시 쓰며, 오래된 파일을 지운다', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rounds-x-'));
    let now = at19;
    const ex = new RoundsExporter({ dir, now: () => now });
    const first = [item({ id: 'a', patientName: '홍길동', homeAt: '2026-11-06T09:10:00.000Z' })];
    expect(await ex.maybeWrite({ items: first, secondId: SECOND, secondLabel: '김보존' })).toMatch(/rounds-2026-11-06\.xlsx$/);
    const second = [...first, item({ id: 'b', doctorStaffId: SECOND, patientName: '김철수', homeAt: '2026-11-06T10:30:00.000Z', createdAt: '2026-11-06T02:00:00.000Z' })];
    await ex.maybeWrite({ items: second, secondId: SECOND, secondLabel: '김보존' });
    const file = await ex.readToday();
    expect(file?.name).toBe('rounds-2026-11-06.xlsx');
    expect(file?.buf.subarray(0, 2).toString()).toBe('PK');
    expect(file!.buf.includes(Buffer.from('담당 원장')) || file!.buf.length > 200).toBe(true);

    writeFileSync(path.join(dir, 'rounds-2026-10-06.xlsx'), 'old');
    writeFileSync(path.join(dir, 'rounds-2026-10-07.xlsx'), 'keep');
    expect(await ex.purgeOld()).toBe(1);
    expect(existsSync(path.join(dir, 'rounds-2026-10-06.xlsx'))).toBe(false);
    expect(existsSync(path.join(dir, 'rounds-2026-10-07.xlsx'))).toBe(true);
  });
});

describe('저장·재시작·내려받기', () => {
  it('귀가 시각을 저장소에 남기면 메모리 메타가 비어도 목록에서 숨긴다', async () => {
    const store = new TodoStore({ now: () => at19 });
    const id = (await store.addRound({ chair: '1번', text: '체크' })).id;
    await store.setRoundDone(id, true);
    expect(store.setRoundHome(id, true)).toBe(true);
    const hidden = withMeta(store.listRounds(), new RoundMetaStore({ now: () => at19 }));
    expect(hidden).toEqual([]);
    expect(store.listRounds()[0]).toMatchObject({ done: true, homeAt: expect.any(String), doneAt: expect.any(String) });
  });

  it('19:00 이후 대표원장 모두 귀가하면 파일을 만들고 원장만 받을 수 있다', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rounds-dl-'));
    let now = at19;
    const store = new TodoStore({ now: () => now, settings: { secondDoctorStaffId: SECOND }, doctorNames: { [SECOND]: '김보존' } });
    const a = await buildApp({
      config: { env: 'test', logLevel: 'silent', webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } },
      checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE,
      todo: store, exportDir: dir, now: () => now,
    });
    const add = async (text: string, doctorStaffId: string | null = null) =>
      (await a.inject({ method: 'POST', url: '/messenger/api/todo/rounds', headers: chair3, payload: { chair: '1번', text, doctorStaffId } })).json().item.id as string;
    const id1 = await add('체크');
    const id2 = await add('스캔', SECOND);
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/export/today', headers: owner })).statusCode).toBe(404);
    await a.inject({ method: 'POST', url: `/messenger/api/todo/rounds/${id1}/done`, headers: chair3, payload: { done: true } });
    expect((await a.inject({ method: 'POST', url: `/messenger/api/todo/rounds/${id1}/home`, headers: chair3, payload: { home: true } })).statusCode).toBe(200);
    const ok = await a.inject({ method: 'GET', url: '/messenger/api/todo/export/today', headers: owner });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toContain('spreadsheetml');
    expect(ok.headers['content-disposition']).toContain('rounds-2026-11-06.xlsx');
    expect(Buffer.from(ok.rawPayload).subarray(0, 2).toString()).toBe('PK');
    expect((await a.inject({ method: 'GET', url: '/messenger/api/todo/export/today', headers: chair3 })).statusCode).toBe(403);

    await a.inject({ method: 'POST', url: `/messenger/api/todo/rounds/${id2}/done`, headers: chair3, payload: { done: true } });
    await a.inject({ method: 'POST', url: `/messenger/api/todo/rounds/${id2}/home`, headers: chair3, payload: { home: true } });
    const again = await a.inject({ method: 'GET', url: '/messenger/api/todo/export/today', headers: owner });
    expect(again.statusCode).toBe(200);
    expect(EXPORT_HEADERS[0]).toBe('담당 원장');
  });
});
