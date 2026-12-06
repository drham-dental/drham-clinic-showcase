// 대화·메시지 저장소. "누가 무엇을 볼 수 있나"는 화면이 아니라 여기(서버)에서 정한다.
//   - channel: 지금 기기가 channel_device 에 있는 채널
//   - place:   당사자에 지금 자리(device_id)가 있거나, 개인 로그인이면 당사자에 그 사람(person_id)이 있는 대화
//   - direct:  개인 로그인이고 당사자에 그 사람이 있는 대화(공용 상태에서는 보이지 않음)
// 표는 포털 마이그레이션 0021/0022(docs/portal-schema/0021_messenger_m2_chat.sql·0022_messenger_retention_display.sql, ADR 006 §10·§10.1).
// 자리 목록은 messenger.v_place_directory, 사람 이름은 messenger.v_person_directory 에서만 읽는다.
// 0021/0022 규칙: message 는 purge_after 를 넣지 않고(칸 단위 INSERT, 기본값이 설정대로 90일 또는 NULL=영구 보관),
// 고치기는 '지우기'(본문 NULL + deleted_at) 한 방향만(트리거), conversation_read 는 last_read_at 만 갱신한다.
// 사람 이름은 display_name(접두어·표시 이름이 붙은 최종 문자열)을 그대로 쓴다 — 1:1 대화 제목·보낸 사람 표시 모두.
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db.js';
import { isMe, orderPair, readerOf, type Party, type Viewer } from './identity.js';

export const BODY_MAX = 500;
/** 작성 기기에서 지울 수 있는 시간(Concept 5.1) */
export const DELETE_WINDOW_MS = 5 * 60_000;

export type ConversationKind = 'channel' | 'place' | 'direct';

export type ConversationRow = {
  id: string;
  kind: ConversationKind;
  channel_id: string | null;
  a_kind: 'place' | 'person' | null;
  a_id: string | null;
  b_kind: 'place' | 'person' | null;
  b_id: string | null;
  last_message_at: Date | null;
};

export type MessageRow = {
  id: string;
  conversation_id: string;
  sender_kind: 'place' | 'person' | 'system';
  sender_device_id: string | null;
  sender_person_id: string | null;
  sender_label: string;
  body: string | null;
  sensitive_confirmed: boolean;
  created_at: Date;
  deleted_at: Date | null;
};

export type MessageView = {
  id: string;
  conversationId: string;
  senderKind: 'place' | 'person' | 'system';
  senderLabel: string;
  mine: boolean;
  /** 지운 메시지는 null */
  body: string | null;
  deleted: boolean;
  createdAt: string;
  /** 지금 이 화면에서 지울 수 있는가(작성 기기·5분 안) */
  deletable: boolean;
};

export type Place = { deviceId: string; location: string; purpose: 'station' | 'desk' | 'owner' };
/** displayName = 화면에 그대로 쓰는 이름(0022). jobTitle 은 포털 설정으로 켰을 때만(기본 null) */
export type Person = { personId: string; name: string; displayPrefix: string | null; displayName: string; jobTitle: string | null };

export type ConversationView = {
  id: string;
  kind: ConversationKind;
  title: string;
  channel: { key: string; name: string; canPost: boolean } | null;
  /** 자리·1:1 대화의 상대 */
  peer: { kind: 'place' | 'person'; id: string; label: string } | null;
  lastMessage: { senderLabel: string; preview: string; createdAt: string; deleted: boolean } | null;
  unread: number;
};

export class ChatError extends Error {
  override name = 'ChatError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const notFound = () => new ChatError(404, 'not_found', '대화를 찾을 수 없습니다.');

// ── 보이는 대화 조건(SQL) ─────────────────────────────────────
function partyMatch(viewer: Viewer) {
  const place = sql`((c.a_kind = 'place' AND c.a_id = ${viewer.deviceId}) OR (c.b_kind = 'place' AND c.b_id = ${viewer.deviceId}))`;
  if (!viewer.person) return place;
  const pid = viewer.person.personId;
  return sql`(${place} OR (c.a_kind = 'person' AND c.a_id = ${pid}) OR (c.b_kind = 'person' AND c.b_id = ${pid}))`;
}

function visibleWhere(viewer: Viewer) {
  const channel = sql`(c.kind = 'channel' AND EXISTS (
      SELECT 1 FROM messenger.channel_device cd JOIN messenger.channel ch ON ch.id = cd.channel_id
      WHERE cd.channel_id = c.channel_id AND cd.device_id = ${viewer.deviceId} AND ch.archived_at IS NULL))`;
  const place = sql`(c.kind = 'place' AND ${partyMatch(viewer)})`;
  if (!viewer.person) return sql`(${channel} OR ${place})`; // 공용 상태: 1:1 없음
  const direct = sql`(c.kind = 'direct' AND ${partyMatch(viewer)})`;
  return sql`(${channel} OR ${place} OR ${direct})`;
}

function senderIsMe(viewer: Viewer, m: Pick<MessageRow, 'sender_kind' | 'sender_device_id' | 'sender_person_id'>): boolean {
  if (viewer.person) return m.sender_kind === 'person' && m.sender_person_id === viewer.person.personId;
  return m.sender_kind === 'place' && m.sender_device_id === viewer.deviceId;
}

/**
 * 지금 화면에서 지울 수 있는가: 보낸 기기 + 보낸 사람(공용 상태로 보낸 것은 그 자리의 공용 상태, 개인으로 보낸 것은 그 사람) + 5분 안.
 * 같은 체어 PC라도 공용 상태에서 보낸 것을 다른 사람이 개인 로그인해서 지우지는 못한다.
 */
function canDelete(viewer: Viewer, m: MessageRow, nowMs: number): boolean {
  if (m.deleted_at || m.sender_device_id !== viewer.deviceId || !senderIsMe(viewer, m)) return false;
  return nowMs - m.created_at.getTime() <= DELETE_WINDOW_MS;
}

export function toMessageView(viewer: Viewer, m: MessageRow, nowMs = Date.now()): MessageView {
  return {
    id: m.id,
    conversationId: m.conversation_id,
    senderKind: m.sender_kind,
    senderLabel: m.sender_label,
    mine: senderIsMe(viewer, m),
    body: m.deleted_at ? null : m.body,
    deleted: m.deleted_at !== null,
    createdAt: m.created_at.toISOString(),
    deletable: canDelete(viewer, m, nowMs),
  };
}

/** 개인 로그인의 표시 이름: 사람 목록(0022)의 display_name, 목록에 없으면 포털 세션 이름. 40자까지(표의 칸 길이) */
export async function personLabel(db: Kysely<Database> | Transaction<Database>, person: NonNullable<Viewer['person']>): Promise<string> {
  const row = await db.selectFrom('messenger.v_person_directory').select('display_name').where('person_id', '=', person.personId).executeTakeFirst();
  return Array.from(row?.display_name ?? person.name).slice(0, 40).join('');
}

/** 공지 채널 쓰기·공지(M3) 올리기: 원장·데스크 개인 로그인만 */
export function isOwnerOrDesk(viewer: Viewer): boolean {
  return viewer.person !== null && (viewer.person.role === 'owner' || viewer.person.role === 'desk');
}

/** 이 대화를 이 viewer 가 볼 수 있는가(실시간 전달용, 채널은 구성원 집합으로) */
export function canSee(viewer: Viewer, c: Pick<ConversationRow, 'kind' | 'channel_id' | 'a_kind' | 'a_id' | 'b_kind' | 'b_id'>, channelIds: Set<string>): boolean {
  if (c.kind === 'channel') return c.channel_id !== null && channelIds.has(c.channel_id);
  if (c.kind === 'direct' && !viewer.person) return false;
  const parties: Party[] = [
    { kind: c.a_kind!, id: c.a_id! },
    { kind: c.b_kind!, id: c.b_id! },
  ];
  return parties.some((p) => isMe(viewer, p));
}

export class ChatStore {
  constructor(private readonly db: Kysely<Database>) {}

  // ── 자리·사람 목록 ───────────────────────────────────────
  async places(): Promise<Place[]> {
    const rows = await this.db.selectFrom('messenger.v_place_directory').select(['device_id', 'location', 'purpose']).execute();
    return rows.map((r) => ({ deviceId: r.device_id, location: r.location, purpose: r.purpose }));
  }

  async people(): Promise<Person[]> {
    const rows = await this.db
      .selectFrom('messenger.v_person_directory')
      .select(['person_id', 'name', 'display_prefix', 'display_name', 'job_title'])
      .orderBy('display_name')
      .orderBy('person_id')
      .execute();
    return rows.map((r) => ({ personId: r.person_id, name: r.name, displayPrefix: r.display_prefix, displayName: r.display_name, jobTitle: r.job_title }));
  }

  /** 지금 기기가 보는 채널 id */
  async channelIdsOf(deviceId: string): Promise<Set<string>> {
    const rows = await this.db
      .selectFrom('messenger.channel_device as cd')
      .innerJoin('messenger.channel as ch', 'ch.id', 'cd.channel_id')
      .select('cd.channel_id')
      .where('cd.device_id', '=', deviceId)
      .where('ch.archived_at', 'is', null)
      .execute();
    return new Set(rows.map((r) => r.channel_id));
  }

  // ── 대화방 ──────────────────────────────────────────────
  async getVisible(viewer: Viewer, conversationId: string, trx: Kysely<Database> | Transaction<Database> = this.db): Promise<ConversationRow> {
    const { rows } = await sql<ConversationRow>`
      SELECT c.id, c.kind, c.channel_id, c.a_kind, c.a_id, c.b_kind, c.b_id, c.last_message_at
      FROM messenger.conversation c WHERE c.id = ${conversationId} AND ${visibleWhere(viewer)}`.execute(trx);
    if (!rows[0]) throw notFound(); // 없는 것과 볼 수 없는 것을 구분해 알려 주지 않는다
    return rows[0];
  }

  async list(viewer: Viewer): Promise<ConversationView[]> {
    const reader = readerOf(viewer);
    const me = viewer.person;
    const { rows } = await sql<{
      id: string; kind: ConversationKind; channel_key: string | null; channel_name: string | null; post_policy: string | null;
      sort_order: number | null; a_kind: 'place' | 'person' | null; a_id: string | null; b_kind: 'place' | 'person' | null; b_id: string | null;
      last_sender: string | null; last_body: string | null; last_deleted: boolean | null; last_at: Date | null; unread: number;
    }>`
      SELECT c.id, c.kind, ch.key AS channel_key, ch.name AS channel_name, ch.post_policy, ch.sort_order,
             c.a_kind, c.a_id, c.b_kind, c.b_id,
             lm.sender_label AS last_sender, lm.body AS last_body, (lm.deleted_at IS NOT NULL) AS last_deleted, lm.created_at AS last_at,
             (SELECT count(*)::int FROM messenger.message m
               WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
                 AND m.created_at > coalesce(r.last_read_at, '-infinity'::timestamptz)
                 AND NOT ${me
                   ? sql`(m.sender_kind = 'person' AND m.sender_person_id = ${me.personId})`
                   : sql`(m.sender_kind = 'place' AND m.sender_device_id = ${viewer.deviceId})`}) AS unread
      FROM messenger.conversation c
      LEFT JOIN messenger.channel ch ON ch.id = c.channel_id
      LEFT JOIN messenger.conversation_read r ON r.conversation_id = c.id AND r.reader_kind = ${reader.kind} AND r.reader_id = ${reader.id}
      LEFT JOIN LATERAL (SELECT * FROM messenger.message m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) lm ON true
      WHERE ${visibleWhere(viewer)}
      ORDER BY (c.kind = 'channel') DESC, ch.sort_order NULLS LAST, lm.created_at DESC NULLS LAST`.execute(this.db);

    const places = new Map((await this.places()).map((p) => [p.deviceId, p.location]));
    // 사람이 당사자인 대화(사람 → 자리)는 공용 상태에서도 보이므로 이름 목록은 늘 읽는다(메시지의 보낸 사람 이름과 같은 정보)
    const needPeople = rows.some((r) => r.a_kind === 'person' || r.b_kind === 'person');
    const people = needPeople ? new Map((await this.people()).map((p) => [p.personId, p.displayName])) : new Map<string, string>();
    const labelOf = (p: Party) =>
      p.kind === 'place' ? (places.get(p.id) ?? '(없어진 자리)') : (people.get(p.id) ?? '(퇴사·없는 직원)');

    return rows.map((r) => {
      let peer: ConversationView['peer'] = null;
      if (r.kind !== 'channel') {
        const parties: Party[] = [
          { kind: r.a_kind!, id: r.a_id! },
          { kind: r.b_kind!, id: r.b_id! },
        ];
        const other = parties.find((p) => !isMe(viewer, p)) ?? parties.find((p) => p.kind === 'place') ?? parties[0]!;
        peer = { kind: other.kind, id: other.id, label: labelOf(other) };
      }
      return {
        id: r.id,
        kind: r.kind,
        title: r.kind === 'channel' ? `# ${r.channel_name}` : peer!.label,
        channel:
          r.kind === 'channel'
            ? { key: r.channel_key!, name: r.channel_name!, canPost: r.post_policy !== 'owner_desk' || isOwnerOrDesk(viewer) }
            : null,
        peer,
        lastMessage: r.last_at
          ? { senderLabel: r.last_sender!, preview: r.last_deleted ? '' : Array.from(r.last_body ?? '').slice(0, 60).join(''), createdAt: r.last_at.toISOString(), deleted: !!r.last_deleted }
          : null,
        unread: r.unread,
      };
    });
  }

  /** 자리로 보낼 대화방(없으면 만듦). 공용 상태는 자리에서, 개인 로그인은 사람(또는 as:'place' 로 지금 자리)에서 */
  async openPlace(viewer: Viewer, toDeviceId: string, as: 'person' | 'place' = viewer.person ? 'person' : 'place'): Promise<string> {
    const places = await this.places();
    if (!places.some((p) => p.deviceId === toDeviceId)) throw new ChatError(404, 'unknown_place', '보낼 자리를 찾을 수 없습니다.');
    let from: Party;
    if (as === 'person') {
      if (!viewer.person) throw new ChatError(403, 'person_only', '개인 로그인 뒤에 사람 이름으로 보낼 수 있습니다.');
      from = { kind: 'person', id: viewer.person.personId };
    } else {
      if (!places.some((p) => p.deviceId === viewer.deviceId)) throw new ChatError(403, 'not_a_place', '이 기기는 자리로 등록되어 있지 않습니다.');
      from = { kind: 'place', id: viewer.deviceId };
    }
    if (from.kind === 'place' && from.id === toDeviceId) throw new ChatError(400, 'same_place', '자기 자리로는 보낼 수 없습니다.');
    return this.openPair('place', from, { kind: 'place', id: toDeviceId });
  }

  /** 직원 1:1(개인 로그인 때만) */
  async openDirect(viewer: Viewer, toPersonId: string): Promise<string> {
    if (!viewer.person) throw new ChatError(403, 'person_only', '직원 1:1 대화는 개인 로그인 때만 쓸 수 있습니다.');
    if (toPersonId === viewer.person.personId) throw new ChatError(400, 'same_person', '자기 자신에게는 보낼 수 없습니다.');
    const people = await this.people();
    if (!people.some((p) => p.personId === toPersonId)) throw new ChatError(404, 'unknown_person', '보낼 직원을 찾을 수 없습니다.');
    return this.openPair('direct', { kind: 'person', id: viewer.person.personId }, { kind: 'person', id: toPersonId });
  }

  private async openPair(kind: 'place' | 'direct', x: Party, y: Party): Promise<string> {
    const [a, b] = orderPair(x, y);
    await sql`INSERT INTO messenger.conversation (kind, a_kind, a_id, b_kind, b_id) VALUES (${kind}, ${a.kind}, ${a.id}, ${b.kind}, ${b.id})
              ON CONFLICT (a_kind, a_id, b_kind, b_id) WHERE kind <> 'channel' DO NOTHING`.execute(this.db);
    const row = await this.db
      .selectFrom('messenger.conversation')
      .select('id')
      .where('a_kind', '=', a.kind).where('a_id', '=', a.id).where('b_kind', '=', b.kind).where('b_id', '=', b.id)
      .executeTakeFirstOrThrow();
    return row.id;
  }

  // ── 메시지 ──────────────────────────────────────────────
  async messages(viewer: Viewer, conversationId: string, opts: { before?: string; limit?: number } = {}): Promise<MessageView[]> {
    await this.getVisible(viewer, conversationId);
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
    let q = this.db
      .selectFrom('messenger.message')
      .select(['id', 'conversation_id', 'sender_kind', 'sender_device_id', 'sender_person_id', 'sender_label', 'body', 'sensitive_confirmed', 'created_at', 'deleted_at'])
      .where('conversation_id', '=', conversationId)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit);
    if (opts.before) {
      const ref = await this.db.selectFrom('messenger.message').select(['created_at', 'id']).where('id', '=', opts.before).where('conversation_id', '=', conversationId).executeTakeFirst();
      if (ref) q = q.where((eb) => eb.or([eb('created_at', '<', ref.created_at), eb.and([eb('created_at', '=', ref.created_at), eb('id', '<', ref.id)])]));
    }
    const rows = (await q.execute()) as MessageRow[];
    const now = Date.now();
    return rows.reverse().map((m) => toMessageView(viewer, m, now));
  }

  /** 메시지 하나(할 일 출처 링크 등). 볼 수 없으면 404 */
  async message(viewer: Viewer, messageId: string): Promise<{ message: MessageView; conversation: ConversationRow }> {
    const m = (await this.db
      .selectFrom('messenger.message')
      .select(['id', 'conversation_id', 'sender_kind', 'sender_device_id', 'sender_person_id', 'sender_label', 'body', 'sensitive_confirmed', 'created_at', 'deleted_at'])
      .where('id', '=', messageId)
      .executeTakeFirst()) as MessageRow | undefined;
    if (!m) throw new ChatError(404, 'not_found', '메시지를 찾을 수 없습니다.');
    const conversation = await this.getVisible(viewer, m.conversation_id).catch(() => {
      throw new ChatError(404, 'not_found', '메시지를 찾을 수 없습니다.');
    });
    return { message: toMessageView(viewer, m), conversation };
  }

  async post(
    viewer: Viewer,
    conversationId: string,
    input: { body: string; clientId?: string; sensitiveConfirmed: boolean },
  ): Promise<{ row: MessageRow; conversation: ConversationRow; created: boolean }> {
    return this.db.transaction().execute(async (trx) => {
      const conversation = await this.getVisible(viewer, conversationId, trx);
      if (conversation.kind === 'channel') {
        const ch = await trx.selectFrom('messenger.channel').select(['post_policy']).where('id', '=', conversation.channel_id!).executeTakeFirstOrThrow();
        const allowed = ch.post_policy !== 'owner_desk' || isOwnerOrDesk(viewer);
        if (!allowed) throw new ChatError(403, 'post_not_allowed', '이 채널에는 원장님·데스크 근무자만 쓸 수 있습니다.');
      }
      // 보낸 사람 표시(보낼 때의 이름을 남김): 개인 로그인은 사람 목록의 display_name, 공용 상태는 자리 이름
      const p = viewer.person;
      const sender = p
        ? { sender_kind: 'person' as const, sender_person_id: p.personId, sender_account_id: p.accountId, sender_label: await personLabel(trx, p) }
        : { sender_kind: 'place' as const, sender_person_id: null, sender_account_id: null, sender_label: viewer.placeLabel };
      const cols = ['id', 'conversation_id', 'sender_kind', 'sender_device_id', 'sender_person_id', 'sender_label', 'body', 'sensitive_confirmed', 'created_at', 'deleted_at'] as const;
      const inserted = (await trx
        .insertInto('messenger.message')
        .values({
          conversation_id: conversationId,
          ...sender,
          sender_device_id: viewer.deviceId,
          sender_label: Array.from(sender.sender_label).slice(0, 40).join(''),
          body: input.body,
          sensitive_confirmed: input.sensitiveConfirmed,
          client_id: input.clientId ?? null,
        })
        .onConflict((oc) => oc.columns(['conversation_id', 'client_id']).where('client_id', 'is not', null).doNothing())
        .returning(cols)
        .executeTakeFirst()) as MessageRow | undefined;
      if (!inserted) {
        // 같은 clientId 로 이미 보냄 → 그 메시지를 돌려준다(두 번 눌러도 한 건)
        const prev = (await trx.selectFrom('messenger.message').select(cols).where('conversation_id', '=', conversationId).where('client_id', '=', input.clientId!).executeTakeFirstOrThrow()) as MessageRow;
        return { row: prev, conversation, created: false };
      }
      await trx.updateTable('messenger.conversation').set({ last_message_at: inserted.created_at }).where('id', '=', conversationId).execute();
      return { row: inserted, conversation, created: true };
    });
  }

  async remove(viewer: Viewer, messageId: string): Promise<{ row: MessageRow; conversation: ConversationRow }> {
    return this.db.transaction().execute(async (trx) => {
      const m = (await trx
        .selectFrom('messenger.message')
        .select(['id', 'conversation_id', 'sender_kind', 'sender_device_id', 'sender_person_id', 'sender_label', 'body', 'sensitive_confirmed', 'created_at', 'deleted_at'])
        .where('id', '=', messageId)
        .forUpdate()
        .executeTakeFirst()) as MessageRow | undefined;
      if (!m) throw new ChatError(404, 'not_found', '메시지를 찾을 수 없습니다.');
      const conversation = await this.getVisible(viewer, m.conversation_id, trx).catch(() => {
        throw new ChatError(404, 'not_found', '메시지를 찾을 수 없습니다.');
      });
      if (m.deleted_at) return { row: m, conversation };
      if (!canDelete(viewer, m, Date.now())) {
        throw new ChatError(403, 'delete_not_allowed', '보낸 기기에서 5분 안에만 지울 수 있습니다.');
      }
      const row = (await trx
        .updateTable('messenger.message')
        .set({ body: null, deleted_at: new Date() })
        .where('id', '=', messageId)
        .returning(['id', 'conversation_id', 'sender_kind', 'sender_device_id', 'sender_person_id', 'sender_label', 'body', 'sensitive_confirmed', 'created_at', 'deleted_at'])
        .executeTakeFirstOrThrow()) as MessageRow;
      return { row, conversation };
    });
  }

  /** 최근 대화에서 보낸 사람 이름·본문 검색(보이는 대화만, 최대 50건) */
  async searchMessages(viewer: Viewer, q: string): Promise<{ conversationId: string; id: string; senderLabel: string; body: string; createdAt: string }[]> {
    const needle = q.trim();
    if (!needle) return [];
    const like = `%${needle.replace(/[%_\\]/g, '\\$&')}%`;
    const channelIds = await this.channelIdsOf(viewer.deviceId);
    const rows = await sql<{
      id: string; conversation_id: string; sender_label: string; body: string; created_at: Date;
      kind: string; channel_id: string | null; a_kind: string | null; a_id: string | null; b_kind: string | null; b_id: string | null;
    }>`
      SELECT m.id, m.conversation_id, m.sender_label, m.body, m.created_at,
             c.kind, c.channel_id, c.a_kind, c.a_id, c.b_kind, c.b_id
        FROM messenger.message m
        JOIN messenger.conversation c ON c.id = m.conversation_id
       WHERE m.deleted_at IS NULL AND m.body IS NOT NULL
         AND (m.body ILIKE ${like} OR m.sender_label ILIKE ${like})
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 80`.execute(this.db);
    const out: { conversationId: string; id: string; senderLabel: string; body: string; createdAt: string }[] = [];
    for (const r of rows.rows) {
      const conv = {
        id: r.conversation_id, kind: r.kind as ConversationRow['kind'], channel_id: r.channel_id,
        a_kind: r.a_kind as ConversationRow['a_kind'], a_id: r.a_id, b_kind: r.b_kind as ConversationRow['b_kind'], b_id: r.b_id,
        last_message_at: null as Date | null,
      };
      if (!canSee(viewer, conv, channelIds)) continue;
      out.push({ conversationId: r.conversation_id, id: r.id, senderLabel: r.sender_label, body: r.body, createdAt: r.created_at.toISOString() });
      if (out.length >= 50) break;
    }
    return out;
  }

  async markRead(viewer: Viewer, conversationId: string): Promise<void> {
    await this.getVisible(viewer, conversationId);
    const r = readerOf(viewer);
    await sql`INSERT INTO messenger.conversation_read (conversation_id, reader_kind, reader_id, last_read_at)
              VALUES (${conversationId}, ${r.kind}, ${r.id}, now())
              ON CONFLICT (conversation_id, reader_kind, reader_id) DO UPDATE SET last_read_at = excluded.last_read_at`.execute(this.db);
  }
}
