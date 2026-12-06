// 대화 API. 사람이 직접 한 조작(대화 열기 등) GET 에만 X-Messenger-Interaction: user — 포털 세션 연장(touch:true).
// 실시간 알림을 받고 목록을 다시 읽는 일은 백그라운드(머리글 없음 = touch:false). POST·DELETE 는 늘 사람의 조작.
export type ConversationKind = 'channel' | 'place' | 'direct';

export type Conversation = {
  id: string;
  kind: ConversationKind;
  title: string;
  channel: { key: string; name: string; canPost: boolean } | null;
  peer: { kind: 'place' | 'person'; id: string; label: string } | null;
  lastMessage: { senderLabel: string; preview: string; createdAt: string; deleted: boolean } | null;
  unread: number;
};

export type Message = {
  id: string;
  conversationId: string;
  senderKind: 'place' | 'person' | 'system';
  senderLabel: string;
  mine: boolean;
  body: string | null;
  /** 0016 system_notice 가 말풍선으로 올 때만. 일반 대화에는 없다. */
  notice?: { source: string; kind: string } | null;
  deleted: boolean;
  createdAt: string;
  deletable: boolean;
};

export type Place = { deviceId: string; location: string; purpose: 'station' | 'desk' | 'owner'; isSelf: boolean };
/** displayName = 화면에 그대로 쓰는 이름(포털 0022: '팀장 ○○'·'데스크 ○○'·'대표원장' 등). jobTitle 은 포털 설정으로 켰을 때만(기본 null) */
export type Person = { personId: string; name: string; displayPrefix: string | null; displayName: string; jobTitle: string | null };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

import { goPinChange } from '../home/portal';

const BASE = '/messenger/api';

export async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, opts: { body?: unknown; interaction?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (method === 'GET' && opts.interaction) headers['x-messenger-interaction'] = 'user';
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 409 && json.error === 'pin_change_required') goPinChange();
  if (!res.ok) throw new ApiError(res.status, String(json.error ?? `http_${res.status}`), String(json.message ?? '요청을 처리하지 못했습니다.'), json);
  return json as T;
}

export const chatApi = {
  conversations: (interaction = false) => call<{ conversations: Conversation[] }>('GET', '/conversations', { interaction }).then((r) => r.conversations),
  messages: (id: string, interaction = false) => call<{ messages: Message[] }>('GET', `/conversations/${id}/messages`, { interaction }).then((r) => r.messages),
  places: () => call<{ places: Place[] }>('GET', '/places', { interaction: true }).then((r) => r.places),
  people: () => call<{ people: Person[] }>('GET', '/people', { interaction: true }).then((r) => r.people),
  openPlace: (toDeviceId: string) => call<{ conversationId: string }>('POST', '/conversations/place', { body: { toDeviceId } }).then((r) => r.conversationId),
  openDirect: (toPersonId: string) => call<{ conversationId: string }>('POST', '/conversations/direct', { body: { toPersonId } }).then((r) => r.conversationId),
  send: (id: string, body: string, clientId: string, confirmSensitive = false) =>
    call<{ message: Message }>('POST', `/conversations/${id}/messages`, { body: { body, clientId, confirmSensitive } }).then((r) => r.message),
  remove: (messageId: string) => call<{ message: Message }>('DELETE', `/messages/${messageId}`).then((r) => r.message),
  read: (id: string) => call<void>('POST', `/conversations/${id}/read`),
  search: (q: string) => call<{ items: { conversationId: string; id: string; senderLabel: string; body: string; createdAt: string }[] }>('GET', `/search?q=${encodeURIComponent(q)}`, { interaction: true }).then((r) => r.items),
};
