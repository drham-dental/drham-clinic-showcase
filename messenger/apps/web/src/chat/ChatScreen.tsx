// S1 메인(M2): 왼쪽 대화 목록(맨 위 공지(M3, S6) · 채널 · 자리 대화 · 1:1), 가운데 대화, 아래 입력칸. 빠른 호출 바는 M4, 대기 패널은 M9.
// 공용 상태(체어·진료실 PC)에서는 자기 자리로 온 대화와 장소/팀 채널만, 직원 1:1 은 개인 로그인 때만(서버가 정함).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Me } from '../api';
import { NoticePane } from '../notice/NoticePane';
import { noticeApi, type NoticeList } from '../notice/api';
import { ApiError, chatApi, type Conversation, type Message, type Person, type Place } from './api';
import { newClientId } from './clientId';
import { findSensitive, SENSITIVE_LABEL, type SensitiveKind } from './sensitive';
import { useChatSocket, type ChatEvent } from './useChatSocket';
import { useAlerts } from '../alert/AlertCenter';
import { dentwebAlert } from '../dentweb/alert';
import { isLeaveApplication, leaveAlert, LeaveMessageLink } from '../home/leave-link';
import { matchesCall } from '../alert/matchCall';
import { useHolds } from '../hold/ChairHold';
import type { PcKind } from '../todo/api';
import { publishUnread, unreadSum } from './unread-badge';

export const BODY_MAX = 500;
/** 실시간 연결이 끊겼을 때 목록을 다시 읽는 간격(백그라운드) */
const POLL_MS = 15_000;

const timeFormat = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Seoul' });
export { newClientId };
const chars = (s: string) => Array.from(s).length;

type Picker = { places: Place[]; people: Person[] | null } | null;

export function ChatScreen({ me, onSessionChange, kind, variant = 'full' }: { me: Me; onSessionChange: () => void; kind: PcKind; variant?: 'full' | 'rail' }) {
  const [list, setList] = useState<Conversation[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [picker, setPicker] = useState<Picker>(null);
  const [error, setError] = useState<string | null>(null);
  /** 공지 화면(S6)을 열었나, 내린 공지를 보나, 공지 목록(미확인 수 포함) */
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [noticeArchived, setNoticeArchived] = useState(false);
  const [notices, setNotices] = useState<NoticeList | null>(null);
  const [unackedNotices, setUnackedNotices] = useState(0);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selected;
  const noticeArchivedRef = useRef(false);
  noticeArchivedRef.current = noticeArchived;
  const { push } = useAlerts();
  const hold = useHolds();
  const [searchQ, setSearchQ] = useState('');
  const [searchHits, setSearchHits] = useState<{ conversationId: string; id: string; senderLabel: string; body: string; createdAt: string }[] | null>(null);
  const [searching, setSearching] = useState(false);

  const loadList = useCallback(async (interaction = false) => {
    try {
      setList(await chatApi.conversations(interaction));
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) onSessionChange();
    }
  }, [onSessionChange]);

  const loadNotices = useCallback(async (interaction = false) => {
    try {
      const r = await noticeApi.list({ archived: noticeArchivedRef.current, interaction });
      setNotices(r);
      setUnackedNotices(r.unacked);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) onSessionChange();
    }
  }, [onSessionChange]);

  const openNotices = (archived = false) => {
    setPicker(null);
    setSelected(null);
    setError(null);
    setNoticeOpen(true);
    if (archived !== noticeArchivedRef.current) setNotices(null);
    noticeArchivedRef.current = archived;
    setNoticeArchived(archived);
    void loadNotices(true);
  };

  const openConversation = useCallback(async (id: string) => {
    setNoticeOpen(false);
    setPicker(null);
    setSelected(id);
    setError(null);
    try {
      setMessages(await chatApi.messages(id, true));
      await chatApi.read(id);
      void loadList();
    } catch (e) {
      setMessages([]);
      setError(e instanceof ApiError ? e.message : '대화를 불러오지 못했습니다.');
    }
  }, [loadList]);

  useEffect(() => {
    void loadList(true);
    void loadNotices();
  }, [loadList, loadNotices]);

  const onEvent = useCallback((e: ChatEvent) => {
    if (e.type === 'session.changed') {
      onSessionChange();
      void loadList();
      void loadNotices();
      return;
    }
    if (e.type === 'hold.changed' || e.type === 'hello' || e.type === 'todo.changed' || e.type === 'notice.changed') {
      if (e.type === 'notice.changed') void loadNotices();
      return;
    }
    if (e.type === 'dentweb.report') {
      // 원장이 아니면 알림을 만들지 않는다. 제목·본문은 안전한 문장만(이름·전화·보고 본문 없음). 목록 다시 읽기는 연결이 보낸다.
      if (me.role !== 'owner') return;
      push(dentwebAlert(e));
      return;
    }
    if (e.type === 'call.ring') {
      if (matchesCall(e, { deviceId: me.deviceId, myChair: hold.myChair, kind })) {
        push({ id: e.id, title: `호출 · ${e.from}`, body: e.chair ? `${e.chair} · ${e.text}` : e.text, level: 'high' });
      }
      return;
    }
    if (e.type === 'message.new' || e.type === 'message.deleted') {
      if (e.conversationId === selectedRef.current) {
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.id === e.message.id);
          if (i >= 0) return prev.map((m) => (m.id === e.message.id ? e.message : m));
          return e.type === 'message.new' ? [...prev, e.message] : prev;
        });
        if (e.type === 'message.new' && !e.message.mine) void chatApi.read(e.conversationId).catch(() => {});
      }
      if (e.type === 'message.new' && !e.message.mine) {
        // 연차 신청은 토스트·잠금 화면에 이름·본문을 넣지 않는다.
        push(isLeaveApplication(e.message.notice) ? leaveAlert(e.message.id, me.role) : { id: e.message.id, title: e.message.senderLabel, body: e.message.body ?? '새 메시지', level: 'normal' });
      }
      void loadList();
    }
  }, [loadList, loadNotices, onSessionChange, me.deviceId, me.role, hold.myChair, kind, push]);

  const live = useChatSocket({ onEvent, onSessionEnded: onSessionChange });

  const unreadNow = list ? unreadSum(list) : null;
  useEffect(() => {
    if (unreadNow === null) return;
    publishUnread(unreadNow);
  }, [unreadNow]);

  useEffect(() => {
    if (live) return;
    const t = setInterval(() => {
      void loadList();
      void loadNotices();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [live, loadList, loadNotices]);

  const showPicker = async () => {
    setError(null);
    try {
      const [places, people] = await Promise.all([chatApi.places(), me.mode === 'person' ? chatApi.people() : Promise.resolve(null)]);
      setPicker({ places, people });
      setSelected(null);
      setNoticeOpen(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '목록을 불러오지 못했습니다.');
    }
  };

  const startWith = async (target: { place: string } | { person: string }) => {
    try {
      const id = 'place' in target ? await chatApi.openPlace(target.place) : await chatApi.openDirect(target.person);
      await loadList();
      await openConversation(id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '대화를 열지 못했습니다.');
    }
  };

  const current = list?.find((c) => c.id === selected) ?? null;
  const groups = useMemo(() => {
    const l = list ?? [];
    return {
      channel: l.filter((c) => c.kind === 'channel'),
      place: l.filter((c) => c.kind === 'place'),
      direct: l.filter((c) => c.kind === 'direct'),
    };
  }, [list]);

  return (
    <div className={`chat ${variant === 'rail' ? 'chat--rail' : ''} ${selected || picker || noticeOpen ? 'chat--open' : ''}`}>
      <nav className="chat__side" aria-label="대화 목록">
        <button type="button" className="button button--primary chat__new" onClick={() => void showPicker()}>
          새 메시지
        </button>
        {variant === 'full' && <button
          type="button"
          className={`chat__item chat__notice ${noticeOpen ? 'chat__item--on' : ''}`}
          onClick={() => openNotices(false)}
          aria-current={noticeOpen}
        >
          <span className="chat__item-title">공지</span>
          <span className="chat__item-preview">{unackedNotices > 0 ? `확인할 공지 ${unackedNotices}건` : '모두 확인함'}</span>
          {unackedNotices > 0 && (
            <span className="badge" aria-label={`확인하지 않은 공지 ${unackedNotices}건`}>
              {unackedNotices > 99 ? '99+' : unackedNotices}
            </span>
          )}
        </button>}
        <form
          className="chat__search"
          onSubmit={(e) => {
            e.preventDefault();
            const q = searchQ.trim();
            if (!q) { setSearchHits(null); return; }
            setSearching(true);
            void chatApi.search(q).then((items) => { setSearchHits(items); setSearching(false); }, () => setSearching(false));
          }}
        >
          <input aria-label="대화 검색" placeholder="보낸 사람·말로 찾기" value={searchQ} maxLength={40} onChange={(e) => setSearchQ(e.target.value)} />
          <button type="submit" disabled={searching}>{searching ? '…' : '찾기'}</button>
          {searchHits && (
            <button type="button" className="link" onClick={() => { setSearchHits(null); setSearchQ(''); }}>
              닫기
            </button>
          )}
        </form>
        {searchHits && (
          <ul className="chat__search-hits" aria-label="검색 결과">
            {searchHits.length === 0 && <li className="chat__muted">결과 없음</li>}
            {searchHits.map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  className="chat__item"
                  onClick={() => {
                    setSelected(h.conversationId);
                    setSearchHits(null);
                    void chatApi.messages(h.conversationId, true).then(setMessages);
                  }}
                >
                  <span className="chat__item-title">{h.senderLabel}</span>
                  <span className="chat__item-preview">{h.body}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {list === null && <p className="chat__muted">불러오는 중…</p>}
        <Group title="채널" items={groups.channel} selected={selected} onOpen={openConversation} />
        <Group title="자리 대화" items={groups.place} selected={selected} onOpen={openConversation} empty="아직 자리 대화가 없습니다." />
        {variant === 'rail' ? (
          <details className="chat__direct">
            <summary>개인 대화</summary>
            {me.mode === 'person' ? <Group title="" items={groups.direct} selected={selected} onOpen={openConversation} empty="개인 대화 없음" /> : <p className="chat__muted">직원 1:1 대화는 포털에서 개인 로그인(PIN)한 뒤에 보입니다.</p>}
          </details>
        ) : (
          <>
            {me.mode === 'person' && <Group title="1:1 대화" items={groups.direct} selected={selected} onOpen={openConversation} empty="아직 1:1 대화가 없습니다." />}
            {me.mode === 'place' && <p className="chat__muted chat__hint">직원 1:1 대화는 포털에서 개인 로그인(PIN)한 뒤에 보입니다.</p>}
          </>
        )}
        <p className={`chat__live ${live ? 'chat__live--ok' : ''}`} role="status">
          <span className={`dot ${live ? 'dot--ok' : 'dot--warn'}`} aria-hidden /> {live ? '실시간 연결됨' : '실시간 연결 확인 중'}
        </p>
      </nav>
      <section className="chat__main" aria-live="polite">
        {error && (
          <p className="chat__error" role="alert">
            {error}
          </p>
        )}
        {noticeOpen ? (
          <NoticePane
            data={notices}
            archived={noticeArchived}
            onShowArchived={(a) => openNotices(a)}
            onReload={() => loadNotices()}
            onBack={() => setNoticeOpen(false)}
          />
        ) : picker ? (
          <PickerPane picker={picker} onClose={() => setPicker(null)} onPick={(t) => void startWith(t)} />
        ) : current ? (
          <ConversationPane
            key={current.id}
            me={me}
            conversation={current}
            messages={messages}
            onBack={() => setSelected(null)}
            onSent={(m) => setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]))}
            onDeleted={(m) => setMessages((prev) => prev.map((x) => (x.id === m.id ? m : x)))}
          />
        ) : (
          <div className="chat__empty">
            <h1 className="card__title">대화를 골라 주세요</h1>
            <p className="card__lead">
              {me.mode === 'place'
                ? `${me.place.label} 공용 상태입니다. 이 자리로 온 메시지와 채널을 볼 수 있고, 메시지는 '${me.place.label}' 이름으로 보냅니다.`
                : `${me.person?.name ?? '근무자'} 님으로 로그인되어 있습니다. 메시지는 이름으로 보냅니다.`}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function Group({ title, items, selected, onOpen, empty }: { title: string; items: Conversation[]; selected: string | null; onOpen: (id: string) => void; empty?: string }) {
  return (
    <div className="chat__group">
      <h2 className="chat__group-title">{title}</h2>
      {items.length === 0 && empty && <p className="chat__muted">{empty}</p>}
      <ul>
        {items.map((c) => (
          <li key={c.id}>
            <button type="button" className={`chat__item ${c.id === selected ? 'chat__item--on' : ''}`} onClick={() => onOpen(c.id)} aria-current={c.id === selected}>
              <span className="chat__item-title">{c.title}</span>
              {c.lastMessage && <span className="chat__item-preview">{c.lastMessage.deleted ? '지운 메시지' : `${c.lastMessage.senderLabel}: ${c.lastMessage.preview}`}</span>}
              {c.unread > 0 && <span className="badge" aria-label={`안 읽은 메시지 ${c.unread}개`}>{c.unread > 99 ? '99+' : c.unread}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PickerPane({ picker, onClose, onPick }: { picker: NonNullable<Picker>; onClose: () => void; onPick: (t: { place: string } | { person: string }) => void }) {
  const others = picker.places.filter((p) => !p.isSelf);
  return (
    <div className="picker">
      <div className="picker__head">
        <h1 className="chat__title">새 메시지</h1>
        <button type="button" className="button button--neutral" onClick={onClose}>
          닫기
        </button>
      </div>
      <h2 className="chat__group-title">자리로 보내기</h2>
      <ul className="picker__grid">
        {others.map((p) => (
          <li key={p.deviceId}>
            <button type="button" className="picker__tile" onClick={() => onPick({ place: p.deviceId })}>
              {p.location}
            </button>
          </li>
        ))}
      </ul>
      {picker.people && (
        <>
          <h2 className="chat__group-title">직원에게 1:1</h2>
          <ul className="picker__grid">
            {picker.people.map((p) => (
              <li key={p.personId}>
                <button type="button" className="picker__tile" onClick={() => onPick({ person: p.personId })}>
                  {p.displayName}
                  {p.jobTitle && <span className="picker__sub">{p.jobTitle}</span>}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ConversationPane({
  me,
  conversation,
  messages,
  onBack,
  onSent,
  onDeleted,
}: {
  me: Me;
  conversation: Conversation;
  messages: Message[];
  onBack: () => void;
  onSent: (m: Message) => void;
  onDeleted: (m: Message) => void;
}) {
  const [text, setText] = useState('');
  const [warning, setWarning] = useState<SensitiveKind[] | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const clientId = useRef(newClientId());
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length]);

  const canPost = conversation.channel ? conversation.channel.canPost : true;
  const length = chars(text);
  const tooLong = length > BODY_MAX;

  const send = async (confirm: boolean) => {
    if (!text.trim() || tooLong || sending) return;
    if (!confirm) {
      const kinds = findSensitive(text);
      if (kinds.length) return setWarning(kinds);
    }
    setSending(true);
    setProblem(null);
    try {
      onSent(await chatApi.send(conversation.id, text, clientId.current, confirm));
      setText('');
      setWarning(null);
      clientId.current = newClientId();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'sensitive_pattern') setWarning((e.body.kinds as SensitiveKind[]) ?? ['phone']);
      else setProblem(e instanceof ApiError ? e.message : '보내지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setSending(false);
    }
  };

  const remove = async (id: string) => {
    try {
      onDeleted(await chatApi.remove(id));
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : '지우지 못했습니다.');
    }
  };

  return (
    <div className="conv">
      <header className="conv__head">
        <button type="button" className="button button--neutral conv__back" onClick={onBack} aria-label="대화 목록으로">
          ←
        </button>
        <h1 className="chat__title">{conversation.title}</h1>
        <span className="conv__kind">{conversation.kind === 'channel' ? '채널' : conversation.kind === 'place' ? '자리 대화' : '1:1 대화'}</span>
      </header>
      <ol className="conv__list">
        {messages.length === 0 && <li className="chat__muted">아직 메시지가 없습니다.</li>}
        {messages.map((m) => (
          <li key={m.id} className={`msg ${m.mine ? 'msg--mine' : ''}`}>
            <div className="msg__meta">
              <span className="msg__who">{m.senderLabel}</span>
              <time className="msg__time" dateTime={m.createdAt}>
                {timeFormat.format(new Date(m.createdAt))}
              </time>
              {m.deletable && (
                <button type="button" className="link" onClick={() => void remove(m.id)}>
                  지우기
                </button>
              )}
            </div>
            <p className={`msg__body ${m.deleted ? 'msg__body--deleted' : ''}`}>{m.deleted ? '지운 메시지입니다.' : m.body}</p>
            {!m.deleted && <LeaveMessageLink role={me.role} notice={m.notice} />}
          </li>
        ))}
        <div ref={bottom} />
      </ol>
      {canPost ? (
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(false);
          }}
        >
          {warning && (
            <div className="composer__warn" role="alert">
              <p>
                {warning.map((k) => SENSITIVE_LABEL[k]).join('·')}처럼 보이는 내용이 있습니다. 환자 정보는 꼭 필요한 만큼만 적어 주세요. 그래도 보낼까요?
              </p>
              <div className="composer__warn-actions">
                <button type="button" className="button button--neutral" onClick={() => setWarning(null)}>
                  고치기
                </button>
                <button type="button" className="button button--primary" onClick={() => void send(true)} disabled={sending}>
                  그래도 보내기
                </button>
              </div>
            </div>
          )}
          {problem && <p className="chat__error">{problem}</p>}
          <label className="sr-only" htmlFor="composer-text">
            메시지
          </label>
          <textarea
            id="composer-text"
            className="composer__input"
            value={text}
            rows={2}
            placeholder={`${me.mode === 'place' ? me.place.label : (me.person?.name ?? '')} 이름으로 보냅니다`}
            onChange={(e) => {
              setText(e.target.value);
              if (warning) setWarning(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(false);
              }
            }}
          />
          <div className="composer__bar">
            <span className={`composer__count ${tooLong ? 'composer__count--over' : ''}`}>
              {length}/{BODY_MAX}
            </span>
            <button type="submit" className="button button--primary" disabled={!text.trim() || tooLong || sending}>
              보내기
            </button>
          </div>
        </form>
      ) : (
        <p className="composer__readonly">이 채널에는 원장님·데스크 근무자만 쓸 수 있습니다.</p>
      )}
    </div>
  );
}
