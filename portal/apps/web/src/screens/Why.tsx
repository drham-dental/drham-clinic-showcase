// ⑩ 잔여 연차 '왜?' 설명 — 발생(+)·사용(−)·소멸을 한 줄씩.
// 2026-10-28 원장님: 앱 등록 때 입사 1년이 지난 직원은 그 연차 연도 시작일부터, 1년 미만은 입사일부터 차근차근 쌓아 보여 준다(매년 리셋 아님). 원장은 직원을 골라 본다(파트타임 제외).
// 리뷰 수정 1차 PR-2: 직원·데스크는 본인만(다른 직원 주소는 본인으로). 미확정 건마다 '확정 전 취소'(오늘 이후), 확정·미래 건은 '취소 요청',
// 다른 사람이 넣은 건은 '대리 신청(신청자 이름)'. 실패하면 이유를 그대로 보여 준다.
// 2026-11-27 원장님("취소버튼 없어"): 원장에게는 그 직원의 연차 목록(확정·미확정, 지난·미래, 취소 건 제외)과 건마다 '취소'·'바꾸기'.
// '지난 연차 보기'의 연도별 건도 같은 창으로 취소한다.
// 2026-12-01 원장님: 연차상세의 [취소]를 보상반차에도(원장만, 기한 없음). 원장 목록에 그 직원의 활성 보상반차를 함께 두고 [취소]만(바꾸기 없음).
// 보상반차는 연차 연도·통장과 무관하므로 '지난 연차 보기'에는 넣지 않는다.
import { useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { daysNumber, seoulToday, shortDate, UNIT_LABEL } from '../lib/format';
import { currentYearStart, displayStart, pastLeaveYears, visibleWhyEvents } from '../lib/season';
import { useMe, useToast } from '../lib/session';
import { ErrorBox, Header, Loading } from '../components/ui';
import { BalanceBlock } from '../components/BalanceBlock';
import { OwnerLeaveDialog, ownerCancellable, STATUS_TEXT, type OwnerLeaveTarget } from '../components/OwnerLeaveActions';
import { groupEvents, type MeLeave } from './StaffHome';
import { isPartTime } from './Roster';

export function Why() {
  const { staffId } = useParams();
  const me = useMe().data;
  const owner = me?.account?.role === 'owner';
  const nav = useNavigate();
  // 직원·데스크는 본인만: /why/<다른 id> 는 /why 로(서버도 403)
  const otherForNonOwner = !owner && !!me?.account && !!staffId && staffId !== me.account.staffId;
  const target = staffId ?? me?.account?.staffId;
  // 원장 계정은 직원 기록이 없으므로(/api/leave/me 없음) 직원을 골라서만 본다
  const q = useQuery<MeLeave>({ queryKey: ['why', target], queryFn: () => get(staffId ? `/api/leave/staff/${staffId}` : '/api/leave/me'), enabled: !!me && (!!staffId || !owner) });
  const staff = useQuery<{ staff: { id: string; name: string; weekly_minutes: number | null }[] }>({ queryKey: ['staff', 'leave'], queryFn: () => get('/api/staff?leave=1'), enabled: owner });
  if (otherForNonOwner) return <Navigate to="/why" replace />;
  if (owner && !staffId) {
    const first = staff.data?.staff.find((s) => !isPartTime(s));
    if (first) return <Navigate to={`/why/${first.id}`} replace />;
    if (staff.isLoading) return <Loading />;
  }
  if (!me || q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return (
    <>
      <Header title="잔여 연차 설명" />
      <main className="page"><div className="card dashed">연차를 볼 정규직 직원이 없습니다.</div></main>
    </>
  );
  const d = q.data;
  const l = d.leave;
  const today = seoulToday();
  const from = d.hireDate ? displayStart(d.hireDate, d.registeredOn) : null;
  // 기본 화면은 이번 연차 연도만(2026-10-29 원장님). 지난 연도는 아래 '지난 연차 보기'에 접어 둔다
  const yearStart = d.hireDate ? currentYearStart(d.hireDate, today) : null;
  const shownFrom = from && yearStart ? (yearStart > from.start ? yearStart : from.start) : (from?.start ?? null);
  const events = visibleWhyEvents(l.events ?? [], shownFrom);
  const pastYears = d.hireDate && from ? pastLeaveYears(d.hireDate, from.start, today, l.events ?? [], d.requests ?? []) : [];
  const ownerTarget = (r: MeLeave['requests'][number]): OwnerLeaveTarget => ({ id: r.id, staffId: d.staffId, name: d.name, leave_date: r.leave_date, unit: r.unit, status: r.status });
  return (
    <>
      <Header title="잔여 연차 설명" />
      <main className="page">
        {owner && (
          <div className="chips">
            {(staff.data?.staff ?? []).filter((s) => !isPartTime(s)).map((s) => (
              <button key={s.id} className={`chip ${s.id === target ? 'on' : ''}`} onClick={() => nav(`/why/${s.id}`, { replace: true })}>
                {s.name}
              </button>
            ))}
          </div>
        )}
        {l.leaveStatus !== 'active' ? (
          <div className="card">{l.message}</div>
        ) : (
          <>
            <h1 className="title-l">
              {d.name} 님은 왜 {daysNumber(l.remaining!.minutes, l.dayMinutes)}일인가요?
            </h1>
            <section className="card tint grid" style={{ '--min': '150px', gap: 16 } as React.CSSProperties}>
              <BalanceBlock remainingMinutes={l.remaining!.minutes} summary={l.summary} dayMinutes={l.dayMinutes} />
              <Stat k="통장 잔액" v={l.balance!.text} />
              <Stat k="승인된 예정 사용" v={l.approvedFuture!.text} />
              <Stat k="승인 대기(미차감)" v={l.pending!.text} />
            </section>
            {l.needsReview && (
              <div className="memo white">
                원장 확인 필요: {l.reviewReasons?.slice(0, 3).join(' / ')}
              </div>
            )}
            <section className="card">
              <div className="timeline">
                {groupEvents(events).map((e) => (
                  <div key={e.key} className={`ev ${e.scheduled ? 'faded' : ''}`}>
                    <span className={`pt ${e.minutes > 0 ? 'fill' : ''}`} />
                    <div className="stack" style={{ gap: 2 }}>
                      <span className="caption num">{shortDate(e.date, today)}</span>
                      <b>{e.label}{e.count > 1 ? ` ×${e.count}건` : ''}{e.scheduled ? ' · 승인됨(예정)' : ''}</b>
                      <span className="small sub">{e.explanation}</span>
                      {(e.legalCitations ?? e.legalRefs).length > 0 && <span className="caption">근거: {(e.legalCitations ?? e.legalRefs).join(', ')}</span>}
                    </div>
                    <b className="num" style={{ color: e.minutes > 0 ? 'var(--navy-600)' : 'var(--text-1)' }}>
                      {e.minutes > 0 ? '+' : ''}{daysNumber(e.minutes, l.dayMinutes)}일
                    </b>
                  </div>
                ))}
                {l.nextAccrual && (
                  <div className="ev faded">
                    <span className="pt" />
                    <div className="stack" style={{ gap: 2 }}>
                      <span className="caption num">{shortDate(l.nextAccrual.date)}</span>
                      <b>다음 발생 예정 · D-{Math.round((Date.parse(l.nextAccrual.date) - Date.parse(today)) / 86_400_000)}</b>
                    </div>
                    <b className="num">+{daysNumber(l.nextAccrual.minutes, l.dayMinutes)}일</b>
                  </div>
                )}
              </div>
            </section>
            {!owner && <MyRequests requests={d.requests ?? []} />}
            {owner && <OwnerRequests requests={d.requests ?? []} compensatory={d.compensatory ?? []} toTarget={ownerTarget} compTarget={(c) => ({ id: c.id, staffId: d.staffId, name: d.name, leave_date: c.day, unit: 'comp_am', status: 'approved' })} />}
            <details className="card" data-past-years>
              <summary><b>지난 연차 보기</b></summary>
              <div className="stack" style={{ marginTop: 12 }}>
                {pastYears.map((y) => (
                  <section key={y.from} className="stack" style={{ gap: 4 }} data-past-year={y.from}>
                    <b className="num">{y.from} ~ {y.to} · 발생 {daysNumber(y.grantedMinutes, l.dayMinutes)}일</b>
                    {y.entries.length === 0 && <span className="small sub">사용 기록 없음</span>}
                    {y.entries.map((r) => (
                      <span key={r.id} className="row between small num" data-past-entry={r.id}>
                        <span>{r.leave_date} · {r.unitLabel ?? r.unit}</span>
                        {owner && ownerCancellable(r) && <OwnerCancelButton target={ownerTarget(r)} />}
                      </span>
                    ))}
                  </section>
                ))}
                {from?.trimmed && <span className="caption">{from.start} 이전 연차 연도는 앱 사용 전이라 기록이 없습니다.</span>}
                {pastYears.length === 0 && !from?.trimmed && <span className="caption">지난 연차 연도 기록이 아직 없습니다.</span>}
              </div>
            </details>
          </>
        )}
      </main>
    </>
  );
}

/** 원장: 그 직원의 연차 목록(진행 중 건 전부 — 확정·미확정, 지난·미래). 건마다 취소(확정 건은 바꾸기도) */
function OwnerRequests({ requests, compensatory, toTarget, compTarget }: {
  requests: MeLeave['requests'];
  compensatory: NonNullable<MeLeave['compensatory']>;
  toTarget: (r: MeLeave['requests'][number]) => OwnerLeaveTarget;
  compTarget: (c: NonNullable<MeLeave['compensatory']>[number]) => OwnerLeaveTarget;
}) {
  const today = seoulToday();
  type Row = { kind: 'leave'; day: string; r: MeLeave['requests'][number] } | { kind: 'comp'; day: string; c: NonNullable<MeLeave['compensatory']>[number] };
  const rows: Row[] = [
    ...requests.filter(ownerCancellable).map((r) => ({ kind: 'leave' as const, day: r.leave_date, r })),
    ...compensatory.map((c) => ({ kind: 'comp' as const, day: c.day, c })),
  ].sort((a, b) => b.day.localeCompare(a.day));
  return (
    <section className="card stack" aria-label="연차 목록(원장)" data-owner-requests>
      <h2 className="card-title" style={{ margin: 0 }}>연차 목록 · 취소·변경</h2>
      <span className="caption">확정 건을 취소하면 연차 통장에 정정 기록이 남습니다.</span>
      {rows.length === 0 && <span className="small sub">신청·확정된 연차가 없습니다.</span>}
      {rows.map((row) => row.kind === 'comp' ? (
        <div key={`comp:${row.c.id}`} className="row between" data-compensatory={row.c.id} style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="num">{shortDate(row.c.day, today)} · {UNIT_LABEL.comp_am} · {STATUS_TEXT.approved}{row.c.day < today ? ' · 지난 날짜' : ''}</span>
          <OwnerCancelButton target={compTarget(row.c)} />
        </div>
      ) : <OwnerLeaveRow key={row.r.id} r={row.r} today={today} toTarget={toTarget} />)}
    </section>
  );
}

/** 원장 목록의 연차 한 줄: 취소(확정 건은 바꾸기도) */
function OwnerLeaveRow({ r, today, toTarget }: { r: MeLeave['requests'][number]; today: string; toTarget: (r: MeLeave['requests'][number]) => OwnerLeaveTarget }) {
  return (
    <div className="row between" data-request={r.id} style={{ gap: 8, flexWrap: 'wrap' }}>
      <span className="stack" style={{ gap: 2, minWidth: 0 }}>
        <span className="num">{shortDate(r.leave_date, today)} · {r.unitLabel ?? r.unit} · {STATUS_TEXT[r.status] ?? r.statusLabel}{r.leave_date < today ? ' · 지난 날짜' : ''}</span>
        {r.proxyLabel && <span className="caption">{r.proxyLabel}</span>}
        {r.cancel_requested_at && <span className="caption">직원 취소 요청 있음</span>}
      </span>
      <span className="row" style={{ gap: 8 }}>
        {r.status === 'approved' && <OwnerCancelButton target={toTarget(r)} mode="change" />}
        <OwnerCancelButton target={toTarget(r)} />
      </span>
    </div>
  );
}

/** 원장 취소(또는 바꾸기) 버튼 + 창 */
function OwnerCancelButton({ target, mode = 'cancel' }: { target: OwnerLeaveTarget; mode?: 'cancel' | 'change' }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={mode === 'cancel' ? 'btn secondary' : 'btn'}
        data-owner-cancel={mode === 'cancel' ? target.id : undefined}
        data-owner-change={mode === 'change' ? target.id : undefined}
        aria-label={`${target.leave_date} ${mode === 'cancel' ? '취소' : '바꾸기'}`}
        onClick={() => setOpen(true)}
      >
        {mode === 'cancel' ? '취소' : '바꾸기'}
      </button>
      {open && <OwnerLeaveDialog target={target} initialMode={mode} onClose={() => setOpen(false)} />}
    </>
  );
}

/** 본인 신청 목록: 확정 전 취소(오늘 이후)·확정 건 취소 요청·대리 표시(리뷰 수정 1차 PR-2) */
function MyRequests({ requests }: { requests: MeLeave['requests'] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const today = seoulToday();
  const rows = requests
    .filter((r) => r.leave_date >= today && (r.status === 'pending' || r.status === 'reschedule_requested' || r.status === 'approved'))
    .sort((a, b) => a.leave_date.localeCompare(b.leave_date));
  const act = async (id: string, kind: 'cancel' | 'request') => {
    setError(null);
    setBusy(id);
    try {
      await post(`/api/leave/requests/${id}/${kind === 'cancel' ? 'cancel' : 'cancel-request'}`);
      toast(kind === 'cancel' ? '신청을 취소했습니다.' : '원장님께 취소를 요청했습니다.');
      await qc.invalidateQueries({ queryKey: ['why'] });
      await qc.invalidateQueries({ queryKey: ['my-leave'] });
      await qc.invalidateQueries({ queryKey: ['leave-cal'] });
    } catch (e) {
      setError((e as Error).message || '처리하지 못했습니다.');
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card stack" aria-label="내 연차 신청">
      <h2 className="card-title" style={{ margin: 0 }}>오늘 이후 내 연차</h2>
      {rows.length === 0 && <span className="small sub">오늘 이후 신청·확정된 연차가 없습니다.</span>}
      {rows.map((r) => (
        <div key={r.id} className="row between" data-request={r.id}>
          <span className="stack" style={{ gap: 2 }}>
            <span className="num">{shortDate(r.leave_date, today)} · {r.unitLabel ?? r.unit} · {r.statusLabel}</span>
            {r.proxyLabel && <span className="caption">{r.proxyLabel}</span>}
            {r.status === 'reschedule_requested' && r.reschedule_reason && <span className="caption">시기변경 요청: {r.reschedule_reason}</span>}
            {r.cancel_requested_at && <span className="caption">취소 요청함 · 원장님 처리 대기</span>}
          </span>
          {r.cancellableBySelf && (
            <button type="button" className="btn secondary" disabled={busy === r.id} onClick={() => void act(r.id, 'cancel')}>확정 전 취소</button>
          )}
          {r.cancelRequestable && (
            <button type="button" className="btn" disabled={busy === r.id} onClick={() => void act(r.id, 'request')}>취소 요청</button>
          )}
        </div>
      ))}
      {error && <div className="memo" role="alert">{error}</div>}
    </section>
  );
}

function Stat({ k, v, big }: { k: string; v: string; big?: boolean }) {
  return (
    <div className="stack" style={{ gap: 4 }}>
      <span className="small sub">{k}</span>
      <b className={big ? 'display num' : 'num'} style={big ? undefined : { fontSize: 24 }}>{v}</b>
    </div>
  );
}
