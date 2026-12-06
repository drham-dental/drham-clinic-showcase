// 원장 화면의 덴트웹 보고. 레이아웃 칸은 그대로 두고 위쪽에만 붙인다.
// 전문(이름·전화)은 이 화면에서만 보인다. Windows 알림은 ChatScreen 이 안전한 문장만 띄운다.
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDentwebReports, safeReportHref, type DentwebReport } from './api';
import { PortalOpenButton } from '../home/portal-open';
import { RESYNC_EVENT } from '../live';

const REFRESH = 'dentweb-refresh';

export function DentwebInbox() {
  const [reports, setReports] = useState<DentwebReport[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const r = await fetchDentwebReports(signal);
      if (!alive.current || signal?.aborted) return;
      if (!r.ok) {
        // 원장이 아니거나 경로가 없으면 칸을 만들지 않는다
        if (r.status === 403 || r.status === 404) setReports([]);
        else setFailed(true);
        return;
      }
      setFailed(false);
      setReports(r.reports);
      setOpenId((cur) => cur ?? r.reports[0]?.id ?? null);
    } catch {
      if (alive.current && !signal?.aborted) setFailed(true);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    const ctrl = new AbortController();
    void load(ctrl.signal);
    const onRefresh = () => {
      if (alive.current) void load();
    };
    window.addEventListener(REFRESH, onRefresh);
    window.addEventListener(RESYNC_EVENT, onRefresh);
    return () => {
      alive.current = false;
      ctrl.abort();
      window.removeEventListener(REFRESH, onRefresh);
      window.removeEventListener(RESYNC_EVENT, onRefresh);
    };
  }, [load]);

  if (failed) return <p className="home__dentweb">덴트웹 보고를 불러오지 못했습니다.</p>;
  if (!reports?.length) return null;

  const needle = q.trim();
  const shown = needle ? reports.filter((r) => r.text.includes(needle) || r.title.includes(needle)) : reports;

  return (
    <section className="home__dentweb" aria-label="덴트웹 보고">
      <div className="dentweb__head">
        <h2>덴트웹 보고</h2>
        <input aria-label="보고 찾기" placeholder="이름·전화로 찾기" value={q} maxLength={40} onChange={(e) => setQ(e.target.value)} />
      </div>
      <ul className="dentweb__list">
        {shown.map((r) => {
          const href = safeReportHref(r.link);
          const open = openId === r.id;
          return (
            <li key={r.id} className="dentweb__item">
              <button type="button" className="dentweb__toggle" aria-expanded={open} onClick={() => setOpenId(open ? null : r.id)}>
                {r.title}
              </button>
              {href && <PortalOpenButton href={href} className="dentweb__link">보고서 열기</PortalOpenButton>}
              {open && <p className="dentweb__text">{r.text}</p>}
            </li>
          );
        })}
      </ul>
      {needle && shown.length === 0 && <p className="dentweb__empty">찾는 보고가 없습니다.</p>}
    </section>
  );
}
