// ⑧ 직원 상세(원장) — 기본 정보 고치기, 근로조건 이력·변경(이력 보존), 잠금 해제·PIN 초기화·QR 카드 재발급(Q18),
// 퇴사 처리와 퇴직 정산(Q14 결정: 퇴직일로부터 14일 이내 지급, 합의 시 연장 가능 — 기한 7일 전부터 원장 홈 알림).
// 새 PIN·새 카드는 한 번만 보인다. 열람은 서버가 접속 기록에 남긴다.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post, put } from '../lib/api';
import { hoursText, seoulToday, shortDate, UNIT_LABEL } from '../lib/format';
import { useMe, useToast } from '../lib/session';
import { CLINIC, ErrorBox, Header, Loading, Modal, QR, Status } from '../components/ui';
import { OwnerLeaveDialog, type OwnerLeaveTarget } from '../components/OwnerLeaveActions';
import { LanPhone } from './LanPhone';
import { JOBS } from './Roster';
import { useCompLeaveConfirm } from './compensatory-leave-confirm';

interface Term {
  id: string;
  start: string;
  end: string | null;
  employment_type: 'regular' | 'part_time' | 'fixed_term';
  daily_minutes: number[];
  weekly_minutes: number;
}
interface Detail {
  staff: { id: string; name: string; job_title: string; hire_date: string; phone: string | null; status: string; last_work_date: string | null; leave_exempt?: boolean; daily_attendance?: boolean; leave_overlap_exempt?: boolean; hourly_hours_sum?: boolean; can_request_leave_for_others?: boolean; compensatory_half_day_eligible?: boolean };
  terms: Term[];
  cards?: { id: string; medium: string; issued_at: string; revoked_at: string | null; revoke_reason: string | null }[];
}
interface Settlement {
  retirementDate: string;
  settlementMinutes: number;
  expiredPayableMinutes: number;
  paymentDueDate: string;
  paymentDueNote: string;
  legalCitations: string[];
}

/** 근로조건 요일 순서(서버 dailyMinutes 0=월 … 6=일) */
export const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일'];
export const TYPE_LABEL: Record<Term['employment_type'], string> = { regular: '정규직', part_time: '파트타임(단시간)', fixed_term: '기간제' };

/** 요일별 '시간' 입력(소수 0.5 단위 허용) → 분. 잘못된 칸이 있으면 null */
export function hoursToMinutes(hours: string[]): number[] | null {
  const out: number[] = [];
  for (const h of hours) {
    const v = h.trim() === '' ? 0 : Number(h);
    if (!Number.isFinite(v) || v < 0 || v > 16) return null;
    out.push(Math.round(v * 60));
  }
  return out.some((m) => m > 0) ? out : null;
}

export function StaffDetail() {
  const { id } = useParams();
  const q = useQuery<Detail>({ queryKey: ['staff-detail', id], queryFn: () => get(`/api/staff/${id}`), enabled: !!id });
  const [modal, setModal] = useState<null | { kind: 'pin'; pin: string } | { kind: 'card'; token: string } | { kind: 'settlement'; s: Settlement }>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const { staff, terms, cards = [] } = q.data!;
  const active = staff.status === 'active';
  const refresh = () => qc.invalidateQueries();

  return (
    <>
      <Header title="직원 상세" back={() => nav('/owner/staff')} />
      <main className="page">
        <div className="row between">
          <div>
            <h1 className="title-l">{staff.name}</h1>
            <div className="sub">{staff.job_title} · 입사 {staff.hire_date}</div>
          </div>
          {active ? <span className="badge">재직</span> : <span className="badge gray">퇴사 · 마지막 근무일 {staff.last_work_date}</span>}
        </div>

        <div className="grid" style={{ '--min': '320px', alignItems: 'start' } as React.CSSProperties}>
          {active ? <BasicInfo staff={staff} onSaved={() => (toast('기본 정보를 저장했습니다.'), refresh())} /> : <RetiredBasics staff={staff} />}
          <LanPhone staffId={staff.id} retired={!active} />
        </div>
        {!active && <AlumniRecord staffId={staff.id} />}

        <section className="card stack">
          <h2 className="card-title" style={{ margin: 0 }}>근로조건 이력</h2>
          <div className="table" style={{ boxShadow: 'none' }}>
            <div className="scroll">
              <div className="tr th" style={{ '--cols': '200px 110px 1fr 100px 90px', '--min-w': '730px' } as React.CSSProperties}>
                <span>기간</span>
                <span>구분</span>
                <span>요일별 소정근로</span>
                <span className="right">주</span>
                <span />
              </div>
              {terms.map((t, i) => (
                <div key={t.id} className="tr" style={{ '--cols': '200px 110px 1fr 100px 90px', '--min-w': '730px' } as React.CSSProperties}>
                  <span className="num small">{t.start} ~ {t.end ?? '현재'}</span>
                  <span className="small">{TYPE_LABEL[t.employment_type]}</span>
                  <span className="small sub">{t.daily_minutes.map((m, i) => (m ? `${WEEKDAYS[i]} ${hoursText(m)}` : null)).filter(Boolean).join(' · ')}</span>
                  <span className="right num small">{hoursText(t.weekly_minutes)}</span>
                  <span className="right">
                    {!active ? null : i === 0 ? (
                      <span className="caption" title="입사 때 근로조건은 지울 수 없습니다. 틀렸다면 '근로조건 바꾸기'로 고쳐 주세요.">
                        입사 조건
                      </span>
                    ) : (
                      <ActionButton
                        label="삭제"
                        confirm={`${t.start} ~ ${t.end ?? '현재'} 근로조건을 지웁니다. 이 기간은 바로 앞 근로조건으로 계산되고, 연차도 다시 계산됩니다. 법에 따라 기록은 3년 동안 보관되며 화면에서만 사라집니다.`}
                        run={() => post(`/api/staff/${staff.id}/terms/${t.id}/delete`)}
                        onDone={() => (toast('근로조건 이력을 지웠습니다. 연차를 다시 계산했습니다.'), refresh())}
                      />
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
          {active && <TermChange staffId={staff.id} current={terms.at(-1)} onSaved={() => (toast('근로조건을 바꿨습니다. 이전 조건은 이력에 남습니다.'), refresh())} />}
        </section>

        {active && <LeaveExempt staffId={staff.id} exempt={!!staff.leave_exempt} onSaved={refresh} />}
        {active && (
          <FlagToggle
            staffId={staff.id}
            label="출근일수 관리(일당)"
            field="dailyAttendance"
            on={!!staff.daily_attendance}
            onText="관리함(데스크 달력·카드 출근으로 월 출근일 집계)"
            offText="관리 안 함"
            onSaved={refresh}
          />
        )}
        {active && (
          <FlagToggle
            staffId={staff.id}
            label="연차 겹침 알림 제외"
            field="leaveOverlapExempt"
            on={!!staff.leave_overlap_exempt}
            onText="제외(이 직원과 연차가 겹쳐도 안내 없음)"
            offText="알림 받음"
            onSaved={refresh}
          />
        )}
        {active && (
          <FlagToggle
            staffId={staff.id}
            label="근로시간 합산(시급)"
            field="hourlyHoursSum"
            on={!!staff.hourly_hours_sum}
            onText="합산함(출퇴근 기록으로 월 근무시간, 급여일 보고)"
            offText="합산 안 함"
            onSaved={refresh}
          />
        )}
        {active && (
          <FlagToggle
            staffId={staff.id}
            label="다른 직원 연차 대리 신청"
            field="canRequestLeaveForOthers"
            on={!!staff.can_request_leave_for_others}
            onText="가능(본인 로그인으로 다른 직원 연차를 대신 신청)"
            offText="불가(본인 연차만 신청)"
            onSaved={refresh}
          />
        )}
        {active && (
          <FlagToggle
            staffId={staff.id}
            label="보상반차 대상"
            field="compensatoryHalfDayEligible"
            on={!!staff.compensatory_half_day_eligible}
            onText="대상(주 40시간 정규. 오버타임 수당 상쇄이며 연차에서 빼지 않음)"
            offText="대상 아님"
            onSaved={refresh}
          />
        )}
        {active && !staff.leave_exempt && <OwnerLeaveEntry staffId={staff.id} name={staff.name} />}
        {active && !staff.leave_exempt && <PastLeaveEntry staffId={staff.id} name={staff.name} />}

        {active && <MessengerLabel staffId={staff.id} name={staff.name} onSaved={() => toast('메신저 표시를 저장했습니다.')} />}

        {active && <PartTimeOwnerOnly staffId={staff.id} weeklyMinutes={terms.at(-1)?.weekly_minutes ?? 0} />}

        {active && (
          <section className="card stack">
            <h2 className="card-title" style={{ margin: 0 }}>로그인 PIN · 출퇴근 카드</h2>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <ActionButton label="잠금 해제" run={() => post(`/api/staff/${staff.id}/unlock`)} onDone={() => (toast('잠금을 풀었습니다.'), refresh())} />
              <ActionButton
                label="PIN 초기화"
                confirm="새 무작위 PIN을 만듭니다. 지금 PIN은 바로 못 쓰게 됩니다."
                run={() => post<{ initialPin: string }>(`/api/staff/${staff.id}/pin-reset`)}
                onDone={(r) => (setModal({ kind: 'pin', pin: r.initialPin }), refresh())}
              />
              <CardReissue staffId={staff.id} onDone={(token) => (setModal({ kind: 'card', token }), refresh())} />
            </div>
            <div className="stack" style={{ gap: 6 }}>
              <span className="small sub">카드 이력</span>
              {cards.length === 0 && <span className="caption">카드 기록이 없습니다.</span>}
              {cards.map((c) => (
                <Status key={c.id} tone={c.revoked_at ? 'gray' : 'green'}>
                  {c.medium === 'qr' ? 'QR 카드' : c.medium} · 발급 {c.issued_at.slice(0, 10)}
                  {c.revoked_at ? ` · ${c.revoked_at.slice(0, 10)} 무효(${c.revoke_reason ?? ''})` : ' · 사용 중'}
                </Status>
              ))}
            </div>
          </section>
        )}

        {active && <Retire staffId={staff.id} hireDate={staff.hire_date} onDone={(s) => (setModal({ kind: 'settlement', s }), refresh())} />}
      </main>

      {modal?.kind === 'pin' && (
        <Modal onClose={() => setModal(null)}>
          <h2 className="title-m">새 PIN</h2>
          <p className="sub" style={{ margin: 0 }}>지금 한 번만 보입니다. 직원에게 직접 알려 주고, 첫 로그인 뒤 바꾸도록 안내하세요.</p>
          <div className="card tint row between">
            <span>새 PIN</span>
            <b className="num" style={{ fontSize: 30, letterSpacing: '.2em' }}>{modal.pin}</b>
          </div>
          <div className="actions"><button className="btn primary" onClick={() => setModal(null)}>확인</button></div>
        </Modal>
      )}
      {modal?.kind === 'card' && (
        <Modal onClose={() => setModal(null)}>
          <h2 className="title-m">새 QR 카드</h2>
          <p className="sub" style={{ margin: 0 }}>이전 카드는 지금부터 쓸 수 없습니다. 새 카드는 지금 한 번만 보이니 바로 인쇄하세요.</p>
          <div className="qr-card">
            <div className="stack" style={{ gap: 2 }}>
              <span className="caption">{CLINIC}</span>
              <b style={{ fontSize: 24 }}>{staff.name}</b>
              <span className="small sub">{staff.job_title}</span>
              <span className="spacer" />
              <span className="caption num">재발급 {seoulToday()}</span>
            </div>
            <QR text={modal.token} />
          </div>
          <div className="actions">
            <button className="btn" onClick={() => setModal(null)}>닫기</button>
            <button className="btn primary" onClick={() => window.print()}>카드 인쇄</button>
          </div>
        </Modal>
      )}
      {modal?.kind === 'settlement' && (
        <Modal onClose={() => setModal(null)}>
          <h2 className="title-m">퇴사 처리했습니다 · 퇴직 정산</h2>
          <div className="card stack" style={{ boxShadow: 'none' }}>
            <div className="row between"><span className="sub">퇴직일</span><b className="num">{modal.s.retirementDate}</b></div>
            <div className="row between"><span className="sub">미사용 연차 정산</span><b className="num">{modal.s.settlementMinutes ? hoursText(modal.s.settlementMinutes) : '없음'}</b></div>
            {modal.s.expiredPayableMinutes > 0 && (
              <div className="row between"><span className="sub">이미 소멸한 수당 대상</span><b className="num">{hoursText(modal.s.expiredPayableMinutes)}</b></div>
            )}
            <div className="row between"><span className="sub">지급 기한</span><b className="num">{shortDate(modal.s.paymentDueDate)}까지</b></div>
          </div>
          <p className="small" style={{ margin: 0 }}>{modal.s.paymentDueNote}</p>
          <span className="caption">근거: {modal.s.legalCitations.join(', ')}</span>
          <div className="actions"><button className="btn primary" onClick={() => setModal(null)}>확인</button></div>
        </Modal>
      )}
    </>
  );
}

function RetiredBasics({ staff }: { staff: Detail['staff'] }) {
  return (
    <section className="card stack">
      <h2 className="card-title" style={{ margin: 0 }}>기본 정보</h2>
      <div className="row between"><span className="sub">이름</span><b>{staff.name}</b></div>
      <div className="row between"><span className="sub">직종</span><b>{staff.job_title}</b></div>
      <div className="row between"><span className="sub">입사일–퇴사일</span><b className="num">{staff.hire_date}–{staff.last_work_date}</b></div>
    </section>
  );
}

interface Alumni {
  staff: { hireDate: string; lastWorkDate: string; retirementDate: string };
  leave: { id: string; leaveDate: string; unit: string; minutes: number; status: string }[];
  settlement: { settlementMinutes: number; expiredPayableMinutes: number; paymentDueDate: string };
}

function AlumniRecord({ staffId }: { staffId: string }) {
  const q = useQuery<Alumni>({ queryKey: ['alumni', staffId], queryFn: () => get(`/api/staff/${staffId}/alumni`) });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const a = q.data!;
  return (
    <section className="card stack" aria-label="퇴사 기록">
      <h2 className="card-title" style={{ margin: 0 }}>퇴사 기록</h2>
      <div className="row between"><span className="sub">근무 기간</span><b className="num">{a.staff.hireDate} ~ {a.staff.lastWorkDate}</b></div>
      <div className="row between"><span className="sub">퇴직일</span><b className="num">{a.staff.retirementDate}</b></div>
      <div className="row between"><span className="sub">미사용 연차 정산</span><b className="num">{a.settlement.settlementMinutes ? hoursText(a.settlement.settlementMinutes) : '없음'}</b></div>
      <div className="row between"><span className="sub">지급 기한</span><b className="num">{a.settlement.paymentDueDate}</b></div>
      <div className="table" style={{ boxShadow: 'none' }}>
        <div className="scroll">
          <div className="tr th" style={{ '--cols': '140px 1fr 120px', '--min-w': '420px' } as React.CSSProperties}>
            <span>날짜</span><span>구분</span><span>상태</span>
          </div>
          {a.leave.map((r) => (
            <div key={r.id} className="tr" style={{ '--cols': '140px 1fr 120px', '--min-w': '420px' } as React.CSSProperties}>
              <span className="num">{r.leaveDate}</span>
              <span>{UNIT_LABEL[r.unit] ?? r.unit} · {hoursText(r.minutes)}</span>
              <span>{r.status === 'approved' ? '사용' : r.status === 'pending' ? '대기' : r.status}</span>
            </div>
          ))}
          {a.leave.length === 0 && <div className="tr"><span className="sub">연차 사용 없음</span></div>}
        </div>
      </div>
    </section>
  );
}

function BasicInfo({ staff, onSaved }: { staff: Detail['staff']; onSaved: () => void }) {
  const [name, setName] = useState(staff.name);
  const [job, setJob] = useState(staff.job_title);
  const [phone, setPhone] = useState(staff.phone ?? '');
  const [error, setError] = useState<string | null>(null);
  const changed = name.trim() !== staff.name || job !== staff.job_title || phone.trim() !== (staff.phone ?? '');
  const save = async () => {
    setError(null);
    try {
      await patch(`/api/staff/${staff.id}`, { name: name.trim(), jobTitle: job, phone: phone.trim() || null });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="card stack">
      <h2 className="card-title" style={{ margin: 0 }}>기본 정보</h2>
      <div className="grid" style={{ '--min': '220px', gap: 16 } as React.CSSProperties}>
        <div className="field">
          <label htmlFor="d-name">이름</label>
          <input id="d-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        </div>
        <div className="field">
          <label htmlFor="d-job">직종</label>
          <select id="d-job" className="input" value={job} onChange={(e) => setJob(e.target.value)}>
            {JOBS.map((j) => <option key={j}>{j}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="d-phone">연락처(선택)</label>
          <input id="d-phone" className="input" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} inputMode="tel" />
        </div>
      </div>
      {error && <div className="memo">{error}</div>}
      <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={!changed || !name.trim()} onClick={save}>저장</button>
    </section>
  );
}

interface DisplayLabel {
  hasLabel: boolean;
  prefix: string | null;
  displayName: string | null;
  autoPrefix: string | null;
  effective: string;
}

/** 메신저 사람 목록에 보일 최종 표시(DB 뷰 messenger.v_person_directory와 같은 규칙): 표시 이름이 있으면 그것만, 아니면 접두어 + 이름 */
export function messengerDisplay(name: string, prefix: string, displayName: string): string {
  const n = displayName.trim();
  if (n) return n;
  const p = prefix.trim();
  return p ? `${p} ${name}` : name;
}

/** 메신저 표시(0022, Q28): 이름 앞 접두어('팀장'·'데스크')와 이름 대신 쓸 표시 이름('보존과 원장'). 원장만 — 이 화면 자체가 원장 전용 */
function MessengerLabel({ staffId, name, onSaved }: { staffId: string; name: string; onSaved: () => void }) {
  const qc = useQueryClient();
  const q = useQuery<DisplayLabel>({ queryKey: ['display-label', staffId], queryFn: () => get(`/api/staff/${staffId}/display-label`) });
  const [prefix, setPrefix] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!q.data) return null;
  const d = q.data;
  const savedPrefix = (d.hasLabel ? d.prefix : d.autoPrefix) ?? '';
  const savedName = d.displayName ?? '';
  const p = prefix ?? savedPrefix;
  const n = displayName ?? savedName;
  const changed = !d.hasLabel ? p.trim() !== savedPrefix || n.trim() !== '' : p.trim() !== savedPrefix || n.trim() !== savedName;
  const save = async () => {
    setError(null);
    try {
      await put(`/api/staff/${staffId}/display-label`, { prefix: p.trim() || null, displayName: n.trim() || null });
      await qc.invalidateQueries({ queryKey: ['display-label', staffId] });
      setPrefix(null);
      setDisplayName(null);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <section className="card stack" aria-label="메신저 표시">
      <div className="stack" style={{ gap: 4 }}>
        <h2 className="card-title" style={{ margin: 0 }}>메신저 표시</h2>
        <span className="small sub">원내 메신저 사람 목록에 이 직원이 어떻게 보일지 정합니다. 직종은 설정에서 켜지 않으면 보이지 않습니다.</span>
      </div>
      <div className="grid" style={{ '--min': '220px', gap: 16 } as React.CSSProperties}>
        <div className="field">
          <label htmlFor="l-prefix">이름 앞에 붙일 말(선택)</label>
          <input id="l-prefix" className="input" value={p} maxLength={10} placeholder="예: 팀장, 데스크" onChange={(e) => setPrefix(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="l-name">이름 대신 보일 이름(선택)</label>
          <input id="l-name" className="input" value={n} maxLength={20} placeholder="예: 보존과 원장" onChange={(e) => setDisplayName(e.target.value)} />
        </div>
      </div>
      <div className="small" data-preview="messenger-display">메신저에 이렇게 보입니다: <b>{messengerDisplay(name, p, n)}</b></div>
      {!d.hasLabel && d.autoPrefix && <span className="small sub">데스크 계정이 있어 지금은 자동으로 &lsquo;{d.autoPrefix}&rsquo;가 붙습니다. 저장하면 여기 적은 값으로 정해집니다.</span>}
      <span className="small sub">&lsquo;이름 대신 보일 이름&rsquo;을 적으면 접두어와 실명 대신 그 이름만 보입니다. 바꾼 내용은 접속 기록에 남습니다.</span>
      {error && <div className="memo">{error}</div>}
      <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={!changed} onClick={save}>메신저 표시 저장</button>
    </section>
  );
}

function TermChange({ staffId, current, onSaved }: { staffId: string; current: Term | undefined; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(seoulToday());
  const [type, setType] = useState<Term['employment_type']>(current?.employment_type ?? 'regular');
  const [hours, setHours] = useState<string[]>((current?.daily_minutes ?? [480, 480, 480, 480, 480, 0, 0]).map((m) => (m ? String(m / 60) : '')));
  const [error, setError] = useState<string | null>(null);
  const minutes = hoursToMinutes(hours);
  const weekly = minutes?.reduce((a, b) => a + b, 0) ?? 0;
  if (!open) return <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>근로조건 바꾸기</button>;
  const save = async () => {
    if (!minutes) return;
    setError(null);
    try {
      await post(`/api/staff/${staffId}/terms`, { start, employmentType: type, dailyMinutes: minutes });
      setOpen(false);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div className="card tint stack">
      <b>새 근로조건</b>
      <span className="caption">시작일 전날까지는 지금 조건, 시작일부터 새 조건이 적용됩니다. 지난 연차 계산은 바뀌지 않습니다.</span>
      <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <div className="field">
          <label htmlFor="t-start">시작일</label>
          <input id="t-start" className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        </div>
        <div className="seg" style={{ alignSelf: 'flex-end' }}>
          {(['regular', 'part_time', 'fixed_term'] as const).map((t) => (
            <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(t)}>{TYPE_LABEL[t]}</button>
          ))}
        </div>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {WEEKDAYS.map((w, i) => (
          <div key={w} className="field" style={{ width: 72 }}>
            <label htmlFor={`t-h${i}`}>{w}(시간)</label>
            <input
              id={`t-h${i}`}
              className="input num"
              inputMode="decimal"
              value={hours[i]}
              onChange={(e) => setHours((h) => h.map((x, j) => (j === i ? e.target.value.replace(/[^\d.]/g, '').slice(0, 4) : x)))}
            />
          </div>
        ))}
      </div>
      <span className="hint">{minutes ? `주 ${hoursText(weekly)}` : '요일별 시간을 0~16 사이로 넣어 주세요(하루 이상)'}</span>
      {error && <div className="memo">{error}</div>}
      <div className="row">
        <button className="btn" onClick={() => setOpen(false)}>취소</button>
        <button className="btn primary" disabled={!minutes || !start} onClick={save}>새 조건 저장</button>
      </div>
    </div>
  );
}

function ActionButton<T>({ label, confirm, run, onDone }: { label: string; confirm?: string; run: () => Promise<T>; onDone: (r: T) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await run());
      setAsking(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className="btn" disabled={busy} onClick={() => (confirm ? setAsking(true) : void go())}>{label}</button>
      {error && !asking && <span className="caption">{error}</span>}
      {asking && (
        <Modal onClose={() => setAsking(false)}>
          <h2 className="title-m">{label}할까요?</h2>
          <p className="sub" style={{ margin: 0 }}>{confirm}</p>
          {error && <div className="memo">{error}</div>}
          <div className="actions">
            <button className="btn" onClick={() => setAsking(false)}>취소</button>
            <button className="btn primary" disabled={busy} onClick={go}>{label}</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function CardReissue({ staffId, onDone }: { staffId: string; onDone: (token: string) => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<'분실' | '파손' | '기타'>('분실');
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setError(null);
    try {
      const r = await post<{ cardToken: string }>(`/api/staff/${staffId}/card`, { reason });
      setOpen(false);
      onDone(r.cardToken);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <>
      <button className="btn" onClick={() => setOpen(true)}>QR 카드 재발급</button>
      {open && (
        <Modal onClose={() => setOpen(false)}>
          <h2 className="title-m">QR 카드를 다시 발급할까요?</h2>
          <p className="sub" style={{ margin: 0 }}>새 QR을 만들고 지금 카드는 바로 무효가 됩니다(재발급 이력이 남습니다).</p>
          <div className="seg">
            {(['분실', '파손', '기타'] as const).map((r) => (
              <button key={r} className={reason === r ? 'on' : ''} onClick={() => setReason(r)}>{r}</button>
            ))}
          </div>
          {error && <div className="memo">{error}</div>}
          <div className="actions">
            <button className="btn" onClick={() => setOpen(false)}>취소</button>
            <button className="btn primary" onClick={go}>재발급</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function Retire({ staffId, hireDate, onDone }: { staffId: string; hireDate: string; onDone: (s: Settlement) => void }) {
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState(seoulToday());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ settlement: Settlement }>(`/api/staff/${staffId}/retire`, { lastWorkDate: last, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      setOpen(false);
      onDone(r.settlement);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack">
      <h2 className="card-title" style={{ margin: 0 }}>퇴사 처리</h2>
      <span className="caption">
        마지막 근무일 당일이나 그 뒤에 처리하세요(계정·카드가 바로 막힙니다). 미사용 연차 정산 시간과 지급 기한(퇴직일로부터 14일 이내)을 계산해 보여 드립니다.
      </span>
      <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>퇴사 처리</button>
      {open && (
        <Modal onClose={() => setOpen(false)}>
          <h2 className="title-m">퇴사 처리할까요?</h2>
          <div className="field">
            <label htmlFor="r-last">마지막 근무일</label>
            <input id="r-last" className="input" type="date" value={last} min={hireDate} max={seoulToday()} onChange={(e) => setLast(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="r-reason">사유(선택, 원장만 보임)</label>
            <input id="r-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
          </div>
          <p className="small sub" style={{ margin: 0 }}>로그인 계정과 출퇴근 카드가 바로 막히고, 마지막 근무일 뒤 연차 신청은 취소됩니다. 되돌릴 수 없습니다.</p>
          {error && <div className="memo">{error}</div>}
          <div className="actions">
            <button className="btn" onClick={() => setOpen(false)}>취소</button>
            <button className="btn primary" disabled={busy || !last} onClick={go}>퇴사 처리</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

interface PartTimePreview {
  applies: boolean;
  enabled: boolean;
  leave?: {
    leaveStatus: string;
    remaining: { minutes: number; text: string };
    nextAccrual: { date: string; text: string } | null;
    events: { key: string; date: string; kind: string; label: string; minutes: number; text: string; explanation: string; legalCitations: string[] }[];
    nonGrants: { date: string; reason: string }[];
  };
}

/**
 * 파트타임 법정 비례 연차 — 원장님만 보기(2026-10-24 원장님 결정 5).
 * 설정(parttime_leave_enabled)이 꺼져 있는 동안 파트타임 본인·데스크·다른 직원 화면에는 보이지 않고 파트타임는 신청할 수 없다.
 * 여기 값은 설정을 켠 것처럼 미리 계산만 한 것(통장에 기록하지 않음).
 */
function PartTimeOwnerOnly({ staffId, weeklyMinutes }: { staffId: string; weeklyMinutes: number }) {
  const isOwner = useMe().data?.account?.role === 'owner';
  const q = useQuery<PartTimePreview>({ queryKey: ['parttime-preview', staffId], queryFn: () => get(`/api/leave/staff/${staffId}/parttime-preview`), enabled: isOwner });
  if (!isOwner || !q.data?.applies || !q.data.leave) return null;
  const l = q.data.leave;
  const grants = l.events.filter((e) => e.minutes > 0 && e.kind !== 'use').slice(-4);
  const under15 = weeklyMinutes < 900;
  return (
    <section className="card stack owner-only" aria-label="원장님만 보기 (직원에게 숨김)">
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 className="card-title" style={{ margin: 0 }}>파트타임 법정 비례 연차</h2>
        <span className="badge gray">원장님만 보기 (직원에게 숨김)</span>
      </div>
      <span className="sub small">
        주 {hoursText(weeklyMinutes)} 근무 · 근로기준법 단시간 근로자 비례 연차(주 15시간 미만은 연차 없음)로 미리 계산한 값입니다.
        지금은 {q.data.enabled ? '켜져 있습니다.' : '꺼져 있어 직원·데스크 화면에는 보이지 않고, 파트타임는 연차를 신청할 수 없습니다. 원장님이 말씀하시면 켭니다.'}
      </span>
      {under15 || (l.remaining.minutes === 0 && grants.length === 0) ? (
        <Status tone="gray">{under15 ? '주 15시간 미만 — 연차 없음' : '아직 발생한 연차 없음'}</Status>
      ) : (
        <>
          <div className="row between">
            <span>지금 잔여(미리 계산)</span>
            <b className="num">{l.remaining.text}</b>
          </div>
          {l.nextAccrual && <span className="caption">다음 발생 {shortDate(l.nextAccrual.date)} · {l.nextAccrual.text}(예상)</span>}
          {grants.map((e) => (
            <div key={e.key} className="row between" style={{ gap: 12 }}>
              <span className="small">{shortDate(e.date)} {e.label}</span>
              <span className="small num">{e.text}</span>
            </div>
          ))}
        </>
      )}
    </section>
  );
}

const PAST_MEMO = '이미 쓴 연차 넣기';
type PastRow = { id: string; leave_date: string; unit: 'full' | 'half_am' | 'half_pm'; status: string; memo: string | null };

type UpcomingRow = { id: string; leave_date: string; unit: PastRow['unit']; status: string };
const ACTIVE = ['pending', 'approved', 'reschedule_requested'];
/** 연차 넣기(원장 전용, 2026-11-04 원장님: "내가 당일 수정도 가능하게 해줘"): 오늘부터 바로 승인된 사용으로 넣고, 바꾸거나 취소 */
// 원장 취소·변경은 사유를 묻지 않는다(2026-11-27 원장님). 취소는 연차상세·연차달력과 같은 창(components/OwnerLeaveActions).
// 지난 확정 건 전부는 연차상세(/why/:id)에서.

function OwnerLeaveEntry({ staffId, name }: { staffId: string; name: string }) {
  const today = seoulToday();
  const [date, setDate] = useState(today);
  const [unit, setUnit] = useState<PastRow['unit']>('full');
  const [editing, setEditing] = useState<string | null>(null);
  const [cancelT, setCancelT] = useState<OwnerLeaveTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const { confirmIfNeeded, dialog } = useCompLeaveConfirm();
  const q = useQuery<{ requests: UpcomingRow[] }>({ queryKey: ['upcoming-leave', staffId], queryFn: () => get(`/api/leave/requests?staffId=${staffId}&from=${today}&status=${ACTIVE.join(',')}`) });
  const rows = (q.data?.requests ?? []).filter((r) => r.leave_date >= today && ACTIVE.includes(r.status)).sort((x, y) => x.leave_date.localeCompare(y.leave_date));
  const reset = () => (setEditing(null), setDate(today), setUnit('full'));
  const save = async () => {
    setError(null);
    if (!(await confirmIfNeeded(staffId, [date]))) return;
    setBusy(true);
    try {
      await post('/api/leave/owner-entries', { staffId, date, unit, ...(editing ? { replaceId: editing } : {}) });
      toast(`${date} ${UNIT_LABEL[unit]} ${editing ? '바꿨습니다' : '넣었습니다'}.`);
      reset();
      await qc.invalidateQueries();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-label="연차 넣기">
      <h2 className="card-title" style={{ margin: 0 }}>{editing ? '연차 바꾸기' : '연차 넣기'}</h2>
      <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <div className="field">
          <label htmlFor="own-date">날짜</label>
          <input id="own-date" className="input" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="seg" style={{ alignSelf: 'flex-end' }}>
          {(['full', 'half_am', 'half_pm'] as const).map((u) => (
            <button key={u} className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{UNIT_LABEL[u]}</button>
          ))}
        </div>
        <button className="btn primary" style={{ alignSelf: 'flex-end' }} disabled={!date || date < today || busy} onClick={save}>{editing ? '바꾸기' : '넣기'}</button>
        {editing && <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={reset}>그만</button>}
      </div>

      {error && <div className="memo">{error}</div>}
      {dialog}
      {rows.length > 0 && (
        <div className="stack" data-upcoming-list>
          {rows.map((r) => (
            <div key={r.id} className="row between">
              <span className="num small">{shortDate(r.leave_date)} · {UNIT_LABEL[r.unit]}{r.status !== 'approved' ? ' · 승인 대기' : ''}</span>
              <span className="row" style={{ gap: 8 }}>
                <button className="btn" onClick={() => (setEditing(r.id), setDate(r.leave_date), setUnit(r.unit))}>바꾸기</button>
                <button className="btn" data-owner-cancel={r.id} onClick={() => setCancelT({ id: r.id, staffId, name, leave_date: r.leave_date, unit: r.unit, status: r.status })}>취소</button>
              </span>
            </div>
          ))}
        </div>
      )}
      {cancelT && <OwnerLeaveDialog target={cancelT} onClose={() => setCancelT(null)} onDone={() => editing === cancelT.id && reset()} />}
    </section>
  );
}

/** 이미 쓴 연차 넣기(원장 전용): 이번 연차 연도 시작일~어제 사용분을 승인된 사용으로 기록. 잘못 넣으면 취소 */
function PastLeaveEntry({ staffId, name }: { staffId: string; name: string }) {
  const today = seoulToday();
  const [date, setDate] = useState('');
  const [unit, setUnit] = useState<PastRow['unit']>('full');
  const [advance, setAdvance] = useState(false);
  const [cancelT, setCancelT] = useState<OwnerLeaveTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const toast = useToast();
  const { confirmIfNeeded, dialog } = useCompLeaveConfirm();
  const q = useQuery<{ requests: PastRow[] }>({
    queryKey: ['past-leave', staffId],
    queryFn: () => get(`/api/leave/requests?staffId=${staffId}&status=approved`),
  });
  const rows = (q.data?.requests ?? []).filter((r) => r.memo?.startsWith(PAST_MEMO));
  const save = async () => {
    setError(null);
    if (!date || !(await confirmIfNeeded(staffId, [date]))) return;
    setBusy(true);
    try {
      await post('/api/leave/past-entries', { staffId, date, unit, ...(advance ? { advance: true } : {}) });
      setAdvance(false);
      toast(`${date} ${UNIT_LABEL[unit]}를 넣었습니다.`);
      setDate('');
      await qc.invalidateQueries();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-label="이미 쓴 연차 넣기">
      <h2 className="card-title" style={{ margin: 0 }}>이미 쓴 연차 넣기</h2>
      <span className="caption">앱을 쓰기 전에 이번 연차 연도에 이미 쓴 연차를 넣습니다(지난 연차 연도 날짜도 실제 날짜 그대로 넣으면 이번 연차 연도 잔액에서 뺍니다 ~ 어제). 바로 승인된 사용으로 기록됩니다.</span>
      <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
        <div className="field">
          <label htmlFor="past-date">날짜</label>
          <input id="past-date" className="input" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="seg" style={{ alignSelf: 'flex-end' }}>
          {(['full', 'half_am', 'half_pm'] as const).map((u) => (
            <button key={u} className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>{UNIT_LABEL[u]}</button>
          ))}
        </div>
        <label className="row" style={{ alignSelf: 'flex-end', gap: 6 }}>
          <input type="checkbox" checked={advance} onChange={(e) => setAdvance(e.target.checked)} /> 앞당겨 쓴 연차(잔액 부족 허용)
        </label>
        <button className="btn primary" style={{ alignSelf: 'flex-end' }} disabled={!date || date >= today || busy} onClick={save}>넣기</button>
      </div>
      {error && <div className="memo">{error}</div>}
      {dialog}
      {rows.length > 0 && (
        <div className="stack" data-past-list>
          {rows.map((r) => (
            <div key={r.id} className="row between">
              <span className="num small">{r.leave_date} · {UNIT_LABEL[r.unit]}</span>
              <button className="btn" data-owner-cancel={r.id} onClick={() => setCancelT({ id: r.id, staffId, name, leave_date: r.leave_date, unit: r.unit, status: r.status })}>취소</button>
            </div>
          ))}
        </div>
      )}
      <Link className="btn text" style={{ alignSelf: 'flex-start', padding: 0, minHeight: 0 }} to={`/why/${staffId}`} data-why-link>
        직원이 신청해 확정된 지난 연차도 연차상세에서 취소·변경할 수 있어요 ›
      </Link>
      {cancelT && <OwnerLeaveDialog target={cancelT} onClose={() => setCancelT(null)} />}
    </section>
  );
}

/** 연차 없음(원장 전용, 2026-10-28 원장님: 일당 페이닥터 등). 켜면 연차를 계산·표시하지 않는다. 접속 기록에 남는다 */
function LeaveExempt({ staffId, exempt, onSaved }: { staffId: string; exempt: boolean; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => {
    if (!confirm(exempt ? '연차를 다시 계산하도록 바꿀까요?' : '이 직원을 연차 없음으로 바꿀까요? 연차가 표시·신청되지 않습니다.')) return;
    setBusy(true);
    setError(null);
    try {
      await patch(`/api/staff/${staffId}`, { leaveExempt: !exempt });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-label="연차 없음">
      <div className="row between">
        <span>연차: <b>{exempt ? '연차 없음' : '계산함'}</b></span>
        <button className="btn" disabled={busy} onClick={toggle}>{exempt ? '연차 계산하기' : '연차 없음으로 바꾸기'}</button>
      </div>
      {error && <div className="memo">{error}</div>}
    </section>
  );
}

/** 원장 전용 직원 설정 켜기/끄기(2026-10-29 원장님: 출근일수 관리·연차 겹침 알림 제외). 바꿀 때마다 접속 기록에 남는다 */
function FlagToggle({ staffId, label, field, on, onText, offText, onSaved }: { staffId: string; label: string; field: 'dailyAttendance' | 'leaveOverlapExempt' | 'hourlyHoursSum' | 'canRequestLeaveForOthers' | 'compensatoryHalfDayEligible'; on: boolean; onText: string; offText: string; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => {
    if (!confirm(`${label}: ${on ? '끌까요?' : '켤까요?'}`)) return;
    setBusy(true);
    setError(null);
    try {
      await patch(`/api/staff/${staffId}`, { [field]: !on });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-label={label}>
      <div className="row between">
        <span>{label}: <b>{on ? onText : offText}</b></span>
        <button className="btn" disabled={busy} onClick={toggle}>{on ? '끄기' : '켜기'}</button>
      </div>
      {error && <div className="memo">{error}</div>}
    </section>
  );
}
