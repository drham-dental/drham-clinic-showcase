// 메인 화면 오늘 연차 줄·원장만 엑셀 받기 버튼. 이름은 모두 가짜.
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/api';
import { Home } from '../src/home/Home';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const desk: Me = { mode: 'place', place: { label: '데스크', purpose: 'desk' }, person: null, role: 'desk', isAdmin: false, recheckAt: null, deviceId: 'dev-test' };
const owner: Me = { mode: 'place', place: { label: '원장실', purpose: 'owner' }, person: null, role: 'owner', isAdmin: true, recheckAt: null, deviceId: 'dev-test' };

function stub(opts: { line?: string | null; kind?: string; exportStatus?: number } = {}) {
  const f = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith('/todo/today-leave')) return json({ items: opts.line ? [{ name: '이민정', unit: 'full' }] : [], line: opts.line ?? null });
    if (u.endsWith('/todo/kind')) return json({ kind: opts.kind ?? '데스크' });
    if (u.endsWith('/todo/rounds')) return json({ items: [] });
    if (u.endsWith('/todo/chips')) return json({ chips: [] });
    if (u.endsWith('/todo/tasks')) return json({ me: '데스크', all: [], received: [], sent: [] });
    if (u.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (u.endsWith('/todo/wait-reasons')) return json({ reasons: [], defaults: [] });
    if (u.endsWith('/todo/assistants')) return json({ exclude: [], fixed: [], chosen: [], editable: false });
    if (u.endsWith('/reception')) return json({ available: false, items: [] });
    if (u === '/api/kiosk/board') return json({ staff: [] });
    if (u.endsWith('/conversations')) return json({ conversations: [] });
    if (u.includes('/notices')) return json({ notices: [], unacked: 0, canWrite: false });
    if (u.includes('/holds')) return json({ holds: [] });
    if (u.endsWith('/todo/export/today')) {
      if ((opts.exportStatus ?? 404) !== 200) return json({ error: 'not_ready', message: '아직 파일이 없습니다. 저녁 7시 이후 대표원장 동선이 모두 귀가하면 만들어집니다.' }, opts.exportStatus ?? 404);
      return new Response('PK', { status: 200, headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': 'attachment; filename="rounds-2026-11-06.xlsx"' } });
    }
    return json({});
  });
  vi.stubGlobal('fetch', f);
  return f;
}

describe('오늘 연차 줄', () => {
  it('연차가 있으면 모든 PC 맨 위에 한 줄로 보이고, 없으면 숨긴다', async () => {
    stub({ line: '오늘 연차: 이민정(종일), 박보조(오전 반차)' });
    render(<Home me={desk} onSessionChange={() => {}} />);
    expect(await screen.findByRole('status', { name: '오늘 연차' })).toHaveTextContent('오늘 연차: 이민정(종일), 박보조(오전 반차)');
    expect(screen.queryByRole('button', { name: '오늘 동선 엑셀 받기' })).toBeNull();
  });

  it('보상반차도 같은 줄·같은 글자로 보이고 흐리지 않는다', async () => {
    stub({ line: '오늘 연차: 김테스트(종일), ★ 이샘플 보상반차(오전)' });
    render(<Home me={desk} onSessionChange={() => {}} />);
    const line = await screen.findByRole('status', { name: '오늘 연차' });
    expect(line).toHaveTextContent('오늘 연차: 김테스트(종일), ★ 이샘플 보상반차(오전)');
    expect(line.className).toBe('home__leave');
  });

  it('오늘 연차가 없으면 줄을 그리지 않는다', async () => {
    stub({ line: null });
    render(<Home me={desk} onSessionChange={() => {}} />);
    await screen.findByRole('button', { name: '알림' });
    expect(screen.queryByRole('status', { name: '오늘 연차' })).toBeNull();
  });
});

describe('오늘 동선 엑셀 받기', () => {
  it('원장 기기에만 버튼이 있고, 파일이 없으면 안내를 보여 준다', async () => {
    stub({ line: null, kind: '원장' });
    render(<Home me={owner} onSessionChange={() => {}} />);
    const btn = await screen.findByRole('button', { name: '오늘 동선 엑셀 받기' });
    fireEvent.click(btn);
    expect(await screen.findByRole('alert')).toHaveTextContent('아직 파일이 없습니다');
  });
});
