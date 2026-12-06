import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { iso, parseIso, seoulToday } from '../src/lib/format';
import { LeaveListBody, type LeaveLine, type LeavePerson } from '../src/screens/Inbox';
import { LeaveCalendar, MonthGrid, SyncFailLine, type CalEntry, type CalendarDay } from '../src/screens/LeaveCalendar';
import { dentwebLabelMap, dentwebStatusQuery, lookupDentweb, syncFailText, syncFailedDates, type DentwebItem, type DentwebSync } from '../src/screens/dentweb-status';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const items: DentwebItem[] = [
  { id: 'lr-1', date: '2026-11-20', kind: '연차', name: '가짜솔', state: 'written', label: '덴트웹 반영됨' },
  { id: 'lr-2', date: '2026-11-20', kind: '오전반차', name: '가짜별', state: 'needs_input', label: '칸 필요' },
  { id: 'ch-3', date: '2026-11-23', kind: '보상반차', name: '가짜솔', state: 'pending', label: '대기' },
];

describe('덴트웹 표시 맞추기', () => {
  const map = dentwebLabelMap(items);

  it('같은 날·이름·종류만 붙이고, 없으면 빈다', () => {
    expect(lookupDentweb(map, '2026-11-20', '가짜솔', 'full')).toBe('덴트웹 반영됨');
    expect(lookupDentweb(map, '2026-11-20', '가짜별', 'half_am')).toBe('칸 필요');
    expect(lookupDentweb(map, '2026-11-23', '가짜솔', 'comp_am')).toBe('대기');
    expect(lookupDentweb(map, '2026-11-20', '가짜솔', 'half_pm')).toBeNull();
    expect(lookupDentweb(map, '2026-11-21', '가짜솔', 'full')).toBeNull();
  });

  it('원장 목록과 달력에 짧은 글자를 붙이고, 없으면 비운다', () => {
    const rows: LeaveLine[] = [
      { id: '1', staff_id: 'a', leave_date: '2026-11-20', status: 'approved', name: '가짜솔', unit: 'full' },
    ];
    const staff: LeavePerson[] = [{ id: 'a', name: '가짜솔', weekly_minutes: 40 * 60, status: 'active' }];
    const props = {
      rows,
      staff,
      by: 'date' as const,
      staffId: null,
      onBy: () => {},
      onStaff: () => {},
      sel: new Set<string>(),
      onToggle: () => {},
      onToggleAll: () => {},
      onReschedule: () => {},
      onApprove: () => {},
      busy: false,
      done: [],
      error: null,
    };
    const shown = render(<LeaveListBody {...props} dentweb={() => '덴트웹 반영됨'} />);
    expect(shown.container.querySelector('.dentweb-mark')?.textContent).toBe('덴트웹 반영됨');
    shown.unmount();
    const hidden = render(<LeaveListBody {...props} />);
    expect(hidden.container.querySelector('.dentweb-mark')).toBeNull();
    hidden.unmount();

    const entry: CalEntry = { leave_date: '2026-11-20', name: '가짜솔', unit: 'full', status: 'approved' };
    const holidays = new Map<string, CalendarDay>();
    const cal = render(<MonthGrid y={2026} m={11} entries={[entry]} holidays={holidays} onDay={() => {}} markOf={() => '칸 필요'} />);
    expect(cal.container.textContent).toContain('칸 필요');
    cal.unmount();
    const plain = render(<MonthGrid y={2026} m={11} entries={[entry]} holidays={holidays} onDay={() => {}} />);
    expect(plain.container.textContent).not.toContain('칸 필요');
  });
});

describe('예약표 기록 실패', () => {
  const retry = '2026-11-20T10:00:00+09:00';
  const failed: DentwebSync = {
    failed: true,
    failed_count: 2,
    failed_items: [{ id: 'lr-11111111-1111-4111-8111-111111111111', date: '2026-12-03', action: 'upsert' }],
    next_retry_at: retry,
  };
  const quiet: DentwebSync = { failed: false, failed_count: 2, failed_items: failed.failed_items, next_retry_at: retry };

  it('주기 조회는 없고, 창이 다시 보이면 읽는다', () => {
    const query = dentwebStatusQuery(async () => ({ items: [] as DentwebItem[], sync: quiet }));
    expect(query).not.toHaveProperty('refetchInterval');
    expect(query.refetchOnWindowFocus).toBe(true);
    expect(syncFailText(quiet)).toBeNull();
    expect(syncFailText(undefined)).toBeNull();
    expect(syncFailText(failed)).toBe('예약표 기록 실패 2건 · 다음 시도 11월 20일 10:00');
    expect([...syncFailedDates(quiet)]).toEqual([]);
    expect([...syncFailedDates(failed)]).toEqual(['2026-12-03']);
  });

  it('실패일 때만 한 줄을 보이고, 그 날짜 칸을 표시한다', () => {
    const entry: CalEntry = { leave_date: '2026-12-03', name: '가짜솔', unit: 'full', status: 'approved' };
    const holidays = new Map<string, CalendarDay>();
    const hidden = render(
      <>
        <SyncFailLine sync={quiet} />
        <MonthGrid y={2026} m={12} entries={[entry]} holidays={holidays} onDay={() => {}} failedDates={syncFailedDates(quiet)} />
      </>,
    );
    expect(hidden.container.querySelector('.sync-fail-line')).toBeNull();
    expect(hidden.container.querySelector('[data-sync-failed]')).toBeNull();
    hidden.unmount();

    const shown = render(
      <>
        <SyncFailLine sync={failed} />
        <MonthGrid y={2026} m={12} entries={[entry]} holidays={holidays} onDay={() => {}} failedDates={syncFailedDates(failed)} />
      </>,
    );
    expect(shown.container.querySelector('.sync-fail-line')?.textContent).toBe('예약표 기록 실패 2건 · 다음 시도 11월 20일 10:00');
    expect(shown.container.querySelector('[data-day="2026-12-03"]')?.getAttribute('data-sync-failed')).toBe('1');
    expect(shown.container.querySelector('[data-day="2026-12-03"]')?.classList.contains('sync-failed')).toBe(true);
    expect(shown.container.querySelector('[data-day="2026-12-04"]')?.hasAttribute('data-sync-failed')).toBe(false);
    expect(shown.container.querySelectorAll('.sync-fail-line')).toHaveLength(1);
  });

  it('원장 달력은 실패 한 줄과 그 칸만 보여 준다', async () => {
    const today = parseIso(seoulToday());
    const day = iso(today.y, today.m, 15);
    const sync: DentwebSync = {
      failed: true,
      failed_count: 2,
      failed_items: [{ id: 'lr-1', date: day, action: 'upsert' }],
      next_retry_at: retry,
    };
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = String(input);
      const body = (data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } }));
      if (url.includes('/api/auth/me')) {
        return body({
          device: { id: 'dev-fake', name: '가짜원장PC', purpose: 'owner', location: null, reportsRole: null },
          account: { role: 'owner', staffId: null, name: '가짜원장', loginId: 'fake-owner', setupComplete: true },
        });
      }
      if (url.includes('/api/calendar/span')) return body({ endYear: today.y + 1 });
      if (url.includes('/api/calendar/clinic-days')) return body({ months: [] });
      if (url.includes('/api/calendar?')) return body({ days: [] });
      if (url.includes('/api/leave/inbox')) return body({ pending: [] });
      if (url.includes('/api/leave/calendar')) return body({ days: [], noticeThreshold: 2 });
      if (url.includes('/api/leave/dentweb-status')) return body({ items: [], sync });
      return body({});
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <LeaveCalendar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('예약표 기록 실패 2건 · 다음 시도 11월 20일 10:00')).toBeTruthy();
    await waitFor(() => expect(view.container.querySelector(`[data-day="${day}"]`)?.getAttribute('data-sync-failed')).toBe('1'));
    expect(view.container.querySelectorAll('.sync-fail-line')).toHaveLength(1);
    view.unmount();
    vi.unstubAllGlobals();
  });

  it('승인 목록은 60초마다 읽지 않고, 포커스와 다시 보임에 읽는다', async () => {
    const urls: string[] = [];
    const intervals = vi.spyOn(window, 'setInterval');
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      const body = (data: unknown) => Promise.resolve(new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } }));
      if (url.includes('/api/auth/me')) {
        return body({
          device: { id: 'dev-fake', name: '가짜원장PC', purpose: 'owner', location: null, reportsRole: null },
          account: { role: 'owner', staffId: null, name: '가짜원장', loginId: 'fake-owner', setupComplete: true },
        });
      }
      if (url.includes('/api/calendar/span')) return body({ endYear: 2027 });
      if (url.includes('/api/calendar/clinic-days')) return body({ months: [] });
      if (url.includes('/api/calendar?')) return body({ days: [] });
      if (url.includes('/api/leave/inbox')) return body({ pending: [] });
      if (url.includes('/api/leave/calendar')) return body({ days: [], noticeThreshold: 2 });
      if (url.includes('/api/leave/requests')) return body({ requests: [] });
      if (url.includes('/api/compensatory')) return body({ entries: [] });
      if (url.includes('/api/staff')) return body({ staff: [] });
      if (url.includes('/api/leave/dentweb-status')) return body({ items: [], sync: quiet });
      return body({});
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/calendar?show=list']}>
          <LeaveCalendar />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: '일자별' })).toBeTruthy();
    const reads = () => urls.filter((url) => url.includes('/api/leave/dentweb-status')).length;
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    expect(intervals.mock.calls.some((call) => call[1] === 60_000)).toBe(false);
    const opened = reads();
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(reads()).toBeGreaterThan(opened));
    const focused = reads();
    window.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(reads()).toBeGreaterThan(focused));
    view.unmount();
    intervals.mockRestore();
    vi.unstubAllGlobals();
  });
});
