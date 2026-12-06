// Q29 ③ 퇴사 3년 지난 직원 자료: 원장 홈 배너 → 목록 → 삭제 한 번 확인. 배너 '확인'은 배너만 닫는다. 가짜 이름만.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { RetentionBanner, RetentionScreen } from '../src/screens/Retention';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const CASE = { staffId: '00000000-0000-4000-8000-000000000001', name: '이두리', lastWorkDate: '2023-08-14', dueOn: '2026-08-14' };

function stub(state: { banner: number; cases: (typeof CASE)[] }) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const body = (data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } }));
    if (url.endsWith('/api/owner/retention/dismiss')) {
      state.banner = 0;
      return body({ dismissed: 1 });
    }
    if (url.endsWith('/erase')) {
      state.cases = [];
      state.banner = 0;
      return body({ ok: true, counts: {} });
    }
    if (url.endsWith('/api/owner/retention')) return body(state);
    return body({});
  });
  return calls;
}
const wrap = (ui: React.ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
);

describe('퇴사자 자료 배너', () => {
  it('인원 수와 보기·확인. 확인은 배너만 닫는다(삭제 요청 없음)', async () => {
    const calls = stub({ banner: 1, cases: [CASE] });
    render(wrap(<RetentionBanner />));
    expect(await screen.findByText('퇴사 3년이 지난 직원 1명의 자료를 지울 수 있습니다')).toBeTruthy();
    expect(screen.getByRole('button', { name: '보기' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '확인' }));
    await waitFor(() => expect(screen.queryByText(/자료를 지울 수 있습니다/)).toBeNull());
    expect(calls.some((c) => c.includes('/erase'))).toBe(false);
  });

  it('알림이 없거나 닫혔으면 보이지 않는다', async () => {
    stub({ banner: 0, cases: [CASE] });
    const r = render(wrap(<RetentionBanner />));
    await new Promise((x) => setTimeout(x, 20));
    expect(r.container.textContent).toBe('');
  });
});

describe('퇴사자 자료 목록', () => {
  it('이름·마지막 근무일·3년 지난 날, 삭제는 한 번 확인 뒤에만', async () => {
    const calls = stub({ banner: 0, cases: [CASE] });
    render(wrap(<RetentionScreen />));
    expect(await screen.findByText('이두리')).toBeTruthy();
    expect(screen.getByText('2023-08-14')).toBeTruthy();
    expect(screen.getByText('2026-08-14')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    expect(screen.getByText('이 직원의 자료를 지우면 되돌릴 수 없습니다.')).toBeTruthy();
    expect(calls.some((c) => c.includes('/erase'))).toBe(false);
    // 취소하면 아무것도 지우지 않는다
    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.queryByText('이 직원의 자료를 지우면 되돌릴 수 없습니다.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '삭제' }));
    fireEvent.click(screen.getByRole('button', { name: '지우기' }));
    await waitFor(() => expect(screen.getByText('지울 자료가 없습니다.')).toBeTruthy());
    expect(calls.filter((c) => c.startsWith('POST') && c.endsWith(`/api/owner/retention/${CASE.staffId}/erase`))).toHaveLength(1);
  });
});
