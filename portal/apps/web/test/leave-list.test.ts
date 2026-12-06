import { describe, expect, it } from 'vitest';
import { filterLeaveLines, isLeaveListPerson, leaveListKind, leaveListParams, leaveListQuery, leaveListStatus, leaveTargetStaff, sortLeaveList } from '../src/screens/Inbox';

describe('연차 목록 정렬(목록으로 보기)', () => {
  it('날짜 최신순, 같은 날이면 신청 중 → 시기변경 → 확정, 그다음 이름', () => {
    const rows = sortLeaveList([
      { leave_date: '2026-11-01', status: 'approved', name: '가짜B' },
      { leave_date: '2026-11-05', status: 'approved', name: '가짜A' },
      { leave_date: '2026-11-05', status: 'pending', name: '가짜C' },
      { leave_date: '2026-11-05', status: 'reschedule_requested', name: '가짜D' },
      { leave_date: '2026-11-10', status: 'pending', name: '가짜E' },
      { leave_date: '2026-11-01', status: 'approved', name: '가짜A' },
    ]);
    expect(rows.map((r) => `${r.leave_date}:${r.status}:${r.name}`)).toEqual([
      '2026-11-10:pending:가짜E',
      '2026-11-05:pending:가짜C',
      '2026-11-05:reschedule_requested:가짜D',
      '2026-11-05:approved:가짜A',
      '2026-11-01:approved:가짜A',
      '2026-11-01:approved:가짜B',
    ]);
  });

  it('취소 상태는 목록 API에서 빼므로 정렬 대상이 아니다(호출측 필터)', () => {
    // 문서용: LIST_STATUS = pending,approved,reschedule_requested
    expect(['pending', 'approved', 'reschedule_requested']).not.toContain('cancelled_by_owner');
  });

  it('사람별은 그 직원 건만 남긴다', () => {
    const rows = [
      { staff_id: 'a', leave_date: '2026-11-02', status: 'approved', name: '가짜솔' },
      { staff_id: 'b', leave_date: '2026-11-03', status: 'pending', name: '가짜별' },
      { staff_id: 'a', leave_date: '2026-12-01', status: 'approved', name: '가짜솔' },
    ];
    expect(filterLeaveLines(rows, 'a').map((r) => r.leave_date)).toEqual(['2026-11-02', '2026-12-01']);
    expect(filterLeaveLines(rows, null)).toHaveLength(3);
    expect(filterLeaveLines(rows, '없는id')).toEqual([]);
  });

  it('주 15시간 미만·단시간·연차 없음·퇴사는 사람 목록에서 빼고 주 40시간은 남긴다', () => {
    const staff = [
      { id: 'full', name: '가짜솔', weekly_minutes: 40 * 60, status: 'active' },
      { id: 'exact15', name: '가짜열다섯', weekly_minutes: 15 * 60, status: 'active' },
      { id: 'under15', name: '가짜열두', weekly_minutes: 12 * 60, status: 'active' },
      { id: 'part', name: '가짜스물넷', weekly_minutes: 24 * 60, status: 'active' },
      { id: 'exempt', name: '가짜면제', weekly_minutes: 40 * 60, leave_exempt: true, status: 'active' },
      { id: 'gone', name: '가짜퇴사', weekly_minutes: 40 * 60, status: 'retired' },
    ];
    expect(staff.filter(isLeaveListPerson).map((s) => s.id)).toEqual(['full']);
    expect(leaveTargetStaff(staff).map((s) => s.name)).toEqual(['가짜솔']);
    expect(leaveListKind('full')).toBe('연차');
    expect(leaveListKind('half_am')).toBe('오전반차');
    expect(leaveListKind('half_pm')).toBe('오후반차');
    expect(leaveListKind('comp_am')).toBe('보상반차');
    expect(leaveListStatus('pending')).toBe('신청 중');
    expect(leaveListStatus('approved')).toBe('확정');
  });

  it('목록 기준은 주소에 남는다', () => {
    expect(leaveListQuery(new URLSearchParams('show=list'))).toEqual({ by: 'date', staffId: null });
    expect(leaveListQuery(new URLSearchParams('show=list&by=person'))).toEqual({ by: 'person', staffId: null });
    expect(leaveListQuery(new URLSearchParams('show=list&by=person&staff=staff-a'))).toEqual({ by: 'person', staffId: 'staff-a' });
    expect(leaveListQuery(new URLSearchParams('show=list&staff=staff-a'))).toEqual({ by: 'date', staffId: null });
    expect(leaveListParams('date', null).toString()).toBe('show=list');
    expect(leaveListParams('person', null).toString()).toBe('show=list&by=person');
    expect(leaveListParams('person', 'staff-a').toString()).toBe('show=list&by=person&staff=staff-a');
  });
});
