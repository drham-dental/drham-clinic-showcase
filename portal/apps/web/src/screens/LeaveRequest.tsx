// ③ 연차 신청 + ③b 완료. 날짜(여러 날 가능) → 종일/오전/오후 반차 → 신청 후 잔여 미리 보기 → 신청.
// 서버가 대기분까지 반영해 다시 검사한다(S2). 완료 화면은 3초 뒤 로그아웃하고 첫 화면으로(P6).
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { daysNumber, dow, DOW, parseIso, seoulToday, shortDate, UNIT_LABEL } from '../lib/format';
import { useLogout, useMe, useToast } from '../lib/session';
import { takeLeaveNext } from '../lib/next';
import { CheckIcon, ErrorBox, Header, Loading } from '../components/ui';
import { dayCount, usageLine } from '../components/BalanceBlock';
import { useMyLeave } from './StaffHome';
import { inMonth, monthCells, monthGridSpan, OthersOnDay, shiftMonth, useHolidayMap, useLeaveByDay } from './LeaveCalendar';
import { useCompLeaveConfirm } from './compensatory-leave-confirm';
interface Term { start: string; end: string | null; daily_minutes: number[] }

const PAST_MONTHS = 12;

export function LeaveRequest() {
  const me = useMe().data;
  const q = useMyLeave();
  const staffId = me?.account?.staffId;
  const detail = useQuery<{ terms: Term[]; staff?: { leave_overlap_exempt?: boolean } }>({ queryKey: ['staff-detail', staffId], queryFn: () => get(`/api/staff/${staffId}`), enabled: !!staffId });
  const today = seoulToday();
  const base = parseIso(today);
  const [offset, setOffset] = useState(0);
  const { y, m } = shiftMonth(base.y, base.m, offset);
  const span = monthGridSpan(y, m);
  const last = shiftMonth(base.y, base.m, 2);
  const holidays = useHolidayMap([...span.years, last.y]);
  // 지난 달력은 보기만(최대 12개월 전, 2026-11-02 원장님). 쉬는 사람 점도 앞뒤 칸 날짜까지 받아 온다
  const first = shiftMonth(base.y, base.m, -PAST_MONTHS);
  const { byDay: others, threshold } = useLeaveByDay(monthGridSpan(first.y, first.m).from, monthGridSpan(last.y, last.m).to, me?.account?.name);
  const [picked, setPicked] = useState<string[]>([]);
  const [unit, setUnit] = useState<'full' | 'half_am' | 'half_pm'>('full');
  // 사유(선택): 본인·데스크·원장만 본다. 동료 달력에는 나가지 않는다(2026-10-24 원장님 결정 3)
  const [memo, setMemo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const { confirmIfNeeded, dialog } = useCompLeaveConfirm();

  useEffect(() => {
    if (q.data?.leave.leaveStatus === 'parttime_disabled' || q.data?.leave.leaveStatus === 'no_leave') {
      toast(q.data.leave.leaveStatus === 'no_leave' ? '연차가 없는 직원입니다' : '파트타임 계정에는 연차 신청 메뉴가 없습니다');
      nav('/me');
    }
  }, [q.data, nav, toast]);
  useEffect(() => {
    if (picked.length > 1 && unit !== 'full') setUnit('full');
  }, [picked, unit]);

  const closed = useMemo(() => {
    const s = new Map<string, string>();
    for (const d of holidays.values()) if (d.kind !== 'art62_substitution') s.set(d.day, d.name);
    return s;
  }, [holidays]);
  const used = useMemo(() => {
    const s = new Map<string, string>();
    for (const r of q.data?.requests ?? []) if (r.status === 'pending' || r.status === 'approved') s.set(r.leave_date, r.status === 'pending' ? '대기' : '사용');
    return s;
  }, [q.data]);
  const scheduled = (day: string): number => {
    const t = (detail.data?.terms ?? []).find((t) => t.start <= day && (!t.end || t.end >= day));
    if (!t) return 0;
    const wd = dow(day); // 0=일
    const m = t.daily_minutes[(wd + 6) % 7] ?? 0;
    // 토요일: 근무표에 없어도 연차 가능(1일 기준만큼, 2026-10-28 원장님). 공휴일은 위 closed로 막힌다
    if (m === 0 && wd === 6) {
      const days = t.daily_minutes.filter((x) => x > 0);
      return days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : 0;
    }
    return m;
  };

  if (q.isLoading || detail.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const l = q.data!.leave;
  if (l.leaveStatus !== 'active') return null;
  const dayMin = l.dayMinutes ?? 480;
  const thisRequest = picked.reduce((s, d) => s + (unit === 'full' ? scheduled(d) : Math.floor(scheduled(d) / 2)), 0);
  const after = l.remaining!.minutes - l.pending!.minutes - thisRequest;
  const over = after < 0;
  const toggle = (d: string) => setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d].sort()));

  const submit = async () => {
    if (!(await confirmIfNeeded(staffId ?? undefined, picked))) return;
    setBusy(true);
    setError(null);
    const done: string[] = [];
    try {
      for (const date of picked) {
        await post('/api/leave/requests', { date, unit, ...(memo.trim() ? { memo: memo.trim() } : {}) });
        done.push(date);
      }
      await qc.invalidateQueries({ queryKey: ['my-leave'] });
      nav('/me/done', { state: { dates: done, unit, after } });
    } catch (e) {
      setError(`${done.length ? `${done.map((d) => shortDate(d)).join(', ')}은(는) 접수됐지만 ` : ''}${(e as Error).message}`);
      await qc.invalidateQueries({ queryKey: ['my-leave'] });
      setPicked((p) => p.filter((d) => !done.includes(d)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Header title="연차 신청" back="/me" />
      <main className="page">
        <h1 className="title-l">연차 신청</h1>
        <div className="grid" style={{ '--min': '440px' } as React.CSSProperties}>
          <section className="card stack">
            <div className="row between">
              <button className="btn" disabled={offset <= -PAST_MONTHS} onClick={() => setOffset((o) => o - 1)} aria-label="이전 달">‹</button>
              <b className="num" style={{ fontSize: 24 }}>{y}년 {m}월</b>
              <button className="btn" disabled={offset >= 2} onClick={() => setOffset((o) => o + 1)} aria-label="다음 달">›</button>
            </div>
            <div className="pick">
              {DOW.map((d) => (
                <div key={d} className="x" style={{ minHeight: 28, fontSize: 14 }}>{d}</div>
              ))}
              {monthCells(y, m).map((day) => {
                const outside = !inMonth(day, y, m);
                const fade = outside ? ' outside' : '';
                const dd = parseIso(day).d;
                const u = used.get(day);
                if (u) return <button key={day} className={`used${fade}`} disabled><span>{dd}</span><span className="sub">{u}</span></button>;
                const n = others.get(day)?.length ?? 0;
                const off = day < today || closed.has(day) || scheduled(day) === 0;
                if (off) return <div key={day} className={`x${fade}`}><span>{dd}</span><span className="sub">{closed.get(day) ? '휴일' : day < today && n ? <><span className="dot amber" />{n}명</> : ''}</span></div>;
                // 이웃 달 칸은 인원만 보여 준다. 그 달 안에서 고를 수 있는 날 조건은 그대로다.
                if (outside) return <div key={day} className="x outside"><span>{dd}</span><span className="sub">{n ? <><span className="dot amber" />{n}명</> : ''}</span></div>;
                const sel = picked.includes(day);
                return (
                  <button key={day} className={sel ? 'sel' : ''} onClick={() => toggle(day)} aria-pressed={sel} aria-label={`${shortDate(day)}${n ? ` · 쉬는 사람 ${n}명` : ''}`}>
                    <span>{dd}</span>
                    <span className="sub">{sel ? '선택' : n ? <><span className="dot amber" />{n}명</> : ''}</span>
                  </button>
                );
              })}
            </div>
            <span className="caption">{picked.length ? `선택: ${picked.map((d) => shortDate(d)).join(', ')}` : '쉬고 싶은 날을 누르세요(여러 날 가능). 지난 날·휴일·근무하지 않는 날은 고를 수 없습니다. 주황 점은 그날 쉬는 사람 수예요.'}</span>
            {picked.map((d) => <OthersOnDay key={d} day={d} list={others.get(d) ?? []} threshold={threshold} selfExempt={!!detail.data?.staff?.leave_overlap_exempt} />)}
          </section>

          <section className="stack lg">
            <div className="card stack">
              <b>종류</b>
              <div className="grid" style={{ '--min': '120px', gap: 8 } as React.CSSProperties}>
                {(['full', 'half_am', 'half_pm'] as const).map((u) => (
                  <button key={u} className={`btn ${unit === u ? 'secondary' : ''}`} style={{ minHeight: 88 }} disabled={u !== 'full' && picked.length > 1} onClick={() => setUnit(u)}>
                    {UNIT_LABEL[u]}
                  </button>
                ))}
              </div>
              {picked.length > 1 && <span className="caption">여러 날을 고르면 종일만 신청할 수 있습니다.</span>}
            </div>
            <div className="card stack">
              <label htmlFor="leave-memo"><b>사유</b> <span className="sub small">(선택)</span></label>
              <input id="leave-memo" className="input" value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="필요하면 적어 주세요" maxLength={200} />
              <span className="caption">원장님과 데스크만 봅니다. 동료에게는 보이지 않아요. 병명 같은 건강 정보는 적지 마세요.</span>
            </div>
            <div className="card tint stack">
              <b>신청 후 잔여 미리 보기</b>
              <Line k="남은 연차" v={`${dayCount(l.remaining!.minutes, dayMin)}일`} />
              {l.summary && <span className="caption">{usageLine(l.summary, dayMin)}</span>}
              <Line k="승인 대기" v={`− ${daysNumber(l.pending!.minutes, dayMin)}일`} />
              <Line k="이번 신청" v={`− ${daysNumber(thisRequest, dayMin)}일`} />
              <div className="row between" style={{ borderTop: '1px solid var(--navy-150)', paddingTop: 12 }}>
                <b>신청 후 잔여</b>
                <b className="num" style={{ fontSize: 30, color: over ? 'var(--text-1)' : 'var(--navy-600)' }}>{daysNumber(after, dayMin)}일</b>
              </div>
              {over && <div className="memo white">잔여 연차보다 많이 신청할 수 없습니다.</div>}
            </div>
            {error && <div className="memo white">{error}</div>}
            {dialog}
            <button className="btn primary xl" disabled={!picked.length || over || busy} onClick={submit}>
              {!picked.length ? '날짜를 먼저 선택하세요' : busy ? '신청 중…' : `${daysNumber(thisRequest, dayMin)}일 신청하기`}
            </button>
          </section>
        </div>
      </main>
    </>
  );
}

function Line({ k, v }: { k: string; v: string }) {
  return (
    <div className="row between">
      <span className="sub">{k}</span>
      <span className="num">{v}</span>
    </div>
  );
}

/** next는 이 앱 밖(/messenger/ 등)일 수 있어 페이지 이동으로 */
export function goNext(next: string): void {
  window.location.assign(next);
}

export function LeaveDone() {
  const st = (useLocation().state ?? {}) as { dates?: string[]; unit?: string; after?: number; ids?: string[] };
  const me = useMe().data;
  const logout = useLogout();
  const nav = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [left, setLeft] = useState(3);
  const [cancelled, setCancelled] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const leave = useMyLeave().data?.leave;
  const ids = st.ids ?? [];
  const cancel = async () => {
    if (!ids.length || cancelled) return;
    setCancelError(null);
    try {
      for (const id of ids) await post(`/api/leave/requests/${id}/cancel`);
      setCancelled(true);
      toast('신청을 취소했습니다.');
      await qc.invalidateQueries({ queryKey: ['my-leave'] });
    } catch (e) {
      setCancelError((e as Error).message);
    }
  };
  const leaveHome = async () => {
    // 메신저 등에서 ?next=로 들어왔으면 그 화면으로(직원은 로그아웃 후). 없으면 예전대로
    const next = takeLeaveNext();
    if (next) {
      if (me?.account?.role !== 'desk') await logout();
      return goNext(next);
    }
    if (me?.account?.role === 'desk') return nav('/desk');
    await logout();
    nav('/');
  };
  useEffect(() => {
    const t = window.setInterval(() => setLeft((s) => s - 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    if (left <= 0) void leaveHome();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);
  return (
    <main className="page narrow center" style={{ textAlign: 'center' }}>
      <div className="circle"><CheckIcon /></div>
      <h1 className="title-l">연차 신청이 접수되었습니다</h1>
      <div className="card stack" style={{ textAlign: 'left' }}>
        <div className="row between"><span className="sub">날짜</span><b>{(st.dates ?? []).map((d) => shortDate(d)).join(', ')}</b></div>
        <div className="row between"><span className="sub">종류</span><b>{UNIT_LABEL[st.unit ?? 'full']}</b></div>
        {leave?.dayMinutes && st.after !== undefined && (
          <div className="row between"><span className="sub">승인되면 잔여</span><b>{daysNumber(st.after, leave.dayMinutes)}일</b></div>
        )}
      </div>
      <p className="sub">원장님 승인 후 확정됩니다.</p>
      {!!ids.length && !cancelled && (
        <button type="button" className="btn" onClick={() => void cancel()}>신청 취소</button>
      )}
      {cancelled && <p className="sub">신청을 취소했습니다.</p>}
      {cancelError && <div className="memo">{cancelError}</div>}
      <div className="countdown"><div style={{ width: `${Math.max(left, 0) * 33.4}%` }} /></div>
      <p className="body-strong">{Math.max(left, 0)}초 후 첫 화면으로 돌아갑니다</p>
      <button className="btn" onClick={leaveHome}>지금 첫 화면으로</button>
    </main>
  );
}

