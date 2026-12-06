// Compensatory half-days. Owner and proxy-flagged staff may enter any date.
// Cancel and date changes for the current Seoul week (Monday–Sunday) or earlier are owner-only.
// Ordinary staff only see their own rows. Screen label 보상반차, export label 보상휴가(반차).
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, patch, del } from '../lib/api';
import { addDays, dow, seoulToday, shortDate } from '../lib/format';
import { useMe, useToast } from '../lib/session';
import { ErrorBox, Header, Loading } from '../components/ui';
interface Entry {
  id: string;
  staffId: string;
  name: string;
  day: string;
  uiLabel: string;
}
interface Notice {
  id: string;
  message: string;
}
interface StaffOpt {
  id: string;
  name: string;
  job_title: string;
  compensatory_half_day_eligible?: boolean;
  status: string;
}

/** 자동 취소 알림. 확인하면 이 계정 화면에서 사라진다. */
export function CompensatoryNotices({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const q = useQuery<{ notices: Notice[] }>({ queryKey: ['comp-notices'], queryFn: () => get('/api/compensatory/notices'), enabled });
  if (!enabled || q.isError || !q.data?.notices.length) return null;
  const ack = async (id: string) => {
    await post(`/api/compensatory/notices/${id}/ack`);
    await qc.invalidateQueries({ queryKey: ['comp-notices'] });
  };
  return (
    <div className="memo" role="alert" aria-label="보상반차 자동 취소">
      {q.data.notices.map((n) => (
        <div key={n.id} className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span>{n.message}</span>
          <button className="btn" onClick={() => ack(n.id)}>확인</button>
        </div>
      ))}
    </div>
  );
}

export function Compensatory() {
  const me = useMe().data?.account;
  const nav = useNavigate();
  const today = seoulToday();
  const from = addDays(today, -14);
  const to = addDays(today, 120);
  const q = useQuery<{ entries: Entry[]; canEdit: boolean }>({
    queryKey: ['compensatory', from, to],
    queryFn: () => get(`/api/compensatory?from=${from}&to=${to}`),
  });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const canEdit = q.data!.canEdit;
  return (
    <>
      <Header title="보상반차" back={me?.role === 'owner' ? '/owner' : me?.role === 'desk' ? '/desk' : '/me'} />
      <main className="page">
        <div>
          <h1 className="title-l">보상반차</h1>
          <p className="sub" style={{ margin: 0 }}>
            주 40시간 정규 직원이 월~금 5일을 모두 근무하는 주에 받는 오전 반차입니다. 오버타임 수당을 상쇄하며 연차에서 빼지 않습니다.
          </p>
        </div>
        <CompensatoryNotices enabled={canEdit} />
        {canEdit ? <Editor staffIdDefault="" /> : <p className="sub">본인 보상반차만 볼 수 있습니다. 날짜를 넣거나 고치려면 원장님 또는 입력 권한이 있는 직원에게 말씀해 주세요.</p>}
        <EntryList entries={q.data!.entries} canEdit={canEdit} owner={me?.role === 'owner'} />
        {canEdit && <ClinicClosed />}
        {me?.role === 'owner' && <TempHoliday />}
        <button className="btn" onClick={() => nav('/calendar')}>연차 달력에서 보기</button>
      </main>
    </>
  );
}

function Editor({ staffIdDefault }: { staffIdDefault: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  // 원장은 직원 명부, 중간관리자는 대상 목록(이름·직종·보상반차 대상만 — 직원 역할은 명부를 이름만 받는다, PR-2)
  const owner = useMe().data?.account?.role === 'owner';
  const staff = useQuery<{ staff: StaffOpt[] }>({ queryKey: ['staff', 'comp-pick', owner], queryFn: () => get(owner ? '/api/staff?status=active' : '/api/leave/proxy/staff') });
  const eligible = (staff.data?.staff ?? []).filter((s) => s.compensatory_half_day_eligible);
  const [staffId, setStaffId] = useState(staffIdDefault);
  const [day, setDay] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await post('/api/compensatory', { staffId, day });
      toast('보상반차를 넣었습니다.');
      setDay('');
      await qc.invalidateQueries({ queryKey: ['compensatory'] });
      await qc.invalidateQueries({ queryKey: ['leave-cal'] });
      await qc.invalidateQueries({ queryKey: ['comp-notices'] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-label="보상반차 넣기">
      <h2 className="card-title" style={{ margin: 0 }}>날짜 넣기</h2>
      <span className="small sub">오전 반차입니다. 미래 주도 미리 지정할 수 있습니다. 승인 절차는 없습니다.</span>
      <div className="field">
        <label htmlFor="comp-staff">직원</label>
        <select id="comp-staff" className="input" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
          <option value="">선택</option>
          {eligible.map((s) => (
            <option key={s.id} value={s.id}>{s.name} · {s.job_title}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="comp-day">날짜</label>
        <input id="comp-day" className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </div>
      {eligible.length === 0 && <span className="small sub">대상 직원이 없습니다. 설정에서 보상반차 대상을 켜 주세요.</span>}
      {error && <div className="memo">{error}</div>}
      <button className="btn primary" disabled={busy || !staffId || !day} onClick={save}>보상반차 넣기</button>
    </section>
  );
}

/** 오늘(서울)보다 앞인 보상반차는 날짜를 바꾸지 않는다 */
export function compensatoryDateLocked(day: string, today: string): boolean {
  return day < today;
}

/** Next Monday after the Monday–Sunday week that contains `today` (calendar date, Asia/Seoul). */
export function compensatoryOpenFrom(today: string): string {
  const weekday = dow(today);
  const monday = addDays(today, weekday === 0 ? -6 : 1 - weekday);
  return addDays(monday, 7);
}

/** 서버(엔진 COMP_WEEK_LOCK_MESSAGE)와 같은 문구. 웹 시험이 두 문구가 같은지 본다 */
export const COMP_WEEK_LOCK_MESSAGE = '이번 주와 그 전 보상반차는 원장님만 취소하거나 날짜를 바꿀 수 있습니다.';

/** Current Seoul week or earlier. Non-owners cannot cancel or change these dates. */
export function compensatoryWeekLocked(day: string, today: string): boolean {
  return day < compensatoryOpenFrom(today);
}

export function EntryList({ entries, canEdit, owner = false, today = seoulToday() }: { entries: Entry[]; canEdit: boolean; owner?: boolean; today?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<string | null>(null);
  const [day, setDay] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: ['compensatory'] }),
    qc.invalidateQueries({ queryKey: ['leave-cal'] }),
    qc.invalidateQueries({ queryKey: ['comp-notices'] }),
  ]);
  const cancel = async (id: string) => {
    if (!confirm('이 보상반차를 취소할까요? 기록은 남고 달력에서는 빠집니다.')) return;
    await post(`/api/compensatory/${id}/cancel`);
    toast('보상반차를 취소했습니다.');
    await refresh();
  };
  const saveDay = async (id: string) => {
    setError(null);
    try {
      await patch(`/api/compensatory/${id}`, { day });
      toast('날짜를 바꿨습니다.');
      setEditing(null);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  if (!entries.length) return <span className="sub">이 기간에 보상반차가 없습니다.</span>;
  return (
    <section className="card stack" aria-label="보상반차 목록">
      <h2 className="card-title" style={{ margin: 0 }}>넣은 날짜</h2>
      {entries.map((e) => (
        <div key={e.id} className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span>
            <b>{e.name}</b> · {shortDate(e.day)} · <span className="screen-only">보상반차</span><span className="print-only">보상휴가(반차)</span>
          </span>
          {canEdit && (owner || !compensatoryWeekLocked(e.day, today)) && (
            <span className="row">
              {editing === e.id && !compensatoryDateLocked(e.day, today) ? (
                <>
                  <input className="input" type="date" value={day} min={owner ? undefined : compensatoryOpenFrom(today)} onChange={(ev) => setDay(ev.target.value)} aria-label="바꿀 날짜" />
                  <button className="btn" onClick={() => saveDay(e.id)}>저장</button>
                </>
              ) : (
                <button
                  className="btn"
                  disabled={compensatoryDateLocked(e.day, today)}
                  title={compensatoryDateLocked(e.day, today) ? '지난 날짜의 보상반차는 날짜를 바꿀 수 없어요.' : undefined}
                  onClick={() => (setEditing(e.id), setDay(e.day))}
                >
                  날짜 바꾸기
                </button>
              )}
              <button className="btn" onClick={() => cancel(e.id)}>취소</button>
            </span>
          )}
        </div>
      ))}
      {error && <div className="memo">{error}</div>}
    </section>
  );
}

function ClinicClosed() {
  const qc = useQueryClient();
  const toast = useToast();
  const year = Number(seoulToday().slice(0, 4));
  const q = useQuery<{ days: { day: string; kind: string; name: string }[] }>({
    queryKey: ['holidays', year],
    queryFn: () => get(`/api/calendar?year=${year}`),
  });
  const [day, setDay] = useState('');
  const [name, setName] = useState('치과 휴진');
  const [error, setError] = useState<string | null>(null);
  const closed = (q.data?.days ?? []).filter((d) => d.kind === 'clinic_closed');
  const add = async () => {
    setError(null);
    try {
      const saved = await post<{ shortMonth?: string | null }>('/api/calendar', { day, kind: 'clinic_closed', name });
      toast(saved.shortMonth ? `${saved.shortMonth}` : '치과 휴진일을 등록했습니다.');
      setDay('');
      await qc.invalidateQueries({ queryKey: ['holidays'] });
      await qc.invalidateQueries({ queryKey: ['clinic-days'] });
      await qc.invalidateQueries({ queryKey: ['owner-notices'] });
      await qc.invalidateQueries({ queryKey: ['comp-notices'] });
      await qc.invalidateQueries({ queryKey: ['compensatory'] });
      await qc.invalidateQueries({ queryKey: ['leave-cal'] });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async (d: string) => {
    await del(`/api/calendar/${d}`);
    toast('치과 휴진일을 지웠습니다.');
    await qc.invalidateQueries({ queryKey: ['holidays'] });
    await qc.invalidateQueries({ queryKey: ['comp-notices'] });
    await qc.invalidateQueries({ queryKey: ['compensatory'] });
  };
  return (
    <section className="card stack" aria-label="치과 휴진일">
      <h2 className="card-title" style={{ margin: 0 }}>치과 휴진일</h2>
      <span className="small sub">그 주 월~금에 휴진일이 있으면 보상반차가 없습니다. 이미 넣은 보상반차는 자동으로 취소되고 알림이 남습니다.</span>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="휴진일" />
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} aria-label="휴진 이름" maxLength={40} />
        <button className="btn" disabled={!day || !name.trim()} onClick={add}>휴진일 등록</button>
      </div>
      {error && <div className="memo">{error}</div>}
      {closed.map((c) => (
        <div key={c.day} className="row between">
          <span>{c.day} · {c.name}</span>
          <button className="btn" onClick={() => remove(c.day)}>삭제</button>
        </div>
      ))}
    </section>
  );
}

function TempHoliday() {
  const qc = useQueryClient();
  const toast = useToast();
  const year = Number(seoulToday().slice(0, 4));
  const q = useQuery<{ days: { day: string; name: string; kind: string; source: string }[] }>({
    queryKey: ['kr-holidays', year],
    queryFn: () => get(`/api/holidays?year=${year}`),
  });
  const [day, setDay] = useState('');
  const [name, setName] = useState('임시공휴일');
  const [error, setError] = useState<string | null>(null);
  const temps = (q.data?.days ?? []).filter((d) => d.kind === 'temporary');
  const add = async () => {
    setError(null);
    try {
      await post('/api/holidays', { day, name });
      toast('임시공휴일을 추가했습니다.');
      setDay('');
      await qc.invalidateQueries({ queryKey: ['kr-holidays'] });
      await qc.invalidateQueries({ queryKey: ['comp-notices'] });
      await qc.invalidateQueries({ queryKey: ['compensatory'] });
      await qc.invalidateQueries({ queryKey: ['leave-cal'] });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async (d: string) => {
    await del(`/api/holidays/${d}`);
    toast('임시공휴일을 지웠습니다.');
    await qc.invalidateQueries({ queryKey: ['kr-holidays'] });
    await qc.invalidateQueries({ queryKey: ['comp-notices'] });
    await qc.invalidateQueries({ queryKey: ['compensatory'] });
  };
  return (
    <section className="card stack" aria-label="임시공휴일">
      <h2 className="card-title" style={{ margin: 0 }}>임시공휴일</h2>
      <span className="small sub">공식 공휴일은 자동으로 들어옵니다. 임시공휴일만 추가하거나 지울 수 있습니다.</span>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="임시공휴일" />
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} aria-label="임시공휴일 이름" maxLength={40} />
        <button className="btn" disabled={!day || !name.trim()} onClick={add}>임시공휴일 추가</button>
      </div>
      {error && <div className="memo">{error}</div>}
      {temps.map((c) => (
        <div key={c.day} className="row between">
          <span>{c.day} · {c.name}</span>
          <button className="btn" onClick={() => remove(c.day)}>삭제</button>
        </div>
      ))}
    </section>
  );
}
