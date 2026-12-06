// 원장 자리만: 대화 목록 위 한 줄. 숫자만. 환자 정보는 받지 않는다.
// 포털이 권한을 검사한다. 메신저 서버는 이 주소를 프록시하지 않는다.
import { useEffect, useState } from 'react';
import { leaveCalendarHref } from './leave-link';
import { LEAVE_PENDING_COUNT_URL, SURGERY_TODAY_COUNT_URL, SURGERY_URL } from './portal';
import { RESYNC_EVENT } from '../live';
import { PortalOpenButton, portalLoginUrl } from './portal-open';

/** {"count": 정수} 만 받는다. 그 외(문자·없음·음수·소수)는 숨김. */
export function countOf(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null;
  const n = (body as { count?: unknown }).count;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return null;
  return n;
}

type CountRead = { n: number | null; login: boolean };

async function readCount(url: string): Promise<CountRead> {
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    // 401 = 로그인 풀림. 403·그 외 실패·숫자 아님은 그 칸만 숨긴다.
    if (res.status === 401) return { n: null, login: true };
    if (!res.ok) return { n: null, login: false };
    return { n: countOf(await res.json()), login: false };
  } catch {
    return { n: null, login: false };
  }
}

/** active 가 아니면 그리지 않고 요청도 하지 않는다. 둘 다 없으면 줄 자체도 없다. */
export function OwnerSummary({ active }: { active: boolean }) {
  const [surgery, setSurgery] = useState<number | null>(null);
  const [leave, setLeave] = useState<number | null>(null);
  const [relogin, setRelogin] = useState(false);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const load = () => {
      if (document.hidden) return;
      void Promise.all([readCount(SURGERY_TODAY_COUNT_URL), readCount(LEAVE_PENDING_COUNT_URL)]).then(([s, l]) => {
        if (!alive) return;
        setSurgery(s.n);
        setLeave(l.n);
        setRelogin(s.login || l.login);
      });
    };
    load();
    const onVis = () => {
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener(RESYNC_EVENT, load);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener(RESYNC_EVENT, load);
    };
  }, [active]);
  if (!active || (surgery === null && leave === null && !relogin)) return null;
  return (
    <div className="subwell is-alert-only" role="region" aria-label="원장 요약">
      <div className="alert-row">
        <div className="alert-chips">
          {surgery !== null && (
            <PortalOpenButton href={SURGERY_URL} className="chip">
              오늘 수술 <b>{surgery}</b>건
            </PortalOpenButton>
          )}
          {leave !== null && (
            <PortalOpenButton href={leaveCalendarHref('owner')} className={leave > 0 ? 'chip is-attention' : 'chip'}>
              {leave > 0 && <i className="chip-dot" aria-hidden />}
              연차 승인 대기 <b>{leave}</b>건
            </PortalOpenButton>
          )}
        </div>
        {relogin && (
          <div className="alert-actions">
            <PortalOpenButton href={portalLoginUrl()} className="alert-action">
              포털 다시 로그인
            </PortalOpenButton>
          </div>
        )}
      </div>
    </div>
  );
}
