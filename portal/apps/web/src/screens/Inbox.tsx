// ⑤ 연차 달력 '목록으로 보기' — 승인 대기·확정(이미 쓴 연차·원장 넣기 포함)·시기변경 요청. 취소 건은 숨김(2026-10-29 원장님).
// 2026-11-06 원장님: 기존 연차 히스토리와 신청을 다 보이게. 날짜 최신순(앞날·오늘이 위).
// 2026-11-18 원장님: 카드 대신 한 줄. 일자별은 전체, 사람별은 연차 대상 직원을 눌러 그 사람만.
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { shortDate } from '../lib/format';
import { useToast } from '../lib/session';
import { CheckIcon, ErrorBox, Loading, Modal, Status } from '../components/ui';
import { OwnerLeaveDialog, ownerCancellable, type OwnerLeaveTarget } from '../components/OwnerLeaveActions';
import { isPartTime } from './Roster';
import { dentwebLabelMap, dentwebStatusQuery, lookupDentweb, useDentwebStatusFocus, type DentwebItem } from './dentweb-status';

export interface Pending {
  id: string;
  staff_id: string;
  name: string;
  leave_date: string;
  unit: string;
  unitLabel: string;
  channelLabel: string;
  /** 대리 신청이면 '○○ 대리 신청' */
  proxyLabel?: string | null;
  minutes: number;
  requested_at: string;
  waitingDays: number;
  overdue: boolean;
  memo: string | null;
  staffLeave: { dayMinutes?: number | null; available?: { minutes: number; text: string }; remaining?: { text: string } } | { error: string };
}

type HistoryRow = {
  id: string;
  staff_id: string;
  name: string;
  leave_date: string;
  unit: 'full' | 'half_am' | 'half_pm' | string;
  status: 'pending' | 'approved' | 'reschedule_requested' | string;
  channel: string;
  proxyLabel?: string | null;
  requested_at: string;
  memo: string | null;
  reschedule_reason: string | null;
};

type CompRow = { id: string; staffId: string; name: string; day: string };

export interface LeaveLine {
  id: string;
  staff_id: string;
  leave_date: string;
  status: string;
  name: string;
  unit: string;
  pending?: Pending;
  /** 본인 대기·시기변경 건. 있으면 목록에 신청 취소를 붙인다 */
  cancelId?: string;
}

export interface LeavePerson {
  id: string;
  name: string;
  weekly_minutes: number | null;
  leave_exempt?: boolean;
  status?: string;
}

export const PRESETS = ['그날 예약 환자가 많아 진료 인력이 부족합니다', '같은 날 다른 직원이 이미 쉽니다', '수술·특수 진료가 잡혀 있습니다'];

const LIST_STATUS = 'pending,approved,reschedule_requested';

/** 날짜 최신순(앞날·오늘이 위). 같은 날이면 신청 중 → 시기변경 → 확정, 그다음 이름 */
export function sortLeaveList<T extends { leave_date: string; status: string; name: string }>(rows: T[]): T[] {
  const rank = (s: string) => (s === 'pending' ? 0 : s === 'reschedule_requested' ? 1 : 2);
  return [...rows].sort((a, b) => b.leave_date.localeCompare(a.leave_date) || rank(a.status) - rank(b.status) || a.name.localeCompare(b.name, 'ko'));
}

/** 목록 종류. 연차 통장의 종일은 '연차'로 줄여 한 줄에 넣는다. */
export function leaveListKind(unit: string): string {
  if (unit === 'full') return '연차';
  if (unit === 'half_am') return '오전반차';
  if (unit === 'half_pm') return '오후반차';
  if (unit === 'comp_am') return '보상반차';
  return unit;
}

export function leaveListStatus(status: string): string {
  if (status === 'pending') return '신청 중';
  if (status === 'approved') return '확정';
  if (status === 'reschedule_requested') return '시기변경';
  return status;
}

/**
 * 연차 대상. 재직·연차 있음·주 40시간 이상(기존 연차 화면과 같음).
 * 주 15시간 미만과 그보다 짧은 단시간은 주 40시간 미만에 포함되어 빠진다.
 */
export function isLeaveListPerson(s: { weekly_minutes: number | null; leave_exempt?: boolean; status?: string }): boolean {
  if (s.leave_exempt) return false;
  if (s.status === 'retired') return false;
  return !isPartTime(s);
}

export function leaveTargetStaff<T extends LeavePerson>(rows: readonly T[]): T[] {
  return rows.filter(isLeaveListPerson).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}

export function filterLeaveLines<T extends { staff_id: string }>(rows: readonly T[], staffId: string | null): T[] {
  if (!staffId) return [...rows];
  return rows.filter((r) => r.staff_id === staffId);
}

export function leaveListQuery(params: URLSearchParams): { by: 'date' | 'person'; staffId: string | null } {
  const by = params.get('by') === 'person' ? 'person' : 'date';
  const staff = params.get('staff');
  return { by, staffId: by === 'person' && staff ? staff : null };
}

export function leaveListParams(by: 'date' | 'person', staffId: string | null): URLSearchParams {
  const p = new URLSearchParams();
  p.set('show', 'list');
  if (by === 'person') {
    p.set('by', 'person');
    if (staffId) p.set('staff', staffId);
  }
  return p;
}

export function LeaveListBody({
  rows,
  staff,
  by,
  staffId,
  onBy,
  onStaff,
  sel,
  onToggle,
  onToggleAll,
  onReschedule,
  onApprove,
  busy,
  done,
  error,
  dentweb,
  /** 원장 목록: 체크·시기변경·일괄 승인. 직원·데스크는 끈다 */
  ownerTools = true,
  whyHref,
  onCancel,
  onOwnerCancel,
}: {
  rows: LeaveLine[];
  staff: readonly LeavePerson[];
  by: 'date' | 'person';
  staffId: string | null;
  onBy: (by: 'date' | 'person') => void;
  onStaff: (id: string | null) => void;
  sel: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (ids: string[]) => void;
  onReschedule: (p: Pending) => void;
  onApprove: (ids: string[]) => void;
  busy: boolean;
  done: { text: string; tone: 'green' | 'amber' }[];
  error: string | null;
  dentweb?: (row: LeaveLine) => string | null;
  ownerTools?: boolean;
  whyHref?: (row: LeaveLine) => string | null;
  onCancel?: (row: LeaveLine) => void;
  /** 원장 목록: 진행 중 연차(확정·미확정, 지난·미래)마다 '취소'(2026-11-27). 사유·정정은 창에서 */
  onOwnerCancel?: (row: LeaveLine) => void;
}) {
  const people = leaveTargetStaff(staff);
  const shown = sortLeaveList(by === 'person' ? (staffId ? filterLeaveLines(rows, staffId) : []) : rows);
  const pendingIds = ownerTools ? shown.filter((r) => r.pending).map((r) => r.id) : [];
  const who = (row: LeaveLine) => {
    const href = whyHref?.(row);
    if (!href) return <b className="who">{row.name}</b>;
    return (
      <Link className="who" to={href} aria-label={`${row.name} 잔여 연차`} onClick={(e) => e.stopPropagation()}>
        {row.name}
      </Link>
    );
  };
  const picked = pendingIds.filter((id) => sel.has(id));
  const allOn = pendingIds.length > 0 && pendingIds.every((id) => sel.has(id));
  return (
    <>
      <div className={`stack${pendingIds.length ? ' has-bar' : ''}`} data-leave-list>
        <div className="seg" role="tablist" aria-label="목록 기준">
          <button type="button" className={by === 'date' ? 'on' : ''} aria-pressed={by === 'date'} onClick={() => onBy('date')}>일자별</button>
          <button type="button" className={by === 'person' ? 'on' : ''} aria-pressed={by === 'person'} onClick={() => onBy('person')}>사람별</button>
        </div>
        {by === 'person' && (
          <div className="chips">
            {people.map((s) => (
              <button key={s.id} type="button" className={`chip ${staffId === s.id ? 'on' : ''}`} aria-pressed={staffId === s.id} onClick={() => onStaff(staffId === s.id ? null : s.id)}>{s.name}</button>
            ))}
          </div>
        )}
        {pendingIds.length > 0 && (
          <button type="button" className="btn text" style={{ alignSelf: 'flex-start' }} onClick={() => onToggleAll(pendingIds)}>
            {allOn ? '전체 선택 해제' : `승인 대기 전체 선택 (${pendingIds.length}건)`}
          </button>
        )}
        {shown.length === 0 ? (
          by === 'date' || staffId ? <p className="sub">연차가 없습니다.</p> : null
        ) : (
          <div className="leave-lines">
            {shown.map((row) => {
              const kind = leaveListKind(row.unit);
              const status = leaveListStatus(row.status);
              const dentwebNote = dentweb?.(row) ?? null;
              if (ownerTools && row.pending) {
                const on = sel.has(row.id);
                return (
                  <div key={row.id} className={`leave-line${on ? ' on' : ''}`} role="checkbox" aria-checked={on} data-leave-line onClick={() => onToggle(row.id)}>
                    <span className={`box${on ? ' on' : ''}`}>{on ? <CheckIcon size={12} /> : null}</span>
                    <span className="date">{shortDate(row.leave_date)}</span>
                    {who(row)}
                    <span className="kind">{kind}</span>
                    <span className="st">{status}</span>
                    {dentwebNote ? <span className="dentweb-mark">{dentwebNote}</span> : null}
                    <button type="button" className="btn" aria-label="시기 변경 요청" onClick={(e) => (e.stopPropagation(), onReschedule(row.pending!))}>시기변경</button>
                    {onOwnerCancel && (
                      <button type="button" className="btn secondary" data-owner-cancel={row.id} onClick={(e) => (e.stopPropagation(), onOwnerCancel(row))}>취소</button>
                    )}
                  </div>
                );
              }
              const cancellable = !!onCancel && !!row.cancelId && (row.status === 'pending' || row.status === 'reschedule_requested');
              return (
                <div key={row.id} className="leave-line" data-leave-line>
                  <span className="box spacer" aria-hidden />
                  <span className="date">{shortDate(row.leave_date)}</span>
                  {who(row)}
                  <span className="kind">{kind}</span>
                  <span className="st">{status}</span>
                  {dentwebNote ? <span className="dentweb-mark">{dentwebNote}</span> : null}
                  {cancellable && (
                    <button type="button" className="btn" onClick={() => onCancel!(row)}>신청 취소</button>
                  )}
                  {onOwnerCancel && ownerCancellable(row) && (
                    <button type="button" className="btn secondary" data-owner-cancel={row.id} onClick={() => onOwnerCancel(row)}>취소</button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {done.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            {done.map((d, i) => (
              <Status key={i} tone={d.tone}>{d.text}</Status>
            ))}
          </div>
        )}
        {error && <div className="memo white">{error}</div>}
      </div>
      {pendingIds.length > 0 && (
        <div className="no-print" style={{ position: 'fixed', left: 0, right: 0, bottom: 0, background: 'var(--surface)', borderTop: '1px solid var(--border)', padding: '8px 16px' }}>
          <div style={{ maxWidth: 1040, margin: '0 auto' }}>
            <button type="button" className="btn primary block" disabled={!picked.length || busy} onClick={() => onApprove(picked)}>
              {picked.length ? `선택한 ${picked.length}건 일괄 승인` : '승인할 신청을 선택하세요'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** 목록(일괄 승인 + 히스토리). 2026-10-24부터 연차 달력 안의 '목록으로 보기'로만 열린다 */
export function Inbox() {
  const [params, setParams] = useSearchParams();
  const { by, staffId } = leaveListQuery(params);
  const inbox = useQuery<{ pending: Pending[] }>({ queryKey: ['inbox'], queryFn: () => get('/api/leave/inbox') });
  const hist = useQuery<{ requests: HistoryRow[] }>({
    queryKey: ['leave-list', LIST_STATUS],
    queryFn: () => get(`/api/leave/requests?status=${LIST_STATUS}`),
  });
  const comp = useQuery<{ entries: CompRow[] }>({
    queryKey: ['compensatory-list'],
    queryFn: () => get('/api/compensatory?from=2015-01-01&to=2035-12-31'),
  });
  const peopleQ = useQuery<{ staff: LeavePerson[] }>({
    queryKey: ['staff', 'leave'],
    queryFn: () => get('/api/staff?leave=1'),
  });
  const dentwebQ = useQuery(dentwebStatusQuery(() => get<{ items: DentwebItem[] }>('/api/leave/dentweb-status')));
  useDentwebStatusFocus(dentwebQ.refetch);
  const dentwebMap = useMemo(() => dentwebLabelMap(dentwebQ.data?.items ?? []), [dentwebQ.data]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<{ text: string; tone: 'green' | 'amber' }[]>([]);
  const [resch, setResch] = useState<Pending | null>(null);
  const [cancelT, setCancelT] = useState<OwnerLeaveTarget | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();

  const pending = useMemo(() => inbox.data?.pending ?? [], [inbox.data]);
  const pendingById = useMemo(() => new Map(pending.map((p) => [p.id, p])), [pending]);
  const rows = useMemo(() => {
    const fromApi = (hist.data?.requests ?? []).filter((r) => r.status !== 'pending' || pendingById.has(r.id));
    const seen = new Set<string>();
    const merged: LeaveLine[] = [];
    for (const p of pending) {
      seen.add(p.id);
      merged.push({ id: p.id, staff_id: p.staff_id, leave_date: p.leave_date, status: 'pending', name: p.name, unit: p.unit, pending: p });
    }
    for (const r of fromApi) {
      if (seen.has(r.id) || r.status === 'pending') continue;
      seen.add(r.id);
      merged.push({ id: r.id, staff_id: r.staff_id, leave_date: r.leave_date, status: r.status, name: r.name, unit: r.unit });
    }
    for (const c of comp.data?.entries ?? []) {
      merged.push({ id: `comp:${c.id}`, staff_id: c.staffId, leave_date: c.day, status: 'approved', name: c.name, unit: 'comp_am' });
    }
    return merged;
  }, [pending, hist.data, pendingById, comp.data]);

  if (inbox.isLoading || hist.isLoading || comp.isLoading || peopleQ.isLoading) return <Loading />;
  if (inbox.error || hist.error) return <ErrorBox error={inbox.error ?? hist.error!} />;

  const setBy = (next: 'date' | 'person') => {
    if (next === by) return;
    setSel(new Set());
    setParams(leaveListParams(next, null), { replace: true });
  };
  const setStaff = (id: string | null) => {
    setSel(new Set());
    setParams(leaveListParams('person', id), { replace: true });
  };
  const toggle = (id: string) => setSel((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const toggleAll = (ids: string[]) => setSel((s) => (ids.length > 0 && ids.every((id) => s.has(id)) ? new Set() : new Set(ids)));
  const approve = async (ids: string[]) => {
    if (!ids.length) return;
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ approved: number }>('/api/leave/approve', { ids });
      setDone((d) => [...pending.filter((p) => ids.includes(p.id)).map((p) => ({ text: `${p.name} · ${shortDate(p.leave_date)} ${p.unitLabel} — 승인 완료`, tone: 'green' as const })), ...d]);
      setSel(new Set());
      toast(`${r.approved}건을 승인했습니다. 연차 통장에 사용 기록이 남았습니다.`);
      await qc.invalidateQueries();
    } catch (e) {
      const details = (e as { details?: { problems?: { message: string }[] } }).details;
      setError(`${(e as Error).message}${details?.problems ? ` (${details.problems.map((p) => p.message).join(' / ')})` : ''}`);
    } finally {
      setBusy(false);
    }
  };
  const sendReschedule = async () => {
    if (!resch) return;
    await post(`/api/leave/requests/${resch.id}/reschedule`, { reason });
    setDone((d) => [{ text: `${resch.name} · ${shortDate(resch.leave_date)} — 시기 변경 요청 보냄`, tone: 'amber' }, ...d]);
    toast('시기 변경 요청을 보냈습니다. 직원 홈에 사유가 표시됩니다.');
    setResch(null);
    setReason('');
    await qc.invalidateQueries();
  };

  return (
    <>
      <LeaveListBody
        rows={rows}
        staff={peopleQ.data?.staff ?? []}
        by={by}
        staffId={staffId}
        onBy={setBy}
        onStaff={setStaff}
        sel={sel}
        onToggle={toggle}
        onToggleAll={toggleAll}
        onReschedule={setResch}
        onApprove={(ids) => void approve(ids)}
        busy={busy}
        done={done}
        error={error}
        dentweb={(row) => lookupDentweb(dentwebMap, row.leave_date, row.name, row.unit)}
        whyHref={(row) => (row.staff_id ? `/why/${row.staff_id}` : null)}
        onOwnerCancel={(row) => setCancelT({ id: row.id.replace(/^comp:/, ''), staffId: row.staff_id, name: row.name, leave_date: row.leave_date, unit: row.unit, status: row.status })}
      />
      {cancelT && <OwnerLeaveDialog target={cancelT} onClose={() => setCancelT(null)} onDone={() => setSel(new Set())} />}
      {resch && (
        <Modal onClose={() => setResch(null)}>
          <h2 className="title-m">시기 변경을 요청할까요?</h2>
          <p className="sub" style={{ margin: 0 }}>{resch.name} · {shortDate(resch.leave_date)} {resch.unitLabel}. 사유는 직원 홈에 그대로 보입니다.</p>
          <div className="chips">
            {PRESETS.map((t) => (
              <button key={t} type="button" className={`chip ${reason === t ? 'on' : ''}`} style={{ fontSize: 14 }} onClick={() => setReason(t)}>{t}</button>
            ))}
          </div>
          <textarea className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="사유를 적어 주세요(필수)" maxLength={300} />
          <div className="actions">
            <button type="button" className="btn" onClick={() => setResch(null)}>취소</button>
            <button type="button" className="btn primary" disabled={!reason.trim()} onClick={() => void sendReschedule()}>요청 보내기</button>
          </div>
        </Modal>
      )}
    </>
  );
}
