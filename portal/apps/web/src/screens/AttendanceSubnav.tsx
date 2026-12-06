// 근태 화면 위의 공통 2·3차 메뉴. 본문은 그대로 두고 줄만 갈아 끼운다.
import { useEffect, useMemo } from 'react';
import { useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useMe } from '../lib/session';
import { attendanceMenu, showsAttendanceChrome, type SubnavConfig } from './attendance-menu';

interface SubnavApi {
  render(root: HTMLElement, config: SubnavConfig): void;
  clear(root: HTMLElement): void;
}

declare global {
  interface Window {
    DentalSubnav?: SubnavApi;
  }
}

function detailId(path: string): string | null {
  const m = /^\/owner\/staff\/([^/]+)(?:\/phone)?$/.exec(path);
  return m ? m[1]! : null;
}

export function AttendanceSubnav() {
  const loc = useLocation();
  const me = useMe();
  const role = me.data?.account?.role;
  const show = !me.isLoading && (role === 'owner' || role === 'desk' || role === 'staff') && showsAttendanceChrome(loc.pathname);
  const selfId = me.data?.account?.staffId ?? null;
  const manager = me.data?.account?.leaveManager === true;
  const pendingQ = useQuery({
    queryKey: ['leave-pending-count'],
    queryFn: () => get<{ count: number }>('/portal/api/leave/pending-count'),
    enabled: show && role === 'owner',
  });
  const roster = show && role === 'owner' && loc.pathname.startsWith('/owner/staff');
  const countQ = useQuery({
    queryKey: ['staff'],
    queryFn: () => get<{ staff: { id: string }[] }>('/api/staff'),
    enabled: roster,
  });
  const id = roster ? detailId(loc.pathname) : null;
  const detailQ = useQuery({
    queryKey: ['staff-detail', id],
    queryFn: () => get<{ staff: { status: string } }>(`/api/staff/${id}`),
    enabled: !!id,
  });
  const config = useMemo(() => {
    if (!show || (role !== 'owner' && role !== 'desk' && role !== 'staff')) return null;
    const status = detailQ.data?.staff.status;
    return attendanceMenu({
      role,
      path: loc.pathname,
      search: loc.search,
      manager,
      pendingCount: pendingQ.data?.count ?? null,
      activeCount: countQ.data ? countQ.data.staff.length : null,
      staffStatus: status === 'retired' || status === 'active' ? status : null,
      selfId,
    });
  }, [show, role, loc.pathname, loc.search, manager, pendingQ.data, countQ.data, detailQ.data, selfId]);
  const key = JSON.stringify(config);
  useEffect(() => {
    if (me.isLoading) return;
    const root = document.getElementById('dental-subnav');
    const api = window.DentalSubnav;
    if (!root || !api) return;
    if (!config) api.clear(root);
    else api.render(root, config);
  }, [me.isLoading, key, config]);
  return null;
}
