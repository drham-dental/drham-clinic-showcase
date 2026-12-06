// 실시간 연결(WebSocket). 끊기면 점점 길게 기다렸다 다시 붙는다(1초 → 최대 30초). 쿠키는 브라우저가 붙인다(JS 는 읽지 않음).
// 서버가 4401(세션 끝)·4403 으로 닫으면 다시 붙지 않고 onSessionEnded 를 부른다(화면이 로그인 상태를 다시 확인).
// 구독자가 여럿이어도 연결은 하나다. 다시 붙으면 messenger:resync 를 한 번 보내 끊긴 동안을 채운다.
import { useEffect, useRef, useState } from 'react';
import { HOLD_EVENT } from '../hold/api';
import { MESSAGE_EVENT, NOTICE_EVENT, RESYNC_EVENT, TODO_EVENT } from '../live';
import type { Message } from './api';

export type ChatEvent =
  | { type: 'hello'; mode: 'place' | 'person' }
  | { type: 'message.new' | 'message.deleted'; conversationId: string; message: Message }
  | { type: 'session.changed'; mode: 'place' | 'person' }
  /** 공지(M3)가 올라오거나·확인·고정·내려짐 — 화면이 공지 목록을 다시 읽는다 */
  | { type: 'notice.changed'; noticeId: string }
  /** 체어 정리 금지 표시가 바뀜 — 화면이 다시 읽는다 */
  | { type: 'hold.changed' }
  | { type: 'todo.changed' }
  | { type: 'call.ring'; id: string; from: string; fromDeviceId: string; text: string; chair: string | null; toDeviceId: string | null; createdAt: string }
  /** 덴트웹 보고가 원장에게 도착. 본문·이름·전화는 없다 — 화면이 목록을 다시 읽는다 */
  | { type: 'dentweb.report'; id: string; kind: string; title: string; link: string };

type Handlers = { onEvent: (e: ChatEvent) => void; onSessionEnded: () => void; onReconnect?: () => void };

const subs = new Set<Handlers>();
const openListeners = new Set<(open: boolean) => void>();
let ws: WebSocket | null = null;
let wait = 1000;
let timer: ReturnType<typeof setTimeout> | undefined;
let openedOnce = false;
let openState = false;

function setOpenState(v: boolean) {
  openState = v;
  for (const l of openListeners) l(v);
}

function fanout(e: ChatEvent) {
  if (typeof window === 'undefined') return;
  if (e.type === 'todo.changed') window.dispatchEvent(new Event(TODO_EVENT));
  if (e.type === 'notice.changed') window.dispatchEvent(new Event(NOTICE_EVENT));
  if (e.type === 'hold.changed') window.dispatchEvent(new Event(HOLD_EVENT));
  if (e.type === 'dentweb.report') window.dispatchEvent(new Event('dentweb-refresh'));
  if (e.type === 'message.new' || e.type === 'message.deleted') window.dispatchEvent(new Event(MESSAGE_EVENT));
}

function connect() {
  if (typeof WebSocket === 'undefined' || subs.size === 0 || ws) return;
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/messenger/api/ws`;
  const socket = new WebSocket(url);
  ws = socket;
  socket.onopen = () => {
    const reconnect = openedOnce;
    openedOnce = true;
    wait = 1000;
    setOpenState(true);
    if (reconnect) {
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(RESYNC_EVENT));
      for (const s of subs) s.onReconnect?.();
    }
  };
  socket.onmessage = (ev) => {
    try {
      const e = JSON.parse(String(ev.data)) as ChatEvent;
      fanout(e);
      for (const s of subs) s.onEvent(e);
    } catch {
      // 모르는 형식은 버린다
    }
  };
  socket.onclose = (ev) => {
    if (ws === socket) ws = null;
    setOpenState(false);
    if (subs.size === 0) return;
    if (ev.code === 4401 || ev.code === 4403) {
      for (const s of [...subs]) s.onSessionEnded();
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      connect();
    }, wait);
    wait = Math.min(wait * 2, 30_000);
  };
}

function stopIfIdle() {
  if (subs.size > 0) return;
  if (timer) clearTimeout(timer);
  timer = undefined;
  const cur = ws;
  ws = null;
  openedOnce = false;
  wait = 1000;
  setOpenState(false);
  cur?.close();
}

export function useChatSocket(handlers: { onEvent: (e: ChatEvent) => void; onSessionEnded: () => void; onReconnect?: () => void }): boolean {
  const [open, setOpen] = useState(openState);
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const h: Handlers = {
      onEvent: (e) => ref.current.onEvent(e),
      onSessionEnded: () => ref.current.onSessionEnded(),
      onReconnect: () => ref.current.onReconnect?.(),
    };
    subs.add(h);
    const onOpen = (v: boolean) => setOpen(v);
    openListeners.add(onOpen);
    setOpen(openState);
    connect();
    return () => {
      subs.delete(h);
      openListeners.delete(onOpen);
      stopIfIdle();
    };
  }, []);

  return open;
}
