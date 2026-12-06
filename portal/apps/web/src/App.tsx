// 화면 경로와 공통 처리: 미등록 기기·세션 만료·첫 설치 강제·기기별 자동 로그아웃.
import { useCallback, useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { onApiError } from './lib/api';
import { guardBounce, rememberLoginNext } from './lib/next';
import { IDLE_SECONDS, useLogout, useMe, useToast } from './lib/session';
import { Loading, PreviewBar } from './components/ui';
import { AttendanceDays } from './screens/AttendanceDays';
import { Home } from './screens/Home';
import { Unregistered } from './screens/Unregistered';
import { StaffLogin } from './screens/StaffLogin';
import { AdminLogin } from './screens/AdminLogin';
import { RetentionScreen } from './screens/Retention';
import { Setup } from './screens/Setup';
import { StaffHome } from './screens/StaffHome';
import { LeaveDone } from './screens/LeaveRequest';
import { OwnerHome } from './screens/OwnerHome';
import { WeekHours } from './screens/WeekHours';
import { HourlyWork } from './screens/HourlyWork';
import { AttendanceReview } from './screens/AttendanceReview';
import { Display } from './screens/Display';
import { StaffDetail } from './screens/StaffDetail';
import { Roster } from './screens/Roster';
import { LeaveCalendar, ManageLeave } from './screens/LeaveCalendar';
import { Kiosk } from './screens/Kiosk';
import { Dashboard } from './screens/Dashboard';
import { LanBoard } from './screens/LanBoard';
import { LanPhonePage } from './screens/LanPhonePage';
import { Devices } from './screens/Devices';
import { Why } from './screens/Why';
import { CommonHome } from './screens/CommonHome';
import { DeskHome } from './screens/DeskHome';
import { AccountPassword } from './screens/AccountPassword';
import { PinChange } from './screens/PinChange';
import { Compensatory } from './screens/Compensatory';
import { AttendanceSubnav } from './screens/AttendanceSubnav';
import { SettingsDetail, SettingsHome } from './screens/MenuSettings';

type Role = 'owner' | 'desk' | 'staff';

/** 로그인한 역할만. 다른 역할은 그 역할 화면으로.
 *  `/` 로 보내면 첫 화면(메신저)으로 문서 전체를 바꾸는데, 그 이동이 끝나기 전에
 *  다음 주소(/reports 등)를 열면 load 가 끊기고 화면이 안 끝난다. */
function Guard({ roles, children, allowSetup }: { roles: Role[]; children: ReactNode; allowSetup?: boolean }) {
  const { data: me, isLoading } = useMe();
  const loc = useLocation();
  if (isLoading) return <Loading />;
  if (!me?.device) return <Navigate to="/unregistered" replace />;
  const a = me.account;
  // 로그인 전: 메신저가 붙인 ?staff·?next는 로그인 화면으로 그대로 넘김.
  // 직원 근태 주소는 바로 직원 로그인 화면으로(2026-12-01 원장님 "근태 누르면 직원 로그인만"), 그 밖은 공용 첫 화면.
  if (!a) {
    const bounce = guardBounce(loc.pathname, loc.search, me.device.purpose);
    rememberLoginNext(bounce.intent);
    return <Navigate to={bounce.to} replace />;
  }
  if (!roles.includes(a.role)) return <Navigate to={homeOf(a.role)} replace />;
  if (!a.setupComplete && !allowSetup) return <Navigate to={a.role === 'owner' ? '/admin/setup' : '/account/password'} replace />;
  // 첫 PIN 그대로인 직원: 본인 PIN으로 바꾼 뒤 원래 가려던 화면으로
  if (a.role === 'staff' && a.pinIsInitial && !allowSetup) return <Navigate to={`/account/pin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

export function homeOf(role: Role | undefined): string {
  return role === 'owner' ? '/owner' : role === 'desk' ? '/desk' : role === 'staff' ? '/me' : '/';
}

export function App() {
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  const toast = useToast();
  const me = useMe().data;
  const logout = useLogout();

  // 어디서 오류가 나도 같은 처리
  useEffect(
    () =>
      onApiError((e) => {
        if (e.code === 'unregistered_device') {
          qc.setQueryData(['me'], null);
          nav('/unregistered');
        } else if (e.code === 'session_expired' || e.code === 'login_required') {
          qc.invalidateQueries({ queryKey: ['me'] });
          if (e.code === 'session_expired') toast('오래 사용하지 않아 자동으로 로그아웃되었습니다.');
          nav(me?.device?.purpose === 'kiosk' && loc.pathname.startsWith('/kiosk') ? '/kiosk' : '/');
        } else if (e.code === 'display_read_only') {
          nav('/display');
        } else if (e.code === 'setup_required') {
          nav('/admin/setup');
        } else if (e.code === 'password_change_required') {
          nav('/account/password');
        } else if (e.code === 'pin_change_required') {
          qc.invalidateQueries({ queryKey: ['me'] });
          if (!loc.pathname.startsWith('/account/pin')) nav(`/account/pin?next=${encodeURIComponent(loc.pathname + loc.search)}`);
        }
      }),
    [nav, qc, toast, me?.device?.purpose, loc.pathname, loc.search],
  );

  // 무조작 자동 로그아웃: 원장 설정값(서버가 me.account.idleSeconds로 알려 줌, 0 = 없음). 키오스크 대기 화면은 로그인 없음
  const idle = me?.account && me.device ? (me.account.idleSeconds ?? IDLE_SECONDS[me.device.purpose]) : null;
  const onIdle = useCallback(async () => {
    await logout();
    toast('오래 사용하지 않아 자동으로 로그아웃되었습니다.');
    nav('/');
  }, [logout, nav, toast]);
  useIdleTimer(idle, onIdle);

  return (
    <>
      <PreviewBar />
      <AttendanceSubnav />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/unregistered" element={<Unregistered />} />
        <Route path="/login" element={<StaffLogin />} />
        <Route path="/admin/login" element={<AdminLogin />} />
        <Route path="/admin/setup" element={<Guard roles={['owner']} allowSetup><Setup /></Guard>} />
        <Route path="/account/password" element={<Guard roles={['desk', 'owner']} allowSetup><AccountPassword /></Guard>} />
        <Route path="/account/pin" element={<Guard roles={['staff']} allowSetup><PinChange /></Guard>} />
        <Route path="/me" element={<Guard roles={['staff', 'desk']}><StaffHome /></Guard>} />
        <Route path="/me/request" element={<Guard roles={['staff', 'desk', 'owner']}><RequestRoute /></Guard>} />
        <Route path="/me/done" element={<Guard roles={['staff', 'desk']}><LeaveDone /></Guard>} />
        <Route path="/why/:staffId?" element={<Guard roles={['staff', 'desk', 'owner']}><Why /></Guard>} />
        <Route path="/calendar" element={<Guard roles={['staff', 'desk', 'owner']}><LeaveCalendar /></Guard>} />
        <Route path="/calendar/manage" element={<Guard roles={['staff']}><ManageLeave /></Guard>} />
        <Route path="/compensatory" element={<Guard roles={['staff', 'desk', 'owner']}><Compensatory /></Guard>} />
        <Route path="/hourly-work" element={<Guard roles={['desk', 'owner']}><HourlyWork /></Guard>} />
        <Route path="/attendance-days" element={<Guard roles={['desk', 'owner']}><AttendanceDays /></Guard>} />
        <Route path="/home" element={<Guard roles={['owner', 'desk', 'staff']}><CommonHome /></Guard>} />
        <Route path="/desk" element={<Guard roles={['desk', 'staff']}><DeskHome /></Guard>} />
        <Route path="/owner" element={<Guard roles={['owner']}><OwnerHome /></Guard>} />
        {/* 2026-10-24 원장님: 승인 대기함은 연차 달력과 한 화면 — 옛 주소는 달력(승인 대기만)으로 */}
        <Route path="/owner/inbox" element={<Navigate to="/calendar?show=pending" replace />} />
        <Route path="/owner/staff" element={<Guard roles={['owner', 'desk']}><Roster /></Guard>} />
        <Route path="/owner/staff/:id" element={<Guard roles={['owner']}><StaffDetail /></Guard>} />
        <Route path="/owner/staff/:id/phone" element={<Guard roles={['owner', 'desk']}><LanPhonePage /></Guard>} />
        <Route path="/lan-attendance" element={<Guard roles={['owner', 'desk']}><LanBoard /></Guard>} />
        <Route path="/owner/hours" element={<Guard roles={['owner']}><WeekHours /></Guard>} />
        <Route path="/owner/attendance-review" element={<Guard roles={['owner']}><AttendanceReview /></Guard>} />
        <Route path="/owner/system" element={<Guard roles={['owner']}><Dashboard /></Guard>} />
        <Route path="/owner/retention" element={<Guard roles={['owner']}><RetentionScreen /></Guard>} />
        <Route path="/settings" element={<Guard roles={['owner']}><SettingsHome /></Guard>} />
        <Route path="/settings/:menu" element={<Guard roles={['owner']}><SettingsDetail /></Guard>} />
        <Route path="/owner/settings" element={<Navigate to="/settings" replace />} />
        <Route path="/owner/leave-settings" element={<Navigate to="/settings/attendance" replace />} />
        <Route path="/owner/leave-settings/comp" element={<Navigate to="/settings/attendance" replace />} />
        <Route path="/owner/leave-settings/menus" element={<Navigate to="/settings/portal" replace />} />
        <Route path="/owner/leave-settings/home" element={<Navigate to="/settings/portal" replace />} />
        <Route path="/owner/leave-settings/:part" element={<Navigate to="/settings/attendance" replace />} />
        <Route path="/owner/devices" element={<Guard roles={['owner']}><Devices /></Guard>} />
        <Route path="/kiosk" element={<Kiosk />} />
        <Route path="/display" element={<Display />} />
        {/* 보고서 서버가 이 경로를 안 받으면 셸이 받는다. 첫 화면으로 location.replace 하면
            문서 load 가 끊기고, 도착지가 다시 /reports 이면 돌다가 멈춘다. 역할 홈으로만 보낸다. */}
        <Route path="/reports" element={<ReportsShell />} />
        <Route path="/reports/*" element={<ReportsShell />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}

function ReportsShell() {
  const me = useMe();
  if (me.isLoading) return <Loading />;
  const role = me.data?.account?.role;
  if (role === 'owner') return <Navigate to="/owner" replace />;
  if (role === 'desk') return <Navigate to="/desk" replace />;
  if (role === 'staff') return <Navigate to="/me" replace />;
  return <Navigate to="/" replace />;
}

/** 옛 연차 신청 주소. 신청은 연차 달력에서 한다. */
function RequestRoute() {
  return <Navigate to="/calendar" replace />;
}

function useIdleTimer(seconds: number | null, onTimeout: () => void) {
  useEffect(() => {
    if (!seconds) return;
    let timer = window.setTimeout(onTimeout, seconds * 1000);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(onTimeout, seconds * 1000);
    };
    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [seconds, onTimeout]);
}
