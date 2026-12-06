// 덴트웹 보고: 원장 화면에는 가짜 이름·전화가 보이고, Windows 알림·데스크에는 없다.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/api';
import { AlertProvider } from '../src/alert/AlertCenter';
import { ChatScreen } from '../src/chat/ChatScreen';
import { dentwebAlert, DENTWEB_ALERT_BODY } from '../src/dentweb/alert';
import { DentwebInbox } from '../src/dentweb/Inbox';
import { FakeWebSocket } from './setup';

const PHONE = '010-0000-1111';
const NAME = '김민수';
const TEXT = `${NAME} ${PHONE} 미내원 (가짜)`;

const ownerMe: Me = {
  mode: 'person', place: { label: '원장실', purpose: 'owner' }, person: { name: '대표원장' }, role: 'owner', isAdmin: true, recheckAt: null, deviceId: 'dev-owner',
};
const deskMe: Me = {
  mode: 'person', place: { label: '데스크', purpose: 'desk' }, person: { name: '직원 A' }, role: 'desk', isAdmin: false, recheckAt: null, deviceId: 'dev-desk',
};

function stubLists() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).endsWith('/conversations')) return new Response(JSON.stringify({ conversations: [] }), { status: 200 });
    if (String(url).includes('/notices')) return new Response(JSON.stringify({ notices: [], unacked: 0, canWrite: false }), { status: 200 });
    if (String(url).includes('/hold')) return new Response(JSON.stringify({ holds: [] }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
}

describe('덴트웹 알림은 잠금 화면에 이름·전화를 넣지 않는다', () => {
  it('제목이 허용 목록이 아니면 일반 문장만 쓴다', () => {
    const bad = dentwebAlert({ id: '1', title: `김민수 ${PHONE}` });
    expect(bad.title).toBe('덴트웹 보고');
    expect(bad.body).toBe(DENTWEB_ALERT_BODY);
    expect(JSON.stringify(bad)).not.toContain(PHONE);
    expect(JSON.stringify(bad)).not.toContain(NAME);
    const ok = dentwebAlert({ id: '2', title: '덴트웹 일일 요약' });
    expect(ok.title).toBe('덴트웹 일일 요약');
    expect(ok.body).toBe(DENTWEB_ALERT_BODY);
  });

  it('원장 Windows 알림 본문은 안전한 문장이고, 데스크는 알림을 만들지 않는다', async () => {
    const notes: { title: string; body: string | undefined }[] = [];
    class FakeNote {
      static permission: NotificationPermission = 'granted';
      static requestPermission() { return Promise.resolve('granted' as NotificationPermission); }
      onclick: (() => void) | null = null;
      constructor(title: string, opts?: { body?: string }) { notes.push({ title, body: opts?.body }); }
      close() {}
    }
    vi.stubGlobal('Notification', FakeNote);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    stubLists();
    const event = { type: 'dentweb.report' as const, id: '9', kind: 'missed_visit', title: '덴트웹 미내원 명단', link: '/reports/?kind=missed_visit&id=fake-1', text: TEXT };

    const { unmount } = render(
      <AlertProvider kind="원장">
        <ChatScreen me={ownerMe} kind="원장" onSessionChange={() => {}} />
      </AlertProvider>,
    );
    await screen.findByRole('navigation', { name: '대화 목록' });
    await act(async () => { FakeWebSocket.last?.emit(event); });
    expect(notes).toEqual([{ title: '덴트웹 미내원 명단', body: DENTWEB_ALERT_BODY }]);
    expect(document.body.textContent).not.toContain(PHONE);
    expect(document.body.textContent).not.toContain(NAME);
    unmount();
    notes.length = 0;

    render(
      <AlertProvider kind="데스크">
        <ChatScreen me={deskMe} kind="데스크" onSessionChange={() => {}} />
      </AlertProvider>,
    );
    await screen.findByRole('navigation', { name: '대화 목록' });
    await act(async () => { FakeWebSocket.last?.emit(event); });
    expect(notes).toEqual([]);
    expect(document.body.textContent).not.toContain(PHONE);
  });
});

describe('원장 보고 목록', () => {
  it('전문과 /reports/ 링크를 보여주고, 찾기는 이 화면 안에서만 한다', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ reports: [
        { id: '1', kind: 'missed_visit', title: '덴트웹 미내원 명단', text: TEXT, link: '/reports/?kind=missed_visit&id=fake-1', createdAt: '2026-11-08T00:00:00.000Z' },
        { id: '2', kind: 'daily', title: '덴트웹 일일 요약', text: '오늘 진료 12건 (가짜)', link: 'https://evil.example/phish', createdAt: '2026-11-08T00:00:00.000Z' },
      ] }), { status: 200 });
    }));
    render(<DentwebInbox />);
    expect(await screen.findByText(TEXT)).toBeInTheDocument();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    fireEvent.click(screen.getByRole('button', { name: '보고서 열기' }));
    expect(open).toHaveBeenCalledWith('/reports/?kind=missed_visit&id=fake-1', 'clinic-portal');
    expect(document.querySelector('a[href*="evil"]')).toBeNull();
    expect(open.mock.calls.some((c) => String(c[0]).includes('evil'))).toBe(false);
    fireEvent.change(screen.getByLabelText('보고 찾기'), { target: { value: PHONE } });
    expect(screen.getByText(TEXT)).toBeInTheDocument();
    expect(screen.queryByText('오늘 진료 12건 (가짜)')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('보고 찾기'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '덴트웹 일일 요약' }));
    expect(screen.getByText('오늘 진료 12건 (가짜)')).toBeInTheDocument();
    expect(urls.some((u) => u.includes(PHONE) || u.includes('?q='))).toBe(false);
  });
});
