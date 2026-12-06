// 데스크 홈 — 백업 경고 문구, 연차 달력·명부(기본 정보만), 내 연차.
// 리뷰 수정 1차 PR-2(2026-11-26 Q1): 데스크 공용 계정은 대리 신청·승인 대기 보기·보상반차 입력을 하지 않는다.
// 대리 신청은 중간관리자(원장님이 지정한 직원의 개인 로그인, 어느 기기든)가 /calendar/manage 에서 한다. 직원 계정으로 /desk 에 오면 그쪽으로 보낸다.
import { Navigate, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useMe } from '../lib/session';
import { Header, Loading, Status } from '../components/ui';

export function DeskHome() {
  const me = useMe().data;
  const role = me?.account?.role;
  const isDesk = role === 'desk';
  const nav = useNavigate();
  const warn = useQuery<{ ok: boolean; message: string }>({ queryKey: ['backup-warning'], queryFn: () => get('/api/ops/backup-warning'), enabled: isDesk });
  if (!role) return <Loading />;
  if (role === 'staff') return <Navigate to={me?.account?.leaveManager ? '/calendar/manage' : '/me'} replace />;
  return (
    <>
      <Header title="데스크" back={false} />
      <main className="page">
        {warn.data && <Status tone={warn.data.ok ? 'green' : 'red'}>{warn.data.message}</Status>}
        <div className="grid" style={{ '--min': '220px', gap: 16 } as React.CSSProperties}>
          <button className="card clickable stack" style={{ gap: 6 }} onClick={() => nav('/calendar')}>
            <b>연차 달력</b>
            <span className="small sub">동료 연차(이름·날짜)와 내 연차 신청</span>
          </button>
          <button className="card clickable" onClick={() => nav('/owner/staff')}><b>직원 명부</b></button>
          <button className="card clickable" onClick={() => nav('/lan-attendance')}><b>자동 출석</b></button>
          <button className="card clickable" onClick={() => nav('/home')}><b>메신저 · 할 일</b></button>
          <button className="card clickable" onClick={() => nav('/me')}><b>내 연차</b></button>
          <button className="card clickable" onClick={() => nav('/attendance-days')}><b>출근일수 달력(일당)</b></button>
          <button className="card clickable" onClick={() => nav('/hourly-work')}><b>근로시간 합산(시급)</b></button>
        </div>
        <span className="small sub">다른 직원 연차 대리 신청은 중간관리자가 이 PC에서 본인 PIN으로 로그인해 '중간관리자' 메뉴에서 합니다.</span>
      </main>
    </>
  );
}
