// ⑲ 출퇴근 확인함(원장) — ① 사진 없는 출퇴근(PIN은 모두, Q19 결정 2026-10-21 / 사진 기능이 켜졌는데 동의 없는 카드 스캔)
// ② 데스크가 요청한 출퇴근 보정(원장이 반영하기 전에는 근무시간에 들어가지 않음, S14).
// 시각 자체가 틀렸으면 ⑦ 주간 근무시간의 [기록 수정]에서 고친다(원본은 그대로, 수정 이력).
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { hm, shortDate } from '../lib/format';
import { useToast } from '../lib/session';
import { CheckIcon, ErrorBox, Header, Loading } from '../components/ui';
import { mondayOf } from './WeekHours';
interface Review {
  punch_id: string;
  reason: 'pin' | 'no_photo_consent';
  staff_id: string;
  name: string;
  work_date: string;
  punched_at: string;
  direction: 'in' | 'out';
}
interface Correction {
  id: string;
  staff_id: string;
  name: string;
  work_date: string;
  field: 'clock_in' | 'clock_out' | 'break_minutes';
  new_time: string | null;
  new_break_minutes: number | null;
  reason: string;
}
export const REVIEW_REASON = { pin: 'PIN으로 찍음', no_photo_consent: '사진 동의 없음' } as const;
const FIELD_LABEL = { clock_in: '출근', clock_out: '퇴근', break_minutes: '휴게' } as const;

export function AttendanceReview() {
  const reviews = useQuery<{ reviews: Review[] }>({ queryKey: ['reviews'], queryFn: () => get('/api/attendance/reviews') });
  const corrections = useQuery<{ corrections: Correction[] }>({ queryKey: ['corrections', 'pending'], queryFn: () => get('/api/attendance/corrections?status=pending') });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  if (reviews.isLoading || corrections.isLoading) return <Loading />;
  if (reviews.error) return <ErrorBox error={reviews.error} />;
  const items = reviews.data!.reviews;
  const pending = corrections.data?.corrections ?? [];
  const toggle = (id: string) => setSel((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const confirm = async () => {
    setError(null);
    try {
      const r = await post<{ confirmed: number }>('/api/attendance/reviews/confirm', { punchIds: [...sel].map(Number) });
      toast(`출퇴근 ${r.confirmed}건을 확인했습니다.`);
      setSel(new Set());
      await qc.invalidateQueries();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const decide = async (c: Correction, action: 'confirm' | 'withdraw') => {
    setError(null);
    try {
      await post(`/api/attendance/corrections/${c.id}/${action}`);
      toast(action === 'confirm' ? `${c.name} 님 ${FIELD_LABEL[c.field]} 보정을 반영했습니다.` : `${c.name} 님 보정 요청을 철회했습니다.`);
      await qc.invalidateQueries();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <>
      <Header title="출퇴근 확인함" back={() => nav('/owner')} />
      <main className="page">
        <button className="btn text" onClick={() => nav('/lan-attendance')}>자동 출석</button>
        <div>
          <h1 className="title-l">출퇴근 확인함</h1>
          <div className="sub">사진 없는 출퇴근 {items.length}건 · 데스크 보정 요청 {pending.length}건</div>
        </div>

        <section className="card stack">
          <div className="row between">
            <h2 className="card-title" style={{ margin: 0 }}>사진 없는 출퇴근</h2>
            {items.length > 0 && (
              <button className="btn text" onClick={() => setSel(sel.size === items.length ? new Set() : new Set(items.map((r) => r.punch_id)))}>
                {sel.size === items.length ? '전체 선택 해제' : `전체 선택 (${items.length}건)`}
              </button>
            )}
          </div>
          <span className="caption">PIN으로 찍은 출퇴근은 이유와 관계없이 모두 원장님이 확인합니다(대리 출퇴근 방지). 시각이 틀렸으면 [주간 근무시간에서 고치기]를 누르세요.</span>
          {items.length === 0 && <div className="card dashed">확인할 출퇴근이 없습니다.</div>}
          {items.map((r) => (
            <div
              key={r.punch_id}
              className={`card clickable ${sel.has(r.punch_id) ? 'selected' : ''}`}
              style={{ boxShadow: 'none', padding: 16 }}
              role="checkbox"
              aria-checked={sel.has(r.punch_id)}
              onClick={() => toggle(r.punch_id)}
            >
              <div className="row" style={{ gap: 16 }}>
                <span className="check"><span className={`box ${sel.has(r.punch_id) ? 'on' : ''}`}>{sel.has(r.punch_id) ? <CheckIcon size={16} /> : null}</span></span>
                <div className="stack" style={{ flex: 1, gap: 2 }}>
                  <b>{r.name} · {shortDate(r.work_date)} {hm(r.punched_at)} {r.direction === 'in' ? '출근' : '퇴근'}</b>
                  <span className="caption">{REVIEW_REASON[r.reason]}</span>
                </div>
                <button
                  className="btn text"
                  onClick={(e) => (e.stopPropagation(), nav(`/owner/hours?week=${mondayOf(r.work_date)}&staff=${r.staff_id}`))}
                >
                  주간 근무시간에서 고치기
                </button>
              </div>
            </div>
          ))}
          {items.length > 0 && (
            <button className="btn primary" disabled={!sel.size} onClick={confirm}>
              {sel.size ? `선택한 ${sel.size}건 확인` : '확인할 출퇴근을 선택하세요'}
            </button>
          )}
        </section>

        <section className="card stack">
          <h2 className="card-title" style={{ margin: 0 }}>데스크 보정 요청</h2>
          <span className="caption">반영하기 전에는 근무시간에 들어가지 않습니다. 원본 기록은 그대로 남습니다.</span>
          {pending.length === 0 && <div className="card dashed">대기 중인 보정 요청이 없습니다.</div>}
          {pending.map((c) => (
            <div key={c.id} className="row between" style={{ gap: 16, flexWrap: 'wrap', borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <div className="stack" style={{ gap: 2 }}>
                <b>{c.name} · {shortDate(c.work_date)} {FIELD_LABEL[c.field]} → {c.field === 'break_minutes' ? `${c.new_break_minutes}분` : hm(c.new_time)}</b>
                <span className="small sub">사유: {c.reason}</span>
              </div>
              <div className="row">
                <button className="btn" onClick={() => decide(c, 'withdraw')}>철회</button>
                <button className="btn primary" onClick={() => decide(c, 'confirm')}>반영</button>
              </div>
            </div>
          ))}
        </section>
        {error && <div className="memo white">{error}</div>}
      </main>
    </>
  );
}
