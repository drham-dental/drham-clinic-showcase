// ② 직원 홈 — 정규직: 잔여 연차·'왜?'·대기 신청·다음 발생일·[연차 신청]. 파트타임: 연차 표시 없이 근무시간만.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { addDays, dateTime, daysNumber, hm, hoursText, seoulToday, shortDate, UNIT_LABEL } from '../lib/format';
import { useMe, useToast } from '../lib/session';
import { ErrorBox, Header, Loading, Status } from '../components/ui';
import { CompensatoryNotices } from './Compensatory';
import { BalanceBlock, type LeaveSummary } from '../components/BalanceBlock';
export interface LeaveView {
  leaveStatus: 'active' | 'parttime_disabled' | 'no_leave';
  message?: string;
  dayMinutes?: number | null;
  remaining?: { minutes: number; text: string };
  summary?: LeaveSummary;
  pending?: { minutes: number; text: string };
  available?: { minutes: number; text: string };
  balance?: { minutes: number; text: string };
  approvedFuture?: { minutes: number; text: string };
  nextAccrual?: { date: string; minutes: number; text: string } | null;
  upcomingExpiries?: { grantKey: string; expiresOn: string; remainingMinutes: number; text: string }[];
  events?: { key: string; date: string; kind: string; label: string; minutes: number; text: string; explanation: string; legalRefs: string[]; legalCitations?: string[]; scheduled: boolean; deductOn?: string | null }[];
  needsReview?: boolean;
  reviewReasons?: string[];
}
export type LeaveEvent = NonNullable<LeaveView['events']>[number];

/** 같은 날·같은 종류·같은 설명이 이어지면 한 줄로 묶는다(예: 1개월 개근분 11건이 같은 날 소멸 → '×11') */
export function groupEvents(events: LeaveEvent[]): (LeaveEvent & { count: number })[] {
  const out: (LeaveEvent & { count: number })[] = [];
  for (const e of events) {
    const last = out.at(-1);
    if (last && last.date === e.date && last.kind === e.kind && last.scheduled === e.scheduled && last.explanation === e.explanation) {
      last.minutes += e.minutes;
      last.count += 1;
    } else out.push({ ...e, count: 1 });
  }
  return out;
}

export interface MeLeave {
  staffId: string;
  name: string;
  hireDate?: string;
  registeredOn?: string | null;
  leave: LeaveView;
  /** 원장 연차상세만: 그 직원의 활성 보상반차(취소용, 2026-12-01) */
  compensatory?: { id: string; day: string }[];
  requests: { id: string; leave_date: string; unit: string; unitLabel?: string; deduct_on?: string | null; status: string; statusLabel: string; requested_at: string; memo?: string | null; reschedule_reason: string | null; cancellableBySelf: boolean; cancelRequestable?: boolean; cancel_requested_at?: string | null; proxyLabel?: string | null }[];
}

export function useMyLeave() {
  return useQuery<MeLeave>({ queryKey: ['my-leave'], queryFn: () => get('/api/leave/me') });
}

export function StaffHome() {
  const me = useMe().data;
  const nav = useNavigate();
  const q = useMyLeave();
  // 중간관리자(개인 로그인 + 플래그, 어느 기기든) — 서버 판단 한 곳
  const canProxy = me?.account?.leaveManager === true;
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  return (
    <>
      <Header title={me?.account?.role === 'desk' ? '내 연차' : '직원 홈'} back={me?.account?.role === 'desk' ? '/desk' : false} />
      <main className="page">
        <div>
          <h1 className="title-l">안녕하세요, {d.name} 님</h1>
        </div>
        {d.leave.leaveStatus === 'no_leave' ? (
          <section className="card tint stack"><span className="sub">연차가 없는 직원입니다(원장님 설정).</span></section>
        ) : d.leave.leaveStatus === 'parttime_disabled' ? <PartTime staffId={d.staffId} /> : <Regular data={d} />}
        {/* 2026-10-24 원장님: 직원·파트타임도 동료 연차(신청 중 포함)를 보고 서로 맞출 수 있게 */}
        {canProxy && <CompensatoryNotices enabled />}
        {canProxy && (
          <button className="btn primary block" onClick={() => nav('/calendar/manage')}>중간관리자: 대리 신청</button>
        )}
        <button className="btn secondary block" onClick={() => nav('/compensatory')}>{canProxy ? '보상반차 넣기' : '내 보상반차'}</button>
        <button className="btn secondary block" onClick={() => nav('/home')}>메신저 · 할 일</button>
        <button className="btn secondary block" onClick={() => nav('/calendar')}>연차 달력 · 동료 연차와 신청 중 보기</button>
      </main>
    </>
  );
}

function Regular({ data }: { data: MeLeave }) {
  const l = data.leave;
  const [why, setWhy] = useState(false);
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const today = seoulToday();
  const active = data.requests.filter((r) => r.status === 'pending' || r.status === 'reschedule_requested');
  const upcoming = data.requests.filter((r) => r.status === 'approved' && r.leave_date >= today).sort((a, b) => a.leave_date.localeCompare(b.leave_date));
  const days = daysNumber(l.remaining!.minutes, l.dayMinutes);
  const cancel = async (id: string) => {
    await post(`/api/leave/requests/${id}/cancel`);
    toast('신청을 취소했습니다.');
    qc.invalidateQueries({ queryKey: ['my-leave'] });
  };
  const dDay = l.nextAccrual ? Math.round((Date.parse(l.nextAccrual.date) - Date.parse(today)) / 86_400_000) : null;
  return (
    <>
      <section className="card tint stack lg">
        <div className="row" style={{ alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
          <BalanceBlock remainingMinutes={l.remaining!.minutes} summary={l.summary} dayMinutes={l.dayMinutes} />
          <button className="btn secondary" style={{ borderRadius: 999, borderColor: 'var(--navy-200)' }} onClick={() => setWhy((w) => !w)}>
            왜 {days}일인가요? {why ? '▴' : '▾'}
          </button>
        </div>
        <span className="sub">
          {l.remaining!.text} · 승인 대기 {l.pending!.text}(잔여에서 빼지 않음) · 신청 가능 {l.available!.text}
        </span>
        {why && (
          <div className="card stack" style={{ boxShadow: 'none' }}>
            <b>계산 근거</b>
            {groupEvents(l.events ?? []).slice(-6).map((e) => (
              <div key={e.key} className="row between small">
                <span>
                  <span className="caption num">{shortDate(e.date)}</span> {e.label}{e.count > 1 ? ` ×${e.count}` : ''}
                  {e.scheduled ? ' · 승인됨(예정)' : ''}
                </span>
                <b className="num">{e.minutes > 0 ? '+' : ''}{daysNumber(e.minutes, l.dayMinutes)}일</b>
              </div>
            ))}
            <span className="caption">승인 대기분은 잔여에서 빼지 않고, 신청할 때만 함께 뺍니다.</span>
            <button className="btn text" style={{ alignSelf: 'flex-start' }} onClick={() => nav('/why')}>
              연차 내역 자세히 보기 →
            </button>
          </div>
        )}
      </section>

      <div className="grid">
        <section className="card stack">
          <h2 className="card-title" style={{ margin: 0 }}>승인 대기 중인 신청</h2>
          {active.length === 0 && <span className="sub">대기 중인 신청이 없습니다.</span>}
          {active.map((r) => (
            <div key={r.id} className="stack" style={{ gap: 6, paddingBottom: 12, borderBottom: '1px solid var(--border)' }}>
              <div className="row between">
                <b>{shortDate(r.leave_date)} · {UNIT_LABEL[r.unit]}</b>
                <span className={`badge ${r.status === 'reschedule_requested' ? 'gray' : ''}`}>{r.statusLabel}</span>
              </div>
              <span className="caption">신청 {dateTime(r.requested_at)}</span>
              {r.memo && <span className="small sub">내 사유: {r.memo}</span>}
              {r.reschedule_reason && <div className="memo">원장님 메모: {r.reschedule_reason}</div>}
              {r.cancellableBySelf && (
                <button className="btn text" style={{ alignSelf: 'flex-start' }} onClick={() => cancel(r.id)}>
                  신청 취소
                </button>
              )}
            </div>
          ))}
          {upcoming.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              <span className="small sub">확정된 연차</span>
              {upcoming.map((r) => (
                <Status key={r.id} tone="green">{shortDate(r.leave_date)} · {UNIT_LABEL[r.unit]}</Status>
              ))}
            </div>
          )}
        </section>
        <section className="card stack">
          <h2 className="card-title" style={{ margin: 0 }}>다음 연차 발생일</h2>
          {l.nextAccrual ? (
            <>
              <span className="num" style={{ fontSize: 30, fontWeight: 700 }}>{shortDate(l.nextAccrual.date)}</span>
              <span className="sub">{l.nextAccrual.text} 발생 예정 · D-{dDay}</span>
            </>
          ) : (
            <span className="sub">예정된 발생이 없습니다.</span>
          )}
        </section>
      </div>
      <button className="btn primary xl" onClick={() => nav('/calendar')}>
        연차 신청
      </button>
    </>
  );
}

interface Week {
  weekStart: string;
  weekEnd: string;
  totalNetMinutes: number;
  scheduledWeekMinutes: number;
  days: { date: string; netMinutes: number; scheduledMinutes: number; clockIn: string | null; clockOut: string | null }[];
  fifteenHours: { contractWeeklyMinutes: number; leaveApplies: boolean } | null;
}

function PartTime({ staffId }: { staffId: string }) {
  const today = seoulToday();
  const week = useQuery<Week>({ queryKey: ['week', staffId, today], queryFn: () => get(`/api/attendance/week?date=${today}`) });
  const last = useQuery<Week>({ queryKey: ['week', staffId, addDays(today, -7)], queryFn: () => get(`/api/attendance/week?date=${addDays(today, -7)}`) });
  if (week.isLoading) return <Loading />;
  const w = week.data!;
  const todayRow = w.days.find((d) => d.date === today);
  const contract = w.fifteenHours?.contractWeeklyMinutes ?? 0;
  const future = w.days.filter((d) => d.date > today).reduce((s, d) => s + d.scheduledMinutes, 0);
  return (
    <>
      <section className="card tint stack">
        <span className="sub">이번 주 근무시간</span>
        <div className="row" style={{ alignItems: 'flex-end', gap: 12 }}>
          <span className="display num">{Math.round((w.totalNetMinutes / 60) * 10) / 10}</span>
          <span className="title-m">시간</span>
        </div>
        <Status tone={contract >= 900 ? 'navy' : 'amber'}>{contract >= 900 ? '계약상 주 15시간 이상' : '계약상 주 15시간 미만'}</Status>
        <span className="sub small">
          {shortDate(w.weekStart)} ~ {shortDate(w.weekEnd)} · 주 소정 {hoursText(contract)}
          {future > 0 ? ` · 남은 예정 ${hoursText(future)}` : ''}
        </span>
      </section>
      <div className="grid" style={{ '--min': '120px', gap: 12 } as React.CSSProperties}>
        {w.days.filter((d) => d.scheduledMinutes > 0 || d.clockIn).map((d) => (
          <div key={d.date} className="card stack" style={{ padding: 16, gap: 4, borderColor: d.date === today ? 'var(--navy-600)' : undefined }}>
            <span className="small sub">{shortDate(d.date)}</span>
            <b className="num">{d.date > today ? '예정' : d.clockIn ? hoursText(d.netMinutes) : '–'}</b>
            <span className="caption">{d.date > today ? hoursText(d.scheduledMinutes) : d.clockIn ? `${hm(d.clockIn)}~${hm(d.clockOut) || ''}` : '기록 없음'}</span>
          </div>
        ))}
      </div>
      <div className="grid">
        <section className="card stack">
          <h2 className="card-title" style={{ margin: 0 }}>오늘 출퇴근</h2>
          <div className="row" style={{ gap: 32 }}>
            <span>출근 <b className="num">{hm(todayRow?.clockIn) || '아직 없음'}</b></span>
            <span>퇴근 <b className="num">{hm(todayRow?.clockOut) || '아직 없음'}</b></span>
          </div>
          <span className="caption">출퇴근은 키오스크에 QR 카드를 대면 기록됩니다.</span>
        </section>
        <section className="card stack">
          <h2 className="card-title" style={{ margin: 0 }}>지난주 근무시간</h2>
          <span className="num" style={{ fontSize: 30, fontWeight: 700, color: 'var(--navy-600)' }}>{last.data ? hoursText(last.data.totalNetMinutes) : '–'}</span>
          {last.data && <span className="sub small">{shortDate(last.data.weekStart)} ~ {shortDate(last.data.weekEnd)} · 확정</span>}
        </section>
      </div>
      <p className="caption">근무시간이 실제와 다르면 원장님께 말씀해 주세요. 고친 내용은 수정 이력으로 남습니다.</p>
    </>
  );
}
