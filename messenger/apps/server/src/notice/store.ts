// 공지(M3, 화면 S6). 표는 포털 마이그레이션 0023(docs/portal-schema/0023_messenger_m3_notice.sql, 요청 기록 db/dev/m3-portal-request.md).
// 0023 규칙: 내린 시각(archived_at)은 DB 시각 — 앱은 now() 를 보내고 트리거도 now() 로 덮어쓴다(보관 기한 = 내린 뒤 1년).
//   - 보기·확인: 대화를 쓰는 모든 기기(공용 상태·개인 로그인). 대기실 TV 는 세션 확인 훅이 막는다.
//   - 올리기·고정·내리기: 원장·데스크 개인 로그인만(Concept 4.3). 공용 상태(장소 모드)에서는 못 한다.
//   - 고치지 않는다: 바꿀 내용은 새 공지로 올리고 옛 공지를 내린다(replacesId — 올리면서 한 번에 내림). 트리거도 고치기를 거부.
//   - 확인은 기기 단위: "n대 중 n대 확인" 의 n대 = 자리 목록(messenger.v_place_directory, 대기실 TV 제외)에 있는 기기.
//     올린 기기는 올리면서 확인한 것으로 친다(쓴 사람이 다시 누를 필요 없음).
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../db.js';
import type { Viewer } from '../chat/identity.js';
import { ChatError, isOwnerOrDesk, personLabel } from '../chat/store.js';

export const TITLE_MAX = 40;
export const NOTICE_BODY_MAX = 1000;
/** 내린 공지 목록은 최근 것만(보관은 1년 — 오래된 것은 M11 이 지운다) */
const ARCHIVED_LIMIT = 50;

type NoticeRow = {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  author_label: string;
  author_device_id: string;
  replaces_id: string | null;
  created_at: Date;
  archived_at: Date | null;
  acked: number;
  acked_here_at: Date | null;
};

export type NoticeView = {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  authorLabel: string;
  createdAt: string;
  /** 내린 공지면 내린 시각 */
  archivedAt: string | null;
  /** 이 공지가 대신한 옛 공지 */
  replacesId: string | null;
  /** 이 기기가 확인했으면 그 시각 */
  ackedHereAt: string | null;
  /** n대 중 n대 확인 */
  acks: { acked: number; total: number };
};

export type NoticeList = {
  notices: NoticeView[];
  /** 이 기기가 아직 확인하지 않은 게시 중 공지 수(왼쪽 목록 뱃지) */
  unacked: number;
  /** 올리기·고정·내리기를 할 수 있나(원장·데스크 개인 로그인) */
  canWrite: boolean;
};

export type NoticeAckPlace = { deviceId: string; location: string; purpose: 'station' | 'desk' | 'owner'; ackedAt: string | null };

const notFound = () => new ChatError(404, 'not_found', '공지를 찾을 수 없습니다.');
const writerOnly = () => new ChatError(403, 'notice_write_not_allowed', '공지는 원장님·데스크 근무자가 개인 로그인한 뒤에 올리고 내릴 수 있습니다.');

function toView(r: NoticeRow, total: number): NoticeView {
  return {
    id: r.id,
    title: r.title,
    body: r.body,
    pinned: r.pinned,
    authorLabel: r.author_label,
    createdAt: r.created_at.toISOString(),
    archivedAt: r.archived_at?.toISOString() ?? null,
    replacesId: r.replaces_id,
    ackedHereAt: r.acked_here_at?.toISOString() ?? null,
    acks: { acked: r.acked, total },
  };
}

export class NoticeStore {
  constructor(private readonly db: Kysely<Database>) {}

  /** 확인 대상 기기 수(자리 목록, 대기실 TV 제외) */
  private async total(db: Kysely<Database> | Transaction<Database> = this.db): Promise<number> {
    const r = await db.selectFrom('messenger.v_place_directory').select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow();
    return Number(r.n);
  }

  /** 공지 행 + 확인 수(자리 목록에 있는 기기만 셈) + 이 기기의 확인 시각 */
  private async rows(viewer: Viewer, where: ReturnType<typeof sql>, db: Kysely<Database> | Transaction<Database> = this.db, limit?: number): Promise<NoticeRow[]> {
    const { rows } = await sql<NoticeRow>`
      SELECT n.id, n.title, n.body, n.pinned, n.author_label, n.author_device_id, n.replaces_id, n.created_at, n.archived_at,
             (SELECT count(*)::int FROM messenger.notice_ack a JOIN messenger.v_place_directory p ON p.device_id = a.device_id
               WHERE a.notice_id = n.id) AS acked,
             (SELECT a.acked_at FROM messenger.notice_ack a WHERE a.notice_id = n.id AND a.device_id = ${viewer.deviceId}) AS acked_here_at
      FROM messenger.notice n
      WHERE ${where}
      ORDER BY n.pinned DESC, coalesce(n.archived_at, n.created_at) DESC, n.id DESC
      ${limit ? sql`LIMIT ${limit}` : sql``}`.execute(db);
    return rows;
  }

  private async one(viewer: Viewer, id: string, db: Kysely<Database> | Transaction<Database> = this.db): Promise<NoticeView> {
    const [row] = await this.rows(viewer, sql`n.id = ${id}`, db);
    if (!row) throw notFound();
    return toView(row, await this.total(db));
  }

  /** 게시 중인 공지(고정 먼저, 최신 순). archived=true 면 최근 내린 공지 */
  async list(viewer: Viewer, opts: { archived?: boolean } = {}): Promise<NoticeList> {
    const [rows, total] = await Promise.all([
      opts.archived ? this.rows(viewer, sql`n.archived_at IS NOT NULL`, this.db, ARCHIVED_LIMIT) : this.rows(viewer, sql`n.archived_at IS NULL`),
      this.total(),
    ]);
    const unacked = opts.archived ? await this.unacked(viewer) : rows.filter((r) => r.acked_here_at === null).length;
    return { notices: rows.map((r) => toView(r, total)), unacked, canWrite: isOwnerOrDesk(viewer) };
  }

  /** 이 기기가 확인하지 않은 게시 중 공지 수 */
  async unacked(viewer: Viewer): Promise<number> {
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM messenger.notice n
      WHERE n.archived_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM messenger.notice_ack a WHERE a.notice_id = n.id AND a.device_id = ${viewer.deviceId})`.execute(this.db);
    return rows[0]?.n ?? 0;
  }

  /**
   * 공지 올리기. replacesId 가 있으면 같은 트랜잭션에서 그 공지를 내린다(고치기 대신 — 원장님 2026-10-26).
   * clientId 가 같으면 처음 것을 돌려준다(두 번 눌러도 한 건). 올린 기기는 확인한 것으로 친다.
   */
  async post(
    viewer: Viewer,
    input: { title: string; body: string; pinned: boolean; sensitiveConfirmed: boolean; clientId?: string; replacesId?: string },
  ): Promise<{ notice: NoticeView; created: boolean; replaced: string | null }> {
    const person = viewer.person;
    if (!person || !isOwnerOrDesk(viewer)) throw writerOnly();
    return this.db.transaction().execute(async (trx) => {
      if (input.clientId) {
        const prev = await trx.selectFrom('messenger.notice').select('id').where('client_id', '=', input.clientId).executeTakeFirst();
        if (prev) return { notice: await this.one(viewer, prev.id, trx), created: false, replaced: null };
      }
      if (input.replacesId) {
        const old = await trx.selectFrom('messenger.notice').select(['id', 'archived_at']).where('id', '=', input.replacesId).forUpdate().executeTakeFirst();
        if (!old) throw new ChatError(404, 'unknown_notice', '대신할 옛 공지를 찾을 수 없습니다.');
        if (old.archived_at) throw new ChatError(409, 'notice_archived', '대신할 옛 공지는 이미 내려졌습니다.');
      }
      const inserted = await trx
        .insertInto('messenger.notice')
        .values({
          title: input.title,
          body: input.body,
          pinned: input.pinned,
          author_device_id: viewer.deviceId,
          author_person_id: person.personId,
          author_account_id: person.accountId,
          author_label: await personLabel(trx, person),
          sensitive_confirmed: input.sensitiveConfirmed,
          client_id: input.clientId ?? null,
          replaces_id: input.replacesId ?? null,
        })
        .onConflict((oc) => oc.column('client_id').where('client_id', 'is not', null).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!inserted) {
        // 같은 clientId 가 거의 동시에 두 번 — 먼저 들어간 것을 돌려준다
        const prev = await trx.selectFrom('messenger.notice').select('id').where('client_id', '=', input.clientId!).executeTakeFirstOrThrow();
        return { notice: await this.one(viewer, prev.id, trx), created: false, replaced: null };
      }
      if (input.replacesId) {
        await trx
          .updateTable('messenger.notice')
          .set({ archived_at: sql<Date>`now()`, archived_by_account_id: person.accountId })
          .where('id', '=', input.replacesId)
          .execute();
      }
      await trx.insertInto('messenger.notice_ack').values({ notice_id: inserted.id, device_id: viewer.deviceId }).onConflict((oc) => oc.doNothing()).execute();
      return { notice: await this.one(viewer, inserted.id, trx), created: true, replaced: input.replacesId ?? null };
    });
  }

  /** 이 기기에서 확인(한 번만 기록, 다시 눌러도 처음 시각 그대로). 내린 공지는 확인하지 않는다 */
  async ack(viewer: Viewer, id: string): Promise<{ notice: NoticeView; created: boolean }> {
    const n = await this.db.selectFrom('messenger.notice').select(['id', 'archived_at']).where('id', '=', id).executeTakeFirst();
    if (!n) throw notFound();
    if (n.archived_at) throw new ChatError(409, 'notice_archived', '내린 공지입니다.');
    const r = await this.db
      .insertInto('messenger.notice_ack')
      .values({ notice_id: id, device_id: viewer.deviceId })
      .onConflict((oc) => oc.doNothing())
      .executeTakeFirst();
    return { notice: await this.one(viewer, id), created: Number(r.numInsertedOrUpdatedRows ?? 0) > 0 };
  }

  /** 상단 고정 켜기·끄기(게시 중인 공지만) */
  async setPinned(viewer: Viewer, id: string, pinned: boolean): Promise<NoticeView> {
    if (!isOwnerOrDesk(viewer)) throw writerOnly();
    return this.db.transaction().execute(async (trx) => {
      const n = await trx.selectFrom('messenger.notice').select(['archived_at']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!n) throw notFound();
      if (n.archived_at) throw new ChatError(409, 'notice_archived', '내린 공지는 고정할 수 없습니다.');
      await trx.updateTable('messenger.notice').set({ pinned }).where('id', '=', id).execute();
      return this.one(viewer, id, trx);
    });
  }

  /** 내리기(되돌리지 않음 — 다시 알릴 내용은 새 공지로). 이미 내린 공지는 그대로 돌려준다 */
  async archive(viewer: Viewer, id: string): Promise<{ notice: NoticeView; changed: boolean }> {
    const person = viewer.person;
    if (!person || !isOwnerOrDesk(viewer)) throw writerOnly();
    return this.db.transaction().execute(async (trx) => {
      const n = await trx.selectFrom('messenger.notice').select(['archived_at']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!n) throw notFound();
      if (n.archived_at) return { notice: await this.one(viewer, id, trx), changed: false };
      await trx.updateTable('messenger.notice').set({ archived_at: sql<Date>`now()`, archived_by_account_id: person.accountId }).where('id', '=', id).execute();
      return { notice: await this.one(viewer, id, trx), changed: true };
    });
  }

  /** 기기별 확인 표(자리 목록 전체 — 확인한 기기는 시각, 아직이면 null). 데스크 → 원장실 → 공용 PC(자리 이름 순) */
  async acks(viewer: Viewer, id: string): Promise<{ notice: NoticeView; places: NoticeAckPlace[] }> {
    const notice = await this.one(viewer, id);
    const { rows } = await sql<{ device_id: string; location: string; purpose: NoticeAckPlace['purpose']; acked_at: Date | null }>`
      SELECT p.device_id, p.location, p.purpose, a.acked_at
      FROM messenger.v_place_directory p
      LEFT JOIN messenger.notice_ack a ON a.device_id = p.device_id AND a.notice_id = ${id}
      ORDER BY CASE p.purpose WHEN 'desk' THEN 0 WHEN 'owner' THEN 1 ELSE 2 END, p.location`.execute(this.db);
    return {
      notice,
      places: rows.map((r) => ({ deviceId: r.device_id, location: r.location, purpose: r.purpose, ackedAt: r.acked_at?.toISOString() ?? null })),
    };
  }
}
