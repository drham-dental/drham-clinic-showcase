import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { iso, parseIso, seoulToday } from '../src/lib/format';
import { LeaveCalendar, shiftMonth } from '../src/screens/LeaveCalendar';

const today = parseIso(seoulToday());
const next = shiftMonth(today.y, today.m, 1);
const pendingDay = iso(next.y, next.m, 15);

function json(body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/auth/me')) {
      return json({
        device: { id: 'dev-fake', name: '가짜원장PC', purpose: 'owner', location: null, reportsRole: null },
        account: { role: 'owner', staffId: null, name: '가짜원장', loginId: 'fake-owner', setupComplete: true },
      });
    }
    if (url.includes('/api/calendar/span')) return json({ endYear: today.y + 1 });
    if (url.includes('/api/calendar/clinic-days')) return json({ months: [] });
    if (url.includes('/api/calendar?')) return json({ days: [] });
    if (url.includes('/api/leave/inbox')) {
      return json({
        pending: [{
          id: 'p1',
          staff_id: 'fake-1',
          name: '가짜별',
          leave_date: pendingDay,
          unit: 'half_am',
          unitLabel: '오전 반차',
          channelLabel: '본인',
          minutes: 240,
          requested_at: '2026-11-01T00:00:00Z',
          waitingDays: 1,
          overdue: false,
          memo: null,
          staffLeave: { available: { minutes: 480, text: '1일' } },
        }],
      });
    }
    if (url.includes('/api/leave/calendar')) {
      return json({
        days: [{ leave_date: iso(today.y, today.m, 3), name: '가짜솔', unit: 'full', status: 'approved' }],
        noticeThreshold: 2,
      });
    }
    if (url.includes('/api/leave/requests')) return json({ requests: [] });
    if (url.includes('/api/compensatory')) return json({ entries: [] });
    if (url.includes('/api/staff')) return json({ staff: [] });
    if (url.includes('/api/leave/dentweb-status')) {
      return json({ items: [], sync: { failed: false, failed_count: 0, failed_items: [], next_retry_at: null } });
    }
    throw new Error(`unexpected ${url}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderOwner(path = '/calendar') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <LeaveCalendar />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function follows(earlier: Element, later: Element) {
  expect(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
}

function expectNavByGrid(container: HTMLElement) {
  const title = container.querySelector('h1')!;
  const tabs = container.querySelector('[aria-label="보기"]')!;
  const legend = container.querySelector('.cal-legend')!;
  const toolbar = container.querySelector('.cal-toolbar')!;
  const prev = toolbar.querySelector('[aria-label="이전 달"]')!;
  const dow = container.querySelector('.dow')!;
  follows(title, tabs);
  follows(tabs, legend);
  follows(legend, toolbar);
  follows(prev, dow);
  expect(container.querySelectorAll('[aria-label="이전 달"]')).toHaveLength(1);
  expect(title.parentElement?.contains(prev)).toBe(false);
  expect(toolbar.closest('.cal-scroll')).toBeNull();
  expect(toolbar.closest('.cal-card')).toBeTruthy();
  expect(toolbar.querySelector('[aria-label="달 고르기"]')).toBeTruthy();
  expect(toolbar.querySelector('[aria-label="다음 달"]')).toBeTruthy();
  const chip = toolbar.querySelector('.chip');
  if (chip) follows(chip, prev);
  expect(tabs.contains(toolbar)).toBe(false);
}

describe('원장 연차 달력 연·월 이동', () => {
  it('범례 아래·요일 바로 위에 있고, 다른 달 대기 바로가기도 그 줄에 있다', async () => {
    const { container } = renderOwner();
    expect(await screen.findByRole('heading', { name: '연차 달력 · 승인' })).toBeTruthy();
    expect(await screen.findByRole('combobox', { name: '달 고르기' })).toBeTruthy();
    expectNavByGrid(container);

    const chip = screen.getByRole('button', { name: /대기 1건/ });
    expect(chip.closest('.cal-toolbar')).toBeTruthy();
    expect(chip.closest('[aria-label="보기"]')).toBeNull();

    const select = screen.getByRole('combobox', { name: '달 고르기' }) as HTMLSelectElement;
    expect(select.value).toBe(`${today.y}-${today.m}`);
    fireEvent.click(chip);
    expect(select.value).toBe(`${next.y}-${next.m}`);
    expectNavByGrid(container);
    expect(screen.queryByRole('button', { name: /대기 1건/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '이전 달' }));
    expect(select.value).toBe(`${today.y}-${today.m}`);
    fireEvent.click(screen.getByRole('button', { name: '다음 달' }));
    expect(select.value).toBe(`${next.y}-${next.m}`);
    expectNavByGrid(container);

    fireEvent.click(screen.getByRole('button', { name: '승인 대기만 보기' }));
    expectNavByGrid(container);
    expect(container.querySelector('.cal')).toBeTruthy();
  });

  it('목록으로 보기는 달을 거르지 않아 연·월 이동이 없고, 기준 선택은 목록 바로 위에 있다', async () => {
    const { container } = renderOwner('/calendar?show=list');
    expect(await screen.findByRole('button', { name: '일자별' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '이전 달' })).toBeNull();
    expect(container.querySelector('.cal-toolbar')).toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe('연차 달력 · 승인');

    const tabs = screen.getByRole('tablist', { name: '보기' });
    const byDate = screen.getByRole('button', { name: '일자별' });
    const line = container.querySelector('[data-leave-line]')!;
    follows(tabs, byDate);
    follows(byDate, line);
    expect(line.textContent).toContain('가짜별');
    expect(line.querySelector('button')?.textContent).toBe('시기변경');
    expect(screen.getByRole('button', { name: '사람별' })).toBeTruthy();
  });
});
