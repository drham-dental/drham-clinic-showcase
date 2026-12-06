// 퇴사 3년이 지난 직원 자료 (원장 결정 Q29 ③). 원장만.
// 원장 홈 배너 → 짧은 목록 → 줄마다 '삭제' → 한 번 확인하면 바로 지운다. 배너 '확인'은 배너만 닫고 목록·삭제 대기는 남는다.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { useToast } from '../lib/session';
import { ErrorBox, Header, Loading, Modal } from '../components/ui';

export interface RetentionCase {
  staffId: string;
  name: string;
  lastWorkDate: string;
  dueOn: string;
}
interface RetentionData {
  cases: RetentionCase[];
  banner: number;
}

const KEY = ['owner-retention'];
/** 넓은 화면 표 칸(이름 · 마지막 근무일 · 3년 지난 날 · 삭제). 날짜 칸은 글자 폭만큼(줄바꿈 없음) */
const COLS = 'minmax(0,1.2fr) minmax(max-content,1fr) minmax(max-content,1fr) auto';
const useRetention = () => useQuery<RetentionData>({ queryKey: KEY, queryFn: () => get('/api/owner/retention') });

/** 원장 홈 배너. 닫히지 않은 알림이 있을 때만 */
export function RetentionBanner() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useRetention();
  if (q.isError || !q.data?.banner) return null;
  const dismiss = async () => {
    await post('/api/owner/retention/dismiss');
    await qc.invalidateQueries({ queryKey: KEY });
  };
  return (
    <div className="memo" role="status" aria-label="퇴사자 자료 알림">
      <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span>퇴사 3년이 지난 직원 {q.data.banner}명의 자료를 지울 수 있습니다</span>
        <span className="row" style={{ gap: 8 }}>
          <button className="btn primary" onClick={() => nav('/owner/retention')}>보기</button>
          <button className="btn" onClick={() => void dismiss()}>확인</button>
        </span>
      </div>
    </div>
  );
}

/** 직원 명부(퇴사자 보기)에서 들어가는 작은 줄. 배너를 닫은 뒤에도 목록으로 갈 수 있게 */
export function RetentionLink() {
  const nav = useNavigate();
  const q = useRetention();
  const n = q.data?.cases.length ?? 0;
  if (!n) return null;
  return (
    <button className="btn text" style={{ padding: 0, minHeight: 0 }} onClick={() => nav('/owner/retention')}>
      퇴사 3년 지난 자료 {n}명 ›
    </button>
  );
}

export function RetentionScreen() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useRetention();
  const [target, setTarget] = useState<RetentionCase | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const cases = q.data!.cases;
  const erase = async () => {
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await post(`/api/owner/retention/${target.staffId}/erase`);
      toast(`${target.name} 님 자료를 지웠습니다.`);
      setTarget(null);
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ['staff'] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Header title="퇴사자 자료" back="/owner" />
      <main className="page">
        <h1 className="title-l">퇴사 3년이 지난 직원</h1>
        {cases.length === 0 ? (
          <p className="sub">지울 자료가 없습니다.</p>
        ) : (
          <div className="table" aria-label="퇴사 3년이 지난 직원">
            <div className="tr th retention-head" style={{ '--cols': COLS } as React.CSSProperties}>
              <span>이름</span>
              <span>마지막 근무일</span>
              <span>3년 지난 날</span>
              <span />
            </div>
            {/* 폰(600px 이하)은 머리줄을 숨기고 이름 아래 날짜 두 줄 + 오른쪽 삭제. 날짜는 줄바꿈하지 않는다(app.css .retention-row) */}
            {cases.map((c) => (
              <div key={c.staffId} className="tr retention-row" data-retention-row style={{ '--cols': COLS } as React.CSSProperties}>
                <b data-col="name">{c.name}</b>
                <span data-col="last" className="retention-date"><span className="retention-label">마지막 근무일</span><span className="num">{c.lastWorkDate}</span></span>
                <span data-col="due" className="retention-date"><span className="retention-label">3년 지난 날</span><span className="num">{c.dueOn}</span></span>
                <button data-col="del" className="btn" onClick={() => (setError(null), setTarget(c))}>삭제</button>
              </div>
            ))}
          </div>
        )}
      </main>
      {target && (
        <Modal onClose={() => !busy && setTarget(null)}>
          <h2 className="title-m">{target.name} 님 자료 삭제</h2>
          <p style={{ margin: 0 }}>이 직원의 자료를 지우면 되돌릴 수 없습니다.</p>
          {error ? <ErrorBox error={error} /> : null}
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => setTarget(null)}>취소</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void erase()}>지우기</button>
          </div>
        </Modal>
      )}
    </>
  );
}
