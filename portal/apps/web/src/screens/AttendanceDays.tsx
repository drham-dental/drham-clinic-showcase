// 출근일수 달력(일당, 2026-10-29 원장님): 데스크·원장이 날짜를 눌러 출근 예정(앞날)·출근함(오늘까지)을 표시하고 다시 누르면 해제.
// 카드(키오스크) 출근이 있는 날은 자동으로 출근함(카드). 하루 1일, 반일 없음.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { DOW, iso, parseIso, seoulToday, shortDate } from '../lib/format';
import { ErrorBox, Header, Loading } from '../components/ui';
import { inMonth, monthCells, shiftMonth } from './LeaveCalendar';
export interface DailyDay { day: string; status: 'planned' | 'attended'; source: 'card' | 'desk' | null }
export interface DailyMonth { staffId: string; name: string; month: string; days: DailyDay[]; attended: number; card: number; desk: number; plannedLeft: number; plannedTotal: number }

export const SOURCE_LABEL = { card: '카드', desk: '데스크 입력' } as const;

/** 날짜 목록 한 줄: '10.2(목) 카드, 10.5(일) 데스크 입력' */
export function dayListText(days: DailyDay[], today: string): string {
  return days
    .filter((d) => d.status === 'attended')
    .map((d) => `${shortDate(d.day, today)} ${SOURCE_LABEL[d.source ?? 'desk']}`)
    .join(', ');
}

export function DailySummary({ s, today }: { s: DailyMonth; today: string }) {
  const planned = s.days.filter((d) => d.status === 'planned');
  return (
    <div className="stack" style={{ gap: 4 }} data-daily-summary={s.staffId}>
      <b>{s.name} 님 이번 달 출근 <span className="num">{s.attended}</span>일 · 예정 <span className="num">{s.plannedTotal}</span>일</b>
      <span className="small sub">카드 {s.card}일 · 데스크 입력 {s.desk}일{planned.length ? ` · 남은 예정 ${planned.length}일` : ''}</span>
      {s.attended > 0 && <span className="small num">출근: {dayListText(s.days, today)}</span>}
      {planned.length > 0 && <span className="small num sub">예정: {planned.map((d) => shortDate(d.day, today)).join(', ')}</span>}
    </div>
  );
}

export function AttendanceDays() {
  const today = seoulToday();
  const base = parseIso(today);
  const [offset, setOffset] = useState(0);
  const { y, m } = shiftMonth(base.y, base.m, offset);
  const month = iso(y, m, 1).slice(0, 7);
  const q = useQuery<{ month: string; today: string; staff: DailyMonth[] }>({ queryKey: ['daily-attendance', month], queryFn: () => get(`/api/daily-attendance?month=${month}`) });
  const [pick, setPick] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const list = q.data?.staff ?? [];
  const cur = list.find((s) => s.staffId === pick) ?? list[0];
  const toggle = async (day: string) => {
    if (!cur) return;
    setError(null);
    try {
      await post(`/api/daily-attendance/${cur.staffId}/days/${day}`, {});
      await qc.invalidateQueries({ queryKey: ['daily-attendance'] });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const byDay = new Map((cur?.days ?? []).map((d) => [d.day, d]));
  return (
    <>
      <Header title="출근일수 달력(일당)" />
      <main className="page">
        {q.isLoading && <Loading />}
        {q.error && <ErrorBox error={q.error} />}
        {q.data && list.length === 0 && <div className="memo">출근일수 관리(일당) 직원이 없습니다. 원장님이 직원 상세에서 켤 수 있어요.</div>}
        {list.length > 1 && (
          <div className="row" style={{ gap: 8 }}>
            {list.map((s) => (
              <button key={s.staffId} className={`chip ${cur?.staffId === s.staffId ? 'on' : ''}`} onClick={() => setPick(s.staffId)}>{s.name}</button>
            ))}
          </div>
        )}
        {cur && (
          <>
            <section className="card stack">
              <div className="row between">
                <button className="btn text" onClick={() => setOffset(offset - 1)}>← 이전 달</button>
                <b className="num">{y}년 {m}월</b>
                <button className="btn text" onClick={() => setOffset(offset + 1)}>다음 달 →</button>
              </div>
              <DailySummary s={cur} today={today} />
              <span className="caption">날짜를 누르면 오늘까지는 '출근함(데스크 입력)', 앞날은 '출근 예정'으로 표시되고, 다시 누르면 해제됩니다. 카드로 찍은 날은 자동으로 출근함입니다.</span>
              {error && <div className="memo">{error}</div>}
            </section>
            <div className="card" style={{ padding: 16 }}>
              <div className="cal">
                {DOW.map((d) => <div key={d} className="dow">{d}</div>)}
                {monthCells(y, m).map((day) => {
                  if (!inMonth(day, y, m)) return <div key={day} className="cell blank" />;
                  const d = byDay.get(day);
                  const label = d ? (d.status === 'planned' ? '예정' : `출근 · ${SOURCE_LABEL[d.source ?? 'desk']}`) : '';
                  return (
                    <div
                      key={day}
                      data-day={day}
                      data-mark={d ? (d.status === 'planned' ? 'planned' : d.source) : 'none'}
                      className={`cell ${day === today ? 'today' : ''} ${d ? 'has' : ''} ${d?.status === 'attended' ? 'busy' : ''}`}
                      role="button"
                      tabIndex={0}
                      aria-label={`${shortDate(day, today)} ${label || '표시 없음'}`}
                      onClick={() => toggle(day)}
                      onKeyDown={(e) => e.key === 'Enter' && toggle(day)}
                    >
                      <div className="d">
                        <span className="num">{parseIso(day).d}</span>
                        <span className="tag">{day === today ? '오늘' : ''}</span>
                      </div>
                      {label && <span className="small">{label}</span>}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </main>
    </>
  );
}
