// 근로시간 합산(시급, 2026-10-29 16:26 원장님): 이번 달 날짜별 출퇴근 시각과 근무시간 합계.
// 휴게 공제는 서버(엔진)가 계산한 값. 퇴근 기록이 없는 날은 추정하지 않고 0분 + '보정 필요'.
// 고치기·빠진 날 추가는 출퇴근 보정: 원본은 그대로 두고 보정 기록을 더한다(데스크·원장 모두 바로 합계에 반영, 2026-10-29 19:09 원장님). 사유 필수, 감사 기록.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { iso, parseIso, seoulToday, shortDate } from '../lib/format';
import { ErrorBox, Header, Loading } from '../components/ui';
import { shiftMonth } from './LeaveCalendar';

export type HourlyIssue = 'missing_out' | 'missing_in' | 'out_before_in' | 'in_progress';
export interface HourlyDay { day: string; clockIn: string | null; clockOut: string | null; originalIn: string | null; originalOut: string | null; corrected: boolean; breakMinutes: number; breakSource: string; netMinutes: number; issue: HourlyIssue | null }
export interface HourlyMonth { staffId: string; name: string; month: string; days: HourlyDay[]; totalMinutes: number; workedDays: number; needsFix: string[]; deskCorrections: DeskCorrection[] }
export interface DeskCorrection { day: string; field: string; time: string | null; reason: string; by: string | null; at: string }

export const ISSUE_LABEL: Record<HourlyIssue, string> = { missing_out: '퇴근 기록 없음 · 보정 필요', missing_in: '출근 기록 없음 · 보정 필요', out_before_in: '퇴근이 출근보다 빠름 · 보정 필요', in_progress: '근무 중' };

export function hoursText(minutes: number): string {
  return `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
}

/** 날짜 한 줄: '10.2(금) 09:00–14:00 (휴게 30분) 4시간 30분' */
export function hourlyDayText(d: HourlyDay, today: string): string {
  const time = `${d.clockIn ?? '--:--'}–${d.clockOut ?? '--:--'}`;
  if (d.issue) return `${shortDate(d.day, today)} ${time} ${ISSUE_LABEL[d.issue]}`;
  return `${shortDate(d.day, today)} ${time}${d.breakMinutes ? ` (휴게 ${d.breakMinutes}분)` : ''} ${hoursText(d.netMinutes)}${d.corrected ? ' · 보정됨' : ''}`;
}

export function HourlySummary({ s, today }: { s: HourlyMonth; today: string }) {
  return (
    <div className="stack" style={{ gap: 4 }} data-hourly-summary={s.staffId}>
      <b>{s.name} 선생님 이번 달 근무 <span className="num">{hoursText(s.totalMinutes)}</span> · {s.workedDays}일</b>
      {s.needsFix.length > 0 && <span className="small memo">보정 필요 {s.needsFix.length}일(합계에서 빠짐): {s.needsFix.map((d) => shortDate(d, today)).join(', ')}</span>}
      {s.deskCorrections.length > 0 && <span className="small sub">이번 달 보정 {s.deskCorrections.length}건(반영됨, 참고): {s.deskCorrections.slice(0, 5).map((c) => `${shortDate(c.day, today)} ${c.field === 'clock_in' ? '출근' : c.field === 'clock_out' ? '퇴근' : '휴게'} ${c.time ?? ''} · ${c.reason}${c.by ? ` (${c.by})` : ''}`).join(' / ')}</span>}
      {s.days.length > 0 && <span className="small num">{s.days.map((d) => hourlyDayText(d, today)).join(' / ')}</span>}
    </div>
  );
}

export function HourlyWork() {
  const today = seoulToday();
  const base = parseIso(today);
  const [offset, setOffset] = useState(0);
  const { y, m } = shiftMonth(base.y, base.m, offset);
  const month = iso(y, m, 1).slice(0, 7);
  const q = useQuery<{ month: string; today: string; staff: HourlyMonth[] }>({ queryKey: ['hourly-work', month], queryFn: () => get(`/api/hourly-work?month=${month}`) });
  const qc = useQueryClient();
  const [form, setForm] = useState<{ staffId: string; day: string; clockIn: string; clockOut: string; reason: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!form) return;
    if (!form.clockIn && !form.clockOut) return setError('출근 또는 퇴근 시각을 입력하세요(예: 09:05).');
    if (!form.reason.trim()) return setError('사유를 입력하세요.');
    setBusy(true);
    setError(null);
    try {
      for (const [field, time] of [['clock_in', form.clockIn], ['clock_out', form.clockOut]] as const) {
        if (time) await post('/api/attendance/corrections', { staffId: form.staffId, workDate: form.day, field, time, reason: form.reason.trim() });
      }
      setForm(null);
      qc.invalidateQueries({ queryKey: ['hourly-work'] });
      qc.invalidateQueries({ queryKey: ['owner-home'] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Header title="근로시간 합산(시급)" />
      <main className="page stack">
        <div className="row between">
          <button className="btn secondary" onClick={() => setOffset(offset - 1)}>← 이전 달</button>
          <b>{month}</b>
          <button className="btn secondary" disabled={offset >= 0} onClick={() => setOffset(offset + 1)}>다음 달 →</button>
        </div>
        <div className="small sub">휴게는 실제 휴게 기록 → 근무표 휴게 → 병원 점심시간 1시간(4시간 이상 근무한 날) 순서로 뺍니다. 퇴근 기록이 없는 날은 추정하지 않고 0분으로 두니 보정해 주세요. 고친 내용은 바로 합계에 들어가고, 원래 기록과 사유가 남습니다.</div>
        {q.isLoading && <Loading />}
        {q.error && <ErrorBox error={q.error} />}
        {q.data && q.data.staff.length === 0 && <div className="card sub">근로시간 합산(시급) 직원이 없습니다. 직원 상세에서 원장님이 켭니다.</div>}
        {q.data?.staff.map((s) => (
          <section key={s.staffId} className="card stack" aria-label={`${s.name} 근로시간`}>
            <HourlySummary s={s} today={today} />
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th>날짜</th><th>출근</th><th>퇴근</th><th>휴게</th><th>근무</th><th /></tr></thead>
              <tbody>
                {s.days.map((d) => (
                  <tr key={d.day} data-issue={d.issue ?? ''}>
                    <td>{shortDate(d.day, today)}</td>
                    <td className="num">{d.clockIn ?? '—'}{d.corrected && d.originalIn !== d.clockIn ? <span className="small sub"> (원래 {d.originalIn ?? '없음'})</span> : null}</td>
                    <td className="num">{d.clockOut ?? '—'}{d.corrected && d.originalOut !== d.clockOut ? <span className="small sub"> (원래 {d.originalOut ?? '없음'})</span> : null}</td>
                    <td className="num">{d.issue ? '' : `${d.breakMinutes}분`}</td>
                    <td className="num">{d.issue ? ISSUE_LABEL[d.issue] : hoursText(d.netMinutes)}</td>
                    <td><button className="btn text" onClick={() => setForm({ staffId: s.staffId, day: d.day, clockIn: '', clockOut: '', reason: '' })}>고치기</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button className="btn secondary" onClick={() => setForm({ staffId: s.staffId, day: today.startsWith(month) ? today : `${month}-01`, clockIn: '', clockOut: '', reason: '' })}>빠진 날 추가</button>
            {form?.staffId === s.staffId && (
              <div className="card stack" aria-label="출퇴근 보정">
                <label>날짜 <input type="date" value={form.day} max={today} onChange={(e) => setForm({ ...form, day: e.target.value })} /></label>
                <label>출근 <input type="time" value={form.clockIn} onChange={(e) => setForm({ ...form, clockIn: e.target.value })} /></label>
                <label>퇴근 <input type="time" value={form.clockOut} onChange={(e) => setForm({ ...form, clockOut: e.target.value })} /></label>
                <label>사유 <input value={form.reason} maxLength={300} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="예: 퇴근 카드 안 찍음" /></label>
                <div className="row">
                  <button className="btn" disabled={busy} onClick={save}>보정 저장</button>
                  <button className="btn text" onClick={() => setForm(null)}>닫기</button>
                </div>
                {error && <div className="memo">{error}</div>}
              </div>
            )}
          </section>
        ))}
      </main>
    </>
  );
}
