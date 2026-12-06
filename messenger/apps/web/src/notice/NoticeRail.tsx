// 오른쪽 칸의 공지 카드. 대화 목록과 분리하고, 그 자리에서 확인만 한다.
import { useCallback, useEffect, useState } from 'react';
import { noticeApi, type Notice } from './api';

export function NoticeRail() {
  const [items, setItems] = useState<Notice[]>([]);
  const [unacked, setUnacked] = useState(0);
  const load = useCallback(() => {
    let alive = true;
    noticeApi.list().then((r) => {
      if (!alive) return;
      const list = Array.isArray(r?.notices) ? r.notices : [];
      setItems(list.filter((n) => !n.archivedAt).slice(0, 4));
      setUnacked(r?.unacked ?? 0);
    }, () => {});
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    return load();
  }, [load]);
  return (
    <section className="sec notice-rail" aria-label="공지">
      <h2 className="sec__h">공지 {unacked > 0 && <span className="cnt cnt--new">{unacked}</span>}</h2>
      <ul className="list">
        {items.map((n) => (
          <li key={n.id} className="notice-rail__card">
            <b>{n.pinned ? '고정 ' : ''}{n.title}</b>
            <p>{n.body}</p>
            <span>{n.authorLabel} · {n.acks.total}대 중 {n.acks.acked}대 확인</span>
            {n.ackedHereAt ? <em>이 자리 확인함</em> : (
              <button type="button" onClick={() => void noticeApi.ack(n.id).then(load, () => {})}>확인</button>
            )}
          </li>
        ))}
        {items.length === 0 && <li className="empty">공지 없음</li>}
      </ul>
    </section>
  );
}
