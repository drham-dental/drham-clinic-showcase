// 연차 신청 알림에만 '연차에서 보기'.
// 확인(2026-11-15): 포털 leave 라우트는 messenger 로 신청을 보내지 않고, 메신저가 받는 system_notice kind 는 dentweb 뿐이다.
// 0016 의 source 예는 office, Concept 의 신청 표는 leave_request. 그 조합만 연차 신청으로 본다.
// 잠금 화면·토스트에는 신청 본문·이름을 넣지 않는다.
import type { Me } from '../api';
import type { AlertItem } from '../alert/AlertCenter';
import { PortalOpenButton } from './portal-open';

export const LEAVE_APPLICATION = { source: 'office', kind: 'leave_request' } as const;
export const LEAVE_ALERT_TITLE = '연차 신청';

export function isLeaveApplication(notice: { source?: string | null; kind?: string | null } | null | undefined): boolean {
  return notice?.source === LEAVE_APPLICATION.source && notice?.kind === LEAVE_APPLICATION.kind;
}

/** 원장 세션은 승인 대기, 그 외는 달력. 같은 출처의 절대 경로. */
export function leaveCalendarHref(role: Me['role']): string {
  return role === 'owner' ? '/calendar?show=pending' : '/calendar';
}

/** 토스트·Windows 알림용. 이름·신청 본문은 넣지 않는다. */
export function leaveAlert(id: string, role: Me['role']): AlertItem {
  return {
    id,
    title: LEAVE_ALERT_TITLE,
    body: '',
    level: 'normal',
    link: { href: leaveCalendarHref(role), label: '연차에서 보기' },
  };
}

export function LeaveMessageLink({ role, notice }: { role: Me['role']; notice?: { source?: string | null; kind?: string | null } | null | undefined }) {
  if (!isLeaveApplication(notice)) return null;
  return (
    <PortalOpenButton href={leaveCalendarHref(role)} className="link">
      연차에서 보기
    </PortalOpenButton>
  );
}
