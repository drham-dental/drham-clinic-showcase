// 중간관리자 달력의 보상반차 [취소]·[날짜 바꾸기] 창(2026-12-01 18:33 원장님: "중간관리자 메뉴에서 보상반차 넣고 수정이랑 취소 기능이 빠졌어
// … 그 기간 전에는 수정/취소 가능한 버튼이 있어야해"). 원장 취소/바꾸기 창(OwnerLeaveActions)과 같은 모양.
// - 기한(2026-11-24 #68, 바꾸지 않음): 원장이 아니면 '다음 주 월요일(서울) 이후' 날짜만 취소·날짜 바꾸기. 이번 주·그 전은 버튼 없이 안내만.
//   판단은 compensatoryWeekLocked·compensatoryOpenFrom(Compensatory.tsx) 그대로, 서버도 같은 규칙(assertCompensatoryWeekOpen)으로 다시 막는다.
// - 취소는 사유 없이 창 안 확인 한 번(POST /api/compensatory/:id/cancel). 날짜 바꾸기는 다음 주 월요일 이후·월~금·휴진/공휴일 아닌 날(PATCH).
// - 서버 오류(그 주에 이미 있음·자격·주 잠금 403 등)는 창 안에 그대로 보여 준다.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { patch, post } from '../lib/api';
import { dow, seoulToday, shortDate } from '../lib/format';
import { useToast } from '../lib/session';
import { Modal } from '../components/ui';
import { COMP_WEEK_LOCK_MESSAGE, compensatoryOpenFrom, compensatoryWeekLocked } from './Compensatory';

export interface CompEditTarget {
  id: string;
  name: string;
  day: string;
}

/** 바꿀 날짜를 고를 수 없는 이유(없으면 null). 다음 주 월요일 이후·월~금·휴진/공휴일 아님 */
export function compMoveBlocked(day: string, today: string, closed: (day: string) => boolean): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '날짜를 고르세요.';
  if (day < compensatoryOpenFrom(today)) return COMP_WEEK_LOCK_MESSAGE;
  const w = dow(day);
  if (w === 0 || w === 6) return '월~금만 고를 수 있습니다.';
  if (closed(day)) return '공휴일·휴진인 날입니다.';
  return null;
}

export function CompEditDialog({ target, closed, onClose }: { target: CompEditTarget; closed: (day: string) => boolean; onClose: () => void }) {
  const today = seoulToday();
  const qc = useQueryClient();
  const toast = useToast();
  const locked = compensatoryWeekLocked(target.day, today);
  const [mode, setMode] = useState<'cancel' | 'change'>('cancel');
  const [day, setDay] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openFrom = compensatoryOpenFrom(today);
  const what = `${target.name} · ${shortDate(target.day, today)} 보상반차(오전)`;
  const moveWhy = day ? compMoveBlocked(day, today, closed) : null;

  const run = async (f: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      toast(msg);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['leave-cal'] }),
        qc.invalidateQueries({ queryKey: ['compensatory'] }),
        qc.invalidateQueries({ queryKey: ['comp-notices'] }),
      ]);
      onClose();
    } catch (e) {
      setError((e as Error).message || '처리하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={() => !busy && onClose()}>
      <div className="stack" data-comp-edit-dialog={target.id}>
        <h2 className="title-m">{what}</h2>
        {locked ? (
          <div className="memo white" role="note">{COMP_WEEK_LOCK_MESSAGE}</div>
        ) : (
          <>
            <div className="seg" role="tablist" aria-label="처리">
              <button type="button" className={mode === 'cancel' ? 'on' : ''} aria-pressed={mode === 'cancel'} onClick={() => (setMode('cancel'), setError(null))}>취소</button>
              <button type="button" className={mode === 'change' ? 'on' : ''} aria-pressed={mode === 'change'} onClick={() => (setMode('change'), setError(null))}>날짜 바꾸기</button>
            </div>
            {mode === 'cancel' ? (
              <p style={{ margin: 0 }}>이 보상반차를 취소할까요? 되돌릴 수 없습니다.</p>
            ) : (
              <label className="stack" style={{ gap: 4 }}>
                <span className="small">새 날짜</span>
                <input className="input" type="date" value={day} min={openFrom} onChange={(e) => (setDay(e.target.value), setError(null))} aria-label="새 날짜" />
                {moveWhy && <span className="small comp-fail" data-move-blocked>{moveWhy}</span>}
              </label>
            )}
          </>
        )}
        {error && <div className="memo white" role="alert">{error}</div>}
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>닫기</button>
          {!locked && mode === 'cancel' && (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => post(`/api/compensatory/${target.id}/cancel`), `${what}를 취소했습니다.`)}>
              {busy ? '취소하는 중…' : '보상반차 취소하기'}
            </button>
          )}
          {!locked && mode === 'change' && (
            <button
              type="button"
              className="btn primary"
              disabled={busy || !day || day === target.day || !!moveWhy}
              onClick={() => void run(() => patch(`/api/compensatory/${target.id}`, { day }), `${target.name} 보상반차를 ${shortDate(day, today)}(으)로 바꿨습니다.`)}
            >
              {busy ? '바꾸는 중…' : '바꾸기'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
