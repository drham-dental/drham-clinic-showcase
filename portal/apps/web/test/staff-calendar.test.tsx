import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { addDays, dow, seoulToday } from '../src/lib/format';
import { LeaveCalendar, ManageLeave } from '../src/screens/LeaveCalendar';

function futureWeekday(ahead: number): string {
  let day = addDays(seoulToday(), ahead);
  while (dow(day) === 0 || dow(day) === 6) day = addDays(day, 1);
  return day;
}

function json(body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
}

const term = { start: '2020-01-01', end: null, daily_minutes: [480, 480, 480, 480, 480, 0, 0] };
let pendingDay = '2026-12-02';
let approvedDay = '2026-12-03';
let posted: { url: string; body: unknown }[] = [];

beforeEach(() => {
  // 기준일 고정(2026-03-18 수, 서울) — 실행일에 따라 고를 칸·달이 바뀌지 않게(#81 교훈). Date 만 가짜, 타이머는 그대로
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-18T10:00:00+09:00'));
  pendingDay = futureWeekday(40);
  approvedDay = futureWeekday(41);
  posted = [];
  document.elementFromPoint = () => null;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      posted.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
      if (url.includes('/cancel-request')) return json({ ok: true, alreadyRequested: false });
      return Promise.resolve(new Response(JSON.stringify({ code: 'past_owner_only', message: '지난 날짜의 신청은 원장님만 정리할 수 있습니다.' }), { status: 409, headers: { 'content-type': 'application/json' } }));
    }
    if (url.includes('/api/auth/me')) {
      return json({
        device: { id: 'dev-fake', name: '가짜진료실', purpose: 'station', location: null, reportsRole: null },
        account: { role: 'staff', staffId: 'staff-1', name: '가짜솔', loginId: null, setupComplete: true, pinIsInitial: false },
      });
    }
    if (url.includes('/api/calendar/span')) return json({ endYear: 2027 });
    if (url.includes('/api/calendar?')) return json({ days: [] });
    if (url.includes('/api/leave/me')) {
      return json({
        staffId: 'staff-1',
        name: '가짜솔',
        leave: { leaveStatus: 'active', dayMinutes: 480, remaining: { minutes: 4800, text: '10일' }, pending: { minutes: 0, text: '0일' } },
        requests: [
          { id: 'req-1', leave_date: pendingDay, unit: 'full', status: 'pending', statusLabel: '승인 대기', cancellableBySelf: true, requested_at: '2026-11-01T00:00:00Z', reschedule_reason: null, proxyLabel: '대리 신청(가짜관리)' },
          { id: 'req-2', leave_date: approvedDay, unit: 'half_pm', status: 'approved', statusLabel: '승인', cancellableBySelf: false, cancelRequestable: true, requested_at: '2026-11-01T00:00:00Z', reschedule_reason: null },
        ],
      });
    }
    if (url.includes('/api/leave/compensatory-week')) return json({ kind: null, message: null });
    if (url.includes('/api/staff/staff-1')) return json({ staff: { can_request_leave_for_others: false }, terms: [term] });
    if (url.includes('/api/leave/calendar')) {
      return json({
        days: [
          { leave_date: pendingDay, name: '가짜솔', unit: 'full', status: 'pending', overlap_exempt: false, staffId: 'staff-1', mine: true, proxyLabel: '대리 신청(가짜관리)' },
          { leave_date: pendingDay, name: '가짜별', unit: 'half_am', status: 'approved', overlap_exempt: false, staffId: 'staff-2', mine: false },
          // 이름이 같은 다른 직원 — 이름이 아니라 staff_id 로 본인 칩을 가린다
          { leave_date: approvedDay, name: '가짜솔', unit: 'full', status: 'pending', overlap_exempt: false, staffId: 'staff-9', mine: false },
          { leave_date: approvedDay, name: '가짜솔', unit: 'half_pm', status: 'approved', overlap_exempt: false, staffId: 'staff-1', mine: true },
        ],
        noticeThreshold: 2,
      });
    }
    if (url.includes('/api/compensatory')) return json({ entries: [], canEdit: false });
    if (url.includes('/api/staff')) return json({ staff: [] });
    throw new Error(`unexpected ${url}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function waitForGrid(container: HTMLElement) {
  await vi.waitFor(() => {
    if (!container.querySelector('.cal')) throw new Error('달력 아직');
  });
}

function renderStaff(path = '/calendar') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <LeaveCalendar />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('직원 연차 달력(리뷰 수정 1차 PR-2: 본인만)', () => {
  it('머리글·승인·탭(승인 대기만·목록) 없이 범례·달 이동만 있다', async () => {
    const { container } = renderStaff();
    await waitForGrid(container);
    expect(screen.queryByRole('tablist', { name: '보기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '승인 대기만 보기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '목록으로 보기' })).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('button', { name: '승인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '시기 변경 요청' })).toBeNull();
    expect(container.querySelector('.cal-legend')).toBeTruthy();
    expect(container.querySelector('.cal-toolbar [aria-label="이전 달"]')).toBeTruthy();
    expect(container.querySelector('.cal .dow')).toBeTruthy();
  });

  it('날짜를 한 번 누르면 그 자리에 신청 창(연차·오전 반차·오후 반차, [신청] 버튼·아래 신청 칸 없음). 본인 대기 칩 → 신청 취소, 실패하면 이유가 보인다', async () => {
    const { container } = renderStaff();
    await waitForGrid(container);
    const day = container.querySelector('.cal .cell.can-pick');
    expect(day).toBeTruthy();
    fireEvent.pointerDown(day!, { pointerId: 1, button: 0, clientX: 1, clientY: 1 });
    fireEvent.pointerUp(day!, { pointerId: 1, button: 0, clientX: 1, clientY: 1 });
    const box = await screen.findByRole('dialog');
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['연차', '오전 반차', '오후 반차']);
    expect(within(box).getByLabelText('사유')).toHaveProperty('placeholder', '사유(선택)');
    expect(within(box).queryByRole('button', { name: '신청' })).toBeNull();
    expect(within(box).queryByRole('combobox', { name: '대상 직원' })).toBeNull();
    expect(within(box).queryByRole('button', { name: '보상반차' })).toBeNull();
    expect(screen.queryByRole('region', { name: '연차 신청' })).toBeNull();
    expect(container.querySelectorAll('.cal .cell.picked')).toHaveLength(1);
    // Escape → 창 닫힘, 고른 날 표시도 지운다
    fireEvent.keyDown(window, { key: 'Escape' });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(container.querySelectorAll('.cal .cell.picked')).toHaveLength(0);

    for (let i = 0; i < 3 && !container.querySelector('button.name-chip.pending'); i++) {
      fireEvent.click(screen.getByRole('button', { name: '다음 달' }));
    }
    // 이름이 같은 다른 직원(staff-9)의 대기 칩은 누를 수 없다 — 본인 칩은 하나만 버튼
    expect(container.querySelectorAll('button.name-chip.pending')).toHaveLength(1);
    fireEvent.click(container.querySelector('button.name-chip.pending')!);
    const panel = await screen.findByRole('region', { name: '내 연차' });
    expect(within(panel).getByText(/대리 신청\(가짜관리\)/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: '신청 취소' }));
    expect(await within(panel).findByRole('alert')).toHaveProperty('textContent', '지난 날짜의 신청은 원장님만 정리할 수 있습니다.');
    expect(posted.at(-1)?.url).toContain('/api/leave/requests/req-1/cancel');
  });

  it('본인 확정 칩 → 취소 요청(상태는 그대로)', async () => {
    const { container } = renderStaff();
    await waitForGrid(container);
    for (let i = 0; i < 3 && container.querySelectorAll('button.name-chip').length < 2; i++) {
      fireEvent.click(screen.getByRole('button', { name: '다음 달' }));
    }
    const chips = [...container.querySelectorAll('button.name-chip')].filter((b) => !b.classList.contains('pending'));
    expect(chips.length).toBe(1);
    fireEvent.click(chips[0]!);
    const panel = await screen.findByRole('region', { name: '내 연차' });
    expect(within(panel).queryByRole('button', { name: '신청 취소' })).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: '취소 요청' }));
    await vi.waitFor(() => expect(posted.at(-1)?.url).toContain('/api/leave/requests/req-2/cancel-request'));
  });

  it('종류 버튼이 곧 신청: 오전 반차를 누르면 바로 POST(unit half_am, 사유 포함). 실패하면 창 안에 서버 이유, 창은 그대로', async () => {
    const { container } = renderStaff();
    await waitForGrid(container);
    const day = container.querySelector('.cal .cell.can-pick')!;
    const iso = day.getAttribute('data-day');
    fireEvent.pointerDown(day, { pointerId: 1, button: 0 });
    fireEvent.pointerUp(day, { pointerId: 1, button: 0 });
    const box = await screen.findByRole('dialog');
    fireEvent.change(within(box).getByLabelText('사유'), { target: { value: '가짜 사유' } });
    fireEvent.click(within(box).getByRole('button', { name: '오전 반차' }));
    expect(await within(box).findByRole('alert')).toHaveProperty('textContent', '지난 날짜의 신청은 원장님만 정리할 수 있습니다.');
    expect(posted.at(-1)).toEqual({ url: '/api/leave/requests', body: { date: iso, unit: 'half_am', memo: '가짜 사유' } });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('끌어서 여러 날: 손을 떼면 창이 열리고 반차 버튼은 숨긴다(연차만)', async () => {
    const { container } = renderStaff();
    await waitForGrid(container);
    const cells = [...container.querySelectorAll('.cal .cell.can-pick')];
    expect(cells.length).toBeGreaterThan(3);
    fireEvent.pointerDown(cells[0]!, { pointerId: 2, button: 0 });
    fireEvent.pointerMove(cells[2]!, { pointerId: 2 });
    expect(screen.queryByRole('dialog')).toBeNull(); // 끄는 동안에는 열지 않는다
    fireEvent.pointerUp(cells[2]!, { pointerId: 2, button: 0 });
    const box = await screen.findByRole('dialog');
    expect(within(box).getAllByRole('button').map((b) => b.textContent)).toEqual(['연차']);
    expect(container.querySelectorAll('.cal .cell.picked').length).toBeGreaterThanOrEqual(2);
    // 바깥(어두운 곳)을 누르면 닫힘
    fireEvent.click(box.parentElement!);
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(container.querySelectorAll('.cal .cell.picked')).toHaveLength(0);
  });

  it('본인 칩을 눌러도 신청 창은 열리지 않는다(내 연차 칸만)', async () => {
    const { container } = renderStaff();
    await waitForGrid(container);
    for (let i = 0; i < 3 && !container.querySelector('button.name-chip.pending'); i++) {
      fireEvent.click(screen.getByRole('button', { name: '다음 달' }));
    }
    const chip = container.querySelector('button.name-chip.pending')!;
    fireEvent.pointerDown(chip, { pointerId: 3, button: 0 });
    fireEvent.pointerUp(chip, { pointerId: 3, button: 0 });
    fireEvent.click(chip);
    expect(await screen.findByRole('region', { name: '내 연차' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('?show=list 주소로 와도 목록이 아니라 달력', async () => {
    const view = renderStaff('/calendar?show=list');
    await waitForGrid(view.container);
    expect(screen.queryByRole('button', { name: '일자별' })).toBeNull();
    expect(view.container.querySelector('.cal')).toBeTruthy();
  });
});

describe('중간관리자 화면(/calendar/manage)', () => {
  let managerPosts: { url: string; body: Record<string, unknown> }[] = [];
  function stubManager(leaveManager: boolean, opts: { canEdit?: boolean; availability?: Record<string, unknown> } = {}) {
    managerPosts = [];
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = init.body ? JSON.parse(String(init.body)) : {};
        managerPosts.push({ url, body });
        if (url === '/api/compensatory' && body.staffId === 'staff-4') {
          return Promise.resolve(new Response(JSON.stringify({ code: 'not_eligible', message: '넣을 수 없습니다: 그 주에 이미 보상반차가 있습니다.' }), { status: 409, headers: { 'content-type': 'application/json' } }));
        }
        if (url === '/api/compensatory') return json({ entry: { id: 'c-1', staffId: body.staffId, day: body.day, uiLabel: '보상반차' } });
        return json({ request: { id: 'r-new' } });
      }
      if (url.includes('/api/auth/me')) {
        return json({
          device: { id: 'dev-fake', name: '가짜데스크', purpose: 'desk', location: null, reportsRole: null },
          account: { role: 'staff', staffId: 'staff-1', name: '가짜솔', setupComplete: true, pinIsInitial: false, leaveManager },
        });
      }
      if (url.includes('/api/calendar/span')) return json({ endYear: 2027 });
      if (url.includes('/api/calendar?')) return json({ days: [] });
      if (url.includes('/api/leave/calendar')) return json({ days: [], noticeThreshold: 2 });
      if (url.includes('/api/leave/compensatory-week')) return json({ kind: null, message: null });
      if (url.includes('/api/leave/proxy/staff')) {
        // 서버가 대상 여부(leave_target)를 정한다: 알바(단시간)·연차 없음은 false (3-e·10-e, 주 소정근로시간은 주지 않음)
        return json({ staff: [
          { id: 'staff-1', name: '가짜솔', job_title: '치과위생사', leave_target: true, compensatory_half_day_eligible: true },
          { id: 'staff-2', name: '가짜별', job_title: '치과위생사', leave_target: true, compensatory_half_day_eligible: true },
          { id: 'staff-3', name: '가짜알바', job_title: '없음', leave_target: false, compensatory_half_day_eligible: false },
          { id: 'staff-4', name: '가짜달', job_title: '치과위생사', leave_target: true, compensatory_half_day_eligible: true },
        ] });
      }
      if (url.includes('/api/leave/proxy/requests')) return json({ requests: [{ id: 'p-1', staff_id: 'staff-2', name: '가짜별', leave_date: pendingDay, unit: 'full', unitLabel: '종일', statusLabel: '승인 대기' }] });
      if (url.includes('/api/leave/proxy/availability')) {
        if (opts.availability) return json(opts.availability);
        // 종일은 모자라고 반차는 된다
        return json(url.includes('unit=full') ? { ok: false, reasons: [], shortfall: { minutes: 240, text: '0.5일' } } : { ok: true, reasons: [], shortfall: null });
      }
      if (url.includes('/api/compensatory')) return json({ entries: [], canEdit: opts.canEdit ?? true });
      throw new Error(`unexpected ${url}`);
    });
  }
  function renderManage() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/calendar/manage']}>
          <ManageLeave />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }
  async function firstPick(container: HTMLElement, pick: (el: Element) => boolean = () => true) {
    return vi.waitFor(() => {
      const d = [...container.querySelectorAll('.cal .cell.can-pick')].find(pick);
      if (!d) throw new Error('아직');
      return d;
    });
  }
  async function chooseTarget(id: string) {
    const select = await screen.findByRole('combobox', { name: '대상 직원' });
    await vi.waitFor(() => expect(select.querySelector(`option[value="${id}"]`)).toBeTruthy());
    fireEvent.change(select, { target: { value: id } });
  }
  const tap = (el: Element, id = 1) => {
    fireEvent.pointerDown(el, { pointerId: id, button: 0 });
    fireEvent.pointerUp(el, { pointerId: id, button: 0 });
  };

  it('대상 고르기(본인·알바 제외) 전에는 달력을 고를 수 없고, 고르면 이름이 달력 위에 크게 보인다. 확정 전 취소 목록은 그대로', async () => {
    stubManager(true);
    const { container } = renderManage();
    const select = await screen.findByRole('combobox', { name: '대상 직원' });
    await vi.waitFor(() => expect([...select.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['선택', '가짜별', '가짜달']));
    await waitForGrid(container);
    expect(container.querySelector('.cal .cell.can-pick')).toBeNull();
    fireEvent.change(select, { target: { value: 'staff-2' } });
    await firstPick(container);
    const bar = container.querySelector('[data-manage-bar]')!;
    expect(bar.querySelector('[data-manage-target="staff-2"]')?.textContent).toBe('가짜별');
    // 이름 줄은 달력 카드 바로 위
    expect(bar.nextElementSibling?.classList.contains('cal-card')).toBe(true);
    const list = screen.getByRole('region', { name: '내가 넣은 확정 전 건' });
    expect(within(list).getByRole('button', { name: '확정 전 취소' })).toBeTruthy();
  });

  it('누르면 신청 창(대상 이름·신청 가능 여부). 종일이 모자라면 연차 버튼만 막히고, 반차 버튼을 누르면 바로 그 직원 이름으로 신청', async () => {
    stubManager(true);
    const { container } = renderManage();
    await chooseTarget('staff-2');
    const day = await firstPick(container);
    tap(day);
    const box = await screen.findByRole('dialog');
    expect(within(box).getByRole('heading').textContent).toMatch(/^가짜별 · /);
    expect(await within(box).findByText('종일은 신청할 수 없음 · 0.5일 모자람 · 반차는 신청 가능')).toBeTruthy();
    expect((within(box).getByRole('button', { name: '연차' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(box).getByRole('button', { name: '오전 반차' }) as HTMLButtonElement).disabled).toBe(false);
    // 보상반차는 이 창의 종류가 아니다(토글로 옮김)
    expect(within(box).queryByRole('button', { name: '보상반차' })).toBeNull();
    expect(within(box).queryByRole('button', { name: '신청' })).toBeNull();
    fireEvent.click(within(box).getByRole('button', { name: '오후 반차' }));
    await vi.waitFor(() => expect(managerPosts.at(-1)).toEqual({ url: '/api/leave/requests', body: { staffId: 'staff-2', date: day.getAttribute('data-day'), unit: 'half_pm' } }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('신청할 수 없으면(종일·반차 모두) 종류 버튼을 누를 수 없다', async () => {
    stubManager(true, { availability: { ok: false, reasons: [], shortfall: { minutes: 480, text: '1일' } } });
    const { container } = renderManage();
    await chooseTarget('staff-2');
    tap(await firstPick(container));
    const box = await screen.findByRole('dialog');
    expect(await within(box).findByText('신청할 수 없음 · 1일 모자람')).toBeTruthy();
    for (const b of within(box).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(managerPosts).toEqual([]);
  });

  it('보상반차 켜기: 대상 없이 날짜를 누르면 여러 명 체크(본인 포함, 오전 고정). 한 명이 안 되면 누가 됐고 누가 왜 안 됐는지 창에 남는다', async () => {
    stubManager(true);
    const { container } = renderManage();
    const toggle = await screen.findByRole('button', { name: '보상반차 입력' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-manage-mode="comp"]')?.textContent).toBe('보상반차 입력 켜짐');
    expect((screen.getByRole('combobox', { name: '대상 직원' }) as HTMLSelectElement).disabled).toBe(true);
    // 주말은 고를 수 없다(월~금)
    const day = await firstPick(container, (el) => { const w = new Date(`${el.getAttribute('data-day')}T00:00:00Z`).getUTCDay(); return w >= 1 && w <= 5; });
    expect([...container.querySelectorAll('.cal .cell.can-pick')].every((el) => { const w = new Date(`${el.getAttribute('data-day')}T00:00:00Z`).getUTCDay(); return w >= 1 && w <= 5; })).toBe(true);
    tap(day);
    const box = await screen.findByRole('dialog');
    expect(within(box).getByRole('heading').textContent).toMatch(/^보상반차 · .* 오전$/);
    const group = within(box).getByRole('group', { name: '보상반차 넣을 직원' });
    expect(within(group).getAllByRole('checkbox').map((c) => c.getAttribute('aria-label'))).toEqual(['가짜솔', '가짜별', '가짜달']);
    expect(within(box).queryByText('오후')).toBeNull();
    expect(within(box).queryByRole('combobox')).toBeNull();
    const save = within(box).getByRole('button', { name: /^넣기/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(within(group).getByLabelText('가짜별'));
    fireEvent.click(within(group).getByLabelText('가짜달'));
    expect(save.textContent).toBe('넣기 (2명)');
    fireEvent.click(save);
    const alert = await within(box).findByRole('alert');
    expect(alert.textContent).toBe('넣음: 가짜별. 넣지 못함: 가짜달(넣을 수 없습니다: 그 주에 이미 보상반차가 있습니다.)');
    const iso = day.getAttribute('data-day');
    expect(managerPosts.map((p) => p.body)).toEqual([{ staffId: 'staff-2', day: iso }, { staffId: 'staff-4', day: iso }]);
    // 들어간 사람은 체크가 풀리고 다시 넣을 수 없다. 실패한 사람만 남는다
    expect((within(group).getByLabelText('가짜별') as HTMLInputElement).disabled).toBe(true);
    expect((within(group).getByLabelText('가짜달') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('보상반차 입력 권한이 없으면 켜기 버튼이 없다', async () => {
    stubManager(true, { canEdit: false });
    renderManage();
    await screen.findByRole('combobox', { name: '대상 직원' });
    await vi.waitFor(() => expect(screen.getByRole('region', { name: '내가 넣은 확정 전 건' })).toBeTruthy());
    expect(screen.queryByRole('button', { name: '보상반차 입력' })).toBeNull();
  });

  it('중간관리자가 아니면(서버 판단) 안내만', async () => {
    stubManager(false);
    renderManage();
    expect(await screen.findByText(/중간관리자 화면은/)).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: '대상 직원' })).toBeNull();
  });
});
