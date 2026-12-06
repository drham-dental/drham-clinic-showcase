// 연차 겹침 알림 제외·출근일수 표시 문구(가짜 이름)
import { describe, expect, it } from 'vitest';
import { peopleCount } from '../src/screens/LeaveCalendar';
import { dayListText } from '../src/screens/AttendanceDays';

describe('연차 겹침 알림 제외', () => {
  it('제외 직원은 쉬는 인원에서 빠진다', () => {
    const list = [
      { name: '가짜기공', overlap_exempt: true },
      { name: '가짜가', overlap_exempt: false },
      { name: '가짜나' },
    ];
    expect(peopleCount(list)).toBe(2);
    expect(peopleCount([{ name: '가짜기공', overlap_exempt: true }, { name: '가짜가' }])).toBe(1);
  });
});

describe('출근일수 날짜 목록', () => {
  it('출근한 날만, 출처(카드/데스크 입력) 표시', () => {
    expect(
      dayListText(
        [
          { day: '2026-10-02', status: 'attended', source: 'card' },
          { day: '2026-10-05', status: 'attended', source: 'desk' },
          { day: '2026-10-30', status: 'planned', source: null },
        ],
        '2026-10-29',
      ),
    ).toMatch(/카드.*데스크 입력$/);
  });
});
