// 원장 자리 요약 줄. 숫자는 가짜이고 환자 이름은 화면에 나오지 않는다.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/api';
import { Home } from '../src/home/Home';
import { countOf, OwnerSummary } from '../src/home/owner-summary';
import { LEAVE_PENDING_COUNT_URL, SURGERY_TODAY_COUNT_URL } from '../src/home/portal';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.dispatchEvent(new Event('visibilitychange'));
});

describe('countOf', () => {
  it('0 이상의 정수만 받는다', () => {
    expect(countOf({ count: 0 })).toBe(0);
    expect(countOf({ count: 4 })).toBe(4);
    expect(countOf({ count: '4' })).toBeNull();
    expect(countOf({ count: 1.5 })).toBeNull();
    expect(countOf({ count: -1 })).toBeNull();
    expect(countOf({ count: null })).toBeNull();
    expect(countOf({})).toBeNull();
    expect(countOf(null)).toBeNull();
    expect(countOf({ names: ['김테스트'] })).toBeNull();
  });
});

function stubCounts(surgery: unknown, leave: unknown, status: { surgery?: number; leave?: number } = {}) {
  const f = vi.fn(async (url: string) => {
    const u = String(url);
    if (u === SURGERY_TODAY_COUNT_URL) return json(surgery, status.surgery ?? 200);
    if (u === LEAVE_PENDING_COUNT_URL) return json(leave, status.leave ?? 200);
    return json({});
  });
  vi.stubGlobal('fetch', f);
  return f;
}

describe('원장 요약 줄', () => {
  it('숫자만 보여주고 clinic-portal 로 연다. 응답의 다른 칸은 그리지 않는다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const f = stubCounts({ count: 3, name: '김테스트' }, { count: 1, items: ['이샘플'] });
    render(<OwnerSummary active />);
    const surgery = await screen.findByRole('button', { name: '오늘 수술 3건' });
    const leave = screen.getByRole('button', { name: '연차 승인 대기 1건' });
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(surgery);
    fireEvent.click(leave);
    expect(open).toHaveBeenNthCalledWith(1, '/reports/surgery', 'clinic-portal');
    expect(open).toHaveBeenNthCalledWith(2, '/calendar?show=pending', 'clinic-portal');
    expect(screen.getByRole('region', { name: '원장 요약' })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('김테스트');
    expect(document.body.textContent).not.toContain('이샘플');
    expect(LEAVE_PENDING_COUNT_URL).toBe('/portal/api/leave/pending-count');
    expect(f).toHaveBeenCalledWith(SURGERY_TODAY_COUNT_URL, expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }));
    expect(f).toHaveBeenCalledWith(LEAVE_PENDING_COUNT_URL, expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }));
  });

  it('0건도 숫자이면 보여 준다', async () => {
    stubCounts({ count: 0 }, { count: 0 });
    render(<OwnerSummary active />);
    expect(await screen.findByRole('button', { name: '오늘 수술 0건' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '연차 승인 대기 0건' })).toBeInTheDocument();
  });

  it('연차 건수가 401이면 그 칸 대신 포털 다시 로그인을 연다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    stubCounts({ count: 2 }, { error: 'login' }, { leave: 401 });
    render(<OwnerSummary active />);
    expect(await screen.findByRole('button', { name: '오늘 수술 2건' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /연차 승인 대기/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '포털 다시 로그인' }));
    expect(open).toHaveBeenCalledWith('/admin/login?next=%2Fmessenger%2F', 'clinic-portal');
    expect(document.body.textContent).not.toContain('login');
  });

  it('403·네트워크 오류는 로그인 안내 없이 그 칸만 숨긴다', async () => {
    stubCounts({ count: 2 }, { error: 'forbidden' }, { leave: 403 });
    render(<OwnerSummary active />);
    expect(await screen.findByRole('button', { name: '오늘 수술 2건' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '포털 다시 로그인' })).toBeNull();
    expect(screen.queryByRole('button', { name: /연차 승인 대기/ })).toBeNull();
  });

  it('한쪽이 404 이거나 숫자가 아니면 그 칸만 숨긴다', async () => {
    stubCounts({ count: '아님' }, { count: 2 }, { surgery: 404 });
    render(<OwnerSummary active />);
    expect(await screen.findByRole('button', { name: '연차 승인 대기 2건' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /오늘 수술/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '포털 다시 로그인' })).toBeNull();
    expect(screen.queryByText('404')).toBeNull();
  });

  it('둘 다 실패하면 줄이 없다', async () => {
    stubCounts({}, {}, { surgery: 404, leave: 500 });
    render(<OwnerSummary active />);
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByRole('region', { name: '원장 요약' })).toBeNull());
    expect(screen.queryByRole('link', { name: /오늘 수술|연차 승인 대기/ })).toBeNull();
  });

  it('원장 자리가 아니면 요청하지 않는다', async () => {
    const f = stubCounts({ count: 9 }, { count: 9 });
    render(<OwnerSummary active={false} />);
    await act(async () => { await Promise.resolve(); });
    expect(f).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: '원장 요약' })).toBeNull();
  });

  it('탭이 가려져 있으면 읽지 않고, 다시 보이면 읽는다', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const f = stubCounts({ count: 5 }, { count: 1 });
    render(<OwnerSummary active />);
    await act(async () => { await Promise.resolve(); });
    expect(f).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByRole('button', { name: '오늘 수술 5건' })).toBeInTheDocument();
  });

  it('60초가 지나도 혼자 다시 읽지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const f = stubCounts({ count: 1 }, { count: 1 });
    render(<OwnerSummary active />);
    await screen.findByRole('button', { name: '오늘 수술 1건' });
    const before = f.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(f.mock.calls.length).toBe(before);
  });
});

const station: Me = { mode: 'place', place: { label: '진료실', purpose: 'station' }, person: null, role: 'staff', isAdmin: false, recheckAt: null, deviceId: 'dev-test' };

function stubHome(kind: string, counts: { surgery?: unknown; leave?: unknown } = {}) {
  const f = vi.fn(async (url: string) => {
    const u = String(url);
    if (u === SURGERY_TODAY_COUNT_URL) return json(counts.surgery ?? { count: 2 });
    if (u === LEAVE_PENDING_COUNT_URL) return json(counts.leave ?? { count: 1 });
    if (u.endsWith('/todo/kind')) return json({ kind });
    if (u.endsWith('/todo/today-leave')) return json({ items: [], line: null });
    if (u.endsWith('/todo/rounds')) return json({ items: [] });
    if (u.endsWith('/todo/chips')) return json({ chips: [] });
    if (u.endsWith('/todo/tasks')) return json({ me: kind, all: [], received: [], sent: [] });
    if (u.endsWith('/todo/workflows')) return json({ available: false, items: [] });
    if (u.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (u.endsWith('/todo/wait-reasons')) return json({ reasons: [], defaults: [] });
    if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: false });
    if (u.endsWith('/reception')) return json({ available: false, items: [] });
    if (u.endsWith('/conversations')) return json({ conversations: [] });
    if (u.includes('/notices')) return json({ notices: [], unacked: 0, canWrite: false });
    if (u.includes('/holds')) return json({ holds: [] });
    if (u.includes('/dentweb')) return json({ items: [] });
    return json({});
  });
  vi.stubGlobal('fetch', f);
  return f;
}

function meFor(kind: string): Me {
  if (kind === '원장') return { ...station, place: { label: '원장실', purpose: 'owner' }, role: 'owner', isAdmin: true };
  if (kind === '데스크') return { ...station, place: { label: '데스크', purpose: 'desk' }, role: 'desk' };
  if (kind === '기공사') return { ...station, place: { label: '기공실', purpose: 'station' } };
  if (kind === '체어') return { ...station, place: { label: '체어 1', purpose: 'station' } };
  return station;
}

describe('원장 자리 화면에만', () => {
  it('원장 대화 목록 위에 있고, 겹치는 바로가기는 없다', async () => {
    const f = stubHome('원장');
    render(<Home me={meFor('원장')} onSessionChange={() => {}} />);
    const line = await screen.findByRole('region', { name: '원장 요약' });
    expect(line.classList.contains('subwell')).toBe(true);
    expect(line.closest('[aria-label="대화 목록"]')).toBeNull();
    expect(screen.getByRole('navigation', { name: '2차 메뉴' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '오늘 동선 엑셀 받기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '잠그기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '알림' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '연차' })).toBeNull();
    expect(screen.queryByRole('button', { name: '재고' })).toBeNull();
    expect(screen.queryByRole('link', { name: '수술일정' })).toBeNull();
    expect(f.mock.calls.some((c) => String(c[0]) === SURGERY_TODAY_COUNT_URL)).toBe(true);
  });

  it.each(['데스크', '진료실', '기공사', '체어'] as const)('%s 에는 요약 줄이 없고 건수 주소도 부르지 않는다', async (kind) => {
    const f = stubHome(kind);
    render(<Home me={meFor(kind)} onSessionChange={() => {}} />);
    await waitFor(() => expect(document.querySelector('.home__mid')?.getAttribute('data-kind')).toBe(kind));
    expect(screen.queryByRole('region', { name: '원장 요약' })).toBeNull();
    expect(screen.queryByText(/오늘 수술|연차 승인 대기/)).toBeNull();
    expect(f.mock.calls.some((c) => String(c[0]) === SURGERY_TODAY_COUNT_URL || String(c[0]) === LEAVE_PENDING_COUNT_URL)).toBe(false);
    expect(screen.queryByRole('button', { name: '연차' })).toBeNull();
    expect(screen.queryByRole('link', { name: '수술일정' })).toBeNull();
  });
});
