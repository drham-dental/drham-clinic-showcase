// 체어 '진료 중 · 정리 금지' (원장님 2026-11-02 14:43). 데이터는 모두 가짜(이름은 홍길동 등).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/chat/ChatScreen', () => ({ ChatScreen: () => <section aria-label="대화">대화</section> }));
import { Home } from '../src/home/Home';
import type { Me } from '../src/api';
import { elapsedText, HOLD_EVENT, shortNote } from '../src/hold/api';
import { MY_CHAIR_KEY } from '../src/hold/ChairHold';

const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
const since = new Date(Date.now() - 14 * 60_000 - 5_000).toISOString();

function stub(kind: string, initial: { chair: string; since: string; patientName?: string; note?: string }[] = [], canSet = true, myChair: string | null = null) {
  let holds = initial;
  const f = vi.fn(async (u: string, init?: RequestInit) => {
    const url = String(u);
    const m = init?.method ?? 'GET';
    if (url.endsWith('/todo/kind')) return json({ kind });
    if (url.endsWith('/todo/rounds')) return json({ items: [{ id: 'r1', chair: '3번', text: '체크', done: false, createdAt: '' }] });
    if (url.endsWith('/todo/chips')) return json({ chips: [] });
    if (url.endsWith('/todo/settings')) return json({ settings: { chairs: ['1번', '3번'], deviceKinds: {}, secondDoctorStaffId: null, chairDefaultDoctor: {} }, canEdit: false, myDoctor: null });
    if (url.endsWith('/todo/tasks')) return json({ me: '진료실', all: [], received: [], sent: [] });
    if (url.includes('/holds/') && m === 'PUT') {
      const chair = decodeURIComponent(url.split('/holds/')[1]!);
      const hold = { chair, since: new Date().toISOString() };
      holds = [hold];
      return json({ hold });
    }
    if (url.includes('/holds/') && m === 'DELETE') {
      holds = [];
      return json({ holds });
    }
    if (url.endsWith('/holds')) return json({ holds, canSet, myChair });
    return json({ notices: [] });
  });
  vi.stubGlobal('fetch', f);
  return { f, setHolds: (h: typeof holds) => (holds = h) };
}
const me = { mode: 'device', place: { label: '가 자리', purpose: 'station' }, person: null, role: null, isAdmin: false, deviceId: 'dev-test' } as unknown as Me;

describe('체어 정리 금지 표시', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('체어 PC: 처음엔 체어를 고르고, 누르면 화면 전체 안내, 해제는 한 번 더 확인', async () => {
    const { f } = stub('체어');
    render(<Home me={me} onSessionChange={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /진료 중 표시/ }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: '이 PC 의 체어' })).getByRole('button', { name: '3번' }));
    const ov = await screen.findByRole('alertdialog');
    expect(within(ov).getByText('환자분 진료 중')).toBeInTheDocument();
    expect(within(ov).getByText('체어 정리하지 마세요')).toBeInTheDocument();
    expect(localStorage.getItem(MY_CHAIR_KEY)).toBe('3번');
    expect(f.mock.calls.some(([u, i]) => String(u).endsWith('/holds/3%EB%B2%88') && i?.method === 'PUT')).toBe(true);
    // 한 번 눌러서는 꺼지지 않는다
    fireEvent.click(within(ov).getByRole('button', { name: '진료 끝 · 해제' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(within(ov).getByRole('button', { name: '아니요' }));
    fireEvent.click(within(ov).getByRole('button', { name: '진료 끝 · 해제' }));
    fireEvent.click(within(ov).getByRole('button', { name: '네, 해제' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('새로고침해도 서버 상태로 안내가 다시 뜨고 경과 시간을 보인다', async () => {
    localStorage.setItem(MY_CHAIR_KEY, '3번');
    stub('체어', [{ chair: '3번', since }]);
    render(<Home me={me} onSessionChange={() => {}} />);
    const ov = await screen.findByRole('alertdialog');
    expect(within(ov).getByText('14분째')).toBeInTheDocument();
    expect(within(ov).getByText('3번')).toBeInTheDocument();
  });

  it('진료실 PC: 동선 위 작은 표시 + 체어 태그 표시, 실시간 알림에 다시 읽는다', async () => {
    const s = stub('진료실');
    render(<Home me={me} onSessionChange={() => {}} />);
    await screen.findByText('체크');
    expect(screen.queryByLabelText('진료 중·정리 금지 체어')).not.toBeInTheDocument();
    s.setHolds([{ chair: '3번', since }]);
    window.dispatchEvent(new Event(HOLD_EVENT));
    const strip = await screen.findByLabelText('진료 중·정리 금지 체어');
    expect(within(strip).getByText(/진료 중·정리 금지/)).toBeInTheDocument();
    expect(within(strip).getByText('14분째')).toBeInTheDocument();
    expect(document.querySelector('.tag--hold')?.textContent).toBe('3번');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /진료 중 표시/ })).not.toBeInTheDocument();
    // 해제도 한 번 더 확인
    fireEvent.click(within(strip).getByRole('button', { name: '3번 정리 금지 해제' }));
    fireEvent.click(within(strip).getByRole('button', { name: '해제 확인' }));
    await waitFor(() => expect(screen.queryByLabelText('진료 중·정리 금지 체어')).not.toBeInTheDocument());
  });

  it('데스크 PC 는 보기만(해제 버튼 없음)', async () => {
    stub('데스크', [{ chair: '1번', since }], false);
    render(<Home me={me} onSessionChange={() => {}} />);
    const strip = await screen.findByLabelText('진료 중·정리 금지 체어');
    expect(within(strip).queryByRole('button')).not.toBeInTheDocument();
  });

  it('경과 시간 글', () => {
    const n = Date.parse('2026-11-02T06:00:00Z');
    expect(elapsedText('2026-11-02T05:59:40Z', n)).toBe('방금');
    expect(elapsedText('2026-11-02T05:46:00Z', n)).toBe('14분째');
    expect(elapsedText('2026-11-02T04:55:00Z', n)).toBe('1시간 5분째');
    expect(elapsedText('2026-11-02T04:00:00Z', n)).toBe('2시간째');
  });

  it('동선 환자가 있으면 안내에 이름·메모를 크게, 진료실 표에는 이름 + 짧은 메모', async () => {
    localStorage.setItem(MY_CHAIR_KEY, '3번');
    stub('체어', [{ chair: '3번', since, patientName: '홍길동', note: '2차프렙 스캔' }]);
    const v = render(<Home me={me} onSessionChange={() => {}} />);
    const ov = await screen.findByRole('alertdialog');
    expect(within(ov).getByText('홍길동')).toBeInTheDocument();
    expect(within(ov).getByText('2차프렙 스캔')).toBeInTheDocument();
    v.unmount();
    vi.unstubAllGlobals();
    stub('진료실', [{ chair: '3번', since, patientName: '홍길동', note: '임플란트 2차 수술 후 소독 및 실밥 제거' }]);
    render(<Home me={me} onSessionChange={() => {}} />);
    const strip = await screen.findByLabelText('진료 중·정리 금지 체어');
    expect(within(strip).getByText('홍길동')).toBeInTheDocument();
    expect(within(strip).getByText('임플란트 2차 수술 후…')).toBeInTheDocument();
  });

  it('이름이 없으면 예전처럼 이름 없는 안내', async () => {
    localStorage.setItem(MY_CHAIR_KEY, '3번');
    stub('체어', [{ chair: '3번', since }]);
    render(<Home me={me} onSessionChange={() => {}} />);
    const ov = await screen.findByRole('alertdialog');
    expect(ov.querySelector('.hold__patient')).toBeNull();
    expect(shortNote('  짧음 ')).toBe('짧음');
  });

  it('기기 위치가 체어 이름이면 묻지 않고 그 체어(예전에 고른 값보다 우선)', async () => {
    localStorage.setItem(MY_CHAIR_KEY, '3번');
    const { f } = stub('체어', [], true, '1번');
    render(<Home me={me} onSessionChange={() => {}} />);
    const btn = await screen.findByRole('button', { name: '⏸ 진료 중 표시 (1번)' });
    fireEvent.click(btn);
    const ov = await screen.findByRole('alertdialog');
    expect(within(ov).getByText('1번')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '이 PC 의 체어' })).not.toBeInTheDocument();
    expect(f.mock.calls.some(([u, i]) => String(u).endsWith('/holds/1%EB%B2%88') && i?.method === 'PUT')).toBe(true);
    expect(localStorage.getItem(MY_CHAIR_KEY)).toBe('3번');
  });
});
