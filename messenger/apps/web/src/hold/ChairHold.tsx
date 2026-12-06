// 체어 '진료 중 · 정리 금지' (원장님 2026-11-02 14:43): 환자가 컨택·애딩 중 대기실에 가 있을 때 체어를 정리하지 않게.
//   체어 PC: 머리 '진료 중 표시' 버튼(기기 위치가 체어 이름이면 그 체어, 아니면 처음 한 번 고름) → 화면 전체 안내(멀리서 읽히는 큰 글씨, 동선의 환자 이름·접수 메모가 있으면 함께, 경과 시간) → '해제' + 한 번 더 확인.
//   진료실·데스크·원장 PC: 동선 위에 '진료 중·정리 금지' 표(HoldStrip), 체어 태그에 작은 표시.
// 상태는 메신저 서버에 있다(새로고침해도 유지). hold.changed 와 연결이 다시 붙을 때만 다시 읽는다. 경과 시간은 로컬 시계.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../chat/api';
import { todoApi } from '../todo/api';
import { RESYNC_EVENT } from '../live';
import { elapsedText, holdApi, HOLD_EVENT, shortNote, type ChairHold } from './api';

/** 경과 시간 글자만 로컬 시계로 바꾼다. 서버를 다시 읽지 않는다. */
const CLOCK_MS = 30_000;
/** 이 체어 PC 가 어느 체어인지(처음 한 번 고르면 기기에 기억) */
export const MY_CHAIR_KEY = 'messenger.hold.chair';

const errText = (e: unknown) => (e instanceof ApiError ? e.message : '잠시 후 다시 시도해 주세요.');

export function useHolds() {
  const [holds, setHolds] = useState<ChairHold[]>([]);
  const [canSet, setCanSet] = useState(false);
  /** 서버가 기기 위치로 정한 이 체어 PC 의 체어(위치가 체어 이름일 때만, 원장님 2026-11-02 19:18) */
  const [myChair, setMyChair] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // 응답이 오기 전에 화면이 내려가면 setState 하지 않는다(CI 'window is not defined' 경합, 2026-11-04)
  const alive = useRef(true);
  const load = useCallback(async () => {
    try {
      const r = await holdApi.list();
      if (!alive.current) return;
      setHolds(Array.isArray(r.holds) ? r.holds : []);
      setCanSet(r.canSet === true);
      setMyChair(typeof r.myChair === 'string' && r.myChair ? r.myChair : null);
    } catch {
      /* 다음 주기에 */
    }
    if (alive.current) setNow(Date.now());
  }, []);
  useEffect(() => {
    alive.current = true;
    void load();
    const on = () => void load();
    const clock = setInterval(() => {
      if (alive.current) setNow(Date.now());
    }, CLOCK_MS);
    // 테스트 환경이 끝난 뒤 정리가 돌면 window 가 없을 수 있다(vitest 'window is not defined' 경합)
    const w = typeof window === 'undefined' ? null : window;
    w?.addEventListener(HOLD_EVENT, on);
    w?.addEventListener(RESYNC_EVENT, on);
    return () => {
      alive.current = false;
      clearInterval(clock);
      w?.removeEventListener(HOLD_EVENT, on);
      w?.removeEventListener(RESYNC_EVENT, on);
    };
  }, [load]);
  return { holds, setHolds, canSet, myChair, now, reload: load };
}

function readMyChair(): string | null {
  try {
    return localStorage.getItem(MY_CHAIR_KEY);
  } catch {
    return null;
  }
}

/** 체어 PC: 버튼 + 켜져 있으면 화면 전체 안내 */
export function ChairHoldControl() {
  const { holds, setHolds, now, reload, myChair: fixedChair } = useHolds();
  const [pickedChair, setMyChair] = useState<string | null>(readMyChair);
  // 위치가 체어 이름이면 그 체어(묻지 않음). 아니면 처음 한 번 고른 것
  const myChair = fixedChair ?? pickedChair;
  const [picking, setPicking] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = myChair ? holds.find((h) => h.chair === myChair) : undefined;

  const turnOn = async (chair: string) => {
    setError(null);
    if (!fixedChair) {
      try {
        localStorage.setItem(MY_CHAIR_KEY, chair);
      } catch {
        /* 기억 못 해도 동작 */
      }
      setMyChair(chair);
    }
    setPicking(null);
    try {
      const { hold } = await holdApi.set(chair);
      setHolds((hs) => [...hs.filter((h) => h.chair !== chair), hold]);
    } catch (e) {
      setError(errText(e));
    }
  };
  const press = async () => {
    if (myChair) return void turnOn(myChair);
    try {
      setPicking((await todoApi.settings()).settings.chairs);
    } catch (e) {
      setError(errText(e));
    }
  };
  const release = async () => {
    if (!mine) return;
    setError(null);
    try {
      setHolds(await holdApi.clear(mine.chair));
      setConfirm(false);
    } catch (e) {
      setError(errText(e));
      void reload();
    }
  };

  return (
    <>
      <button type="button" className="shortcut shortcut--hold" onClick={() => void press()}>⏸ 진료 중 표시{myChair ? ` (${myChair})` : ''}</button>
      {picking && (
        <div className="hold-pick" role="dialog" aria-label="이 PC 의 체어">
          <p>이 PC 는 어느 체어인가요? (한 번만 고르면 기억합니다)</p>
          <div className="chips">
            {picking.map((c) => (
              <button key={c} type="button" className="chip chip--chair" onClick={() => void turnOn(c)}>{c}</button>
            ))}
            <button type="button" className="chip" onClick={() => setPicking(null)}>취소</button>
          </div>
        </div>
      )}
      {error && !mine && <p className="err" role="alert">{error}</p>}
      {mine && (
        <div className="hold" role="alertdialog" aria-modal="true" aria-label="환자분 진료 중 · 체어 정리하지 마세요">
          <div className="hold__chair">{mine.chair}</div>
          <h1 className="hold__t1">환자분 진료 중</h1>
          <p className="hold__t2">체어 정리하지 마세요</p>
          {mine.patientName && (
            <div className="hold__patient">
              <span className="hold__name">{mine.patientName}</span>
              {mine.note && <span className="hold__note">{mine.note}</span>}
            </div>
          )}
          <p className="hold__time">{elapsedText(mine.since, now)}</p>
          {confirm ? (
            <div className="hold__confirm" role="group" aria-label="해제 확인">
              <span>진료가 끝났나요? 표시를 끕니다.</span>
              <button type="button" className="hold__yes" onClick={() => void release()}>네, 해제</button>
              <button type="button" className="hold__no" onClick={() => setConfirm(false)}>아니요</button>
            </div>
          ) : (
            <button type="button" className="hold__off" onClick={() => setConfirm(true)}>진료 끝 · 해제</button>
          )}
          {error && <p className="err" role="alert">{error}</p>}
        </div>
      )}
    </>
  );
}

/** 동선 칸 위: 지금 정리 금지인 체어(진료실·원장은 끌 수도 있음, 한 번 더 확인) */
export function HoldStrip({ holds, now, canSet, onChange }: { holds: ChairHold[]; now: number; canSet: boolean; onChange: (h: ChairHold[]) => void }) {
  const [ask, setAsk] = useState<string | null>(null);
  if (holds.length === 0) return null;
  return (
    <div className="hold-strip" aria-label="진료 중·정리 금지 체어">
      {holds.map((h) => (
        <span key={h.chair} className="hold-badge">
          <b>{h.chair}</b>{h.patientName && <span className="hold-badge__name">{h.patientName}</span>}{h.note && <span className="hold-badge__note">{shortNote(h.note)}</span>} 진료 중·정리 금지 <small>{elapsedText(h.since, now)}</small>
          {canSet &&
            (ask === h.chair ? (
              <>
                <button type="button" onClick={() => void holdApi.clear(h.chair).then(onChange, () => {}).finally(() => setAsk(null))}>해제 확인</button>
                <button type="button" onClick={() => setAsk(null)}>취소</button>
              </>
            ) : (
              <button type="button" aria-label={`${h.chair} 정리 금지 해제`} onClick={() => setAsk(h.chair)}>해제</button>
            ))}
        </span>
      ))}
    </div>
  );
}
