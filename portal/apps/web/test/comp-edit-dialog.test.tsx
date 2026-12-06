// 중간관리자 보상반차 취소·날짜 바꾸기 창(2026-12-01). 기한 판단은 compensatoryWeekLocked 그대로(다음 주 월요일 이후만).
// 기준일 고정(2026-03-18 수): 이번 주 3/16~3/22, 다음 월요일 3/23. 가짜 이름만.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { COMP_WEEK_LOCK_MESSAGE as ENGINE_LOCK } from '../../../packages/engine/src/compensatory';
import { COMP_WEEK_LOCK_MESSAGE } from '../src/screens/Compensatory';
import { CompEditDialog, compMoveBlocked } from '../src/screens/CompEditDialog';

let calls: { method: string; url: string; body: unknown }[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-18T10:00:00+09:00'));
  calls = [];
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

function stub(status = 200, body: unknown = { ok: true }) {
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null });
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  });
}
const show = (day: string, onClose = vi.fn()) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CompEditDialog target={{ id: 'c-1', name: '김하나', day }} closed={(d) => d === '2026-03-25'} onClose={onClose} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('중간관리자 보상반차 창', () => {
  it('화면 잠금 문구는 서버(엔진)와 같다', () => {
    expect(COMP_WEEK_LOCK_MESSAGE).toBe(ENGINE_LOCK);
  });

  it('바꿀 날짜: 다음 월요일(3/23) 전·주말·휴진은 막는다', () => {
    const closed = (d: string) => d === '2026-03-25';
    expect(compMoveBlocked('2026-03-20', '2026-03-18', closed)).toBe(COMP_WEEK_LOCK_MESSAGE);
    expect(compMoveBlocked('2026-03-28', '2026-03-18', closed)).toBe('월~금만 고를 수 있습니다.');
    expect(compMoveBlocked('2026-03-25', '2026-03-18', closed)).toBe('공휴일·휴진인 날입니다.');
    expect(compMoveBlocked('2026-03-23', '2026-03-18', closed)).toBeNull();
  });

  it('이번 주 보상반차: 버튼 없이 안내만', () => {
    stub();
    show('2026-03-18');
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).getByRole('heading').textContent).toBe('김하나 · 3.18(수) 보상반차(오전)');
    expect(within(dlg).getByRole('note').textContent).toBe(COMP_WEEK_LOCK_MESSAGE);
    expect(within(dlg).getAllByRole('button').map((b) => b.textContent)).toEqual(['닫기']);
  });

  it('다음 주 보상반차: [취소] 사유 없이 한 번 → POST 취소', async () => {
    stub();
    const onClose = vi.fn();
    show('2026-03-24', onClose);
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).getByRole('button', { name: '취소' })).toBeTruthy();
    expect(within(dlg).getByRole('button', { name: '날짜 바꾸기' })).toBeTruthy();
    expect(within(dlg).queryByRole('textbox')).toBeNull();
    fireEvent.click(within(dlg).getByRole('button', { name: '보상반차 취소하기' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual(['/api/compensatory/c-1/cancel']);
  });

  it('[날짜 바꾸기]: 최소 3/23, 막힌 날은 버튼 꺼짐, 서버 오류는 창 안에', async () => {
    stub(409, { code: 'not_eligible', message: '넣을 수 없습니다: 그 주에 보상반차를 이미 한 번 넣었습니다.' });
    const onClose = vi.fn();
    show('2026-03-24', onClose);
    fireEvent.click(screen.getByRole('button', { name: '날짜 바꾸기' }));
    const input = screen.getByLabelText('새 날짜') as HTMLInputElement;
    expect(input.min).toBe('2026-03-23');
    fireEvent.change(input, { target: { value: '2026-03-20' } });
    expect((screen.getByRole('button', { name: '바꾸기' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '2026-03-31' } });
    fireEvent.click(screen.getByRole('button', { name: '바꾸기' }));
    expect((await screen.findByRole('alert')).textContent).toBe('넣을 수 없습니다: 그 주에 보상반차를 이미 한 번 넣었습니다.');
    expect(calls.filter((c) => c.method === 'PATCH')).toEqual([{ method: 'PATCH', url: '/api/compensatory/c-1', body: { day: '2026-03-31' } }]);
    expect(onClose).not.toHaveBeenCalled();
  });
});
