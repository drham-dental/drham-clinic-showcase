import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/chat/ChatScreen', () => ({ ChatScreen: () => <section aria-label="대화">대화</section> }));
import { Home } from '../src/home/Home';
import type { Me } from '../src/api';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
function stub(kind: string) {
  vi.stubGlobal('fetch', vi.fn(async (u: string) => {
    const url = String(u);
    if (url.endsWith('/todo/kind')) return json({ kind });
    if (url.endsWith('/todo/rounds')) return json({ items: [] });
    if (url.endsWith('/todo/chips')) return json({ chips: [] });
    if (url.endsWith('/todo/tasks')) return json({ me: kind === '원장' ? '원장' : '데스크', all: [], received: [], sent: [] });
    return json({ notices: [] });
  }));
}
const me = { mode: 'device', place: { label: '가 자리', purpose: 'station' }, person: null, role: null, isAdmin: false, deviceId: 'dev-test' } as unknown as Me;
const order = () => Array.from(document.querySelectorAll('.home__mid > *')).map((el) => (el.matches('.home__chat') ? '대화' : el.matches('.sec--rounds') ? '동선' : el.matches('.home__side') ? '공지+대화' : '할 일'));

describe('PC 종류별 첫 화면', () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    ['체어', ['동선']],
    ['진료실', ['동선', '할 일']],
    ['데스크', ['동선', '할 일']],
    ['기공사', ['할 일']],
    ['원장', ['동선', '할 일']],
  ])('%s PC 할 일 탭', async (kind, want) => {
    stub(kind);
    render(<Home me={me} onSessionChange={() => {}} />);
    await waitFor(() => expect(document.querySelector('.home__mid')?.getAttribute('data-kind')).toBe(kind));
    expect(order()).toEqual(want);
    if (kind === '체어') expect(screen.queryByLabelText('보낼 할 일')).not.toBeInTheDocument();
  });
});
