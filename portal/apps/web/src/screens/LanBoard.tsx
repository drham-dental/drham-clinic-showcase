// 오늘 자동 출석. 처음 보인 시각만. 근무시간과 수동 출퇴근은 여기 없다.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { hm, seoulToday } from '../lib/format';
import { useToast } from '../lib/session';
import { ErrorBox, Header, Loading, Modal } from '../components/ui';
interface Row {
  staffId: string;
  name: string;
  seenAt: string | null;
  corrected: boolean;
  auto: boolean;
}
interface Board {
  date: string;
  enabled: boolean;
  rows: Row[];
}

export function LanBoard() {
  const nav = useNavigate();
  const today = seoulToday();
  const q = useQuery({ queryKey: ['lan-board', today], queryFn: () => get<Board>(`/api/lan-attendance?date=${today}`) });
  const [edit, setEdit] = useState<Row | null>(null);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? new Error('출석을 읽지 못했습니다.')} />;
  const board = q.data;
  return (
    <>
      <Header title="자동 출석" back={() => nav(-1)} />
      <main className="page">
        <div className="row between">
          <h1 className="title-l">자동 출석</h1>
          {!board.enabled && <span className="badge gray">꺼짐</span>}
        </div>
        <div className="table">
          <div className="tr th" style={{ '--cols': '1fr 140px 80px' } as React.CSSProperties}>
            <span>이름</span>
            <span>출석</span>
            <span />
          </div>
          {board.rows.length === 0 && <div className="tr" style={{ '--cols': '1fr' } as React.CSSProperties}><span className="sub">없음</span></div>}
          {board.rows.map((r) => (
            <div key={r.staffId} className="tr" style={{ '--cols': '1fr 140px 80px' } as React.CSSProperties}>
              <span>{r.name}</span>
              <span className="num">
                {r.seenAt ? hm(r.seenAt) : '아직'}
                {r.auto && <span className="badge" style={{ marginLeft: 8 }}>자동</span>}
                {r.corrected && <span className="caption"> 수정</span>}
              </span>
              <span className="right">{r.seenAt && <button className="btn text" onClick={() => setEdit(r)}>고치기</button>}</span>
            </div>
          ))}
        </div>
      </main>
      {edit && <Correct row={edit} date={board.date} onClose={() => setEdit(null)} />}
    </>
  );
}

function Correct({ row, date, onClose }: { row: Row; date: string; onClose: () => void }) {
  const [time, setTime] = useState(row.seenAt ? hm(row.seenAt) : '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await post('/api/lan-attendance/corrections', { staffId: row.staffId, workDate: date, time, reason: reason.trim() });
      toast('출석 시각을 고쳤습니다.');
      await qc.invalidateQueries({ queryKey: ['lan-board'] });
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose}>
      <h2 className="title-m">{row.name}</h2>
      <label htmlFor="lan-time">출석</label>
      <input id="lan-time" className="input" value={time} onChange={(e) => setTime(e.target.value)} placeholder="09:12" style={{ maxWidth: 120 }} />
      <label htmlFor="lan-reason">사유</label>
      <input id="lan-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
      {error && <div className="memo">{error}</div>}
      <button className="btn primary" disabled={busy || !/^\d{2}:\d{2}$/.test(time) || !reason.trim()} onClick={save}>저장</button>
    </Modal>
  );
}
