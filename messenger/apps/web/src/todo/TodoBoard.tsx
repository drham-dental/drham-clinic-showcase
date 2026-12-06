// 오른쪽 할 일 판 (Concept 19.5, 원장님 2026-10-31 20:33): 탭 없이 한 화면에
//   ① 전체 할 일·공지(고정 공지 + '전체'로 보낸 할 일)  ② 내 자리 할 일(이 기기 역할 것만 + 보내기 줄)  ③ 원장 동선(모든 PC 같은 목록).
// 원칙: 누르는 횟수 최소, 2m 거리에서 읽히는 큰 글씨, 새 항목은 주황 강조, 중요한 것은 탭·스크롤 뒤에 두지 않음.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../chat/api';
import { noticeApi, type Notice } from '../notice/api';
import { HoldStrip, useHolds } from '../hold/ChairHold';
import { addTarget, type BoardStaff, doctorLabel, fetchKioskBoard, isSecond, isToday, twoDocState } from './twoDoc';
import { PATIENT_NAME_MAX, RECEPTION_KINDS, TARGETS, TODO_TEXT_MAX, todoApi, type Assistant, type Chip, type ReceptionItem, type RoundItem, type SentTask, type PcKind, type TaskLists, type Target, type WorkflowItem } from './api';
import { doneLabel } from './done-label';
import { RESYNC_EVENT, TODO_EVENT } from '../live';
import { APPT_SEARCH_MIN, appointmentTaken, filterAppointments, loadTodayAppointments, type ApptLoad, type TodayAppt } from './today-appointments';
export const PHRASE_LEVELS = 3;
const LONG_PRESS_MS = 600;
const SEEN_KEY = 'messenger.todo.seen';
/** → 다른 원장 뒤 되돌리기 토스트 (원장님 2026-10-31 21:04) */
export const UNDO_MS = 5_000;
const PRIMARY_LABEL = '대표원장';

const errText = (e: unknown) => (e instanceof ApiError ? e.message : '잠시 후 다시 시도해 주세요.');

/** 열 때, 다시 보일 때, 할 일 변경, 소켓이 다시 붙었을 때 한 번씩 */
function useWhenChanged(load: () => Promise<void>) {
  useEffect(() => {
    void load();
    const onVis = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const on = () => void load();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener(TODO_EVENT, on);
    window.addEventListener(RESYNC_EVENT, on);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener(TODO_EVENT, on);
      window.removeEventListener(RESYNC_EVENT, on);
    };
  }, [load]);
}

/** 이 기기에서 이미 본 할 일 id (새 표시용, 기기 안에만 저장) */
function useSeen() {
  const [seen, setSeen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as string[]);
    } catch {
      return new Set();
    }
  });
  const mark = useCallback((id: string) => {
    setSeen((s) => {
      const n = new Set(s).add(id);
      try {
        localStorage.setItem(SEEN_KEY, JSON.stringify([...n].slice(-300)));
      } catch {
        /* 저장 못 해도 화면은 동작 */
      }
      return n;
    });
  }, []);
  return { seen, mark };
}

/** 할 일 칸: 위 전체 할 일·공지, 아래 내 자리 할 일(+보내기 줄) */
export function TaskPanel() {
  return (
    <div className="board__col">
      <TaskSections />
    </div>
  );
}

/** 할 일 + 동선 두 칸(시험·예전 배치용). 첫 화면 배치는 Home 의 PC 종류별 배치를 쓴다. */
export function TodoBoard({ isOwner, kind }: { isOwner: boolean; kind?: PcKind }) {
  return (
    <div className={`board ${isOwner ? 'board--owner' : ''}`}>
      <TaskPanel />
      <Rounds isOwner={isOwner} {...(kind ? { kind } : {})} />
    </div>
  );
}

function Count({ n, fresh, label }: { n: number; fresh?: boolean; label?: string }) {
  if (n <= 0) return null;
  return <span className={`cnt ${fresh ? 'cnt--new' : ''}`}>{label ? `${n} ${label}` : n}</span>;
}

function hhmm(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' }).format(d);
}

function ChainPanel({ task, mine, memo, memoOn, onMemo, onMemoToggle, onAdvance, onClose }: {
  task: SentTask; mine: boolean; memo: string; memoOn: boolean;
  onMemo: (v: string) => void; onMemoToggle: () => void; onAdvance: () => void; onClose: () => void;
}) {
  const steps = task.chain?.steps ?? [];
  return (
    <aside className="chain-panel" aria-label="할 일 단계">
      <button type="button" className="link chain-panel__close" onClick={onClose}>닫기</button>
      <h3 className="chain-title">{task.text}</h3>
      {steps.length === 0 && <p className="chain-meta">{task.from}이 요청{task.createdAt ? ` · ${hhmm(task.createdAt)}` : ''}</p>}
      <ol className="chain-tl">
        {steps.map((s) => (
          <li key={s.position}>
            <span className={`chain-dot ${s.state === 'now' ? 'chain-dot--now' : s.state === 'done' ? 'chain-dot--done' : ''}`} />
            <div>
              <p className="chain-tl__who">{s.who} · {s.title}</p>
              {s.at && <p className="chain-meta">{hhmm(s.at)}{s.by ? ` · ${s.by}` : ''}</p>}
              {s.note && <p className="chain-meta">{s.note}</p>}
              {s.state === 'now' && mine && (
                <div className="chain-tl__act">
                  <button type="button" className="chain-done-btn" onClick={onAdvance}>✓ {s.title} 완료</button>
                  <button type="button" className="link" onClick={onMemoToggle}>메모 남기기</button>
                  {memoOn && <textarea aria-label="메모" maxLength={60} value={memo} onChange={(e) => onMemo(e.target.value)} />}
                </div>
              )}
              {s.state === 'wait' && <p className="chain-meta">대기</p>}
            </div>
          </li>
        ))}
      </ol>
      {!task.chain && mine && !task.done && (
        <button type="button" className="chain-done-btn" onClick={onAdvance}>✓ 완료</button>
      )}
    </aside>
  );
}

function TaskSections() {
  const [data, setData] = useState<TaskLists | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [follow, setFollow] = useState<{ id: string; title: string; target: Target; workflow: boolean } | null>(null);
  const [openTrail, setOpenTrail] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [memo, setMemo] = useState('');
  const [memoOn, setMemoOn] = useState(false);
  const { seen, mark } = useSeen();
  const NEXT_MS = 12_000;

  const load = useCallback(async () => {
    try {
      const [t, n] = await Promise.all([todoApi.tasks(), noticeApi.list().catch(() => null)]);
      setData(t);
      if (n) setNotices(n.notices.filter((x) => x.pinned && !x.archivedAt));
    } catch {
      /* 다음 주기에 다시 */
    }
  }, []);
  useWhenChanged(load);

  const finish = useCallback(async (id: string, next: { title: string; target: Target } | null | undefined) => {
    setError(null);
    try {
      await todoApi.taskDone(id, true, next);
      setFollow(null);
      await load();
    } catch (e) {
      setError(errText(e));
    }
  }, [load]);
  useEffect(() => {
    if (!follow) return;
    const t = setTimeout(() => void finish(follow.id, follow.workflow ? undefined : null), NEXT_MS);
    return () => clearTimeout(t);
  }, [follow, finish]);

  const advance = async (t: SentTask, note?: string) => {
    setError(null);
    mark(t.id);
    try {
      if (note) await todoApi.taskDone(t.id, !t.done, null, note);
      else await todoApi.taskDone(t.id, !t.done);
      setMemo('');
      setMemoOn(false);
      await load();
    } catch (e) {
      setError(errText(e));
    }
  };

  const toggle = async (t: SentTask) => {
    setError(null);
    mark(t.id);
    if (t.chain) {
      if (!t.done && t.target !== data?.me && t.target !== '전체') return;
      await advance(t);
      return;
    }
    if (!t.done && follow?.id !== t.id) {
      const suggested = t.step?.next;
      const role = (TARGETS as readonly string[]).includes(t.fromRole ?? '') ? (t.fromRole as Target) : t.target;
      setFollow({ id: t.id, title: suggested?.title ?? '', target: suggested?.target ?? role, workflow: !!suggested });
      return;
    }
    if (follow?.id === t.id) {
      setFollow(null);
      return;
    }
    try {
      await todoApi.taskDone(t.id, false);
      await load();
    } catch (e) {
      setError(errText(e));
    }
  };

  const remove = async (id: string) => {
    setError(null);
    try {
      await todoApi.removeTask(id);
      await load();
    } catch (e) {
      setError(errText(e));
    }
  };

  const saveText = async (id: string, text: string) => {
    setError(null);
    try {
      await todoApi.setTaskText(id, text);
      await load();
    } catch (e) {
      setError(errText(e));
    }
  };

  const isNew = (t: SentTask) => !t.done && !seen.has(t.id);
  const all = data?.all ?? [];
  const received = data?.received ?? [];
  const me = data?.me;
  const pool = new Map<string, SentTask>();
  for (const t of [...received, ...(data?.sent ?? [])]) if (t.target !== '전체') pool.set(t.id, t);
  const cards = [...pool.values()];
  const mineTurn = cards.filter((t) => !t.done && (t.target === me || t.target === '전체'));
  const otherTurn = cards.filter((t) => !t.done && t.target !== me && t.target !== '전체');
  const finished = cards.filter((t) => t.done);
  const openTask = cards.find((t) => t.id === openId) ?? null;

  const manage = (t: SentTask) => (
    t.canManage ? (
      <button type="button" className="link task-del__x" aria-label={`지우기: ${t.text}`} onClick={(e) => { e.stopPropagation(); void remove(t.id); }}>×</button>
    ) : null
  );

  const row = (t: SentTask, _mine: boolean) => {
    const checking = follow?.id === t.id;
    const shown = t.done || checking ? doneLabel(t.text) : t.text;
    return (
      <li key={t.id} className={`it ${t.done || checking ? 'it--done' : ''} ${isNew(t) ? 'it--new' : ''}`}>
        <button type="button" className="ck" aria-label={`${t.done ? '되돌리기' : '완료'}: ${t.text}`} onClick={() => void toggle(t)}>
          {t.done || checking ? '✓' : ''}
        </button>
        {isNew(t) && <span className="nw">새</span>}
        {t.step && <span className="step">{t.step.position}/{t.step.total}</span>}
        <span className="tx">{shown}</span>
        <span className="who">{t.done ? `완료 · ${t.doneBy ?? ''}` : t.from}</span>
        {t.trail && <button type="button" className="link" onClick={() => setOpenTrail(openTrail === t.id ? null : t.id)}>진행</button>}
        {manage(t)}
        {openTrail === t.id && t.trail && <p className="trail">{t.trail}</p>}
        {checking && !t.chain && (
          <form className="next" onSubmit={(e) => { e.preventDefault(); if (!follow.title.trim()) return; void finish(t.id, { title: follow.title.trim(), target: follow.target }); }}>
            <span className="hint">다음 할 일</span>
            <select aria-label="다음 받는 자리" value={follow.target} onChange={(e) => setFollow({ ...follow, target: e.target.value as Target })}>
              {TARGETS.filter((x) => x !== '전체').map((x) => <option key={x}>{x}</option>)}
            </select>
            <input aria-label="다음 할 일" value={follow.title} maxLength={TODO_TEXT_MAX} onChange={(e) => setFollow({ ...follow, title: e.target.value })} placeholder="이어서 보낼 말" />
            <button type="submit">보내기</button>
            <button type="button" aria-label="다음 할 일 닫기" onClick={() => void finish(t.id, null)}>×</button>
          </form>
        )}
      </li>
    );
  };

  const card = (t: SentTask, mine: boolean) => {
    const checking = !t.chain && follow?.id === t.id;
    const shown = !t.chain && (t.done || checking) ? doneLabel(t.text) : t.text;
    const now = t.chain?.steps.find((s) => s.state === 'now');
    const when = hhmm(t.createdAt);
    const dim = !!t.chain && !t.done && !mine;
    return (
      <li key={t.id} className={`it chain-card ${t.done ? 'it--done' : ''} ${checking ? 'it--done' : ''} ${isNew(t) ? 'it--new' : ''} ${dim ? 'chain-card--dim' : ''} ${openId === t.id ? 'chain-card--open' : ''}`}>
        <button type="button" className="ck" disabled={dim} aria-label={`${t.done ? '되돌리기' : '완료'}: ${t.text}`} onClick={() => void toggle(t)}>
          {t.done || checking ? '✓' : ''}
        </button>
        <div className="chain-card__main" onClick={() => { setOpenId(t.id); setMemo(''); setMemoOn(false); }}>
          <span className="chain-top">
            <span className="chain-title">{shown}</span>
            {mine && now && <span className="chain-chip">내 차례 · {now.title}</span>}
          </span>
          {t.chain && (
            <span className="chain-steps">
              {t.chain.steps.map((s, i) => (
                <span key={s.position}>
                  {i > 0 && <span className="chain-sep"> › </span>}
                  <span className={`chain-step chain-step--${s.state}`}>{s.state === 'done' ? `${s.title} ✓` : s.title}</span>
                </span>
              ))}
            </span>
          )}
          <span className="chain-meta">{t.from}이 요청{when ? ` · ${when}` : ''}</span>
          {t.done && <span className="who who--ok">✓ 완료 · {t.doneBy ?? ''}</span>}
        </div>
        {manage(t)}
        {checking && follow && (
          <form className="next" onSubmit={(e) => { e.preventDefault(); if (!follow.title.trim()) return; void finish(t.id, { title: follow.title.trim(), target: follow.target }); }}>
            <span className="hint">다음 할 일</span>
            <select aria-label="다음 받는 자리" value={follow.target} onChange={(e) => setFollow({ ...follow, target: e.target.value as Target })}>
              {TARGETS.filter((x) => x !== '전체').map((x) => <option key={x}>{x}</option>)}
            </select>
            <input aria-label="다음 할 일" value={follow.title} maxLength={TODO_TEXT_MAX} onChange={(e) => setFollow({ ...follow, title: e.target.value })} placeholder="이어서 보낼 말" />
            <button type="submit">보내기</button>
            <button type="button" aria-label="다음 할 일 닫기" onClick={() => void finish(t.id, null)}>×</button>
          </form>
        )}
      </li>
    );
  };

  return (
    <>
      <section className="sec sec--all" aria-label="전체 할 일·공지">
        <h2 className="sec__h">
          📢 전체 할 일·공지 <Count n={all.filter(isNew).length} fresh label="새" />
          <small>모든 자리</small>
        </h2>
        <ul className="list">
          {notices.map((n) => (
            <li key={n.id} className="it it--notice">
              <span aria-hidden>📌</span>
              <span className="tx">{n.title}</span>
              <span className="who">공지</span>
            </li>
          ))}
          {all.map((t) => row(t, false))}
          {data && all.length === 0 && notices.length === 0 && <li className="empty">전체 할 일이 없습니다.</li>}
        </ul>
      </section>
      <section className="sec sec--mine" aria-label="내 자리 할 일">
        <h2 className="sec__h">
          🙋 {me ?? ''} 할 일 <Count n={mineTurn.filter((t) => !t.done).length} fresh={mineTurn.some(isNew)} />
        </h2>
        <div className="chain-layout">
          <div className="chain-layout__list">
            <h3 className="turn-h">내 차례 {mineTurn.length}</h3>
            <ul className="list">
              {mineTurn.map((t) => card(t, true))}
              {data && mineTurn.length === 0 && <li className="empty">내 차례가 없습니다.</li>}
            </ul>
            <h3 className="turn-h">다른 사람 차례 {otherTurn.length}</h3>
            <ul className="list">
              {otherTurn.map((t) => card(t, false))}
              {data && otherTurn.length === 0 && <li className="empty">다른 사람 차례가 없습니다.</li>}
            </ul>
            {finished.length > 0 && (
              <>
                <h3 className="turn-h">완료 {finished.length}</h3>
                <ul className="list">{finished.map((t) => card(t, false))}</ul>
              </>
            )}
            {data && cards.length === 0 && <p className="empty">할 일이 없습니다.</p>}
          </div>
          {openTask && (
            <ChainPanel
              task={openTask}
              mine={openTask.target === me || openTask.target === '전체'}
              memo={memo}
              memoOn={memoOn}
              onMemo={setMemo}
              onMemoToggle={() => setMemoOn((v) => !v)}
              onAdvance={() => void advance(openTask, memo)}
              onClose={() => setOpenId(null)}
            />
          )}
        </div>
        {me && <SendBar me={me} onSent={load} onError={setError} />}
        {error && <p className="err" role="alert">{error}</p>}
      </section>
    </>
  );
}

/** 할 일 글: 보낸 자리·원장은 눌러서 고침(Enter 저장, Esc 취소) */
function TaskText({ text, canEdit, onSave }: { text: string; canEdit: boolean; onSave: (text: string) => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  if (edit !== null && canEdit) {
    const finish = (save: boolean) => {
      setEdit(null);
      if (save && edit.trim() && edit.trim() !== text) onSave(edit);
    };
    return (
      <span className="tx tx--edit">
        <input
          aria-label={`할 일 고치기: ${text}`}
          value={edit}
          maxLength={TODO_TEXT_MAX}
          autoFocus
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            if (e.key === 'Escape') { e.preventDefault(); finish(false); }
          }}
          onBlur={() => finish(true)}
        />
      </span>
    );
  }
  if (!canEdit) return <span className="tx">{text}</span>;
  return (
    <button type="button" className="tx tx--btn" title="눌러서 고치기" aria-label={`할 일 고치기: ${text}`} onClick={(e) => { e.stopPropagation(); setEdit(text); }}>
      {text}
    </button>
  );
}

/** 보내기: 받을 곳 칩 1번 + 글 + Enter. 기본 받을 곳은 '전체'가 아닌 첫 다른 역할(데스크 → 원장) */
function SendBar({ me, onSent, onError }: { me: Target; onSent: () => Promise<void>; onError: (e: string | null) => void }) {
  const targets = TARGETS.filter((t) => t !== me);
  const [target, setTarget] = useState<Target>(targets.find((t) => t !== '전체') ?? '전체');
  const [text, setText] = useState('');
  const [flows, setFlows] = useState<WorkflowItem[]>([]);
  const [flow, setFlow] = useState<string | null>(null);
  useEffect(() => {
    todoApi.workflows().then((r) => setFlows(r.available ? r.items : []), () => setFlows([]));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    onError(null);
    if (!flow && !text.trim()) return onError('할 일을 적어 주세요.');
    try {
      await todoApi.send(target, text, flow ?? undefined);
      setText('');
      setFlow(null);
      await onSent();
    } catch (err) {
      onError(errText(err));
    }
  };
  return (
    <form className="bar" onSubmit={(e) => void submit(e)}>
      <div className="chips" role="radiogroup" aria-label="받을 곳">
        <span className="hint">보내기</span>
        {targets.map((t) => (
          <button key={t} type="button" role="radio" aria-checked={target === t && !flow} className={`chip ${target === t && !flow ? 'chip--on' : ''}`} onClick={() => { setFlow(null); setTarget(t); }}>
            {t}
          </button>
        ))}
      </div>
      {flows.length > 0 && (
        <div className="chips" aria-label="연결 할 일">
          <span className="hint">연결 할 일</span>
          {flows.map((f) => (
            <button key={f.key} type="button" className={`chip chip--flow ${flow === f.key ? 'chip--on' : ''}`} onClick={() => setFlow(flow === f.key ? null : f.key)}>{f.name}</button>
          ))}
        </div>
      )}
      <div className="inrow">
        <input aria-label="보낼 할 일" placeholder={`${target}에게 — 짧게 적고 Enter`} value={text} maxLength={TODO_TEXT_MAX} onChange={(e) => setText(e.target.value)} />
        <button type="submit">보내기 ↵</button>
      </div>
    </form>
  );
}

type Undo = { id: string; doctor: string | null; index: number; to: string } | { reception: string; name: string; chair: string } | { home: string; name: string };

/** 원장 동선. 2번째 원장이 오늘 출근한 날만 두 칸(twoDocState) — onSplit 으로 바깥(데스크 넓은 칸)에 알린다 */
/** kind: 이 PC 종류 — 진료실·체어·원장·데스크는 접수 대기를 보고 배정, 데스크만 접수 입력. 기공사·모름은 접수 없음 */
export function Rounds({ isOwner, onSplit, kind }: { isOwner: boolean; onSplit?: (split: boolean) => void; kind?: PcKind }) {
  const showReception = !!kind && RECEPTION_KINDS.includes(kind);
  const isDesk = kind === '데스크';
  // 체어 PC 는 화면 전체 안내가 따로 있다 — 동선 위 표는 다른 PC 에서
  const hold = useHolds();
  const heldChairs = new Set(hold.holds.map((h) => h.chair));
  const [waiting, setWaiting] = useState<ReceptionItem[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [pName, setPName] = useState('');
  const [pChart, setPChart] = useState('');
  const [pNote, setPNote] = useState('');
  const [appts, setAppts] = useState<ApptLoad>({ kind: 'hidden' });
  const [apptQ, setApptQ] = useState('');
  const [sessionCharts, setSessionCharts] = useState<Set<string>>(() => new Set());
  /** 말 버튼이 어느 칸에 붙을지(데스크 접수 메모 칸에 초점이면 메모로) */
  const [chipTo, setChipTo] = useState<'round' | 'note'>('round');
  const noteInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<RoundItem[]>([]);
  const [conf, setConf] = useState<{ secondId: string | null; chairDefault: Record<string, string>; myDoctor: string | null }>({ secondId: null, chairDefault: {}, myDoctor: null });
  const [board, setBoard] = useState<BoardStaff[] | null>(null);
  /** '추가할 곳' 칩으로 직접 고른 원장(undefined = 기본값) — 한 번 추가하면 기본값으로 */
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [moved, setMoved] = useState<Set<string>>(new Set());
  const [undo, setUndo] = useState<Undo | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [chips, setChips] = useState<Chip[]>([]);
  const [chair, setChair] = useState<string | null>(null);
  /** 체어 PC 는 동선 추가 체어 기본값 = 자기 체어(기기 위치, 원장님 2026-11-02 19:18) */
  const ownChair = kind === '체어' ? hold.myChair : null;
  useEffect(() => {
    if (ownChair) setChair((c) => c ?? ownChair);
  }, [ownChair]);
  const [text, setText] = useState('');
  /** 연관 문구: 지금까지 누른 말(최대 3) / 그 뒤에 올 말(없으면 null = 자주 쓰는 말) */
  const [seq, setSeq] = useState<string[]>([]);
  const [next, setNext] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const loadConf = useCallback(async () => {
    try {
      const r = await todoApi.settings();
      setConf({ secondId: r.settings.secondDoctorStaffId ?? null, chairDefault: r.settings.chairDefaultDoctor ?? {}, myDoctor: r.myDoctor ?? null });
    } catch {
      /* 한 칸으로 */
    }
  }, []);
  useEffect(() => void loadConf(), [loadConf]);
  const load = useCallback(async () => {
    try {
      const [r, c] = await Promise.all([todoApi.rounds(), todoApi.chips()]);
      setItems(r);
      setChips(c);
      if (showReception) {
        const w = await todoApi.reception().catch(() => null);
        setWaiting(w?.available ? w.items : null);
      }
    } catch {
      /* 다음 주기에 다시 */
    }
    if (isDesk) setAppts(await loadTodayAppointments());
  }, [showReception, isDesk]);
  useWhenChanged(load);
  // 출근 여부: 포털 출퇴근판(GET /api/kiosk/board). 2번째 원장이 설정된 때만 읽는다
  const loadBoard = useCallback(async () => {
    if (!conf.secondId) return;
    try {
      setBoard(await fetchKioskBoard());
    } catch {
      setBoard(null);
    }
  }, [conf.secondId]);
  useWhenChanged(loadBoard);
  useEffect(() => () => void (undoTimer.current && clearTimeout(undoTimer.current)), []);

  const two = twoDocState({ secondId: conf.secondId, board, items, now: Date.now() });
  useEffect(() => onSplit?.(two.split), [two.split, onSplit]);
  const target = addTarget({ picked, chair, chairDefault: conf.chairDefault, myDoctor: conf.myDoctor, two });
  const secondLabel = two.split ? doctorLabel(two.secondName, '2번째 원장') : '';

  const run = async (f: () => Promise<RoundItem[] | void>) => {
    setError(null);
    try {
      const r = await f();
      if (r) setItems(r);
    } catch (e) {
      setError(errText(e));
    }
  };

  const open = items.filter((i) => !i.done);
  const done = items.filter((i) => i.done);
  const secondId = two.split ? two.secondId : null;
  const cols = two.split
    ? [
        { doctor: null as string | null, name: PRIMARY_LABEL, open: open.filter((i) => !isSecond(i, secondId)), done: done.filter((i) => !isSecond(i, secondId)) },
        { doctor: secondId, name: secondLabel, open: open.filter((i) => isSecond(i, secondId)), done: done.filter((i) => isSecond(i, secondId)) },
      ]
    : [{ doctor: null as string | null, name: PRIMARY_LABEL, open, done }];

  const moveToOther = async (it: RoundItem, from: (typeof cols)[number], index: number) => {
    const to = from.doctor === null ? secondId : null;
    const toName = to === null ? PRIMARY_LABEL : secondLabel;
    await run(async () => {
      const r = await todoApi.toDoctor(it.id, to);
      setMoved((m) => new Set(m).add(it.id));
      showUndo({ id: it.id, doctor: from.doctor, index, to: toName });
      return r;
    });
  };
  const showUndo = (u: Undo) => {
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(u);
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  };
  const undoMove = async () => {
    if (!undo) return;
    const u = undo;
    setUndo(null);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    if ('home' in u) {
      await run(() => todoApi.home(u.home, false));
      return;
    }
    if ('reception' in u) {
      await run(async () => {
        await todoApi.unassign(u.reception);
        await load();
      });
      return;
    }
    setMoved((m) => { const n = new Set(m); n.delete(u.id); return n; });
    await run(() => todoApi.toDoctor(u.id, u.doctor, u.index));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return setError('진료 내용을 적거나 아래 말 버튼을 눌러 주세요.');
    await run(async () => {
      await todoApi.addRound(chair, text.trim(), target);
      setText('');
      setChair(ownChair);
      setPicked(undefined);
      resetPhrase();
      await load();
    });
  };

  const resetPhrase = () => {
    setSeq([]);
    setNext(null);
  };
  const word = (w: string) => {
    const join = (t: string) => (t.trim() ? `${t.trimEnd()} ${w}` : w);
    if (chipTo === 'note') {
      setPNote(join);
      noteInput.current?.focus();
    } else {
      setText(join);
      input.current?.focus();
    }
    const s = [...seq, w];
    if (s.length >= PHRASE_LEVELS) return resetPhrase();
    setSeq(s);
    void todoApi
      .next(s)
      .then((r) => setNext(r.level === 1 ? null : r.words))
      .catch(() => setNext(null));
  };
  const removeChip = (w: string) => void todoApi.removeChip(w).then((c) => { setChips(c); setNext((n) => n?.filter((x) => x !== w) ?? null); }).catch((e) => setError(errText(e)));
  const chairChips = chips.filter((c) => c.kind === 'chair');
  const top = chips.filter((c) => c.kind === 'word').map((c) => c.label);
  const wordChips = next ?? top;

  const fillAppt = (a: TodayAppt) => {
    setPName(Array.from(a.name.trim()).slice(0, PATIENT_NAME_MAX).join(''));
    setPChart(a.chartNo.trim());
    setPNote(Array.from(a.memo.trim()).slice(0, TODO_TEXT_MAX).join(''));
    setError(null);
    nameInput.current?.focus();
  };
  const takenCharts = new Set(sessionCharts);
  const takenNames = new Set<string>();
  for (const w of waiting ?? []) {
    takenNames.add(w.patientName.trim());
    if (w.chartNo) takenCharts.add(w.chartNo.trim());
  }
  for (const it of items) {
    if (it.patientName) takenNames.add(it.patientName.trim());
    if (it.chartNo) takenCharts.add(it.chartNo.trim());
  }
  const apptItems = appts.kind === 'list' ? filterAppointments(appts.items, apptQ) : [];

  // 접수: 이름 + Tab + 메모 + Enter. 이름 칸은 말 버튼·연관 문구(todoApi.next)와 연결하지 않는다
  const addReception = async (e: FormEvent) => {
    e.preventDefault();
    if (!pName.trim()) {
      nameInput.current?.focus();
      return setError('환자 이름을 적어 주세요.');
    }
    await run(async () => {
      const chart = pChart.trim();
      await todoApi.addReception(pName.trim(), pNote.trim());
      if (chart) setSessionCharts((s) => new Set(s).add(chart));
      setPName('');
      setPChart('');
      setPNote('');
      resetPhrase();
      setChipTo('round');
      nameInput.current?.focus();
      await load();
    });
  };
  // 2탭: 환자 카드 → 체어. 체어 기본 원장(2인 진료일만)
  /** 환자 → 체어 → 담당 어시(재직 직원 전원, 출근한 사람 먼저·나머지는 흐리게, 뺄 사람 제외). 고르거나 건너뛰면 배정 */
  const [pend, setPend] = useState<{ p: ReceptionItem; c: string } | null>(null);
  const [staff, setStaff] = useState<(Assistant & { on: boolean })[] | null>(null);
  const pickChair = (p: ReceptionItem, c: string) => {
    setPend({ p, c });
    void loadStaff();
  };
  const loadStaff = async () => {
    const r = await todoApi.assistants().catch(() => null);
    const out = new Set([...(r?.exclude ?? []), ...(conf.secondId ? [conf.secondId] : [])]);
    try {
      const b = await fetchKioskBoard();
      const now = Date.now();
      setStaff(assistantList(b, out, now));
    } catch {
      setStaff([]);
    }
  };
  const assign = async (p: ReceptionItem, c: string, assistant: Assistant | null = null) => {
    setPend(null);
    const byChair = conf.chairDefault[c];
    const doctor = addTarget({ picked: byChair === undefined || byChair === 'owner' ? null : byChair, chair: c, chairDefault: conf.chairDefault, myDoctor: null, two });
    setSel(null);
    setError(null);
    setWaiting((w) => w?.filter((x) => x.id !== p.id) ?? w);
    try {
      await todoApi.assign(p.id, c, doctor, assistant);
      showUndo({ reception: p.id, name: p.patientName, chair: c });
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? `${p.patientName} 님은 이미 다른 PC 에서 배정되었습니다.` : errText(e));
    }
    await load();
  };
  useEffect(() => {
    if (!sel) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (setSel(null), setPend(null));
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [sel]);
  const [drag, setDrag] = useState<string | null>(null);
  // 대기 사유 고르기(기본 + 직접 적어 배운 사유)
  const [waitFor, setWaitFor] = useState<string | null>(null);
  const [reasons, setReasons] = useState<{ list: string[]; defaults: string[] } | null>(null);
  const loadReasons = async () => {
    const r = await todoApi.waitReasons().catch(() => null);
    if (r) setReasons({ list: r.reasons, defaults: r.defaults });
  };
  const openWait = (id: string) => {
    setWaitFor((w) => (w === id ? null : id));
    void loadReasons();
  };

  return (
    <section className="sec sec--rounds" aria-label="원장 동선">
      <h2 className="sec__h">
        🦷 원장 동선 <Count n={open.length} label="남음" />
        <small>자정에 지워짐</small>
      </h2>
      {kind !== '체어' && <HoldStrip holds={hold.holds} now={hold.now} canSet={hold.canSet} onChange={hold.setHolds} />}
      {showReception && waiting && (
        <div className="rcp" aria-label="접수 대기">
          <div className="rcp__h">⏳ 접수 대기 <Count n={waiting.length} label="명" /> {sel && <small>체어를 누르면 배정 · 다시 누르거나 Esc 로 취소</small>}</div>
          {isDesk && appts.kind === 'down' && <p className="appt-down" role="status">덴트웹 서버 꺼짐</p>}
          {isDesk && appts.kind === 'list' && appts.items.length > 0 && (
            <div className="appt" aria-label="오늘 예약">
              {appts.items.length >= APPT_SEARCH_MIN && (
                <input className="appt__find" aria-label="예약 찾기" placeholder="찾기" autoComplete="off" value={apptQ} onChange={(e) => setApptQ(e.target.value)} />
              )}
              <ul className="appt__list">
                {apptItems.map((a) => {
                  const done = appointmentTaken(a, takenCharts, takenNames);
                  return (
                    <li key={a.apptId}>
                      <button type="button" className={`appt__row ${done ? 'appt__row--done' : ''}`} disabled={done} onClick={() => fillAppt(a)}>
                        <span className="appt__time">{a.time}</span>
                        <b>{a.name}</b>
                        <span className="appt__chart">{a.chartNo}</span>
                        <span className="appt__memo">{a.memo}</span>
                        {done && <span className="appt__done">접수됨</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {isDesk && (
            <form className="rcp__in" onSubmit={(e) => void addReception(e)}>
              <input ref={nameInput} aria-label="환자 이름" placeholder="이름 (Tab)" autoComplete="off" value={pName} maxLength={PATIENT_NAME_MAX} onChange={(e) => setPName(e.target.value)} onFocus={() => setChipTo('round')} />
              <input className="rcp__chart" aria-label="차트번호" placeholder="차트" autoComplete="off" value={pChart} maxLength={16} onChange={(e) => setPChart(e.target.value)} />
              <input ref={noteInput} aria-label="접수 메모" placeholder="짧은 메모 (Enter 로 접수)" autoComplete="off" value={pNote} maxLength={TODO_TEXT_MAX} onChange={(e) => setPNote(e.target.value)} onFocus={() => setChipTo('note')} />
              <button type="submit">접수 ↵</button>
            </form>
          )}
          <ul className="rcp__list">
            {waiting.map((p) => (
              <li key={p.id} className={`rcp__card ${sel === p.id ? 'rcp__card--on' : ''}`}>
                <button type="button" aria-pressed={sel === p.id} className="rcp__who" onClick={() => { setPend(null); setSel(sel === p.id ? null : p.id); }}>
                  <b>{p.patientName}</b>
                  {p.note && <span> · {p.note}</span>}
                </button>
              </li>
            ))}
            {waiting.length === 0 && <li className="empty">대기 없음</li>}
          </ul>
          {sel && !pend && (
            <div className="chips rcp__chairs" aria-label="배정할 체어">
              {chairChips.map((c) => (
                <button key={c.label} type="button" className="chip chip--chair" onClick={() => { const p = waiting.find((x) => x.id === sel); if (p) pickChair(p, c.label); }}>
                  {c.label}
                </button>
              ))}
            </div>
          )}
          {pend && (
            <div className="chips rcp__staff" aria-label="담당 어시">
              <span className="dsel__l">{pend.p.patientName} → {pend.c} · 담당 어시</span>
              {staff === null && <span className="muted">불러오는 중…</span>}
              {staff?.map((a) => (
                <button key={a.staffId} type="button" className={a.on ? 'chip chip--staff' : 'chip chip--staff chip--off'} title={a.on ? undefined : '출근 전'} onClick={() => void assign(pend.p, pend.c, { staffId: a.staffId, name: a.name })}>{a.name}</button>
              ))}
              {staff?.length === 0 && <span className="muted">직원 목록 없음</span>}
              <button type="button" className="chip chip--skip" onClick={() => void assign(pend.p, pend.c, null)}>건너뛰기</button>
            </div>
          )}
        </div>
      )}
      <div className={two.split ? 'two' : undefined}>
        {cols.map((col) => {
          const isSnd = col.doctor !== null;
          const other = isSnd ? PRIMARY_LABEL : secondLabel;
          return (
            <div key={col.doctor ?? 'primary'} className={two.split ? `dc ${isSnd ? 'snd' : ''}` : undefined} aria-label={two.split ? `${col.name} 동선` : undefined}>
              {two.split && (
                <div className="dh">
                  {col.name} <Count n={col.open.length} label="남음" />
                  {isSnd && two.split && two.clockedOut && <small className="dh__out">퇴근 {two.clockedOut}</small>}
                </div>
              )}
              <ol className="list" aria-label={two.split ? `${col.name} 동선 순서` : '원장 동선 순서'}>
                {col.open.map((it, i) => (
                  <li
                    key={it.id}
                    className={`it it--round ${i === 0 ? 'it--now' : ''} ${moved.has(it.id) ? 'moved' : ''}`}
                    aria-current={i === 0 ? 'step' : undefined}
                    onDragOver={(e) => drag && e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = drag;
                      setDrag(null);
                      if (id && id !== it.id && col.open.some((x) => x.id === id)) void run(() => todoApi.move(id, i));
                    }}
                  >
                    <span className="grip" draggable aria-hidden="true" title="끌어서 순서 바꾸기" onDragStart={(e) => { setDrag(it.id); e.dataTransfer?.setData('text/plain', it.id); }} onDragEnd={() => setDrag(null)}>⠿</span>
                    {two.split && <span className="no">{i + 1}</span>}
                    <button type="button" className="ck" aria-label={`완료: ${label(it)}`} onClick={() => void run(() => todoApi.done(it.id, true))} />
                    {it.chair && <span className={`tag ${heldChairs.has(it.chair) ? 'tag--hold' : ''}`} title={heldChairs.has(it.chair) ? '진료 중·정리 금지' : undefined}>{it.chair}</span>}
                    <RoundText it={it} onSave={(t) => void run(() => todoApi.setText(it.id, t))} />
                    {it.waiting && <span className="badge badge--wait">대기중{it.waitReason && <small> · {it.waitReason}</small>}</span>}
                    {it.assistant && <span className="who" title="담당 어시">어시 {it.assistant.name}</span>}
                    <button type="button" className={`wt ${it.waiting ? 'wt--on' : ''}`} aria-label={it.waiting ? `대기 풀기: ${label(it)}` : `대기: ${label(it)}`} aria-expanded={waitFor === it.id} onClick={() => (it.waiting ? void run(() => todoApi.wait(it.id, false)) : openWait(it.id))}>
                      {it.waiting ? '대기 해제' : '대기'}
                    </button>
                    {waitFor === it.id && <WaitPicker reasons={reasons} onPick={(r) => { setWaitFor(null); void run(async () => { const x = await todoApi.wait(it.id, true, r); void loadReasons(); return x; }); }} onClose={() => setWaitFor(null)} />}
                    {two.split && (
                      <button type="button" className="to" aria-label={`${label(it)} → ${other}`} onClick={() => void moveToOther(it, col, i)}>→ {other}</button>
                    )}
                    <span className="mv">
                      <button type="button" aria-label="위로" disabled={i === 0} onClick={() => void run(() => todoApi.move(it.id, i - 1))}>▲</button>
                      <button type="button" aria-label="아래로" disabled={i === col.open.length - 1} onClick={() => void run(() => todoApi.move(it.id, i + 1))}>▼</button>
                    </span>
                    {(kind === '데스크' || kind === '원장') && (
                      <button type="button" className="link task-del__x" aria-label={`동선 지우기: ${label(it)}`} onClick={() => void run(() => todoApi.remove(it.id))}>×</button>
                    )}
                  </li>
                ))}
                {col.done.map((it) => (
                  <li key={it.id} className="it it--round it--done">
                    <button type="button" className="ck" aria-label={`되돌리기: ${label(it)}`} onClick={() => void run(() => todoApi.done(it.id, false))}>✓</button>
                    {it.chair && <span className={`tag ${heldChairs.has(it.chair) ? 'tag--hold' : ''}`} title={heldChairs.has(it.chair) ? '진료 중·정리 금지' : undefined}>{it.chair}</span>}
                    <RoundText it={it} onSave={(t) => void run(() => todoApi.setText(it.id, t))} />
                    {it.assistant && <span className="who" title="담당 어시">어시 {it.assistant.name}</span>}
                    <button type="button" className="home" aria-label={`귀가: ${label(it)}`} onClick={() => void run(async () => { const r = await todoApi.home(it.id, true); showUndo({ home: it.id, name: textOf(it) }); return r; })}>귀가</button>
                    {(kind === '데스크' || kind === '원장') && (
                      <button type="button" className="link task-del__x" aria-label={`동선 지우기: ${label(it)}`} onClick={() => void run(() => todoApi.remove(it.id))}>×</button>
                    )}
                  </li>
                ))}
                {col.open.length + col.done.length === 0 && <li className="empty">{two.split || kind !== '데스크' ? '없음' : '아래에서 체어 → 말 → Enter'}</li>}
              </ol>
            </div>
          );
        })}
      </div>
      {/* 진료실 PC 는 아래 입력칸 없음(원장님 2026-11-03) — 접수 배정·데스크 입력으로 */}
      {/* 체어 버튼·진료내용 입력은 데스크 PC 에만(0.2.3 은 진료실만 숨겨서 체어/원장으로 잡힌 방 PC 에 남음) */}
      {kind === '데스크' && (
      <form className="bar" onSubmit={(e) => void submit(e)}>
        {two.split && two.canAddSecond && (
          <div className="chips dsel" aria-label="추가할 곳">
            <span className="dsel__l">추가할 곳 →</span>
            {[{ id: null as string | null, name: PRIMARY_LABEL }, { id: two.secondId, name: secondLabel }].map((d) => (
              <button key={d.id ?? 'primary'} type="button" aria-pressed={target === d.id} className={`chip ${target === d.id ? 'chip--on' : ''}`} onClick={() => setPicked(d.id)}>
                {d.name}
              </button>
            ))}
          </div>
        )}
        <div className="chips" aria-label="체어">
          {chairChips.map((c) => (
            <button key={c.label} type="button" aria-pressed={chair === c.label} className={`chip chip--chair ${chair === c.label ? 'chip--on' : ''}`} onClick={() => setChair(chair === c.label ? null : c.label)}>
              {c.label}
            </button>
          ))}
        </div>
        <div className="chips" aria-label={next ? `'${seq.join(' ')}' 다음 말` : '자주 쓰는 말'}>
          {seq.length > 0 && (
            <button type="button" className="chip chip--reset" onClick={resetPhrase}>↺ 처음으로</button>
          )}
          {wordChips.map((label) => (
            <span key={label} className="chip chip--word">
              <button
                type="button"
                onClick={() => word(label)}
                onPointerDown={() => (press.current = setTimeout(() => removeChip(label), LONG_PRESS_MS))}
                onPointerUp={() => press.current && clearTimeout(press.current)}
                onPointerLeave={() => press.current && clearTimeout(press.current)}
              >
                {label}
              </button>
              <button type="button" className="chip__x" aria-label={`'${label}' 버튼 지우기`} onClick={() => removeChip(label)}>×</button>
            </span>
          ))}
        </div>
        <div className="inrow">
          {chair && <span className="tag">{chair}</span>}
          <input ref={input} aria-label="원장 동선 메모" placeholder="진료 내용 (Enter 로 추가)" value={text} maxLength={TODO_TEXT_MAX} onChange={(e) => { setText(e.target.value); if (!e.target.value.trim()) resetPhrase(); }} />
          <button type="submit">추가 ↵</button>
        </div>
      </form>
      )}
      {error && <p className="err" role="alert">{error}</p>}
      {undo && (
        <div className="toast" role="status">
          {'home' in undo ? `${undo.name} 귀가` : 'reception' in undo ? `${undo.name} → ${undo.chair} 배정` : `${undo.to} 목록 맨 아래로 옮김`}
          <button type="button" onClick={() => void undoMove()}>되돌리기</button>
        </div>
      )}
    </section>
  );
}

/** 대기 사유: 버튼 하나로 고르기, 없으면 적어서 Enter(다음부터 버튼으로). 사유 없이 '그냥 대기'도 */
function WaitPicker({ reasons, onPick, onClose }: { reasons: { list: string[]; defaults: string[] } | null; onPick: (r: string | null) => void; onClose: () => void }) {
  const [t, setT] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="waitp" role="group" aria-label="대기 사유">
      {reasons === null && <span className="muted">불러오는 중…</span>}
      {reasons?.list.map((r) => (
        <span key={r} className="chip chip--word">
          <button type="button" onClick={() => onPick(r)}>{r}</button>
        </span>
      ))}
      <form className="waitp__in" onSubmit={(e) => { e.preventDefault(); const v = t.trim(); onPick(v || null); }}>
        <input ref={ref} aria-label="대기 사유 직접 적기" placeholder="직접 적기 (Enter)" maxLength={WAIT_REASON_MAX} value={t} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onClose()} />
        <button type="submit">{t.trim() ? '대기 ↵' : '사유 없이 대기'}</button>
        <button type="button" className="waitp__x" aria-label="닫기" onClick={onClose}>×</button>
      </form>
    </div>
  );
}
const WAIT_REASON_MAX = 20;

/** 접수에서 온 줄: 이름 · 메모(메모가 없으면 이름만) */
const textOf = (it: RoundItem) => (it.patientName ? (it.text === '접수' ? it.patientName : `${it.patientName} · ${it.text}`) : it.text);
const label = (it: RoundItem) => (it.chair ? `${it.chair} ${textOf(it)}` : textOf(it));
/** 줄 내용: 누르면 그 자리에서 고침(Enter·바깥 누르면 저장, Esc 취소). 모든 PC(원장님 2026-11-04) */
function RoundText({ it, onSave }: { it: RoundItem; onSave?: (text: string) => void }) {
  const note = it.patientName && it.text === '접수' ? '' : it.text;
  const [edit, setEdit] = useState<string | null>(null);
  if (edit !== null && onSave) {
    const finish = (save: boolean) => {
      setEdit(null);
      if (save && edit.trim() !== note) onSave(edit);
    };
    return (
      <span className="tx tx--edit">
        {it.patientName && <b>{it.patientName}</b>}
        <input
          aria-label={`내용 고치기: ${it.patientName ?? it.text}`}
          value={edit}
          maxLength={TODO_TEXT_MAX}
          placeholder={it.patientName ? '진료 내용' : undefined}
          autoFocus
          onChange={(e) => setEdit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); finish(true); }
            if (e.key === 'Escape') { e.preventDefault(); finish(false); }
          }}
          onBlur={() => finish(true)}
        />
      </span>
    );
  }
  const body = it.patientName ? (
    <>
      <b>{it.patientName}</b>
      {note && ` · ${note}`}
    </>
  ) : (
    it.text
  );
  if (!onSave) return <span className="tx">{body}</span>;
  return (
    <button type="button" className="tx tx--btn" title="눌러서 내용 고치기" aria-label={`내용 고치기: ${it.patientName ?? it.text}`} onClick={() => setEdit(note)}>
      {body}
    </button>
  );
}

/** 포털 용도 → PC 종류 기본값 (서버 kindOf 와 같은 규칙) */
export const defaultKind = (purpose: string): PcKind => (purpose === 'owner' ? '원장' : purpose === 'desk' ? '데스크' : '진료실');

/** 담당 어시 목록: 뺄 사람 빼고, 오늘 출근·퇴근 전인 사람 먼저(나머지는 on=false → 흐리게) */
export function assistantList(b: BoardStaff[], out: Set<string>, now: number): (Assistant & { on: boolean })[] {
  const l = b.filter((x) => !out.has(x.id)).map((x) => ({ staffId: x.id, name: x.name, on: isToday(x.clockIn, now) && !x.clockOut }));
  return [...l.filter((x) => x.on), ...l.filter((x) => !x.on)];
}
