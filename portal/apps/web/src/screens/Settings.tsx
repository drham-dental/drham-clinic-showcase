// 설정(원장) — 무조작 자동 로그아웃 시간(2026-10-24 22:20·22:21 원장 결정, ADR 006 §9.1).
// 원장실·데스크·진료실/체어 PC 개인 로그인을 분 단위로. 0분 = 자동 로그아웃 안 함. 저장은 서버(PUT /api/settings/auto_logout_seconds,
// 원장만, 변경 기록 남음)가 0~43200초(12시간)로 한 번 더 막는다. 출퇴근 태블릿(60초)은 이번 지시 범위 밖이라 보여 주지 않고 그대로 보낸다.
// 로그인 최대 수명은 설정으로 바꾸지 않는다: 원장실 PC의 원장 로그인은 로그아웃할 때까지, 그 밖은 12시간(2026-11-26 원장 결정 Q3).
// 원장 로그인 기기(OwnerSessions): 지금 로그인된 기기 목록과 "다른 모든 기기에서 로그아웃"(리뷰 수정 1차 PR-1).
// 메신저(2026-10-25 원장 결정 Q27·Q28, 0022): 메시지 보관 90일(기본)/영구 보관 — 새 메시지부터 적용, 사람 목록 직종 보이기(기본 숨김),
// 원장 표시 이름(기본 '대표원장'). 모두 원장만, 바꾼 내용은 접속 기록에 남는다. 직원별 접두어·표시 이름은 직원 상세 화면.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, put } from '../lib/api';
import { useToast } from '../lib/session';

type Key = 'owner' | 'desk' | 'station';
type Value = Record<Key, number> & { kiosk: number };
export const MAX_MINUTES = 720;

const ROWS: { key: Key; title: string; desc: string }[] = [
  { key: 'owner', title: '원장실 PC', desc: '원장 로그인' },
  { key: 'desk', title: '데스크 PC', desc: '데스크 공용 계정(아이디·비밀번호) 로그인' },
  { key: 'station', title: '직원 개인 PIN 로그인(모든 자리)', desc: '진료실·체어·상담실·데스크·원장실 PC에서 직원 본인 PIN 로그인 — 시간이 지나면 공용 상태로 돌아감. 0분이면 1분' },
];

/** 화면 입력(분) → 저장 값(초). 빈 칸·소수·범위 밖이면 null */
export function minutesToSeconds(text: string): number | null {
  if (!/^\d{1,4}$/.test(text.trim())) return null;
  const m = Number(text.trim());
  return m <= MAX_MINUTES ? m * 60 : null;
}

/** 저장 값(90 | null). 없거나 다른 값이면 기본 90일 */
export function retentionDays(value: unknown): number | null {
  return value === null ? null : 90;
}

/** 메신저 메시지 보관 설정 값(90 | null) → 보여 줄 문구 */
export function retentionLabel(days: number | null): string {
  return days === null ? '영구 보관(지우지 않음)' : `${days}일 보관 후 지움`;
}

/** 저장 값(초) → 보여 줄 문구 */
export function idleLabel(seconds: number): string {
  if (seconds === 0) return '자동 로그아웃 안 함';
  if (seconds % 60) return `${seconds}초 동안 조작이 없으면 로그아웃`;
  return `${seconds / 60}분 동안 조작이 없으면 로그아웃`;
}

export function readIdle(settings: SettingRow[]): Value | null {
  const raw = settings.find((s) => s.key === 'auto_logout_seconds')?.value;
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Partial<Value>;
  if (typeof value.kiosk !== 'number' || typeof value.owner !== 'number' || typeof value.desk !== 'number' || typeof value.station !== 'number') return null;
  return raw as Value;
}

export function IdleLogout({ saved }: { saved: Value }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState<Record<Key, string>>({ owner: '', desk: '', station: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setText({ owner: String(Math.round(saved.owner / 60)), desk: String(Math.round(saved.desk / 60)), station: String(Math.round(saved.station / 60)) });
  }, [saved]);

  const parsed = Object.fromEntries(ROWS.map((r) => [r.key, minutesToSeconds(text[r.key])])) as Record<Key, number | null>;
  const invalid = ROWS.some((r) => parsed[r.key] === null);
  const changed = ROWS.some((r) => parsed[r.key] !== saved[r.key]);
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await put('/api/settings/auto_logout_seconds', { value: { kiosk: saved.kiosk, owner: parsed.owner, desk: parsed.desk, station: parsed.station } });
      await qc.invalidateQueries({ queryKey: ['settings'] });
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast('자동 로그아웃 시간을 저장했습니다.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
        <section className="card stack lg" aria-label="자동 로그아웃">
          <div className="stack" style={{ gap: 4 }}>
            <h2 className="card-title" style={{ margin: 0 }}>자동 로그아웃</h2>
            <span className="small sub">아무 조작이 없을 때 몇 분 뒤 로그아웃할지 정합니다. <b>0분 = 자동 로그아웃 안 함.</b> 최대 {MAX_MINUTES}분(12시간).</span>
          </div>
          {ROWS.map((r) => (
            <div className="field" key={r.key}>
              <label htmlFor={`idle-${r.key}`}>{r.title}</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  id={`idle-${r.key}`}
                  className="input"
                  inputMode="numeric"
                  style={{ maxWidth: 120 }}
                  value={text[r.key]}
                  onChange={(e) => setText({ ...text, [r.key]: e.target.value })}
                  aria-invalid={parsed[r.key] === null}
                />
                <span>분</span>
              </div>
              <span className="small sub">
                {r.desc} · {parsed[r.key] === null ? `0~${MAX_MINUTES} 사이 정수(분)로 적어 주세요` : idleLabel(parsed[r.key]!)}
              </span>
            </div>
          ))}
          <div className="memo white small">
            원장실 PC의 원장 로그인은 로그아웃할 때까지 유지되고, 그 밖의 로그인은 최대 12시간이 지나면 다시 해야 합니다(바꿀 수 없음). 출퇴근 태블릿은 1분 그대로입니다. 바꾼 내용은 접속 기록에 남습니다.
          </div>
          {error && <div className="memo">{error}</div>}
          <button className="btn primary" disabled={invalid || !changed || busy} onClick={save}>
            저장
          </button>
        </section>
  );
}

export type SettingRow = { key: string; value: unknown; updated_at: string };

export interface OwnerSession {
  current: boolean;
  deviceName: string;
  purpose: string;
  createdAt: string;
  lastSeenAt: string;
}

const PURPOSE_LABEL: Record<string, string> = { owner: '원장실 PC', desk: '데스크 PC', station: '진료실·체어 PC', kiosk: '출퇴근 태블릿' };

/** 세션 한 줄 문구: '원장실 PC · 원장실 · 마지막 사용 11. 26. 오후 2:05' */
export function sessionLabel(s: OwnerSession): string {
  const when = new Date(s.lastSeenAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `${PURPOSE_LABEL[s.purpose] ?? s.purpose} · ${s.deviceName} · 마지막 사용 ${when}`;
}

/** 원장 로그인 기기 목록 + 다른 모든 기기에서 로그아웃(원장만). 비밀번호·OTP를 바꿔도 다른 기기는 자동으로 로그아웃된다 */
export function OwnerSessions() {
  const qc = useQueryClient();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ['account', 'sessions'], queryFn: () => get<{ sessions: OwnerSession[] }>('/api/account/sessions') });
  const sessions = q.data?.sessions ?? [];
  const others = sessions.filter((s) => !s.current).length;
  const revoke = async () => {
    setError(null);
    setBusy(true);
    try {
      const r = await post<{ revoked: number }>('/api/account/sessions/revoke-others', {});
      toast(r.revoked > 0 ? `다른 기기 ${r.revoked}곳에서 로그아웃했습니다.` : '다른 기기에 로그인된 곳이 없습니다.');
      setConfirming(false);
      await qc.invalidateQueries({ queryKey: ['account', 'sessions'] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack lg" aria-label="원장 로그인 기기">
      <div className="stack" style={{ gap: 4 }}>
        <h2 className="card-title" style={{ margin: 0 }}>원장 로그인 기기</h2>
        <span className="small sub">비밀번호나 OTP를 바꾸면 지금 쓰는 기기만 남고 다른 기기는 자동으로 로그아웃됩니다.</span>
      </div>
      {q.isLoading && <span className="small sub">불러오는 중</span>}
      {q.error && <div className="memo">{(q.error as Error).message}</div>}
      {sessions.map((s, i) => (
        <div key={i} className="row between">
          <span>{sessionLabel(s)}</span>
          {s.current && <span className="small sub">지금 이 기기</span>}
        </div>
      ))}
      {error && <div className="memo">{error}</div>}
      {!confirming ? (
        <button className="btn secondary" disabled={others === 0 || busy} onClick={() => setConfirming(true)}>
          다른 모든 기기에서 로그아웃{others > 0 ? ` (${others}곳)` : ''}
        </button>
      ) : (
        <div className="memo white stack">
          <span>지금 이 기기만 남기고 원장 계정의 다른 로그인 {others}곳을 모두 끝냅니다. 그 기기에서는 다시 로그인해야 합니다.</span>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy} onClick={revoke}>로그아웃</button>
            <button className="btn text" disabled={busy} onClick={() => setConfirming(false)}>취소</button>
          </div>
        </div>
      )}
    </section>
  );
}

interface EligibleStaff {
  id: string;
  name: string;
  job_title: string;
  compensatory_half_day_eligible?: boolean;
}

/** 재직 직원 전체를 체크박스로 한 번에 저장. 직원 상세 토글과 같은 플래그·같은 접속 기록. */
/** 잠긴 직원 PIN. 직원 상세의 잠금 해제와 같은 주소 */
export function PinUnlock() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['staff', 'pin-lock'],
    queryFn: () => get<{ staff: { id: string; name: string; locked?: boolean }[] }>('/api/staff?status=active'),
  });
  const locked = (q.data?.staff ?? []).filter((s) => s.locked);
  const unlock = async (id: string, name: string) => {
    await post(`/api/staff/${id}/unlock`);
    toast(`${name} 님 잠금을 풀었습니다.`);
    await qc.invalidateQueries({ queryKey: ['staff'] });
  };
  return (
    <section className="card stack" aria-label="PIN 잠금">
      <h2 className="card-title" style={{ margin: 0 }}>PIN 잠금</h2>
      {q.isLoading && <span className="small sub">불러오는 중</span>}
      {!q.isLoading && locked.length === 0 && <span className="small sub">잠긴 PIN 없음</span>}
      {locked.map((s) => (
        <div key={s.id} className="row between">
          <span>{s.name}</span>
          <button className="btn secondary" onClick={() => unlock(s.id, s.name)}>잠금 해제</button>
        </div>
      ))}
    </section>
  );
}

export function CompensatoryTargets() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['staff', 'comp-targets'],
    queryFn: () => get<{ staff: EligibleStaff[] }>('/api/staff?status=active'),
  });
  const saved = new Set((q.data?.staff ?? []).filter((s) => s.compensatory_half_day_eligible).map((s) => s.id));
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = picked ?? saved;
  const same = q.data && picked && q.data.staff.every((s) => selected.has(s.id) === saved.has(s.id)) && selected.size === saved.size;
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await put('/api/staff/compensatory-eligibility', { staffIds: [...selected] });
      setPicked(null);
      await qc.invalidateQueries({ queryKey: ['staff'] });
      toast('보상반차 대상을 저장했습니다.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack lg" aria-label="보상반차 대상 직원">
      <div className="stack" style={{ gap: 4 }}>
        <h2 className="card-title" style={{ margin: 0 }}>보상반차 대상 직원</h2>
        <span className="small sub">
          재직 중인 직원을 한 번에 고릅니다. 진료실 정규 직원(주 40시간)만 켜 주세요. 기공·페이닥터·아르바이트는 대상으로 두지 않습니다.
          보상반차는 연차에서 빼지 않습니다. 바꾼 사람마다 접속 기록에 남습니다.
        </span>
      </div>
      {q.isLoading && <span className="small sub">불러오는 중</span>}
      {q.error && <div className="memo">{(q.error as Error).message}</div>}
      <div className="stack" style={{ gap: 8 }}>
        {(q.data?.staff ?? []).map((s) => (
          <label key={s.id} className="row" style={{ gap: 10, alignItems: 'center' }}>
            <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
            <span>{s.name} <span className="small sub">{s.job_title}</span></span>
          </label>
        ))}
      </div>
      {error && <div className="memo">{error}</div>}
      <button className="btn primary" disabled={busy || !picked || !!same} onClick={save}>대상 저장</button>
    </section>
  );
}

export function MessengerSettings({ settings }: { settings: SettingRow[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const savedRetention = retentionDays(settings.find((s) => s.key === 'messenger_message_retention_days')?.value);
  const savedShowJob = settings.find((s) => s.key === 'messenger_directory_show_job_title')?.value === true;
  const ownerLabel = useQuery({ queryKey: ['owner-display-label'], queryFn: () => get<{ displayName: string | null; defaultName: string; effective: string }>('/api/owner/display-label') });
  const [retention, setRetention] = useState<number | null>(savedRetention === undefined ? 90 : savedRetention);
  const [showJob, setShowJob] = useState(savedShowJob);
  const [ownerName, setOwnerName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setRetention(savedRetention === undefined ? 90 : savedRetention), [savedRetention]);
  useEffect(() => setShowJob(savedShowJob), [savedShowJob]);
  useEffect(() => setOwnerName(ownerLabel.data?.displayName ?? ''), [ownerLabel.data?.displayName]);

  const saveSetting = async (key: string, value: unknown, done: string) => {
    setError(null);
    setBusy(true);
    try {
      await put(`/api/settings/${key}`, { value });
      await qc.invalidateQueries({ queryKey: ['settings'] });
      toast(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const saveOwnerName = async () => {
    setError(null);
    setBusy(true);
    try {
      await put('/api/owner/display-label', { displayName: ownerName.trim() || null });
      await qc.invalidateQueries({ queryKey: ['owner-display-label'] });
      toast('메신저에 보일 원장님 이름을 저장했습니다.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ownerSaved = ownerLabel.data?.displayName ?? '';
  const defaultName = ownerLabel.data?.defaultName ?? '대표원장';

  return (
    <>
      <section className="card stack lg" aria-label="메신저 메시지 보관">
        <div className="stack" style={{ gap: 4 }}>
          <h2 className="card-title" style={{ margin: 0 }}>메신저 메시지 보관</h2>
          <span className="small sub">원내 메신저로 주고받은 메시지를 얼마나 남겨 둘지 정합니다. 기본은 90일입니다.</span>
        </div>
        <div className="seg" role="radiogroup" aria-label="메시지 보관 기간" style={{ alignSelf: 'flex-start' }}>
          <button role="radio" aria-checked={retention === 90} className={retention === 90 ? 'on' : ''} onClick={() => setRetention(90)}>90일 보관(기본)</button>
          <button role="radio" aria-checked={retention === null} className={retention === null ? 'on' : ''} onClick={() => setRetention(null)}>영구 보관</button>
        </div>
        <span className="small sub">지금 설정: {retentionLabel(savedRetention)}</span>
        <div className="memo white small" data-note="retention-new-only">
          <b>바꾼 설정은 앞으로 새로 보내는 메시지부터 적용됩니다.</b> 이미 보낸 메시지는 보낼 때 정해진 보관 기한을 그대로 따릅니다.
          예를 들어 90일로 보낸 메시지는 나중에 &lsquo;영구 보관&rsquo;으로 바꿔도 90일이 지나면 지워지고, 영구 보관 중에 보낸 메시지는
          90일로 다시 바꿔도 지워지지 않습니다. 바꾼 내용은 접속 기록에 남습니다.
        </div>
        <button
          className="btn primary"
          disabled={retention === savedRetention || busy}
          onClick={() => saveSetting('messenger_message_retention_days', retention, '메신저 메시지 보관 설정을 저장했습니다. 새 메시지부터 적용됩니다.')}
        >
          보관 설정 저장
        </button>
      </section>

      <section className="card stack lg" aria-label="메신저 사람 목록">
        <div className="stack" style={{ gap: 4 }}>
          <h2 className="card-title" style={{ margin: 0 }}>메신저 사람 목록</h2>
          <span className="small sub">재직 중인 직원끼리는 서로 이름이 보입니다. 직종(치과위생사 등)은 기본으로 숨깁니다.</span>
        </div>
        <div className="field">
          <span className="small" style={{ fontWeight: 600 }}>직종 보이기</span>
          <div className="seg" role="radiogroup" aria-label="직종 보이기" style={{ alignSelf: 'flex-start' }}>
            <button role="radio" aria-checked={!showJob} className={!showJob ? 'on' : ''} onClick={() => setShowJob(false)}>숨김(기본)</button>
            <button role="radio" aria-checked={showJob} className={showJob ? 'on' : ''} onClick={() => setShowJob(true)}>보이기</button>
          </div>
        </div>
        <button
          className="btn"
          style={{ alignSelf: 'flex-start' }}
          disabled={showJob === savedShowJob || busy}
          onClick={() => saveSetting('messenger_directory_show_job_title', showJob, showJob ? '메신저 사람 목록에 직종을 보입니다.' : '메신저 사람 목록에서 직종을 숨깁니다.')}
        >
          직종 설정 저장
        </button>
        <div className="field">
          <label htmlFor="owner-display">원장님 표시 이름</label>
          <input id="owner-display" className="input" style={{ maxWidth: 240 }} value={ownerName} placeholder={defaultName} maxLength={20} onChange={(e) => setOwnerName(e.target.value)} />
          <span className="small sub">메신저에 이렇게 보입니다: <b>{ownerName.trim() || defaultName}</b> · 비워 두면 &lsquo;{defaultName}&rsquo;</span>
        </div>
        <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={ownerName.trim() === ownerSaved || busy || ownerLabel.isLoading} onClick={saveOwnerName}>
          표시 이름 저장
        </button>
        <div className="memo white small">
          직원 이름 앞에 붙는 말(&lsquo;팀장&rsquo;·&lsquo;데스크&rsquo;)이나 &lsquo;보존과 원장&rsquo; 같은 표시 이름은 직원 명부 → 직원 상세 화면의 &lsquo;메신저 표시&rsquo;에서 정합니다.
          데스크 계정이 있는 직원은 따로 정하지 않으면 &lsquo;데스크&rsquo;가 붙습니다. 바꾼 내용은 접속 기록에 남습니다.
        </div>
        {error && <div className="memo">{error}</div>}
      </section>
    </>
  );
}
