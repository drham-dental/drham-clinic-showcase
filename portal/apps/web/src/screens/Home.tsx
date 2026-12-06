// ① 첫 화면 — 날짜·큰 시계 + 큰 타일. 로그인돼 있으면 각자 홈으로.
import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useMe } from '../lib/session';
import { longDate, seoulToday } from '../lib/format';
import { CLINIC, Loading } from '../components/ui';
import { homeOf } from '../App';
import { takeLoginNext, withLoginNext } from '../lib/next';
import { accountEntryHref, leavesSpa, type NavLanding } from './nav-landing';
import { surgeryShortcut } from './portal-home-view';

export function useClock(offsetMs = 0) {
  const [now, setNow] = useState(() => new Date(Date.now() + offsetMs));
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date(Date.now() + offsetMs)), 1000);
    return () => window.clearInterval(t);
  }, [offsetMs]);
  return now;
}

/** '오후 2:05' */
export function koreanClock(d: Date): string {
  const s = new Date(d.getTime() + 9 * 3600_000);
  const h = s.getUTCHours();
  const m = String(s.getUTCMinutes()).padStart(2, '0');
  return `${h < 12 ? '오전' : '오후'} ${h % 12 === 0 ? 12 : h % 12}:${m}`;
}

/** ?portal=1 이나 메신저에서 돌아온 경우는 랜딩으로 다시 보내지 않고 공통 첫 화면(/home)에 둔다. */
export function explicitPortalVisit(entry: string, referrer = '', origin = typeof window === 'undefined' ? '' : window.location.origin): boolean {
  const q = entry.includes('?') ? entry.slice(entry.indexOf('?')) : '';
  if (new URLSearchParams(q).get('portal') === '1') return true;
  if (!referrer || !origin) return false;
  try {
    const from = new URL(referrer);
    if (from.origin !== origin) return false;
    return from.pathname === '/messenger' || from.pathname.startsWith('/messenger/');
  } catch {
    return false;
  }
}

/** 원장 세션의 기본 첫 화면은 원장 홈. ?portal=1 은 공통 첫 화면. 그 밖에는 역할별 홈.
 *  좌석에 첫 화면이 저장돼 있으면 Home 이 메뉴의 landing 을 먼저 쓴다. */
export function portalLanding(entry: string, role: 'owner' | 'desk' | 'staff', setupComplete: boolean): string {
  if (!setupComplete) return role === 'owner' ? '/admin/setup' : '/account/password';
  const q = entry.includes('?') ? entry.slice(entry.indexOf('?')) : '';
  if (new URLSearchParams(q).get('portal') === '1') return '/home';
  if (role === 'owner') return '/owner';
  return homeOf(role);
}

export function AccountEntry({ role, setupComplete }: { role: 'owner' | 'desk' | 'staff'; setupComplete: boolean }) {
  const menu = useQuery<{ landing: NavLanding | null }>({
    queryKey: ['nav-menu'],
    queryFn: () => get('/portal/nav/menu'),
    enabled: setupComplete,
    retry: false,
  });
  const here = window.location.pathname + window.location.search;
  const referrer = typeof document === 'undefined' ? '' : document.referrer;
  const path = !setupComplete
    ? portalLanding(here, role, false)
    : menu.isLoading
      ? null
      : accountEntryHref({
          role,
          setupComplete: true,
          entry: here,
          landing: menu.isError ? null : (menu.data?.landing ?? null),
          origin: window.location.origin,
          stay: explicitPortalVisit(here, referrer, window.location.origin),
        });
  // 그리는 중에 location.replace 하면 지금 문서의 load 가 취소된다.
  // /reports 처럼 셸이 다시 받는 주소면 그 취소가 반복되어 화면이 안 끝난다.
  useEffect(() => {
    if (!path || !leavesSpa(path)) return;
    let live = true;
    const go = () => {
      if (live) window.location.replace(path);
    };
    if (document.readyState === 'complete') go();
    else window.addEventListener('load', go, { once: true });
    return () => {
      live = false;
      window.removeEventListener('load', go);
    };
  }, [path]);
  if (!setupComplete) return <Navigate to={portalLanding(here, role, false)} replace />;
  if (!path || leavesSpa(path)) return <Loading />;
  return <Navigate to={path} replace />;
}

export function Home() {
  const { data: me, isLoading } = useMe();
  const nav = useNavigate();
  const now = useClock();
  // /api/auth/me 가 끝나 역할이 알려지기 전에는 메신저로 보내지 않는다.
  if (isLoading) return <Loading />;
  if (!me?.device) return <Navigate to="/unregistered" replace />;
  // 대기실 TV는 표시 전용 화면만
  if (me.device.purpose === 'display') return <Navigate to="/display" replace />;
  if (me.account) return <AccountEntry role={me.account.role} setupComplete={me.account.setupComplete} />;
  const purpose = me.device.purpose;
  const adminAllowed = purpose === 'owner' || purpose === 'desk';
  const surgery = surgeryShortcut(me.device, null);
  return (
    <main className="page center">
      <div className="stack" style={{ alignItems: 'flex-start' }}>
        <span className="badge">{CLINIC}</span>
        <div className="sub">{longDate(seoulToday(now))}</div>
        <div className="display num">{koreanClock(now)}</div>
      </div>
      <div className="grid" style={{ '--min': '260px' } as React.CSSProperties}>
        <button className="tile navy" onClick={() => nav(withLoginNext('/login', takeLoginNext()))}>
          <span className="label">직원 로그인</span>
          <span className="desc">이름 선택 후 PIN</span>
        </button>
        {surgery && (
          <a className="tile deep" href={surgery} data-tile="surgery">
            <span className="label">수술일정</span>
          </a>
        )}
        {purpose === 'kiosk' && (
          <button className="tile deep" onClick={() => nav('/kiosk')}>
            <span className="label">출퇴근 찍기</span>
            <span className="desc">QR 카드를 대면 자동 기록</span>
          </button>
        )}
        {adminAllowed ? (
          <button className="tile" onClick={() => nav(withLoginNext('/admin/login', takeLoginNext()))}>
            <span className="label">관리자 로그인</span>
            <span className="desc sub">{purpose === 'desk' ? '원장·데스크 · 아이디 · 비밀번호' : '원장 전용 · 아이디 · 비밀번호 · OTP'}</span>
          </button>
        ) : (
          <div className="tile" style={{ cursor: 'default', boxShadow: 'none' }}>
            <span className="label" style={{ fontSize: 24 }}>관리자 로그인</span>
            <span className="desc sub">공용 기기에서는 쓸 수 없습니다. 원장실 PC·데스크 PC에서 로그인하세요.</span>
          </div>
        )}
      </div>
      <p className="caption">PIN을 잊었다면 원장님께 초기화를 요청하세요.</p>
    </main>
  );
}
