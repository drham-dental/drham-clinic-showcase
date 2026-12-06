// 대기실 TV(기기 용도 display, 2026-10-22) — 표시 전용. 로그인·버튼·입력 없음.
// 순번이 바뀔 때 서버가 알리고, 그때 한 번 다시 읽는다. 고정 간격으로 읽지 않는다.
// 환자 이름은 메신저 서버가 가려서 넣은 것(예 '김○수')만 받는다. 번호 모드면 접수 번호만 받는다(2026-10-24 메신저 합의).
// 화면은 받은 그대로 보여 줄 뿐 원래 이름을 모른다.
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useLiveRefetch } from '../lib/live';
import { useStableCall } from '../lib/refresh';
import { koreanClock, useClock } from './Home';
import { longDate, seoulToday } from '../lib/format';

interface Entry {
  label: string;
  status: 'waiting' | 'in_treatment';
  department: string | null;
}
interface Queue {
  clinic: string | null;
  numberMode: boolean;
  inTreatment: Entry[];
  waiting: Entry[];
}

/** 상태 글자(메신저와 같은 말) */
export const QUEUE_STATUS_TEXT = { waiting: '대기 중', in_treatment: '진료 중', done: '완료' } as const;

export function Display() {
  const q = useQuery<Queue>({ queryKey: ['display-queue'], queryFn: () => get('/api/display/queue') });
  const refresh = useStableCall(() => q.refetch());
  useLiveRefetch('/api/display/events', refresh);
  const now = useClock();
  const d = q.data;
  const who = (e: Entry) => (d?.numberMode && e.label !== '○○○' ? `${e.label}번` : `${e.label} 님`);
  return (
    <main className="tv">
      <header className="tv-head">
        <span className="tv-clinic">{d?.clinic ?? ''}</span>
        <span className="tv-clock num">{longDate(seoulToday(now))} · {koreanClock(now)}</span>
      </header>
      <div className="tv-grid">
        <section className="tv-panel tv-called" aria-label={QUEUE_STATUS_TEXT.in_treatment}>
          <h2>{QUEUE_STATUS_TEXT.in_treatment}</h2>
          {(d?.inTreatment.length ?? 0) === 0 && <p className="tv-empty">잠시만 기다려 주세요</p>}
          {d?.inTreatment.map((e, i) => (
            <div key={i} className="tv-row">
              <b className="tv-name">{who(e)}</b>
              <span className="tv-room">{e.department ?? ''}</span>
            </div>
          ))}
        </section>
        <section className="tv-panel" aria-label={QUEUE_STATUS_TEXT.waiting}>
          <h2>{QUEUE_STATUS_TEXT.waiting} <span className="tv-count num">{d?.waiting.length ?? 0}명</span></h2>
          {(d?.waiting.length ?? 0) === 0 && <p className="tv-empty">대기 중인 분이 없습니다</p>}
          <ol className="tv-list">
            {d?.waiting.map((e, i) => (
              <li key={i} className="tv-row">
                <span className="tv-order num">{i + 1}</span>
                <b className="tv-name">{who(e)}</b>
                {e.department && <span className="tv-room">{e.department}</span>}
              </li>
            ))}
          </ol>
        </section>
      </div>
      <footer className="tv-foot">
        {q.isError
          ? '잠시 연결이 끊겼습니다. 곧 다시 표시됩니다.'
          : d?.numberMode
            ? '개인정보 보호를 위해 접수 번호로 안내합니다.'
            : '개인정보 보호를 위해 이름 일부를 가려서 표시합니다.'}
      </footer>
    </main>
  );
}
