import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { EntryList, compensatoryDateLocked, compensatoryOpenFrom, compensatoryWeekLocked } from '../src/screens/Compensatory';

afterEach(() => cleanup());

function list(props: { owner?: boolean; today: string; entries: { id: string; staffId: string; name: string; day: string; uiLabel: string }[] }) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <EntryList canEdit owner={props.owner ?? false} today={props.today} entries={props.entries} />
    </QueryClientProvider>,
  );
}

describe('지난 보상반차 날짜 변경 화면', () => {
  it('오늘보다 앞인 날만 날짜 변경이 잠긴다', () => {
    expect(compensatoryDateLocked('2026-11-18', '2026-11-19')).toBe(true);
    expect(compensatoryDateLocked('2026-11-19', '2026-11-19')).toBe(false);
    expect(compensatoryDateLocked('2026-11-20', '2026-11-19')).toBe(false);
  });

  it('원장은 지난 날짜 행의 날짜 바꾸기가 꺼져 있고, 앞날은 켜져 있다', () => {
    const view = list({
      owner: true,
      today: '2026-11-19',
      entries: [
        { id: '1', staffId: 'a', name: '가짜지난', day: '2026-11-18', uiLabel: '보상반차' },
        { id: '2', staffId: 'b', name: '가짜앞날', day: '2026-11-20', uiLabel: '보상반차' },
      ],
    });
    const buttons = view.getAllByRole('button', { name: '날짜 바꾸기' });
    expect(buttons).toHaveLength(2);
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
    expect(buttons[0]?.getAttribute('title')).toBe('지난 날짜의 보상반차는 날짜를 바꿀 수 없어요.');
    expect((buttons[1] as HTMLButtonElement).disabled).toBe(false);
    expect(view.getAllByRole('button', { name: '취소' })).toHaveLength(2);
  });
});

describe('보상반차 이번 주 버튼', () => {
  // 2026-03-15 Sunday, 2026-03-16 Monday. The Seoul date flips at 00:00, which is the 23:59 boundary.
  it('일요일은 다음 월요일부터, 월요일은 그 다음 월요일부터 열린다', () => {
    expect(compensatoryOpenFrom('2026-03-15')).toBe('2026-03-16');
    expect(compensatoryOpenFrom('2026-03-16')).toBe('2026-03-23');
    expect(compensatoryWeekLocked('2026-03-16', '2026-03-15')).toBe(false);
    expect(compensatoryWeekLocked('2026-03-16', '2026-03-16')).toBe(true);
    expect(compensatoryWeekLocked('2026-03-23', '2026-03-16')).toBe(false);
  });

  it('원장이 아니면 이번 주와 그 전 행에는 취소·날짜 바꾸기가 없다', () => {
    const view = list({
      today: '2026-03-18',
      entries: [
        { id: '1', staffId: 'a', name: '가짜이번주', day: '2026-03-16', uiLabel: '보상반차' },
        { id: '2', staffId: 'b', name: '가짜지난주', day: '2026-03-09', uiLabel: '보상반차' },
        { id: '3', staffId: 'c', name: '가짜다음주', day: '2026-03-23', uiLabel: '보상반차' },
      ],
    });
    expect(view.queryByRole('button', { name: '날짜 바꾸기' })).toBeTruthy();
    expect(view.getAllByRole('button', { name: '날짜 바꾸기' })).toHaveLength(1);
    expect(view.getAllByRole('button', { name: '취소' })).toHaveLength(1);
    expect(view.getByText('가짜이번주').closest('div')?.querySelector('button')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '날짜 바꾸기' }));
    expect(view.getByLabelText('바꿀 날짜').getAttribute('min')).toBe('2026-03-23');
    expect(view.container.textContent).not.toContain('원장님만');
  });
});
