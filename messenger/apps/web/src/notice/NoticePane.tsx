// S6 공지(M3): 고정 공지 먼저, 카드마다 "n대 중 n대 확인"·기기별 확인 표·"확인했습니다"(기기 단위).
// 올리기·고정·내리기는 원장·데스크 개인 로그인만(서버가 canWrite 로 알려 줌 — 막는 것도 서버).
// 공지는 고치지 않는다: '바꿔 올리기'는 내용을 채운 새 공지 쓰기를 열고, 올리면 옛 공지가 함께 내려간다(replacesId).
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../chat/api';
import { newClientId } from '../chat/clientId';
import { findSensitive, SENSITIVE_LABEL, type SensitiveKind } from '../chat/sensitive';
import { noticeApi, type Notice, type NoticeAckPlace, type NoticeList } from './api';

export const TITLE_MAX = 40;
export const NOTICE_BODY_MAX = 1000;

const dateTime = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
const time = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
const chars = (s: string) => Array.from(s).length;

type Draft = { title: string; body: string; pinned: boolean; replaces: Notice | null };

export function NoticePane({
  data,
  archived,
  onShowArchived,
  onReload,
  onBack,
}: {
  data: NoticeList | null;
  archived: boolean;
  onShowArchived: (archived: boolean) => void;
  /** 목록 다시 읽기(올리기·확인 뒤) */
  onReload: () => Promise<void>;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const act = useCallback(
    async (fn: () => Promise<unknown>, fail: string) => {
      setProblem(null);
      try {
        await fn();
      } catch (e) {
        setProblem(e instanceof ApiError ? e.message : fail);
      }
      await onReload();
    },
    [onReload],
  );

  const canWrite = data?.canWrite ?? false;
  const notices = data?.notices ?? [];

  return (
    <div className="conv notice">
      <header className="conv__head">
        <button type="button" className="button button--neutral conv__back" onClick={onBack} aria-label="대화 목록으로">
          ←
        </button>
        <h1 className="chat__title">{archived ? '내린 공지' : '공지'}</h1>
        <span className="notice__head-actions">
          <button type="button" className="link" onClick={() => onShowArchived(!archived)}>
            {archived ? '게시 중인 공지 보기' : '내린 공지 보기'}
          </button>
          {canWrite && !archived && !draft && (
            <button type="button" className="button button--primary" onClick={() => setDraft({ title: '', body: '', pinned: false, replaces: null })}>
              + 새 공지
            </button>
          )}
        </span>
      </header>
      <div className="notice__list">
        {problem && (
          <p className="chat__error" role="alert">
            {problem}
          </p>
        )}
        {draft && (
          <Compose
            draft={draft}
            onCancel={() => setDraft(null)}
            onPosted={async () => {
              setDraft(null);
              await onReload();
            }}
          />
        )}
        {data === null && <p className="chat__muted">불러오는 중…</p>}
        {data && notices.length === 0 && <p className="chat__muted">{archived ? '내린 공지가 없습니다.' : '게시 중인 공지가 없습니다.'}</p>}
        {notices.map((n) => (
          <NoticeCard
            key={n.id}
            notice={n}
            canWrite={canWrite}
            onAck={() => act(() => noticeApi.ack(n.id), '확인을 기록하지 못했습니다.')}
            onPin={(pinned) => act(() => noticeApi.pin(n.id, pinned), '고정을 바꾸지 못했습니다.')}
            onArchive={() => act(() => noticeApi.archive(n.id), '공지를 내리지 못했습니다.')}
            onReplace={() => setDraft({ title: n.title, body: n.body, pinned: n.pinned, replaces: n })}
          />
        ))}
      </div>
    </div>
  );
}

function NoticeCard({
  notice: n,
  canWrite,
  onAck,
  onPin,
  onArchive,
  onReplace,
}: {
  notice: Notice;
  canWrite: boolean;
  onAck: () => Promise<void>;
  onPin: (pinned: boolean) => Promise<void>;
  onArchive: () => Promise<void>;
  onReplace: () => void;
}) {
  const [grid, setGrid] = useState<NoticeAckPlace[] | null>(null);
  const [open, setOpen] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = n.archivedAt === null;

  const loadGrid = useCallback(async () => {
    try {
      setGrid((await noticeApi.acks(n.id)).places);
    } catch {
      setGrid([]);
    }
  }, [n.id]);

  // 펼쳐 둔 표는 확인 수가 바뀌면 다시 읽는다(실시간 알림 → 목록 다시 읽기 → acks 변화)
  useEffect(() => {
    if (open) void loadGrid();
  }, [open, n.acks.acked, loadGrid]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={`notice__card ${n.pinned ? 'notice__card--pinned' : ''}`} aria-labelledby={`notice-${n.id}`}>
      <div className="notice__title-row">
        {n.pinned && <span className="notice__pin">고정</span>}
        <h2 className="notice__title" id={`notice-${n.id}`}>
          {n.title}
        </h2>
      </div>
      <p className="notice__body">{n.body}</p>
      <p className="notice__meta">
        {n.authorLabel} · {dateTime.format(new Date(n.createdAt))}
        {n.archivedAt && ` · ${dateTime.format(new Date(n.archivedAt))} 내림`}
      </p>
      <div className="notice__bar">
        <span className="notice__count">
          {n.acks.total}대 중 {n.acks.acked}대 확인
        </span>
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? '기기별 접기' : '기기별 보기'}
        </button>
        <span className="notice__spacer" />
        {live && !n.ackedHereAt && (
          <button type="button" className="button button--primary notice__ack" disabled={busy} onClick={() => void run(onAck)}>
            확인했습니다
          </button>
        )}
        {n.ackedHereAt && (
          <span className="notice__acked">
            <span className="dot dot--ok" aria-hidden /> 이 기기 확인함 {time.format(new Date(n.ackedHereAt))}
          </span>
        )}
      </div>
      {open && (
        <ul className="notice__grid" aria-label="기기별 확인">
          {grid === null && <li className="chat__muted">불러오는 중…</li>}
          {grid?.map((g) => (
            <li key={g.deviceId} className={`notice__dev ${g.ackedAt ? 'notice__dev--ok' : ''}`}>
              <span className="notice__dev-name">
                <span className={`dot ${g.ackedAt ? 'dot--ok' : ''}`} aria-hidden /> {g.location}
              </span>
              <span className="notice__dev-time">{g.ackedAt ? time.format(new Date(g.ackedAt)) : '아직'}</span>
            </li>
          ))}
        </ul>
      )}
      {canWrite && live && (
        <div className="notice__manage">
          <button type="button" className="link" disabled={busy} onClick={() => void run(() => onPin(!n.pinned))}>
            {n.pinned ? '고정 풀기' : '상단 고정'}
          </button>
          <button type="button" className="link" onClick={onReplace}>
            바꿔 올리기
          </button>
          {confirmArchive ? (
            <>
              <button type="button" className="link" disabled={busy} onClick={() => void run(onArchive)}>
                정말 내리기
              </button>
              <button type="button" className="link" onClick={() => setConfirmArchive(false)}>
                그만두기
              </button>
            </>
          ) : (
            <button type="button" className="link" onClick={() => setConfirmArchive(true)}>
              내리기
            </button>
          )}
        </div>
      )}
    </article>
  );
}

function Compose({ draft, onCancel, onPosted }: { draft: Draft; onCancel: () => void; onPosted: () => Promise<void> }) {
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState(draft.body);
  const [pinned, setPinned] = useState(draft.pinned);
  const [warning, setWarning] = useState<SensitiveKind[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const clientId = useRef(newClientId());

  const titleLen = chars(title.trim());
  const bodyLen = chars(body);
  const invalid = !title.trim() || !body.trim() || titleLen > TITLE_MAX || bodyLen > NOTICE_BODY_MAX;
  const unchanged = draft.replaces !== null && title.trim() === draft.replaces.title && body === draft.replaces.body;

  const send = async (confirm: boolean) => {
    if (invalid || sending || unchanged) return;
    if (!confirm) {
      const kinds = findSensitive(`${title}\n${body}`);
      if (kinds.length) return setWarning(kinds);
    }
    setSending(true);
    setProblem(null);
    try {
      await noticeApi.post({
        title: title.trim(),
        body,
        pinned,
        clientId: clientId.current,
        confirmSensitive: confirm,
        ...(draft.replaces ? { replacesId: draft.replaces.id } : {}),
      });
      await onPosted();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'sensitive_pattern') setWarning((e.body.kinds as SensitiveKind[]) ?? ['phone']);
      else setProblem(e instanceof ApiError ? e.message : '올리지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="notice__compose"
      aria-label={draft.replaces ? '바꿔 올리기' : '새 공지'}
      onSubmit={(e) => {
        e.preventDefault();
        void send(false);
      }}
    >
      {draft.replaces && (
        <p className="notice__replace-note">
          올리면 옛 공지 <strong>‘{draft.replaces.title}’</strong>는 내려갑니다(공지는 고치지 않고 새로 올립니다). 확인 수는 새 공지부터 다시 셉니다.
        </p>
      )}
      <label className="notice__label" htmlFor="notice-title">
        제목
      </label>
      <input
        id="notice-title"
        className="composer__input notice__title-input"
        value={title}
        placeholder="예: 11/3(월) 오후 휴진 안내"
        onChange={(e) => {
          setTitle(e.target.value);
          if (warning) setWarning(null);
        }}
      />
      <span className={`composer__count ${titleLen > TITLE_MAX ? 'composer__count--over' : ''}`}>
        {titleLen}/{TITLE_MAX}
      </span>
      <label className="notice__label" htmlFor="notice-body">
        내용
      </label>
      <textarea
        id="notice-body"
        className="composer__input"
        rows={5}
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          if (warning) setWarning(null);
        }}
      />
      {warning && (
        <div className="composer__warn" role="alert">
          <p>{warning.map((k) => SENSITIVE_LABEL[k]).join('·')}처럼 보이는 내용이 있습니다. 공지는 모든 기기에 보입니다. 그래도 올릴까요?</p>
          <div className="composer__warn-actions">
            <button type="button" className="button button--neutral" onClick={() => setWarning(null)}>
              고치기
            </button>
            <button type="button" className="button button--primary" onClick={() => void send(true)} disabled={sending}>
              그래도 올리기
            </button>
          </div>
        </div>
      )}
      {problem && <p className="chat__error">{problem}</p>}
      <div className="composer__bar">
        <label className="notice__check">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} /> 상단 고정
        </label>
        <span className={`composer__count ${bodyLen > NOTICE_BODY_MAX ? 'composer__count--over' : ''}`}>
          {bodyLen}/{NOTICE_BODY_MAX}
        </span>
        <button type="button" className="button button--neutral" onClick={onCancel}>
          취소
        </button>
        <button type="submit" className="button button--primary" disabled={invalid || sending || unchanged}>
          {draft.replaces ? '바꿔 올리기' : '게시'}
        </button>
      </div>
    </form>
  );
}
