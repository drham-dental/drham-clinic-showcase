// ⑦ 주간 근무시간(원장) — 직원 × 월~토 실근무 시간, 합계(연차는 소정근로시간만큼 포함), 주 15시간 기준, 기록 수정.
// 휴게 공제·경고는 서버(엔진)가 계산한 값을 그대로 보여 준다. 수정은 원본을 두고 보정 기록을 더한다(원장 보정은 바로 확인).
import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { addDays, dateTime, dow, hm, hmText, hoursText, seoulToday, shortDate, UNIT_LABEL } from '../lib/format';
import { useToast } from '../lib/session';
import { Dot, ErrorBox, Header, Loading, Modal } from '../components/ui';
import { isPartTime } from './Roster';
interface Day {
  date: string;
  netMinutes: number;
  breakMinutes: number;
  breakSource: string;
  scheduledMinutes: number;
  clockIn: string | null;
  clockOut: string | null;
  corrected: boolean;
  warnings: { code: string; message: string }[];
  leave: { unit: string; minutes: number } | null;
  compensatory?: boolean;
}
export interface Week {
  staffId: string;
  weekStart: string;
  weekEnd: string;
  days: Day[];
  totalNetMinutes: number;
  totalLeaveMinutes: number;
  fifteenHours: { contractWeeklyMinutes: number; leaveApplies: boolean; message: string } | null;
}
interface StaffRow {
  id: string;
  name: string;
  job_title: string;
  weekly_minutes: number | null;
}

const COLS = '170px repeat(6, minmax(70px, 1fr)) 120px 140px 112px';

/** 표 한 칸의 글자와 모양(Design ⑦ '셀 값') */
export function cellText(d: Day | undefined, today: string): { text: string; sub?: string; tone: 'normal' | 'muted' | 'amber' | 'navy' } {
  if (!d) return { text: '–', tone: 'muted' };
  if (d.leave) {
    const comp = d.compensatory ? ' · 보상반차' : '';
    return d.leave.unit === 'full'
      ? { text: '연차', sub: `유급${comp}`, tone: 'navy' }
      : { text: d.clockIn ? hmText(d.netMinutes) : '–', sub: `${UNIT_LABEL[d.leave.unit]}${comp}`, tone: 'navy' };
  }
  if (d.compensatory) return { text: d.clockIn ? hmText(d.netMinutes) : '–', sub: '보상반차', tone: 'navy' };
  if (d.date > today) return d.scheduledMinutes ? { text: hmText(d.scheduledMinutes), sub: '예정', tone: 'muted' } : { text: '–', tone: 'muted' };
  if (d.date === today && d.clockIn && !d.clockOut) return { text: '근무 중', sub: `${hm(d.clockIn)}~`, tone: 'normal' };
  if (!d.clockIn && !d.clockOut) return d.scheduledMinutes ? { text: '–', sub: '미기록', tone: 'amber' } : { text: '–', tone: 'muted' };
  if (!d.clockIn || !d.clockOut) return { text: '–', sub: d.clockIn ? '퇴근 미기록' : '출근 미기록', tone: 'amber' };
  return { text: hmText(d.netMinutes), sub: d.warnings.length ? '휴게 확인' : d.corrected ? '수정됨' : undefined, tone: d.warnings.length ? 'amber' : 'normal' };
}

/** 그 주 월요일 */
export function mondayOf(iso: string): string {
  return addDays(iso, -((dow(iso) + 6) % 7));
}

export function WeekHours() {
  const today = seoulToday();
  const [params, setParams] = useSearchParams();
  const thisMonday = mondayOf(today);
  const monday = params.get('week') ?? addDays(thisMonday, -7); // 기본은 지난주(Design ⑦)
  const staff = useQuery<{ staff: StaffRow[] }>({ queryKey: ['staff'], queryFn: () => get('/api/staff') });
  const list = useMemo(() => [...(staff.data?.staff ?? [])].sort((a, b) => Number(isPartTime(b)) - Number(isPartTime(a)) || a.name.localeCompare(b.name, 'ko')), [staff.data]);
  const weeks = useQueries({
    queries: list.map((s) => ({ queryKey: ['week', s.id, monday], queryFn: () => get<Week>(`/api/attendance/week?staffId=${s.id}&date=${monday}`) })),
  });
  const [editing, setEditing] = useState<string | null>(params.get('staff'));
  const nav = useNavigate();

  if (staff.isLoading) return <Loading />;
  if (staff.error) return <ErrorBox error={staff.error} />;
  const days = Array.from({ length: 6 }, (_, i) => addDays(monday, i));
  const sunday = addDays(monday, 6);
  const settled = sunday < today;
  const missing = weeks.reduce((n, w) => n + (w.data?.days.filter((d) => cellText(d, today).sub?.includes('미기록')).length ?? 0), 0);
  const breakWarn = weeks.reduce((n, w) => n + (w.data?.days.filter((d) => d.warnings.length > 0).length ?? 0), 0);
  const setWeek = (m: string) => setParams({ week: m });
  const editStaff = list.find((s) => s.id === editing);
  const editWeek = weeks[list.findIndex((s) => s.id === editing)]?.data;

  return (
    <>
      <Header title="주간 근무시간" back={() => nav('/owner')} />
      <main className="page wide">
        <div className="row" style={{ gap: 8 }}>
          <button className="btn text" onClick={() => nav('/hourly-work')}>시급 합산</button>
          <button className="btn text" onClick={() => nav('/attendance-days')}>출근일수</button>
        </div>
        <div className="row between" style={{ flexWrap: 'wrap', gap: 16 }}>
          <div>
            <h1 className="title-l">주간 근무시간</h1>
            <div className="sub">{shortDate(monday)} ~ {shortDate(sunday)} · {settled ? '확정' : '진행 중'}</div>
          </div>
          <div className="row">
            <button className="btn" aria-label="이전 주" onClick={() => setWeek(addDays(monday, -7))}>‹</button>
            <div className="seg">
              <button className={monday === addDays(thisMonday, -7) ? 'on' : ''} onClick={() => setWeek(addDays(thisMonday, -7))}>지난주</button>
              <button className={monday === thisMonday ? 'on' : ''} onClick={() => setWeek(thisMonday)}>이번 주</button>
            </div>
            <button className="btn" aria-label="다음 주" disabled={monday >= thisMonday} onClick={() => setWeek(addDays(monday, 7))}>›</button>
          </div>
        </div>
        <div className="row" style={{ gap: 20, flexWrap: 'wrap' }}>
          <span className="row small" style={{ gap: 6 }}><Dot tone="navy" /> 주 15시간 이상</span>
          <span className="row small" style={{ gap: 6 }}><Dot tone="amber" /> 주 15시간 미만(주휴수당·연차 대상 아님)</span>
          <span className="caption">칸은 실근무 시:분(휴게 공제 뒤) · 연차 사용일은 소정근로시간만큼 합계에 포함 · 휴게는 기록 → 근무표 → 법정 최소 순으로 공제</span>
        </div>
        {(missing > 0 || breakWarn > 0) && (
          <div className="memo white">
            {missing > 0 && `미기록 칸 ${missing}개`}{missing > 0 && breakWarn > 0 && ' · '}{breakWarn > 0 && `휴게 확인 ${breakWarn}일`} — 직원 줄의 [기록 수정]에서 고칠 수 있습니다.
          </div>
        )}

        <div className="table">
          <div className="scroll">
            <div className="tr th" style={{ '--cols': COLS, '--min-w': '1060px' } as React.CSSProperties}>
              <span>직원</span>
              {days.map((d) => <span key={d} className="center">{shortDate(d)}</span>)}
              <span className="right">합계</span>
              <span>15시간 기준</span>
              <span />
            </div>
            {list.map((s, i) => {
              const w = weeks[i]?.data;
              const total = (w?.totalNetMinutes ?? 0) + (w?.totalLeaveMinutes ?? 0);
              const fifteen = w?.fifteenHours;
              const over = fifteen ? fifteen.contractWeeklyMinutes >= 15 * 60 : null;
              return (
                <div key={s.id} className="tr" style={{ '--cols': COLS, '--min-w': '1060px' } as React.CSSProperties} data-staff={s.name}>
                  <span>
                    <b>{s.name}</b>
                    <div className="caption">{isPartTime(s) ? '파트타임' : '정규직'} · 주 {hoursText(s.weekly_minutes ?? 0)}</div>
                  </span>
                  {days.map((d) => {
                    const c = cellText(w?.days.find((x) => x.date === d), today);
                    return (
                      <span key={d} className={`center num cell-${c.tone}`}>
                        {w ? c.text : '…'}
                        {c.sub && <div className="caption">{c.sub}</div>}
                      </span>
                    );
                  })}
                  <span className="right num">
                    <b>{w ? hoursText(total) : '…'}</b>
                    <div className="caption">{w?.totalLeaveMinutes ? `연차 ${hoursText(w.totalLeaveMinutes)} 포함` : settled ? '확정' : '진행 중'}</div>
                  </span>
                  <span className="small">
                    {over === null ? '–' : (
                      <span className="row" style={{ gap: 6 }}><Dot tone={over ? 'navy' : 'amber'} />{over ? '15시간 이상' : '15시간 미만'}</span>
                    )}
                  </span>
                  <span className="right">
                    <button className="btn text" onClick={() => setEditing(s.id)}>기록 수정</button>
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </main>
      {editStaff && editWeek && <EditWeek staff={editStaff} week={editWeek} today={today} onClose={() => setEditing(null)} />}
    </>
  );
}

interface Correction {
  id: string;
  work_date: string;
  field: 'clock_in' | 'clock_out' | 'break_minutes';
  new_time: string | null;
  new_break_minutes: number | null;
  reason: string;
  status: string;
  requested_at: string;
}
const FIELD_LABEL = { clock_in: '출근', clock_out: '퇴근', break_minutes: '휴게' } as const;

/** 기록 수정 모달(Design ⑦): 날짜 | 출근 | 퇴근 | 근무. 오늘 뒤는 잠금, 바꾼 칸이 있으면 사유 필수 */
function EditWeek({ staff, week, today, onClose }: { staff: StaffRow; week: Week; today: string; onClose: () => void }) {
  const initial = Object.fromEntries(week.days.map((d) => [d.date, { in: d.clockIn ? hm(d.clockIn) : '', out: d.clockOut ? hm(d.clockOut) : '' }]));
  const [edit, setEdit] = useState(initial);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const history = useQuery<{ corrections: Correction[] }>({ queryKey: ['corrections', staff.id], queryFn: () => get(`/api/attendance/corrections?staffId=${staff.id}`) });
  const qc = useQueryClient();
  const toast = useToast();
  const changes = week.days.flatMap((d) =>
    (['in', 'out'] as const)
      .filter((k) => edit[d.date]![k] && edit[d.date]![k] !== initial[d.date]![k])
      .map((k) => ({ date: d.date, field: k === 'in' ? 'clock_in' : 'clock_out', time: edit[d.date]![k] })),
  );
  const bad = week.days.find((d) => edit[d.date]!.in && edit[d.date]!.out && edit[d.date]!.out <= edit[d.date]!.in);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const c of changes) {
        await post('/api/attendance/corrections', { staffId: staff.id, workDate: c.date, field: c.field, time: c.time, reason: reason.trim() });
      }
      toast(`${staff.name} 님 기록 ${changes.length}건을 고쳤습니다. 원본은 그대로 남고 수정 이력이 쌓입니다.`);
      await qc.invalidateQueries();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const mine = (history.data?.corrections ?? []).filter((c) => c.work_date >= week.weekStart && c.work_date <= week.weekEnd && c.status !== 'withdrawn');
  return (
    <Modal wide onClose={onClose}>
      <div className="row between">
        <h2 className="title-m">{staff.name} · {shortDate(week.weekStart)} 주 기록 수정</h2>
        <span className="caption">출퇴근 사진은 원장만 볼 수 있습니다</span>
      </div>
      <div className="table" style={{ boxShadow: 'none' }}>
        <div className="tr th" style={{ '--cols': '110px 170px 170px 1fr' } as React.CSSProperties}>
          <span>날짜</span><span>출근</span><span>퇴근</span><span className="right">근무</span>
        </div>
        {week.days.slice(0, 6).map((d) => {
          const locked = d.date > today;
          return (
            <div key={d.date} className={`tr ${locked ? 'locked' : ''}`} style={{ '--cols': '110px 170px 170px 1fr' } as React.CSSProperties}>
              <span className="num small">{shortDate(d.date)}</span>
              {locked ? (
                <><span className="caption">예정</span><span className="caption">예정</span></>
              ) : (
                (['in', 'out'] as const).map((k) => (
                  <input
                    key={k}
                    aria-label={`${shortDate(d.date)} ${k === 'in' ? '출근' : '퇴근'}`}
                    className="input num"
                    type="time"
                    value={edit[d.date]![k]}
                    onChange={(e) => setEdit((s) => ({ ...s, [d.date]: { ...s[d.date]!, [k]: e.target.value } }))}
                  />
                ))
              )}
              <span className="right num small">{locked ? '–' : d.clockIn && d.clockOut ? hoursText(d.netMinutes) : '–'}</span>
            </div>
          );
        })}
      </div>
      {bad && <div className="memo">{shortDate(bad.date)}: 퇴근 시각이 출근보다 빠릅니다.</div>}
      <div className="field">
        <label htmlFor="w-reason">수정 사유{changes.length ? '(필수)' : ''}</label>
        <input id="w-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="예: 카드를 늦게 찍음 — 실제 출근 09:00" />
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <b className="small">수정 이력</b>
        {mine.length === 0 && <span className="caption">아직 수정한 기록이 없습니다.</span>}
        {mine.map((c) => (
          <div key={c.id} className="stack" style={{ gap: 2 }}>
            <span className="caption">{dateTime(c.requested_at)} · {c.status === 'pending' ? '데스크 요청(원장 확인 대기)' : '반영됨'}</span>
            <b>{shortDate(c.work_date)} {FIELD_LABEL[c.field]} → {c.field === 'break_minutes' ? `${c.new_break_minutes}분` : hm(c.new_time)}</b>
            <span className="small sub">사유: {c.reason}</span>
          </div>
        ))}
      </div>
      {error && <div className="memo">{error}</div>}
      <div className="actions">
        <button className="btn" onClick={onClose}>취소</button>
        <button className="btn primary" disabled={!changes.length || !reason.trim() || !!bad || busy} onClick={save}>
          {changes.length ? `${changes.length}건 수정 저장` : '바꾼 칸이 없습니다'}
        </button>
      </div>
    </Modal>
  );
}
