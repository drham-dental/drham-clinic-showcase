// 실시간 전달(WebSocket). 새 메시지·지운 메시지를 '볼 수 있는' 연결에만 보낸다(볼 수 있는지는 store.canSee 와 같은 규칙).
// 공지(M3)는 모든 연결에 '바뀜' 알림만 보낸다(broadcast) — 화면이 목록을 다시 읽어 기기별 확인 상태를 받는다.
// 서버 한 대(원내 미니PC) 안에서만 돈다. 연결마다 viewer 를 들고 있고, 세션 확인이 바뀌면(개인 → 공용) 갈아 끼운다.
import type { Viewer } from './identity.js';
import { canSee, toMessageView, type ConversationRow, type MessageRow } from './store.js';

export type ChatEvent = { type: 'message.new' | 'message.deleted'; conversation: ConversationRow; row: MessageRow };

export type Subscriber = {
  viewer: Viewer;
  channelIds: Set<string>;
  send: (data: unknown) => void;
};

export class ChatHub {
  private readonly subs = new Set<Subscriber>();

  add(sub: Subscriber): () => void {
    this.subs.add(sub);
    return () => this.subs.delete(sub);
  }

  get size(): number {
    return this.subs.size;
  }

  /** 조건에 맞는 연결에만 보낸다(덴트웹 보고는 원장 개인 로그인만) */
  sendWhere(pred: (sub: Subscriber) => boolean, data: unknown): number {
    let delivered = 0;
    for (const sub of this.subs) {
      if (!pred(sub)) continue;
      try {
        sub.send(data);
        delivered++;
      } catch {
        // 끊긴 연결은 close 때 빠진다
      }
    }
    return delivered;
  }

  /** 모든 연결에 보낸다(공지처럼 대화를 쓰는 모든 기기가 보는 것 — 대기실 TV 는 처음부터 연결되지 않음) */
  broadcast(data: unknown): number {
    let delivered = 0;
    for (const sub of this.subs) {
      try {
        sub.send(data);
        delivered++;
      } catch {
        // 끊긴 연결은 close 때 빠진다
      }
    }
    return delivered;
  }

  publish(ev: ChatEvent): number {
    let delivered = 0;
    for (const sub of this.subs) {
      if (!canSee(sub.viewer, ev.conversation, sub.channelIds)) continue;
      try {
        sub.send({ type: ev.type, conversationId: ev.conversation.id, message: toMessageView(sub.viewer, ev.row) });
        delivered++;
      } catch {
        // 끊긴 연결은 close 때 빠진다
      }
    }
    return delivered;
  }
}
