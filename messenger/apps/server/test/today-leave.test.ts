// 오늘 연차 한 줄·포털 출퇴근판 프록시. 직원 이름은 모두 가짜.
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { TodoStore } from '../src/todo/store.js';
import { boardUrlFromIntrospect, formatTodayLeave, parseTodayLeave } from '../src/todo/today-leave.js';
import { cookie, fakeVerifier, FAKE_QUEUE } from './helpers/fake-app.js';

const chair3 = cookie(null, 'deviceChair300000000');

describe('parseTodayLeave', () => {
  it('leaveUnit 이 있는 직원만 골라 한 줄로 만든다', () => {
    const items = parseTodayLeave({
      staff: [
        { staffId: 'a', name: '이민정', leaveUnit: 'full' },
        { staffId: 'b', name: '박보조', leave_unit: 'half_am' },
        { id: 'c', displayName: '최데스크', leaveUnit: 'half_pm' },
        { name: '출근만', leaveUnit: null, clockIn: '09:00' },
        { name: '잘못된', leaveUnit: 'hourly' },
      ],
    });
    expect(items).toEqual([
      { name: '이민정', unit: 'full' },
      { name: '박보조', unit: 'half_am' },
      { name: '최데스크', unit: 'half_pm' },
    ]);
    expect(formatTodayLeave(items)).toBe('오늘 연차: 이민정(종일), 박보조(오전 반차), 최데스크(오후 반차)');
    expect(formatTodayLeave([])).toBeNull();
  });

  it('보상반차는 ★ 와 오전으로 구분하고, 칸이 없으면 예전과 같다', () => {
    const items = parseTodayLeave({
      staff: [
        { name: '김테스트', leaveUnit: 'full' },
        { name: '이샘플', compensatoryHalfDay: true },
        { name: '김테스트', leaveUnit: 'half_pm', compensatoryHalfDay: true },
        { name: '이샘플', compensatory_half_day: true },
        { name: '김테스트', compensatory: true, leaveUnit: null },
        { name: '이샘플', compensatoryHalfDay: false },
        { name: '김테스트', leaveUnit: 'half_am' },
      ],
    });
    expect(items).toEqual([
      { name: '김테스트', unit: 'full' },
      { name: '이샘플', unit: 'half_am', compensatory: true },
      { name: '김테스트', unit: 'half_pm' },
      { name: '김테스트', unit: 'half_am', compensatory: true },
      { name: '이샘플', unit: 'half_am', compensatory: true },
      { name: '김테스트', unit: 'half_am', compensatory: true },
      { name: '김테스트', unit: 'half_am' },
    ]);
    expect(formatTodayLeave(items)).toBe(
      '오늘 연차: 김테스트(종일), ★ 이샘플 보상반차(오전), 김테스트(오후 반차), ★ 김테스트 보상반차(오전), ★ 이샘플 보상반차(오전), ★ 김테스트 보상반차(오전), 김테스트(오전 반차)',
    );
  });

  it('배열·items 형태도 읽고, 이름 없는 줄은 뺀다', () => {
    expect(parseTodayLeave([{ name: '이민정', leaveUnit: 'full' }, { leaveUnit: 'full' }])).toEqual([{ name: '이민정', unit: 'full' }]);
    expect(parseTodayLeave({ items: [{ name: '이민정', leaveUnit: 'full' }] })).toEqual([{ name: '이민정', unit: 'full' }]);
    expect(parseTodayLeave(null)).toEqual([]);
  });
});

describe('boardUrlFromIntrospect', () => {
  it('세션 확인 주소와 같은 호스트의 출퇴근판으로 바꾼다', () => {
    expect(boardUrlFromIntrospect('http://app:8081/internal/session/introspect')).toBe('http://app:8081/api/kiosk/board');
  });
});

describe('GET /todo/today-leave', () => {
  it('포털 판을 읽어 line 을 돌려주고, 실패·빈 목록이면 줄을 숨긴다', async () => {
    const board = { staff: [{ name: '이민정', leaveUnit: 'full' }, { name: '근무자', leaveUnit: null }] };
    const a = await buildApp({
      config: { env: 'test', logLevel: 'silent', webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } },
      checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE,
      todo: new TodoStore(), fetchBoard: async () => board,
    });
    const r = await a.inject({ method: 'GET', url: '/messenger/api/todo/today-leave', headers: chair3 });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ items: [{ name: '이민정', unit: 'full' }], line: '오늘 연차: 이민정(종일)' });

    const b = await buildApp({
      config: { env: 'test', logLevel: 'silent', webDistDir: '/nonexistent', devTools: false, session: { loginUrl: '/' } },
      checkDb: async () => {}, verifier: fakeVerifier(), readDisplayQueue: async () => FAKE_QUEUE,
      todo: new TodoStore(), fetchBoard: async () => { throw new Error('down'); },
    });
    expect((await b.inject({ method: 'GET', url: '/messenger/api/todo/today-leave', headers: chair3 })).json()).toEqual({ items: [], line: null });
  });
});
