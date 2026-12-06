// ⑪ 관리자 대시보드(원장, ToDo 6장).
// 원장 필수(2026-10-21): NAS 백업 마지막 성공 시각과 24시간 넘으면 빨간 경고, 백업 실패·NAS 연결 끊김 경고, 월 1회 복원 시험.
// 위에서부터: 경고 → NAS 백업(지금 백업·지금 복원 시험) → 퇴직 정산 지급 기한(Q14) → 서버 상태(6.2) → 핵심 지표·월간 점검(6.3)
//            → 백업 이력·복원 시험·분기 리허설 기록(6.5) → 최근 로그(6.4). 서버 상태·경고 규칙은 API(services/health.ts)가 정한다.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { commandSettled, followCommandResult } from '../lib/command-follow';
import { useRefreshWhenVisible, useStableCall } from '../lib/refresh';
import { dateTime, seoulToday, shortDate } from '../lib/format';
import { useToast } from '../lib/session';
import { Dot, ErrorBox, Header, Loading, Status, Warn } from '../components/ui';
import { TARGET_LABEL, useOwnerHome } from './OwnerHome';

type Tone = 'green' | 'amber' | 'red' | 'gray';
interface Backup {
  id: string;
  started_at: string;
  kind: string;
  target: string;
  ok: boolean;
  byte_size: string | null;
  checksum_ok: boolean;
  duration_seconds: number | null;
  message: string | null;
}
interface OpsStatus {
  health: { at: string; metrics: Record<string, unknown> } | null;
  healthItems: { key: string; label: string; tone: Tone; text: string }[];
  indicators: {
    activeStaff: number;
    pendingCount: number;
    oldestPendingDays: number | null;
    todayLeave: number;
    workingNow: number;
    missingThisWeek: number;
    lockedAccounts: number;
    loginFailures24h: number;
    monthlyCheckDone: boolean;
  };
  monthlyCheck: { month: string; checked_at: string | null };
  settlementDue: { staffId: string; name: string; retirementDate: string; dueDate: string; daysLeft: number }[];
  backups: Backup[];
  backupStatus: { target: 'nas'; last_success: string | null; last_ok: boolean | null; stale: boolean }[];
  nasConnected: boolean | null;
  restoreTests: { id: string; at: string; source: string; ok: boolean; duration_seconds: number | null; details: { note?: string; manual?: boolean } }[];
  commands: { id: string; command: string; requested_at: string; picked_at: string | null; finished_at: string | null; ok: boolean | null; message: string | null }[];
  accessLogChain: { ok: boolean; checked: string } | undefined;
}
interface LogGroup {
  at: string;
  firstAt: string;
  kind: 'error' | 'warn' | 'login' | 'export';
  code: string;
  message: string;
  count: number;
}

const COMMAND_LABEL: Record<string, string> = { backup_now: '지금 백업', restore_test_now: '지금 복원 시험' };
const KIND_LABEL: Record<string, string> = { daily: '매일', monthly: '월말', yearly: '연말', manual: '수동', pre_update: '업데이트 전' };
const SOURCE_LABEL: Record<string, string> = { nas: '자동(NAS 사본)', rehearsal: '분기 리허설' };
const LOG_LABEL: Record<LogGroup['kind'], string> = { error: '오류', warn: '경고', login: '로그인', export: '내보내기' };
const TONE_DOT: Record<Tone, 'green' | 'amber' | 'red' | 'gray'> = { green: 'green', amber: 'amber', red: 'red', gray: 'gray' };

export function mb(bytes: string | number | null): string {
  if (bytes === null) return '–';
  return `${Math.round(Number(bytes) / 2 ** 20)}MB`;
}
export function minutesText(seconds: number | null): string {
  if (seconds === null) return '–';
  return seconds < 60 ? `${seconds}초` : `${Math.round(seconds / 60)}분`;
}

export function Dashboard() {
  const st = useQuery<OpsStatus>({ queryKey: ['ops'], queryFn: () => get('/api/ops/status') });
  const home = useOwnerHome();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const stopFollow = useRef<(() => void) | null>(null);
  const refreshOps = useStableCall(() => st.refetch());
  useRefreshWhenVisible(refreshOps);
  // 화면을 열 때 감시를 한 번 깨운다. 고정 간격으로 다시 묻지 않는다.
  useEffect(() => {
    let cancel = false;
    void (async () => {
      await post('/api/ops/health-refresh').catch(() => undefined);
      if (!cancel) refreshOps();
    })();
    return () => {
      cancel = true;
    };
  }, [refreshOps]);
  useEffect(() => () => stopFollow.current?.(), []);
  if (st.isLoading || home.isLoading) return <Loading />;
  if (st.error) return <ErrorBox error={st.error} />;
  const s = st.data!;
  const h = home.data!;
  const nas = s.backupStatus.find((t) => t.target === 'nas');
  const run = async (command: 'backup_now' | 'restore_test_now') => {
    setBusy(command);
    try {
      const res = await post<{ command: { id: string } }>('/api/ops/commands', { command });
      toast(`${COMMAND_LABEL[command]}을 요청했습니다. 서버가 곧 실행하고, 결과가 아래에 표시됩니다.`);
      await qc.invalidateQueries({ queryKey: ['ops'] });
      stopFollow.current?.();
      stopFollow.current = followCommandResult({
        read: async () => commandSettled((await st.refetch()).data?.commands, res.command.id),
      });
    } finally {
      setBusy(null);
    }
  };
  const warnings = [...h.warnings].sort((a, b) => (a.level === b.level ? 0 : a.level === 'red' ? -1 : 1));
  const last7 = lastDays(s.backups, 7);

  return (
    <>
      <Header title="관리자 대시보드" back={() => nav('/owner')} />
      <main className="page">
        <div>
          <h1 className="title-l">관리자 대시보드</h1>
          <div className="sub">
            NAS 백업 · 퇴직 정산 기한 · 서버 상태 · 지표 · 기록{s.health ? ` — 마지막 감시 ${dateTime(s.health.at)}` : ''}
          </div>
        </div>

        {warnings.length > 0 && (
          <section className="stack" style={{ gap: 12 }} aria-label="경고">
            {warnings.map((w, i) => (
              <Warn key={`${w.code}-${i}`} red={w.level === 'red'} title={w.message} />
            ))}
          </section>
        )}

        {/* NAS 백업: 마지막 성공·24시간 경고·연결(원장 필수) */}
        <section className="card stack lg" aria-label="NAS 백업">
          <div className="row between" style={{ flexWrap: 'wrap', gap: 12 }}>
            <h2 className="card-title" style={{ margin: 0 }}>백업</h2>
            <span className="caption">원내 NAS로만(클라우드 없음) · 하루 3회(12:30 · 19:30 · 02:00) 자동 · 출퇴근 사진은 백업하지 않음</span>
          </div>
          <div className="grid" style={{ '--min': '240px', gap: 16 } as React.CSSProperties}>
            <div className="card stack" style={{ boxShadow: 'none', padding: 20 }}>
              <span className="small sub">{TARGET_LABEL.nas} · 마지막 성공</span>
              <b className="num" style={{ fontSize: 24 }}>{nas?.last_success ? dateTime(nas.last_success) : '기록 없음'}</b>
              <Status tone={!nas || nas.last_ok === false || nas.stale ? 'red' : 'green'}>
                {!nas || nas.stale ? '24시간 넘게 성공 없음' : nas.last_ok === false ? '마지막 백업 실패' : '24시간 안에 성공'}
              </Status>
            </div>
            <div className="card stack" style={{ boxShadow: 'none', padding: 20 }}>
              <span className="small sub">원내 NAS 연결</span>
              <b style={{ fontSize: 24 }}>{s.nasConnected === null ? '확인 기록 없음' : s.nasConnected ? '연결됨' : '끊김'}</b>
              <Status tone={s.nasConnected === false ? 'red' : s.nasConnected ? 'green' : 'gray'}>
                {s.nasConnected === false ? 'NAS 전원·랜선 확인' : s.nasConnected === null ? '아직 확인 전' : '30분마다 확인, 바뀌면 기록'}
              </Status>
            </div>
          </div>
          <div className="stack" style={{ gap: 6 }}>
            <span className="small sub">최근 7일</span>
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              {last7.map((d) => (
                <span key={d.day} className="stack" style={{ alignItems: 'center', gap: 4 }} title={d.state === 'fail' ? '실패한 회차 있음' : d.state === 'ok' ? '모두 성공' : '기록 없음'}>
                  <span className={`dot ${d.state === 'ok' ? 'green' : d.state === 'fail' ? 'amber' : ''}`} style={{ width: 12, height: 12 }} />
                  <span className="caption num">{d.day.slice(5).replace('-', '.')}</span>
                </span>
              ))}
            </div>
          </div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <button className="btn secondary" disabled={!!busy} onClick={() => run('backup_now')}>지금 백업</button>
            <button className="btn" disabled={!!busy} onClick={() => run('restore_test_now')}>지금 복원 시험</button>
          </div>
          {s.commands.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              <span className="small sub">최근 요청</span>
              {s.commands.slice(0, 3).map((c) => (
                <Status key={c.id} tone={c.ok === null ? 'gray' : c.ok ? 'green' : 'amber'}>
                  {COMMAND_LABEL[c.command] ?? c.command} · {dateTime(c.requested_at)} · {c.finished_at ? (c.ok ? '완료' : '실패') : c.picked_at ? '실행 중' : '대기 중(곧 실행)'}
                  {c.message ? ` — ${c.message}` : ''}
                </Status>
              ))}
            </div>
          )}
        </section>

        {/* 퇴직 정산 지급 기한(Q14 결정: 퇴직일로부터 14일 이내, 7일 전부터 알림) */}
        <section className="card stack" aria-label="퇴직 정산 지급 기한">
          <h2 className="card-title" style={{ margin: 0 }}>퇴직 정산 지급 기한</h2>
          {s.settlementDue.length === 0 ? (
            <span className="sub">7일 안에 지급 기한이 오는 퇴직 정산이 없습니다.</span>
          ) : (
            s.settlementDue.map((r) => (
              <div key={r.staffId} className="row between" style={{ gap: 12, flexWrap: 'wrap' }}>
                <span>
                  <b>{r.name}</b> <span className="small sub">퇴직일 {shortDate(r.retirementDate)}</span>
                </span>
                <span className="row" style={{ gap: 12 }}>
                  <Status tone={r.daysLeft <= 2 ? 'red' : 'amber'}>{r.daysLeft === 0 ? '오늘까지' : `D-${r.daysLeft}`} · {shortDate(r.dueDate)}까지 지급</Status>
                  <button className="btn text" onClick={() => nav(`/owner/staff/${r.staffId}`)}>직원 상세</button>
                </span>
              </div>
            ))
          )}
          <span className="caption">퇴직일로부터 14일 이내 지급(근로기준법 제36조 · 근로자퇴직급여 보장법 제9조). 직원과 합의해 연장했다면 그 날짜를 따르세요.</span>
        </section>

        {/* 서버 상태(6.2) */}
        <section className="card stack" aria-label="서버 상태">
          <div className="row between">
            <h2 className="card-title" style={{ margin: 0 }}>서버 상태</h2>
            <span className="caption">ASUS NUC 14 Essential (NUC14MNK97 · Intel N97)</span>
          </div>
          <div className="grid" style={{ '--min': '230px', gap: 12 } as React.CSSProperties}>
            {s.healthItems.map((i) => (
              <div key={i.key} className="stack" style={{ gap: 2 }} data-health={i.key}>
                <span className="small sub">{i.label}</span>
                <span className="row small" style={{ gap: 6 }}><Dot tone={TONE_DOT[i.tone]} />{i.text}</span>
              </div>
            ))}
            <div className="stack" style={{ gap: 2 }}>
              <span className="small sub">정전 뒤 기동 점검</span>
              <span className="row small" style={{ gap: 6 }}>
                <Dot tone={!h.bootCheck ? 'gray' : h.bootCheck.check.ok ? 'green' : 'red'} />
                {!h.bootCheck ? '기록 없음(켜질 때마다 자동 점검)' : h.bootCheck.check.ok ? `DB 이상 없음 · ${dateTime(h.bootCheck.at)}` : `이상: ${h.bootCheck.check.problems}`}
              </span>
            </div>
            <div className="stack" style={{ gap: 2 }}>
              <span className="small sub">접속 기록 사슬</span>
              <span className="row small" style={{ gap: 6 }}>
                <Dot tone={s.accessLogChain?.ok ? 'green' : 'red'} />
                {s.accessLogChain?.ok ? `이상 없음(${s.accessLogChain.checked}건)` : '끊김 — 확인 필요'}
              </span>
            </div>
          </div>
        </section>

        {/* 핵심 지표(6.3) + 월간 점검 */}
        <Indicators s={s} />

        {/* 백업 이력(6.5) */}
        <section className="table" aria-label="백업 이력">
          <div className="scroll">
            <div className="tr th" style={{ '--cols': '130px 80px 80px 90px 90px 80px 1fr', '--min-w': '760px' } as React.CSSProperties}>
              <span>시각</span><span>종류</span><span>결과</span><span className="right">크기</span><span>체크섬</span><span className="right">걸린 시간</span><span>메모</span>
            </div>
            {s.backups.length === 0 && <div className="tr" style={{ '--cols': '1fr' } as React.CSSProperties}><span className="sub">백업 기록이 없습니다.</span></div>}
            {s.backups.slice(0, 12).map((b) => (
              <div key={b.id} className="tr" style={{ '--cols': '130px 80px 80px 90px 90px 80px 1fr', '--min-w': '760px' } as React.CSSProperties}>
                <span className="num small">{dateTime(b.started_at)}</span>
                <span className="small">{KIND_LABEL[b.kind] ?? b.kind}</span>
                <Status tone={b.ok ? 'green' : 'amber'}>{b.ok ? '성공' : '실패'}</Status>
                <span className="right num small">{mb(b.byte_size)}</span>
                <span className="small">{b.ok ? (b.checksum_ok ? '확인됨' : '없음') : '–'}</span>
                <span className="right num small">{minutesText(b.duration_seconds)}</span>
                <span className="small sub">{b.message ?? ''}</span>
              </div>
            ))}
          </div>
        </section>

        <RestoreTests s={s} />
        <Logs />
      </main>
    </>
  );
}

function Indicators({ s }: { s: OpsStatus }) {
  const i = s.indicators;
  const qc = useQueryClient();
  const toast = useToast();
  const cells: { k: string; v: string; warn?: boolean }[] = [
    { k: '재직 직원', v: `${i.activeStaff}명` },
    { k: '승인 대기', v: `${i.pendingCount}건${i.oldestPendingDays ? ` · 최장 ${i.oldestPendingDays}일` : ''}`, warn: (i.oldestPendingDays ?? 0) > 3 },
    { k: '오늘 연차 · 근무 중', v: `${i.todayLeave}명 · ${i.workingNow}명` },
    { k: '이번 주 미기록 칸', v: `${i.missingThisWeek}칸`, warn: i.missingThisWeek > 0 },
    { k: '잠긴 계정', v: `${i.lockedAccounts}개`, warn: i.lockedAccounts > 0 },
    { k: '24시간 로그인 실패', v: `${i.loginFailures24h}회`, warn: i.loginFailures24h >= 10 },
  ];
  const check = async () => {
    await post('/api/ops/monthly-check', {});
    toast('이번 달 점검을 기록했습니다.');
    await qc.invalidateQueries({ queryKey: ['ops'] });
  };
  return (
    <section className="card stack" aria-label="핵심 지표">
      <h2 className="card-title" style={{ margin: 0 }}>핵심 지표</h2>
      <div className="grid" style={{ '--min': '170px', gap: 16 } as React.CSSProperties}>
        {cells.map((c) => (
          <div key={c.k} className="stack" style={{ gap: 2 }}>
            <span className="small sub">{c.k}</span>
            <b className="num" style={{ fontSize: 22, color: c.warn ? 'var(--amber)' : undefined }}>{c.v}</b>
          </div>
        ))}
      </div>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 12, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
        <Status tone={i.monthlyCheckDone ? 'green' : 'amber'}>
          {s.monthlyCheck.month.slice(0, 7).replace('-', '년 ')}월 정기 점검 {i.monthlyCheckDone ? `완료 · ${dateTime(s.monthlyCheck.checked_at)}` : '아직 안 함'}
        </Status>
        {!i.monthlyCheckDone && <button className="btn secondary" onClick={check}>이번 달 점검 완료로 표시</button>}
      </div>
    </section>
  );
}

function RestoreTests({ s }: { s: OpsStatus }) {
  const [date, setDate] = useState(seoulToday());
  const [minutes, setMinutes] = useState('');
  const [ok, setOk] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const m = Number(minutes);
  const valid = date && Number.isInteger(m) && m >= 1 && m <= 1440 && ok !== null;
  const save = async () => {
    setError(null);
    try {
      await post('/api/ops/rehearsal', { date, durationMinutes: m, ok, ...(note.trim() ? { note: note.trim() } : {}) });
      toast('복원 리허설 결과를 기록했습니다.');
      setMinutes('');
      setOk(null);
      setNote('');
      await qc.invalidateQueries({ queryKey: ['ops'] });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const latest = s.restoreTests.find((t) => t.source === 'nas');
  return (
    <section className="card stack" aria-label="복원 시험">
      <h2 className="card-title" style={{ margin: 0 }}>복원 시험</h2>
      <Status tone={!latest ? 'amber' : latest.ok ? 'green' : 'red'}>
        {!latest ? '아직 자동 복원 시험 기록이 없습니다(매월 1일 03:30 자동)' : `최근 자동 시험 ${dateTime(latest.at)} · ${latest.ok ? '성공' : '실패 — 확인 필요'}`}
      </Status>
      <div className="stack" style={{ gap: 6 }}>
        {s.restoreTests.slice(0, 6).map((t) => (
          <div key={t.id} className="row between small" style={{ gap: 12 }}>
            <span className="num">{t.source === 'rehearsal' ? shortDate(seoulToday(new Date(t.at))) : dateTime(t.at)} · {SOURCE_LABEL[t.source] ?? t.source}{t.details?.note ? ` · ${t.details.note}` : ''}</span>
            <span className="row" style={{ gap: 12 }}>
              <span className="num sub">{minutesText(t.duration_seconds)}</span>
              <Status tone={t.ok ? 'green' : 'red'}>{t.ok ? '성공' : '실패'}</Status>
            </span>
          </div>
        ))}
      </div>
      <div className="card tint stack">
        <b>분기 복원 리허설 기록</b>
        <span className="caption">원장 PC 가상 머신 등에서 종이 열쇠로 NAS 백업을 복원해 본 결과를 적습니다(설치 설명서·Q20).</span>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor="rh-date">날짜</label>
            <input id="rh-date" className="input" type="date" value={date} max={seoulToday()} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="field" style={{ width: 130 }}>
            <label htmlFor="rh-min">걸린 시간(분)</label>
            <input id="rh-min" className="input num" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, '').slice(0, 4))} />
          </div>
          <div className="seg">
            <button className={ok === true ? 'on' : ''} onClick={() => setOk(true)}>성공</button>
            <button className={ok === false ? 'on' : ''} onClick={() => setOk(false)}>실패</button>
          </div>
        </div>
        <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="메모(선택) — 예: 원장 PC 가상 머신, 확인표 일치" aria-label="리허설 메모" />
        {error && <div className="memo">{error}</div>}
        <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={!valid} onClick={save}>리허설 결과 기록</button>
      </div>
    </section>
  );
}

function Logs() {
  const [type, setType] = useState<'all' | 'error' | 'warn' | 'login' | 'export'>('all');
  const q = useQuery<{ total: number; groups: LogGroup[] }>({ queryKey: ['logs', type], queryFn: () => get(`/api/ops/logs?type=${type}`) });
  return (
    <section className="card stack" aria-label="최근 로그">
      <div className="row between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <h2 className="card-title" style={{ margin: 0 }}>최근 로그</h2>
        <div className="seg">
          {(['all', 'error', 'warn', 'login', 'export'] as const).map((t) => (
            <button key={t} className={type === t ? 'on' : ''} onClick={() => setType(t)}>{t === 'all' ? '전체' : LOG_LABEL[t]}</button>
          ))}
        </div>
      </div>
      <span className="caption">최근 100건 · 같은 내용은 한 줄로 묶음 · 이름·전화번호·PIN 같은 개인정보는 가림</span>
      {q.isLoading && <span className="sub">불러오는 중…</span>}
      {q.data && q.data.groups.length === 0 && <span className="sub">기록이 없습니다.</span>}
      {q.data?.groups.map((g, i) => (
        <div key={`${g.kind}-${g.code}-${i}`} className="row between small" style={{ gap: 12, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
          <span className="row" style={{ gap: 8 }}>
            <span className={`badge ${g.kind === 'error' ? '' : 'gray'}`}>{LOG_LABEL[g.kind]}</span>
            {g.message}
            {g.count > 1 && <b className="num">×{g.count}</b>}
          </span>
          <span className="num caption">{g.count > 1 ? `${dateTime(g.firstAt)} ~ ` : ''}{dateTime(g.at)}</span>
        </div>
      ))}
    </section>
  );
}

function lastDays(runs: Backup[], n: number): { day: string; state: 'ok' | 'fail' | 'none' }[] {
  const out: { day: string; state: 'ok' | 'fail' | 'none' }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const day = new Date(Date.now() + 9 * 3600_000 - i * 86_400_000).toISOString().slice(0, 10);
    const today = runs.filter((r) => new Date(Date.parse(r.started_at) + 9 * 3600_000).toISOString().slice(0, 10) === day);
    out.push({ day, state: today.length === 0 ? 'none' : today.every((r) => r.ok) ? 'ok' : 'fail' });
  }
  return out;
}
