// 빠른 호출 바: 목적 → 체어/자리 두 번이면 전송(원장님 2026-11-06).
import { useCallback, useEffect, useState } from 'react';
import { ApiError, call } from '../chat/api';
import { todoApi, type PcKind } from '../todo/api';
import { useAlerts } from './AlertCenter';

const PURPOSES = ['와주세요', '확인 부탁', '호출'] as const;

type Place = { deviceId: string; location: string; isSelf?: boolean };

export function QuickCallBar({ kind }: { kind: PcKind }) {
  const { push } = useAlerts();
  const [purpose, setPurpose] = useState<(typeof PURPOSES)[number] | null>(null);
  const [chairs, setChairs] = useState<string[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // 화면이 내려간 뒤 응답이 오면 setState 하지 않는다(CI 'window is not defined' 경합)
    let alive = true;
    todoApi.settings().then((r) => {
      if (alive) setChairs(r.settings?.chairs ?? []);
    }, () => {});
    call<{ places: Place[] }>('GET', '/places').then((r) => {
      if (alive) setPlaces((r.places ?? []).filter((p) => !p.isSelf));
    }, () => {});
    return () => {
      alive = false;
    };
  }, []);

  const send = useCallback(
    async (target: { chair?: string; toDeviceId?: string; label: string }) => {
      if (!purpose || busy) return;
      setBusy(true);
      setErr(null);
      try {
        await call('POST', '/calls', {
          body: { text: purpose, chair: target.chair ?? null, toDeviceId: target.toDeviceId ?? null },
        });
        push({ id: `sent-${Date.now()}`, title: '호출 보냄', body: `${target.label} · ${purpose}`, level: 'normal' });
        setPurpose(null);
      } catch (e) {
        setErr(e instanceof ApiError ? e.message : '보내지 못했습니다.');
      } finally {
        setBusy(false);
      }
    },
    [purpose, busy, push],
  );

  // 체어 PC 는 자기만 받으므로 보내는 바는 데스크·진료실·원장·기공사
  if (kind === '체어') return null;

  return (
    <div className="qcall" aria-label="빠른 호출">
      <span className="qcall__l">호출</span>
      <div className="chips" role="radiogroup" aria-label="목적">
        {PURPOSES.map((p) => (
          <button key={p} type="button" role="radio" aria-checked={purpose === p} className={`chip ${purpose === p ? 'chip--on' : ''}`} onClick={() => setPurpose(p)}>
            {p}
          </button>
        ))}
      </div>
      {purpose && (
        <div className="chips qcall__targets" aria-label="대상">
          <span className="hint">→</span>
          {chairs.map((c) => (
            <button key={c} type="button" className="chip" disabled={busy} onClick={() => void send({ chair: c, label: c })}>
              {c}
            </button>
          ))}
          {places.slice(0, 8).map((p) => (
            <button key={p.deviceId} type="button" className="chip chip--place" disabled={busy} onClick={() => void send({ toDeviceId: p.deviceId, label: p.location })}>
              {p.location}
            </button>
          ))}
          <button type="button" className="link" onClick={() => setPurpose(null)}>
            취소
          </button>
        </div>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </div>
  );
}
