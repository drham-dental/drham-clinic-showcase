// 원장 보상반차 취소 창(2026-12-01): 같은 OwnerLeaveDialog 로 취소만, 사유 칸·바꾸기·연차 통장 문구 없음.
// 취소 경로는 POST /api/compensatory/:id/cancel(목록으로 보기의 'comp:' 접두는 뗀다). 가짜 이름만.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { OwnerLeaveDialog, ownerCancellable, ownerCancelPath } from '../src/components/OwnerLeaveActions';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const COMP = { id: 'c-1', staffId: 's-1', name: '김하나', leave_date: '2026-03-04', unit: 'comp_am', status: 'approved' };

function stub(status: number, body: unknown) {
  const posts: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') posts.push(String(input));
    return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  });
  return posts;
}
const renderDialog = (onClose = vi.fn()) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <OwnerLeaveDialog target={COMP} onClose={onClose} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('원장 보상반차 취소', () => {
  it('취소할 수 있는 건·경로: 활성 보상반차(approved)는 보상반차 취소 API, comp: 접두는 뗀다. 연차는 그대로', () => {
    expect(ownerCancellable({ unit: 'comp_am', status: 'approved' })).toBe(true);
    expect(ownerCancellable({ unit: 'comp_am', status: 'cancelled' })).toBe(false);
    expect(ownerCancellable({ unit: 'full', status: 'approved' })).toBe(true);
    expect(ownerCancelPath({ id: 'comp:c-9', unit: 'comp_am' })).toBe('/api/compensatory/c-9/cancel');
    expect(ownerCancelPath({ id: 'c-9', unit: 'comp_am' })).toBe('/api/compensatory/c-9/cancel');
    expect(ownerCancelPath({ id: 'r-9', unit: 'full' })).toBe('/api/leave/requests/r-9/cancel');
  });

  it('창: 사유 칸·바꾸기·연차 통장 문구 없이 [보상반차 취소하기] 한 번이면 보상반차 취소 API', async () => {
    const posts = stub(200, { ok: true });
    const onClose = vi.fn();
    renderDialog(onClose);
    const dlg = screen.getByRole('dialog');
    expect(within(dlg).queryByRole('textbox')).toBeNull();
    expect(within(dlg).queryByLabelText('사유')).toBeNull();
    expect(within(dlg).queryByRole('button', { name: '날짜·종류 바꾸기' })).toBeNull();
    expect(dlg.textContent).not.toMatch(/통장|잔여/);
    expect(dlg.textContent).toContain('이 보상반차를 취소할까요?');
    fireEvent.click(within(dlg).getByRole('button', { name: '보상반차 취소하기' }));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts).toEqual(['/api/compensatory/c-1/cancel']);
  });

  it('서버 오류(이미 취소 409)는 창 안에 그대로, 창은 닫지 않는다', async () => {
    stub(409, { code: 'not_active', message: '이미 취소된 보상반차입니다. 새로 고친 뒤 다시 확인하세요.' });
    const onClose = vi.fn();
    renderDialog(onClose);
    fireEvent.click(screen.getByRole('button', { name: '보상반차 취소하기' }));
    expect((await screen.findByRole('alert')).textContent).toBe('이미 취소된 보상반차입니다. 새로 고친 뒤 다시 확인하세요.');
    expect(onClose).not.toHaveBeenCalled();
  });
});
