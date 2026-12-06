// 저장은 포털 0016 messenger.system_notice (이미 있는 표). 새 DDL 없음.
// - UNIQUE(source, external_id) 로 재시도·동시 수신을 한 건으로 만든다. UPDATE 권한이 없으므로 첫 내용이 남는다.
// - body 칸은 varchar(300) 이라 명단을 넣지 않는다. 이름·전화가 있는 전문은 target_value.text 에만 둔다.
// - id 는 앱이 만든다. 0016 은 identity 시퀀스 사용 권한을 messenger_app 에 주지 않았다.
import { randomBytes } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db.js';
import {
  DENTWEB_LIST_LIMIT,
  DENTWEB_SAFE_BODY,
  DENTWEB_SOURCE,
  DENTWEB_TITLES,
  isDentwebKind,
  isSafeReportLink,
  reportLink,
  textSha256,
  type DentwebInput,
  type DentwebKind,
  type DentwebReport,
} from './contract.js';

export type AcceptResult = { ok: true; report: DentwebReport; created: boolean } | { ok: false; code: 'external_id_conflict' };

export interface DentwebStore {
  accept(input: DentwebInput): Promise<AcceptResult>;
  list(): Promise<DentwebReport[]>;
  get(id: string): Promise<DentwebReport | null>;
}

type TargetValue = { role?: unknown; text?: unknown; sha256?: unknown };

type StoredRow = {
  id: string;
  kind: string;
  external_id: string;
  title: string;
  link: string | null;
  created_at: Date;
  target_value: TargetValue;
};

function newReportId(): string {
  const n = randomBytes(6).readUIntBE(0, 6);
  return String(n === 0 ? 1 : n);
}

function pgInfo(err: unknown): { code: string | undefined; constraint: string | undefined } {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  return { code: e.code ?? e.cause?.code, constraint: e.constraint ?? e.cause?.constraint };
}

function rowToReport(row: StoredRow): DentwebReport | null {
  if (!isDentwebKind(row.kind)) return null;
  if (row.target_value?.role !== 'owner' || typeof row.target_value.text !== 'string' || !row.target_value.text) return null;
  const link = row.link && isSafeReportLink(row.link) ? row.link : reportLink(row.kind, row.external_id);
  return {
    id: row.id,
    kind: row.kind,
    externalId: row.external_id,
    title: row.title,
    text: row.target_value.text,
    link,
    createdAt: row.created_at.toISOString(),
  };
}

export class PgDentwebStore implements DentwebStore {
  constructor(private readonly db: Kysely<Database>) {}

  async accept(input: DentwebInput): Promise<AcceptResult> {
    const title = DENTWEB_TITLES[input.kind];
    const link = reportLink(input.kind, input.externalId);
    const sha256 = textSha256(input.text);
    const target = JSON.stringify({ role: 'owner', text: input.text, sha256 });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.db.transaction().execute(async (trx) => {
          const id = newReportId();
          const inserted = await sql<{ id: string; created_at: Date }>`
            INSERT INTO messenger.system_notice
              (id, source, external_id, kind, level, title, body, target_type, target_value, link)
            OVERRIDING SYSTEM VALUE
            VALUES
              (${id}::bigint, ${DENTWEB_SOURCE}, ${input.externalId}, ${input.kind}, 1, ${title}, ${DENTWEB_SAFE_BODY},
               'role', ${target}::jsonb, ${link})
            ON CONFLICT (source, external_id) DO NOTHING
            RETURNING id::text AS id, created_at`.execute(trx);
          const fresh = inserted.rows[0];
          if (fresh) {
            return {
              ok: true as const,
              created: true,
              report: { id: fresh.id, kind: input.kind, externalId: input.externalId, title, text: input.text, link, createdAt: fresh.created_at.toISOString() },
            };
          }
          const prev = await this.one(trx, { externalId: input.externalId });
          if (!prev || prev.kind !== input.kind || prev.text !== input.text || textSha256(prev.text) !== sha256) {
            return { ok: false as const, code: 'external_id_conflict' as const };
          }
          return { ok: true as const, created: false, report: prev };
        });
      } catch (err) {
        const info = pgInfo(err);
        if (info.code === '23505' && info.constraint === 'system_notice_pkey' && attempt === 0) continue;
        throw err;
      }
    }
    throw new Error('dentweb_db');
  }

  async list(): Promise<DentwebReport[]> {
    const { rows } = await sql<StoredRow>`
      SELECT id::text AS id, kind, external_id, title, link, created_at, target_value
        FROM messenger.system_notice
       WHERE source = ${DENTWEB_SOURCE}
         AND target_type = 'role'
         AND target_value->>'role' = 'owner'
       ORDER BY created_at DESC, id DESC
       LIMIT ${DENTWEB_LIST_LIMIT}`.execute(this.db);
    return rows.map(rowToReport).filter((r): r is DentwebReport => r !== null);
  }

  async get(id: string): Promise<DentwebReport | null> {
    return this.one(this.db, { id });
  }

  private async one(db: Kysely<Database>, key: { id: string } | { externalId: string }): Promise<DentwebReport | null> {
    const where = 'id' in key ? sql`id = ${key.id}::bigint` : sql`external_id = ${key.externalId}`;
    const { rows } = await sql<StoredRow>`
      SELECT id::text AS id, kind, external_id, title, link, created_at, target_value
        FROM messenger.system_notice
       WHERE source = ${DENTWEB_SOURCE} AND ${where}`.execute(db);
    const row = rows[0];
    return row ? rowToReport(row) : null;
  }
}

type MemoryRow = DentwebReport & { sha256: string };

export type DentwebMemoryState = { rows: MemoryRow[] };

export function dentwebMemoryState(): DentwebMemoryState {
  return { rows: [] };
}

/** 시험용. state 를 넘기면 새 인스턴스(다시 켜기)도 같은 기록을 본다. */
export class MemoryDentwebStore implements DentwebStore {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly state: DentwebMemoryState = dentwebMemoryState()) {}

  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  accept(input: DentwebInput): Promise<AcceptResult> {
    return this.lock(async () => {
      const sha256 = textSha256(input.text);
      const prev = this.state.rows.find((r) => r.externalId === input.externalId);
      if (prev) {
        if (prev.kind !== input.kind || prev.text !== input.text || prev.sha256 !== sha256) return { ok: false, code: 'external_id_conflict' };
        return { ok: true, created: false, report: prev };
      }
      const report: MemoryRow = {
        id: String(this.state.rows.length + 1),
        kind: input.kind,
        externalId: input.externalId,
        title: DENTWEB_TITLES[input.kind],
        text: input.text,
        link: reportLink(input.kind, input.externalId),
        createdAt: new Date().toISOString(),
        sha256,
      };
      this.state.rows.push(report);
      return { ok: true, created: true, report };
    });
  }

  list(): Promise<DentwebReport[]> {
    return this.lock(async () => this.state.rows.slice().reverse().slice(0, DENTWEB_LIST_LIMIT).map(strip));
  }

  get(id: string): Promise<DentwebReport | null> {
    return this.lock(async () => {
      const row = this.state.rows.find((r) => r.id === id);
      return row ? strip(row) : null;
    });
  }
}

function strip(row: MemoryRow): DentwebReport {
  const { sha256: _s, ...report } = row;
  return report;
}

export type { DentwebKind };
