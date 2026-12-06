// 좌석별 메뉴. 항목·이름·잠금은 서버 설정 응답만 그린다.
// '자리별 메뉴'와 '첫 화면'은 같은 자리를 두 편집기로 나눠 그린다. 저장할 때 자기 칸만 바꾸고 다른 칸은 서버의 지금 값을 보낸다
// (리뷰 수정 1차 PR-2: 한쪽을 저장하면 다른 쪽의 옛 화면 값이 덮어쓰던 오류). 저장 뒤에는 두 편집기가 서버 값으로 다시 맞춘다.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, put } from '../lib/api';
import { useToast } from '../lib/session';

interface NavItem {
  id: string;
  label: string;
  visible: boolean;
  locked: boolean;
  ownerOnly: boolean;
  hidden: boolean;
}

interface NavSeat {
  key: string;
  name: string;
  kind: 'owner' | 'seat' | 'session';
  reportsRole: string | null;
  landingId: string;
  items: NavItem[];
}

/** 저장 본문: 이 편집기가 맡은 칸만 화면 값, 나머지는 서버의 지금 값 */
export function seatSavePayload(
  part: 'menu' | 'landing',
  local: { items: { id: string; visible: boolean; locked: boolean }[]; landingId: string },
  server: { items: { id: string; visible: boolean; locked: boolean }[]; landingId: string },
): { items: { id: string; visible: boolean }[]; landingId: string } {
  const items = (part === 'menu' ? local.items : server.items).map((item) => ({ id: item.id, visible: item.visible && !item.locked }));
  return { items, landingId: part === 'landing' ? local.landingId : server.landingId };
}

function move<T>(list: T[], index: number, dir: -1 | 1): T[] {
  const next = index + dir;
  if (next < 0 || next >= list.length) return list;
  const copy = [...list];
  const [row] = copy.splice(index, 1);
  copy.splice(next, 0, row as T);
  return copy;
}

function SeatEditor({ seat, part }: { seat: NavSeat; part: 'menu' | 'landing' }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [items, setItems] = useState(seat.items);
  const [landingId, setLandingId] = useState(seat.landingId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 다른 편집기가 저장해 서버 값이 바뀌면 이 편집기도 새 값으로 맞춘다
  const serverKey = JSON.stringify([seat.items, seat.landingId]);
  useEffect(() => {
    setItems(seat.items);
    setLandingId(seat.landingId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      const saved = await put<NavSeat>(`/api/nav/config/${seat.key}`, seatSavePayload(part, { items, landingId }, seat));
      setItems(saved.items);
      setLandingId(saved.landingId);
      await qc.invalidateQueries({ queryKey: ['nav-config'] });
      toast('메뉴를 저장했습니다.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string) => {
    setItems((list) => {
      const next = list.map((item) => (item.id === id && !item.locked ? { ...item, visible: !item.visible } : item));
      setLandingId((current) => {
        if (current !== id) return current;
        const row = next.find((item) => item.id === id);
        if (row?.visible && !row.locked) return current;
        return next.find((item) => item.id !== id && item.visible && !item.locked)?.id ?? current;
      });
      return next;
    });
  };
  return (
    <div className="stack" style={{ gap: 8 }}>
      <b>{seat.name}</b>
      {part === 'menu' && items.map((item, index) => (
        <div key={item.id} className="row" style={{ gap: 8, opacity: item.locked ? 0.4 : 1 }}>
          <button type="button" className="btn" style={{ minHeight: 44, padding: '0 12px' }} disabled={index === 0} onClick={() => setItems((list) => move(list, index, -1))}>위</button>
          <button type="button" className="btn" style={{ minHeight: 44, padding: '0 12px' }} disabled={index === items.length - 1} onClick={() => setItems((list) => move(list, index, 1))}>아래</button>
          <label className="row" style={{ gap: 8, margin: 0 }}>
            <input type="checkbox" checked={item.visible && !item.locked} disabled={item.locked} onChange={() => toggle(item.id)} />
            {item.label}
          </label>
        </div>
      ))}
      {part === 'landing' && (
        <div className="stack" role="radiogroup" aria-label="첫 화면" style={{ gap: 8 }}>
          {items.filter((item) => item.visible && !item.locked).map((item) => (
            <label key={item.id} className="row" style={{ gap: 8, margin: 0 }}>
              <input
                type="radio"
                name={`landing-${seat.key}`}
                checked={landingId === item.id}
                onChange={() => setLandingId(item.id)}
              />
              {item.label}
            </label>
          ))}
        </div>
      )}
      {error && <div className="memo">{error}</div>}
      <button type="button" className="btn primary" disabled={busy} onClick={save}>저장</button>
    </div>
  );
}

export function NavSettings({ part }: { part: 'menu' | 'landing' }) {
  const q = useQuery({ queryKey: ['nav-config'], queryFn: () => get<{ seats: NavSeat[] }>('/api/nav/config') });
  if (q.isLoading) return null;
  if (q.error || !q.data) return <div className="memo">{(q.error as Error | null)?.message ?? '메뉴를 읽지 못했습니다.'}</div>;
  const title = part === 'menu' ? '자리별 메뉴' : '첫 화면';
  return (
    <section className="card stack lg" aria-label={title}>
      <h2 className="card-title" style={{ margin: 0 }}>{title}</h2>
      {q.data.seats.map((seat) => <SeatEditor key={seat.key} seat={seat} part={part} />)}
    </section>
  );
}
