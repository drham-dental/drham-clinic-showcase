import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CalendarLegend, MonthGrid, type CalEntry, type CalendarDay } from '../src/screens/LeaveCalendar';

const holidays = new Map<string, CalendarDay>([
  ['2026-12-25', { day: '2026-12-25', kind: 'public_holiday', name: '크리스마스' }],
  ['2026-12-28', { day: '2026-12-28', kind: 'clinic_closed', name: '가짜휴진' }],
]);

const entries: CalEntry[] = [
  { leave_date: '2026-12-01', name: '가짜솔', unit: 'comp_am', status: 'approved' },
  { leave_date: '2026-12-02', name: '가짜솔', unit: 'comp_am', status: 'approved' },
  { leave_date: '2026-12-02', name: '가짜별', unit: 'comp_am', status: 'approved' },
  { leave_date: '2026-12-03', name: '가짜솔', unit: 'comp_am', status: 'approved' },
  { leave_date: '2026-12-03', name: '가짜연', unit: 'full', status: 'approved' },
  { leave_date: '2026-12-03', name: '가짜오', unit: 'half_am', status: 'approved' },
  { leave_date: '2026-12-03', name: '가짜달', unit: 'half_pm', status: 'pending' },
  { leave_date: '2026-12-07', name: '가짜연', unit: 'full', status: 'approved' },
  { leave_date: '2026-12-07', name: '가짜오', unit: 'half_am', status: 'approved' },
  { leave_date: '2026-12-07', name: '가짜후', unit: 'half_pm', status: 'approved' },
  { leave_date: '2026-12-07', name: '가짜달', unit: 'full', status: 'pending' },
];

afterEach(() => cleanup());

function cell(root: ParentNode, day: string) {
  const el = root.querySelector(`[data-day="${day}"]`);
  if (!el) throw new Error(day);
  return el;
}

describe('달력 칸 배치', () => {
  it('보상반차는 맨 위 한 줄, 차감 연차·신청 중만 그 아래. 없는 날도 줄 높이를 남긴다', () => {
    const { container } = render(<MonthGrid y={2026} m={12} entries={entries} holidays={holidays} onDay={() => {}} />);

    const one = cell(container, '2026-12-01');
    expect(one.querySelector('[data-comp-row]')?.getAttribute('data-comp-row')).toBe('filled');
    expect(one.querySelectorAll('.comp-row .name-chip')).toHaveLength(1);
    expect(one.querySelector('.comp-row .name-chip')?.getAttribute('data-zone')).toBe('comp');
    expect(one.querySelector('.comp-row .name-chip svg.mark')).toBeTruthy();
    expect(one.querySelectorAll('.zones > .name-chip')).toHaveLength(0);

    const two = cell(container, '2026-12-02');
    expect([...two.querySelectorAll('.comp-row .name-chip')].map((n) => n.getAttribute('aria-label'))).toEqual([
      '가짜별 보상반차 오전',
      '가짜솔 보상반차 오전',
    ]);
    expect(two.querySelector('.comp-row')?.classList.contains('has-two')).toBe(true);

    const both = cell(container, '2026-12-03');
    const kids = [...both.querySelector('.zones')!.children];
    expect(kids[0]?.getAttribute('data-comp-row')).toBe('filled');
    expect(kids.slice(1).map((n) => n.getAttribute('data-zone'))).toEqual(['half_pm', 'full', 'half_am']);
    expect(both.querySelector('.zones > .name-chip.pending')?.getAttribute('data-zone')).toBe('half_pm');
    expect(both.querySelector('.comp-row .name-chip.pending')).toBeNull();

    const empty = cell(container, '2026-12-04');
    expect(empty.querySelector('[data-comp-row]')?.getAttribute('data-comp-row')).toBe('empty');
    expect(empty.querySelector('[data-comp-row]')?.getAttribute('aria-hidden')).toBe('true');
    expect(cell(container, '2026-12-06').querySelector('[data-comp-row="empty"]')).toBeTruthy();

    const overflow = cell(container, '2026-12-07');
    expect(overflow.querySelector('[data-comp-row="empty"]')).toBeTruthy();
    expect(overflow.querySelectorAll('.zones > .name-chip')).toHaveLength(2);
    expect(overflow.querySelector('.zones > .more')?.textContent).toBe('+2');

    expect(cell(container, '2026-12-25').querySelector('.comp-row')).toBeNull();
    expect(cell(container, '2026-12-25').classList.contains('holiday')).toBe(true);
    expect(cell(container, '2026-12-28').querySelector('.comp-row')).toBeNull();
    expect(cell(container, '2026-12-28').classList.contains('closure')).toBe(true);
  });

  it('범례로 보상반차만 보면 아래 연차 칩은 빠지고 빈 줄 높이는 남는다', () => {
    const { container } = render(<MonthGrid y={2026} m={12} entries={entries} holidays={holidays} onDay={() => {}} filter="comp" />);
    expect(cell(container, '2026-12-03').querySelectorAll('.comp-row .name-chip')).toHaveLength(1);
    expect(cell(container, '2026-12-03').querySelector('.zones > .name-chip')).toBeNull();
    expect(cell(container, '2026-12-07').querySelector('[data-comp-row="empty"]')).toBeTruthy();
    expect(cell(container, '2026-12-25').querySelector('.comp-row')).toBeNull();
  });

  it('범례 항목은 그대로다', () => {
    const view = render(<CalendarLegend filter="all" onFilter={() => {}} />);
    expect(within(view.container).getAllByRole('button').map((b) => b.textContent)).toEqual(['연차', '오전 반차', '오후 반차', '보상반차', '공휴일', '휴진']);
  });

  it('11월 말 흐린 칸에 12월 연차·보상반차·공휴일·휴진이 보이고 누르면 그 날이 열린다', () => {
    const opened: string[] = [];
    const outsideEntries: CalEntry[] = [
      { leave_date: '2026-11-02', name: '가짜연', unit: 'full', status: 'approved' },
      { leave_date: '2026-12-01', name: '가짜솔', unit: 'comp_am', status: 'approved' },
      { leave_date: '2026-12-01', name: '가짜별', unit: 'half_am', status: 'pending' },
      { leave_date: '2026-12-03', name: '가짜오', unit: 'half_pm', status: 'approved' },
    ];
    const outsideHolidays = new Map<string, CalendarDay>([
      ['2026-12-05', { day: '2026-12-05', kind: 'public_holiday', name: '가짜공휴' }],
      ['2026-12-04', { day: '2026-12-04', kind: 'clinic_closed', name: '가짜휴진' }],
    ]);
    const { container } = render(
      <MonthGrid y={2026} m={11} entries={outsideEntries} holidays={outsideHolidays} onDay={(d) => opened.push(d)} />,
    );

    expect(container.querySelectorAll('.cell.blank')).toHaveLength(0);
    expect(container.querySelectorAll('.cal .cell')).toHaveLength(35);
    expect(cell(container, '2026-11-01').classList.contains('outside')).toBe(false);

    const lead = cell(container, '2026-12-01');
    expect(lead.classList.contains('outside')).toBe(true);
    expect(lead.querySelector('.num')?.textContent).toBe('1');
    expect(lead.querySelector('[data-comp-row]')?.getAttribute('data-comp-row')).toBe('filled');
    expect(lead.querySelector('.comp-row .name-chip')?.getAttribute('data-zone')).toBe('comp');
    expect(lead.querySelector('.zones > .name-chip.pending')?.getAttribute('data-zone')).toBe('half_am');
    fireEvent.click(lead);
    expect(opened).toEqual(['2026-12-01']);

    const half = cell(container, '2026-12-03');
    expect(half.classList.contains('outside')).toBe(true);
    expect(half.querySelector('.name-chip')?.getAttribute('data-zone')).toBe('half_pm');
    fireEvent.keyDown(half, { key: 'Enter' });
    expect(opened).toEqual(['2026-12-01', '2026-12-03']);

    const holiday = cell(container, '2026-12-05');
    expect(holiday.classList.contains('outside')).toBe(true);
    expect(holiday.classList.contains('holiday')).toBe(true);
    expect(holiday.querySelector('.hol-name')?.textContent).toBe('가짜공휴');
    expect(holiday.querySelector('.comp-row')).toBeNull();
    fireEvent.click(holiday);
    expect(opened).toEqual(['2026-12-01', '2026-12-03']);

    const closed = cell(container, '2026-12-04');
    expect(closed.classList.contains('outside')).toBe(true);
    expect(closed.classList.contains('closure')).toBe(true);
    expect(closed.textContent).toContain('휴진');
    expect(closed.textContent).toContain('가짜휴진');

    const inside = cell(container, '2026-11-02');
    expect(inside.classList.contains('outside')).toBe(false);
    fireEvent.click(inside);
    expect(opened).toEqual(['2026-12-01', '2026-12-03', '2026-11-02']);
  });

  it('12월 앞뒤 칸은 흐리고 전년 말·다음 해 공휴일과 연차를 보여 준다', () => {
    const boundaryHolidays = new Map<string, CalendarDay>([
      ['2027-01-01', { day: '2027-01-01', kind: 'public_holiday', name: '가짜신정' }],
    ]);
    const boundaryEntries: CalEntry[] = [
      { leave_date: '2026-11-30', name: '가짜오', unit: 'half_pm', status: 'approved' },
      { leave_date: '2027-01-02', name: '가짜달', unit: 'comp_am', status: 'approved' },
    ];
    const { container } = render(
      <MonthGrid y={2026} m={12} entries={boundaryEntries} holidays={boundaryHolidays} onDay={() => {}} />,
    );

    const before = cell(container, '2026-11-29');
    expect(before.classList.contains('outside')).toBe(true);
    expect(before.classList.contains('sunday')).toBe(true);
    expect(before.querySelector('.num')?.textContent).toBe('29');

    const beforeLeave = cell(container, '2026-11-30');
    expect(beforeLeave.classList.contains('outside')).toBe(true);
    expect(beforeLeave.querySelector('.name-chip')?.getAttribute('data-zone')).toBe('half_pm');
    expect(beforeLeave.querySelector('.name-chip')?.getAttribute('aria-label')).toBe('가짜오 오후 반차');

    expect(cell(container, '2026-12-01').classList.contains('outside')).toBe(false);

    const nextHoliday = cell(container, '2027-01-01');
    expect(nextHoliday.classList.contains('outside')).toBe(true);
    expect(nextHoliday.classList.contains('holiday')).toBe(true);
    expect(nextHoliday.querySelector('.hol-name')?.textContent).toBe('가짜신정');
    expect(nextHoliday.querySelector('.num')?.textContent).toBe('1');

    const nextLeave = cell(container, '2027-01-02');
    expect(nextLeave.classList.contains('outside')).toBe(true);
    expect(nextLeave.querySelector('[data-comp-row="filled"] .name-chip')?.getAttribute('aria-label')).toBe('가짜달 보상반차 오전');
  });
});
