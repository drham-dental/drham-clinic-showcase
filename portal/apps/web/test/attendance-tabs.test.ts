import { describe, expect, it } from 'vitest';
import { attendanceMenu, showsAttendanceChrome } from '../src/screens/attendance-menu';

const base = {
  search: '',
  manager: false,
  pendingCount: null as number | null,
  activeCount: null as number | null,
  staffStatus: null as 'active' | 'retired' | null,
};

describe('근태 메뉴', () => {
  it('원장 2차는 연차달력·연차목록·출퇴근·근무시간·명부다', () => {
    const menu = attendanceMenu({ ...base, role: 'owner', path: '/calendar', pendingCount: 4 });
    expect(menu.l2?.map((item) => [item.label, item.href, item.active])).toEqual([
      ['연차달력', '/calendar', true],
      ['연차목록', '/calendar?show=list', false],
      ['출퇴근', '/owner/attendance-review', false],
      ['근무시간', '/owner/hours', false],
      ['직원 명부', '/owner/staff', false],
    ]);
    expect(menu.l2?.[0]?.badge).toEqual({ count: 4 });
    expect(menu.actions).toBeUndefined();
    expect(menu.l3).toBeUndefined();
    const list = attendanceMenu({ ...base, role: 'owner', path: '/calendar', search: '?show=list', pendingCount: 4 });
    expect(list.l2?.find((item) => item.id === 'list')?.active).toBe(true);
    expect(list.l2?.find((item) => item.id === 'calendar')?.active).toBe(false);
    const onWhy = attendanceMenu({ ...base, role: 'owner', path: '/why/staff-1', selfId: null });
    expect(onWhy.l2?.find((item) => item.id === 'list')).toMatchObject({ href: '/calendar?show=list', active: false });
  });

  it('승인 대기가 없으면 달력 뱃지를 붙이지 않는다', () => {
    const menu = attendanceMenu({ ...base, role: 'owner', path: '/calendar', pendingCount: 0 });
    expect(menu.l2?.[0]?.badge).toBeUndefined();
  });

  it('직원 명부는 재직자(회색 개수)·퇴사자로 나뉜다. 설정 주소에는 근태 줄을 붙이지 않는다', () => {
    const roster = attendanceMenu({
      ...base,
      role: 'owner',
      path: '/owner/staff',
      search: '?view=retired',
      activeCount: 8,
    });
    expect(roster.l3?.map((item) => [item.label, item.active, item.badge?.mute ?? false, item.badge?.count])).toEqual([
      ['재직자', false, true, 8],
      ['퇴사자', true, false, undefined],
    ]);
    expect(showsAttendanceChrome('/owner/settings')).toBe(false);
    expect(showsAttendanceChrome('/owner/leave-settings/home')).toBe(false);
    expect(showsAttendanceChrome('/settings/attendance')).toBe(false);
    expect(showsAttendanceChrome('/settings/portal')).toBe(false);
  });

  it('메뉴 스냅샷(리뷰 수정 1차 PR-2): 직원 = 연차달력·연차상세, 중간관리자 = +중간관리자, 데스크 = +직원 명부, 원장 = 그대로', () => {
    const snap = (m: ReturnType<typeof attendanceMenu>) => m.l2?.map((item) => [item.label, item.href]);
    const staff = attendanceMenu({ ...base, role: 'staff', path: '/calendar', selfId: 'staff-1' });
    expect(snap(staff)).toEqual([
      ['연차달력', '/calendar'],
      ['연차상세', '/why'],
    ]);
    const manager = attendanceMenu({ ...base, role: 'staff', path: '/calendar/manage', manager: true, selfId: 'staff-1' });
    expect(snap(manager)).toEqual([
      ['연차달력', '/calendar'],
      ['연차상세', '/why'],
      ['중간관리자', '/calendar/manage'],
    ]);
    expect(manager.l2?.find((item) => item.id === 'manage')?.active).toBe(true);
    // 데스크 공용 계정에는 중간관리자 메뉴가 없다(서버가 manager 를 주지 않지만, 줘도 그리지 않음)
    const desk = attendanceMenu({ ...base, role: 'desk', path: '/calendar', manager: true, selfId: 'desk-1' });
    expect(snap(desk)).toEqual([
      ['연차달력', '/calendar'],
      ['연차상세', '/why'],
      ['직원 명부', '/owner/staff'],
    ]);
    const owner = attendanceMenu({ ...base, role: 'owner', path: '/calendar' });
    expect(snap(owner)).toEqual([
      ['연차달력', '/calendar'],
      ['연차목록', '/calendar?show=list'],
      ['출퇴근', '/owner/attendance-review'],
      ['근무시간', '/owner/hours'],
      ['직원 명부', '/owner/staff'],
    ]);
    for (const m of [staff, manager, desk]) {
      expect(m.actions).toBeUndefined();
      expect(m.l2?.some((item) => ['원장 설정', '설정', '출퇴근', '내 기록', '연차목록'].includes(item.label))).toBe(false);
    }
    expect(showsAttendanceChrome('/calendar/manage')).toBe(true);
  });

  it('직원·데스크 연차목록은 본인 잔여 연차 설명에서만 켜지고 다른 사람 주소는 열지 않는다', () => {
    const self = 'staff-1';
    const other = 'staff-2';
    for (const role of ['staff', 'desk'] as const) {
      const onSelf = attendanceMenu({ ...base, role, path: '/why', selfId: self });
      const onOwnId = attendanceMenu({ ...base, role, path: `/why/${self}`, selfId: self });
      const onOther = attendanceMenu({ ...base, role, path: `/why/${other}`, selfId: self });
      for (const menu of [onSelf, onOwnId, onOther]) {
        expect(menu.l2?.find((item) => item.id === 'list')?.href).toBe('/why');
      }
      expect(onSelf.l2?.find((item) => item.id === 'list')?.active).toBe(true);
      expect(onOwnId.l2?.find((item) => item.id === 'list')?.active).toBe(true);
      expect(onOwnId.l2?.find((item) => item.id === 'calendar')?.active).toBe(false);
      expect(onOther.l2?.find((item) => item.id === 'list')?.active).toBe(false);
      expect(onOther.l2?.some((item) => item.href?.includes(other))).toBe(false);
    }
  });

  it('퇴사한 직원 상세는 퇴사자 메뉴가 켜진다', () => {
    const menu = attendanceMenu({
      ...base,
      role: 'owner',
      path: '/owner/staff/abc',
      staffStatus: 'retired',
      activeCount: 8,
    });
    expect(menu.l3?.find((item) => item.id === 'former')?.active).toBe(true);
    expect(menu.l3?.find((item) => item.id === 'active')?.active).toBe(false);
  });
});
