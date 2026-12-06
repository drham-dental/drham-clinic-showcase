import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter, useSearchParams } from 'react-router';
import { LeaveListBody, leaveListParams, leaveListQuery, type LeaveLine, type LeavePerson, type Pending } from '../src/screens/Inbox';

const people: LeavePerson[] = [
  { id: 'a', name: '가짜솔', weekly_minutes: 40 * 60, status: 'active' },
  { id: 'b', name: '가짜별', weekly_minutes: 40 * 60, status: 'active' },
  { id: 'under', name: '가짜열두', weekly_minutes: 12 * 60, status: 'active' },
  { id: 'part', name: '가짜스물넷', weekly_minutes: 24 * 60, status: 'active' },
  { id: 'exempt', name: '가짜면제', weekly_minutes: 40 * 60, leave_exempt: true, status: 'active' },
];

const pending = {
  id: '2',
  staff_id: 'b',
  name: '가짜별',
  leave_date: '2026-11-03',
  unit: 'half_am',
  unitLabel: '오전 반차',
  channelLabel: '본인',
  minutes: 240,
  requested_at: '2026-11-01T00:00:00Z',
  waitingDays: 1,
  overdue: false,
  memo: null,
  staffLeave: { available: { minutes: 480, text: '1일' } },
} satisfies Pending;

const rows: LeaveLine[] = [
  { id: '1', staff_id: 'a', leave_date: '2026-11-02', status: 'approved', name: '가짜솔', unit: 'full' },
  { id: '2', staff_id: 'b', leave_date: '2026-11-03', status: 'pending', name: '가짜별', unit: 'half_am', pending },
  { id: '3', staff_id: 'a', leave_date: '2026-12-01', status: 'approved', name: '가짜솔', unit: 'comp_am' },
  { id: '4', staff_id: 'b', leave_date: '2026-11-04', status: 'approved', name: '가짜별', unit: 'half_pm' },
];

afterEach(() => cleanup());

function lines(root: ParentNode) {
  return [...root.querySelectorAll('[data-leave-line]')];
}

describe('연차 목록 줄', () => {
  it('카드 없이 한 줄에 날짜·이름·종류·상태가 있고, 사람별은 그 사람만·비대상은 칩에 없다', () => {
    const { container } = render(
      <LeaveListBody
        rows={rows}
        staff={people}
        by="person"
        staffId="a"
        onBy={() => {}}
        onStaff={() => {}}
        sel={new Set()}
        onToggle={() => {}}
        onToggleAll={() => {}}
        onReschedule={() => {}}
        onApprove={() => {}}
        busy={false}
        done={[]}
        error={null}
      />,
    );
    expect(container.querySelector('.card')).toBeNull();
    expect(container.querySelectorAll('.chip').length).toBe(2);
    expect(container.textContent).not.toContain('가짜열두');
    expect(container.textContent).not.toContain('가짜스물넷');
    expect(container.textContent).not.toContain('가짜면제');
    const shown = lines(container);
    expect(shown).toHaveLength(2);
    expect(shown.map((el) => el.textContent?.replace(/\s+/g, ' '))).toEqual([
      expect.stringContaining('가짜솔'),
      expect.stringContaining('가짜솔'),
    ]);
    expect(shown[0]?.textContent).toContain('보상반차');
    expect(shown[0]?.textContent).toContain('확정');
    expect(shown[1]?.textContent).toContain('연차');
    expect(shown[1]?.textContent).toContain('확정');
    expect(shown.every((el) => el.classList.contains('leave-line'))).toBe(true);
    expect(container.querySelector('[role="checkbox"]')).toBeNull();
  });

  it('일자별은 모든 대상의 줄을 날짜 최신순으로 보여주고 신청 중은 한 줄 안에 둔다', () => {
    const { container } = render(
      <LeaveListBody
        rows={rows}
        staff={people}
        by="date"
        staffId={null}
        onBy={() => {}}
        onStaff={() => {}}
        sel={new Set()}
        onToggle={() => {}}
        onToggleAll={() => {}}
        onReschedule={() => {}}
        onApprove={() => {}}
        busy={false}
        done={[]}
        error={null}
      />,
    );
    const shown = lines(container);
    expect(shown.map((el) => el.querySelector('.who')?.textContent)).toEqual(['가짜솔', '가짜별', '가짜별', '가짜솔']);
    expect(shown.map((el) => el.querySelector('.kind')?.textContent)).toEqual(['보상반차', '오후반차', '오전반차', '연차']);
    const pendingLine = container.querySelector('[role="checkbox"]');
    expect(pendingLine?.querySelector('.st')?.textContent).toBe('신청 중');
    expect(pendingLine?.querySelector('button')?.textContent).toBe('시기변경');
    expect(container.querySelector('.card')).toBeNull();
  });

  it('직원 목록은 본인 대기·시기변경만 취소하고, 확정 건과 다른 사람 잔여는 열지 않는다', () => {
    const staffRows: LeaveLine[] = [
      { id: '1', staff_id: 'a', leave_date: '2026-11-02', status: 'approved', name: '가짜솔', unit: 'full' },
      { id: 'wait', staff_id: 'a', leave_date: '2026-11-20', status: 'pending', name: '가짜솔', unit: 'half_am', cancelId: 'wait' },
      { id: 'resh', staff_id: 'a', leave_date: '2026-11-21', status: 'reschedule_requested', name: '가짜솔', unit: 'half_pm', cancelId: 'resh' },
      { id: '2', staff_id: 'b', leave_date: '2026-11-03', status: 'pending', name: '가짜별', unit: 'half_am' },
      { id: '4', staff_id: 'b', leave_date: '2026-11-04', status: 'approved', name: '가짜별', unit: 'half_pm' },
    ];
    const cancelled: string[] = [];
    const { container } = render(
      <MemoryRouter>
        <LeaveListBody
          rows={staffRows}
          staff={people}
          by="date"
          staffId={null}
          onBy={() => {}}
          onStaff={() => {}}
          sel={new Set()}
          onToggle={() => {}}
          onToggleAll={() => {}}
          onReschedule={() => {}}
          onApprove={() => {}}
          busy={false}
          done={[]}
          error={null}
          ownerTools={false}
          whyHref={(row) => (row.staff_id === 'a' ? '/why' : null)}
          onCancel={(row) => cancelled.push(row.cancelId ?? '')}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector('[role="checkbox"]')).toBeNull();
    expect(container.querySelector('[aria-label="시기 변경 요청"]')).toBeNull();
    expect(container.textContent).not.toContain('일괄 승인');
    const cancelButtons = [...container.querySelectorAll('button')].filter((b) => b.textContent === '신청 취소');
    expect(cancelButtons).toHaveLength(2);
    const approved = [...container.querySelectorAll('[data-leave-line]')].filter((el) => el.textContent?.includes('확정'));
    expect(approved.every((el) => !el.textContent?.includes('신청 취소'))).toBe(true);
    expect([...container.querySelectorAll('a.who')].map((a) => a.textContent)).toEqual(['가짜솔', '가짜솔', '가짜솔']);
    expect(container.querySelector('a[aria-label="가짜별 잔여 연차"]')).toBeNull();
    fireEvent.click(cancelButtons[0]!);
    expect(cancelled).toEqual(['resh']);
  });
});

function UrlList() {
  const [params, setParams] = useSearchParams();
  const q = leaveListQuery(params);
  return (
    <>
      <div data-search={params.toString()} />
      <LeaveListBody
        rows={rows}
        staff={people}
        by={q.by}
        staffId={q.staffId}
        onBy={(next) => setParams(leaveListParams(next, null), { replace: true })}
        onStaff={(id) => setParams(leaveListParams('person', id), { replace: true })}
        sel={new Set()}
        onToggle={() => {}}
        onToggleAll={() => {}}
        onReschedule={() => {}}
        onApprove={() => {}}
        busy={false}
        done={[]}
        error={null}
      />
    </>
  );
}

describe('목록 주소', () => {
  it('새로고침에 해당하는 주소가 사람별 선택을 유지하고, 바꾸면 주소도 바뀐다', () => {
    const view = render(
      <MemoryRouter initialEntries={['/calendar?show=list&by=person&staff=a']}>
        <UrlList />
      </MemoryRouter>,
    );
    expect(view.container.querySelector('[data-search]')?.getAttribute('data-search')).toBe('show=list&by=person&staff=a');
    expect(lines(view.container)).toHaveLength(2);
    expect(view.container.querySelector('.chip.on')?.textContent).toBe('가짜솔');

    fireEvent.click(view.getByRole('button', { name: '가짜별' }));
    expect(view.container.querySelector('[data-search]')?.getAttribute('data-search')).toBe('show=list&by=person&staff=b');
    expect(lines(view.container).map((el) => el.querySelector('.kind')?.textContent)).toEqual(['오후반차', '오전반차']);

    fireEvent.click(view.getByRole('button', { name: '일자별' }));
    expect(view.container.querySelector('[data-search]')?.getAttribute('data-search')).toBe('show=list');
    expect(lines(view.container)).toHaveLength(4);
  });
});
