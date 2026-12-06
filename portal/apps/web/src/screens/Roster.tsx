// ⑧ 직원 명부 — 목록 + 직원 추가(원장). 등록하면 초기 PIN과 QR 카드를 한 번만 보여 준다. 원장은 이름을 눌러 직원 상세로.
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { seoulToday } from '../lib/format';
import { useMe } from '../lib/session';
import { CLINIC, ErrorBox, Header, Loading, Modal, QR } from '../components/ui';
import { balanceTexts, type LeaveSummary } from '../components/BalanceBlock';
import { RetentionLink } from './Retention';
/** 원장 응답. 원장이 아니면 서버가 id·name·job_title·phone·status 다섯 칸만 준다(DeskRow, 3-e·10-e) */
interface StaffRow {
  id: string;
  name: string;
  job_title: string;
  hire_date: string;
  phone: string | null;
  status: string;
  employment_type: string | null;
  weekly_minutes: number | null;
  locked?: boolean;
  pinIsInitial?: boolean;
  photoConsent?: string;
  leave_exempt?: boolean;
}

export const JOBS = ['치과의사', '치과기공사', '치과위생사', '간호조무사', '코디네이터', '없음'];
const NORMAL_WEEKLY = 2400;
export const isPartTime = (s: { weekly_minutes: number | null }) => (s.weekly_minutes ?? NORMAL_WEEKLY) < NORMAL_WEEKLY;

export function Roster() {
  const me = useMe().data;
  const owner = me?.account?.role === 'owner';
  const list = useQuery<{ staff: StaffRow[] }>({ queryKey: ['staff'], queryFn: () => get('/api/staff') });
  const leave = useQueries({
    queries: (list.data?.staff ?? []).map((s) => ({
      queryKey: ['leave', s.id],
      queryFn: () => get<{ leave: { leaveStatus: string; dayMinutes?: number | null; remaining?: { minutes: number; text: string }; summary?: LeaveSummary } }>(
          `/api/leave/staff/${s.id}`,
        ),
      // 다른 직원 잔여 연차는 원장만(리뷰 수정 1차 PR-2 — 데스크 명부에서 잔여 조회 제거, 서버도 403)
      enabled: owner && !isPartTime(s) && !s.leave_exempt,
    })),
  });
  const retired = useQuery<{ staff: (StaffRow & { last_work_date: string | null })[] }>({
    queryKey: ['staff', 'retired'],
    queryFn: () => get('/api/staff?status=retired'),
    enabled: owner,
  });
  const [params] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState<{ name: string; pin: string; token: string; job: string } | null>(null);
  const nav = useNavigate();

  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorBox error={list.error} />;
  const staff = list.data!.staff;
  const former = retired.data?.staff ?? [];
  const showingFormer = owner && params.get('view') === 'retired';
  return (
    <>
      <Header title="직원 명부" />
      <main className="page">
        <div className="row between">
          <div>
            <h1 className="title-l">직원 명부</h1>
            <div className="sub">{CLINIC} · {showingFormer ? former.length : staff.length}명</div>
            {showingFormer && <RetentionLink />}
          </div>
          {owner && !showingFormer && (
            <button className="btn primary" onClick={() => setAdding((a) => !a)}>
              {adding ? '추가 닫기' : '+ 직원 추가'}
            </button>
          )}
        </div>
        {adding && !showingFormer && <AddStaff onCreated={(c) => (setCreated(c), setAdding(false))} onCancel={() => setAdding(false)} />}

        {showingFormer ? (
          <div className="table">
            <div className="scroll">
              <div className="tr th" style={{ '--cols': '1.2fr 1fr 1.4fr', '--min-w': '640px' } as React.CSSProperties}>
                <span>이름</span>
                <span>직종</span>
                <span>입사일–퇴사일</span>
              </div>
              {former.map((s) => (
                <div key={s.id} className="tr" style={{ '--cols': '1.2fr 1fr 1.4fr', '--min-w': '640px' } as React.CSSProperties}>
                  <span>
                    <button className="btn text" style={{ padding: 0, minHeight: 0, fontWeight: 700 }} onClick={() => nav(`/owner/staff/${s.id}`)}>
                      {s.name} ›
                    </button>
                  </span>
                  <span className="sub">{s.job_title}</span>
                  <span className="num">{s.hire_date}–{s.last_work_date}</span>
                </div>
              ))}
            </div>
          </div>
        ) : !owner ? (
          <DeskRoster staff={staff} />
        ) : (
        <div className="table">
          <div className="scroll">
            <div className="tr th" style={{ '--cols': '1.2fr 1fr 90px 120px 120px 1.3fr', '--min-w': '820px' } as React.CSSProperties}>
              <span>이름</span>
              <span>직종</span>
              <span>구분</span>
              <span>입사일</span>
              <span className="right">주 소정근로</span>
              <span className="right">잔여 연차</span>
            </div>
            {staff.map((s, i) => {
              const pt = isPartTime(s);
              const lv = leave[i]?.data?.leave;
              return (
                <div key={s.id} className="tr" style={{ '--cols': '1.2fr 1fr 90px 120px 120px 1.3fr', '--min-w': '820px' } as React.CSSProperties}>
                  <span>
                    <button className="btn text" style={{ padding: 0, minHeight: 0, fontWeight: 700 }} onClick={() => nav(`/owner/staff/${s.id}`)}>
                      {s.name} ›
                    </button>
                    {(s.locked || s.pinIsInitial) && (
                      <div className="caption">{s.locked ? 'PIN 잠김' : '초기 PIN 사용 중'}</div>
                    )}
                  </span>
                  <span className="sub">{s.job_title}</span>
                  <span>
                    <span className={`badge ${pt ? 'gray' : ''}`}>{pt ? '파트타임' : '정규직'}</span>
                  </span>
                  <span className="num">{s.hire_date}</span>
                  <span className="right">{s.weekly_minutes ? `${Math.round(s.weekly_minutes / 6) / 10}시간` : '–'}</span>
                  <span className="right">
                    {s.leave_exempt ? (
                      <span className="caption">연차 없음</span>
                    ) : pt ? (
                      <span className="caption">근무시간만 관리</span>
                    ) : lv?.remaining ? (
                      <button className="btn text stack" style={{ gap: 2, alignItems: 'flex-end' }} onClick={() => nav(`/why/${s.id}`)}>
                        <b>{balanceTexts(lv.remaining.minutes, lv.summary, lv.dayMinutes).big} ›</b>
                        {lv.summary && <span className="caption">{balanceTexts(lv.remaining.minutes, lv.summary, lv.dayMinutes).small}</span>}
                      </button>
                    ) : (
                      <span className="caption">–</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        )}
        {!owner && <p className="caption">데스크 화면에는 이름·직종·휴대폰만 보입니다(입사일·근로조건·생년월일·주소 등은 원장만).</p>}
      </main>
      {created && (
        <Modal onClose={() => setCreated(null)}>
          <h2 className="title-m">{created.name} 님을 등록했습니다</h2>
          <p className="sub" style={{ margin: 0 }}>아래 초기 PIN과 QR 카드는 <b>지금 한 번만</b> 보입니다. 카드를 인쇄하고 PIN을 직원에게 직접 전달하세요.</p>
          <div className="card tint row between">
            <span>초기 PIN</span>
            <b className="num" style={{ fontSize: 30, letterSpacing: '.2em' }}>{created.pin}</b>
          </div>
          <div className="qr-card">
            <div className="stack" style={{ gap: 2 }}>
              <span className="caption">{CLINIC}</span>
              <b style={{ fontSize: 24 }}>{created.name}</b>
              <span className="small sub">{created.job}</span>
              <span className="spacer" />
              <span className="caption num">발급 {seoulToday()}</span>
            </div>
            <QR text={created.token} />
          </div>
          <div className="actions">
            <button className="btn" onClick={() => setCreated(null)}>닫기</button>
            <button className="btn primary" onClick={() => window.print()}>카드 인쇄</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function AddStaff({ onCreated, onCancel }: { onCreated: (c: { name: string; pin: string; token: string; job: string }) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [hireDate, setHireDate] = useState(seoulToday());
  const [job, setJob] = useState('없음');
  const [kind, setKind] = useState<'regular' | 'part_time'>('regular');
  const [hours, setHours] = useState('40');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const h = Number(hours);
  const ok = name.trim() && hireDate && h > 0 && h <= 52;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      // 주 소정근로시간을 월~금에 똑같이 나눈다(요일별로 다르면 등록 뒤 근로조건에서 바꿈)
      const perDay = Math.round((h * 60) / 5);
      const r = await post<{ staff: { name: string }; initialPin: string; cardToken: string }>('/api/staff', {
        name: name.trim(),
        jobTitle: job,
        hireDate,
        term: { employmentType: kind, dailyMinutes: [perDay, perDay, perDay, perDay, perDay, 0, 0] },
      });
      await qc.invalidateQueries({ queryKey: ['staff'] });
      onCreated({ name: r.staff.name, pin: r.initialPin, token: r.cardToken, job: `${job} · ${kind === 'regular' ? '정규직' : '파트타임'}` });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack lg">
      <h2 className="title-m">직원 추가</h2>
      <div className="grid" style={{ '--min': '260px', gap: 16 } as React.CSSProperties}>
        <div className="field">
          <label htmlFor="nm">이름</label>
          <input id="nm" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        </div>
        <div className="field">
          <label htmlFor="hd">입사일</label>
          <input id="hd" className="input" type="date" value={hireDate} onChange={(e) => setHireDate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <span className="field-label">직종</span>
        <div className="chips">
          {JOBS.map((j) => (
            <button key={j} className={`chip ${job === j ? 'on' : ''}`} onClick={() => setJob(j)}>
              {j}
            </button>
          ))}
        </div>
      </div>
      <div className="row" style={{ gap: 24, alignItems: 'flex-end' }}>
        <div className="field">
          <span className="field-label">구분</span>
          <div className="seg">
            <button className={kind === 'regular' ? 'on' : ''} onClick={() => (setKind('regular'), setHours('40'))}>정규직</button>
            <button className={kind === 'part_time' ? 'on' : ''} onClick={() => (setKind('part_time'), setHours('20'))}>파트타임</button>
          </div>
        </div>
        <div className="field" style={{ width: 200 }}>
          <label htmlFor="wh">주 소정근로시간</label>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input id="wh" className="input num" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, '').slice(0, 2))} />
            <span>시간</span>
          </div>
        </div>
      </div>
      <span className="hint">
        <span className={`dot ${h < 15 ? 'amber' : 'navy'}`} />
        {h < 15 ? '주 15시간 미만: 연차·주휴수당 대상 아님' : h < 40 ? `파트타임(주 40시간 미만): 1차 버전은 연차를 표시하지 않고 근무시간만 집계합니다` : '주 40시간: 연차 15일 기준'}
      </span>
      <span className="caption">등록하면 무작위 초기 PIN(숫자 4자리)과 QR 카드가 한 번 표시됩니다. 직원은 첫 로그인 뒤 본인 PIN(숫자 4·6자리 또는 영문+숫자)으로 바꾸도록 안내하세요.</span>
      {error && <div className="memo">{error}</div>}
      <div className="row">
        <button className="btn" onClick={onCancel}>취소</button>
        <button className="btn primary" disabled={!ok || busy} onClick={submit}>
          {ok ? '등록하기' : '이름·입사일·근로시간을 입력하세요'}
        </button>
      </div>
    </section>
  );
}

/** 데스크 명부(3-e·10-e): 이름·직종·휴대폰만. 서버도 이 칸만 준다. 휴대폰 폭에서도 가로 스크롤 없이 */
function DeskRoster({ staff }: { staff: Pick<StaffRow, 'id' | 'name' | 'job_title' | 'phone'>[] }) {
  const nav = useNavigate();
  const cols = { '--cols': 'minmax(0, 0.8fr) minmax(0, 1fr) minmax(0, 1.5fr)' } as React.CSSProperties;
  return (
    <div className="table" aria-label="직원 명부(데스크)">
      <div className="tr th" style={cols}>
        <span>이름</span>
        <span>직종</span>
        <span>휴대폰</span>
      </div>
      {staff.map((s) => (
        <div key={s.id} className="tr" style={cols}>
          <span><b>{s.name}</b></span>
          <span className="sub">{s.job_title}</span>
          <span className="stack" style={{ gap: 2, alignItems: 'flex-start' }}>
            {s.phone ? <a className="num" style={{ whiteSpace: 'nowrap' }} href={`tel:${s.phone}`}>{s.phone}</a> : <span className="caption">–</span>}
            <button className="btn text caption" style={{ padding: 0, minHeight: 0, whiteSpace: 'nowrap' }} onClick={() => nav(`/owner/staff/${s.id}/phone`)}>자동 출석 ›</button>
          </span>
        </div>
      ))}
    </div>
  );
}
