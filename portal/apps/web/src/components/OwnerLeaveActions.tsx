// 원장 연차 취소·변경 창(2026-11-27 원장님: "취소버튼 없어 / 다시 확인 후 만들어줘", 권한표 B).
// 연차상세(/why/:id)·연차달력 칩과 그날 목록·목록으로 보기가 모두 이 창 하나를 쓴다.
// - 사유는 묻지 않는다(2026-11-27 원장님 "원장이 취소하는 경우 사유 묻지말아줘"). 창에서 '연차 취소하기'를 누르면 바로 취소.
//   확정 건은 통장 정정 기록, 확정·지난 건은 접속 기록(leave_owner_cancelled)이 서버에서 그대로 남는다.
// - 확정 건 '날짜·종류 바꾸기'도 사유 없이. 서버가 한 트랜잭션에서 원장 취소 + 통장 정정 + 새 승인 사용 기록.
// 서버 오류(이미 취소됨 409, 넣을 수 없음 409 등)는 창 안에 그대로 보여 준다. 성공하면 연차 관련 쿼리를 모두 새로 고친다.
// - 보상반차(2026-12-01 원장님: 연차상세의 [취소]를 보상반차에도, 원장만·기한 없음): 같은 창에서 취소만(바꾸기 없음).
//   POST /api/compensatory/:id/cancel. 연차 통장·잔여는 건드리지 않으므로 통장 문구를 쓰지 않는다.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { post } from '../lib/api';
import { seoulToday, shortDate, UNIT_LABEL } from '../lib/format';
import { useToast } from '../lib/session';
import { Modal } from './ui';

export interface OwnerLeaveTarget {
  id: string;
  staffId: string;
  name: string;
  leave_date: string;
  unit: string;
  status: string;
}

export const STATUS_TEXT: Record<string, string> = { pending: '신청 중(미확정)', reschedule_requested: '시기변경 요청(미확정)', approved: '확정' };

/** 원장이 취소할 수 있는 건: 진행 중 연차, 그리고 활성 보상반차(화면에서는 status 'approved' 로 온다) */
export function ownerCancellable(t: Pick<OwnerLeaveTarget, 'status' | 'unit'>): boolean {
  if (t.unit === 'comp_am') return t.status === 'approved';
  return t.status === 'pending' || t.status === 'reschedule_requested' || t.status === 'approved';
}

/** 취소 API: 보상반차는 보상반차 취소, 나머지는 연차 신청 취소. 목록으로 보기의 'comp:' 접두는 뗀다 */
export function ownerCancelPath(t: Pick<OwnerLeaveTarget, 'id' | 'unit'>): string {
  if (t.unit === 'comp_am') return `/api/compensatory/${t.id.replace(/^comp:/, '')}/cancel`;
  return `/api/leave/requests/${t.id}/cancel`;
}

function errorText(e: unknown): string {
  const details = (e as { details?: { reasons?: string[] } }).details;
  const msg = (e as Error).message || '처리하지 못했습니다.';
  return details?.reasons?.length && !msg.includes(details.reasons[0]!) ? `${msg} (${details.reasons.join(' / ')})` : msg;
}

export function OwnerLeaveDialog({ target, onClose, onDone, initialMode = 'cancel' }: { target: OwnerLeaveTarget; onClose: () => void; onDone?: () => void; initialMode?: 'cancel' | 'change' }) {
  const today = seoulToday();
  const qc = useQueryClient();
  const toast = useToast();
  const canChange = target.status === 'approved' && target.unit !== 'comp_am';
  const [mode, setMode] = useState<'cancel' | 'change'>(canChange ? initialMode : 'cancel');
  const [date, setDate] = useState(target.leave_date);
  const [unit, setUnit] = useState(target.unit === 'half_am' || target.unit === 'half_pm' ? target.unit : 'full');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const past = target.leave_date < today;
  const what = `${target.name} · ${shortDate(target.leave_date, today)} ${UNIT_LABEL[target.unit] ?? target.unit}`;

  const run = async (f: () => Promise<unknown>, msg: string | (() => string)) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      toast(typeof msg === 'function' ? msg() : msg);
      await qc.invalidateQueries();
      onDone?.();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const comp = target.unit === 'comp_am';
  const cancel = () =>
    run(() => post(ownerCancelPath(target), {}),
      comp ? `${what}를 취소했습니다.` : `${what} 연차를 취소했습니다.${target.status === 'approved' ? ' 연차 통장에 정정 기록이 남았습니다.' : ''}`);
  // 바꾼 뒤 이번 연차 연도 잔여를 알림에 함께 보여 준다(2026-11-27: 지난 연도 건을 같은 연도 안에서 옮기면 잔여는 그대로여야 한다)
  const change = async () => {
    let after = '';
    await run(async () => {
      const r = await post<{ leave?: { remaining?: { text: string } } }>('/api/leave/owner-entries', { staffId: target.staffId, date, unit, replaceId: target.id });
      after = r.leave?.remaining?.text ? ` 이번 연차 연도 잔여 ${r.leave.remaining.text}.` : '';
    }, () => `${target.name} 연차를 ${shortDate(date, today)} ${UNIT_LABEL[unit]}(으)로 바꿨습니다.${after}`);
  };
  const changed = date !== target.leave_date || unit !== target.unit;

  return (
    <Modal onClose={() => !busy && onClose()}>
      <div className="stack" data-owner-leave-dialog={target.id}>
        <h2 className="title-m">{what}</h2>
        <span className="small sub">{STATUS_TEXT[target.status] ?? target.status}{past ? ' · 지난 날짜' : ''}</span>
        {canChange && (
          <div className="seg" role="tablist" aria-label="처리">
            <button type="button" className={mode === 'cancel' ? 'on' : ''} aria-pressed={mode === 'cancel'} onClick={() => (setMode('cancel'), setError(null))}>취소</button>
            <button type="button" className={mode === 'change' ? 'on' : ''} aria-pressed={mode === 'change'} onClick={() => (setMode('change'), setError(null))}>날짜·종류 바꾸기</button>
          </div>
        )}
        {mode === 'change' && (
          <div className="grid" style={{ '--min': '150px', gap: 8 } as React.CSSProperties}>
            <label className="stack" style={{ gap: 4 }}>
              <span className="small">새 날짜</span>
              <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="새 날짜" />
            </label>
            <label className="stack" style={{ gap: 4 }}>
              <span className="small">종류</span>
              <select className="input" value={unit} onChange={(e) => setUnit(e.target.value)} aria-label="종류">
                <option value="full">종일</option>
                <option value="half_am">오전 반차</option>
                <option value="half_pm">오후 반차</option>
              </select>
            </label>
          </div>
        )}
        {mode === 'cancel' && (
          <p style={{ margin: 0 }}>
            {comp ? '이 보상반차를 취소할까요? 되돌릴 수 없습니다.' : '이 연차를 취소할까요? 되돌릴 수 없습니다.'}
            {!comp && target.status === 'approved' ? ' 확정된 연차라 연차 통장에 정정(+) 기록이 남고 잔여 연차가 늘어납니다.' : ''}
          </p>
        )}
        {error && <div className="memo white" role="alert">{error}</div>}
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>닫기</button>
          {mode === 'cancel' ? (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void cancel()}>
              {busy ? '취소하는 중…' : comp ? '보상반차 취소하기' : '연차 취소하기'}
            </button>
          ) : (
            <button type="button" className="btn primary" disabled={busy || !date || !changed} onClick={() => void change()}>
              {busy ? '바꾸는 중…' : '바꾸기'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
