// 자동 출석 내부 소켓. 공개 포트·세션 확인 포트에 올리지 않는다.
// 인증은 Authorization: Bearer 만. 쿼리·쿠키·신뢰 헤더는 받지 않는다. 본문에 MAC을 넣으면 거절한다.
import { timingSafeEqual, createHash } from 'node:crypto';
import { chmodSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Db } from './db/index.ts';
import { REDACT_PATHS } from './logging.ts';

const DEVICES = '/internal/lan-presence/devices';
const SEEN = '/internal/lan-presence/observations';

function tokenOk(header: string | undefined, fileToken: string): boolean {
  const m = /^Bearer ([\x21-\x7e]{16,200})$/.exec(header ?? '');
  const presented = createHash('sha256').update(m?.[1] ?? '', 'utf8').digest();
  const expected = createHash('sha256').update(fileToken, 'utf8').digest();
  return !!m && timingSafeEqual(presented, expected);
}

function readToken(path: string | null): string | null {
  if (!path) return null;
  try {
    const mode = statSync(path).mode & 0o777;
    if ((mode & 0o077) !== 0) return null;
    const text = readFileSync(path, 'utf8').trim();
    return text.length >= 16 ? text : null;
  } catch {
    return null;
  }
}

function hasMac(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasMac);
  return Object.keys(value as object).some((k) => k.toLowerCase() === 'mac' || hasMac((value as Record<string, unknown>)[k]));
}

export function buildLanPresenceServer(db: Db, tokenFile: string | null, logLevel: string): FastifyInstance {
  const app = Fastify({
    logger: { level: logLevel, redact: { paths: REDACT_PATHS, censor: '[가림]' } },
    bodyLimit: 16 * 1024,
    trustProxy: false,
  });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => {
    try {
      done(null, JSON.parse(String(body)));
    } catch {
      const e = new Error('bad json') as Error & { statusCode: number };
      e.statusCode = 400;
      done(e, undefined);
    }
  });

  app.addHook('onRequest', async (req, reply) => {
    const path = req.url.split('?')[0];
    if (req.url.includes('?')) {
      const q = new URL(req.url, 'http://local').searchParams;
      if (q.has('token') || q.has('access_token')) {
        return reply.status(401).send({ code: 'unauthorized', message: 'bearer token required' });
      }
    }
    if (!((path === DEVICES && req.method === 'GET') || (path === SEEN && req.method === 'POST'))) {
      return reply.status(404).send({ code: 'not_found', message: 'not found' });
    }
    const token = readToken(tokenFile);
    if (!token) return reply.status(503).send({ code: 'not_configured', message: 'presence token is not installed' });
    if (!tokenOk(req.headers.authorization, token)) {
      return reply.status(401).send({ code: 'unauthorized', message: 'bearer token required' });
    }
    return undefined;
  });

  app.get(DEVICES, async (_req, reply) => {
    const { rows } = await sql<{ staff_id: string; mac: string }>`SELECT staff_id, mac FROM attendance.lan_list_devices()`.execute(db);
    reply.header('cache-control', 'no-store');
    return { devices: rows.map((r) => ({ staffId: r.staff_id, mac: r.mac })) };
  });

  app.post(SEEN, async (req, reply) => {
    const body = req.body as { observations?: unknown } | null;
    if (!body || typeof body !== 'object' || hasMac(body) || !Array.isArray(body.observations) || body.observations.length > 100) {
      return reply.status(400).send({ code: 'bad_request', message: 'observations only' });
    }
    const results: { staffId: string; result: string }[] = [];
    for (const item of body.observations) {
      if (!item || typeof item !== 'object' || hasMac(item)) {
        return reply.status(400).send({ code: 'bad_request', message: 'observations only' });
      }
      const row = item as { staffId?: unknown; seenAt?: unknown };
      if (typeof row.staffId !== 'string' || typeof row.seenAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(row.seenAt)) {
        return reply.status(400).send({ code: 'bad_request', message: 'staffId and seenAt' });
      }
      const seen = new Date(row.seenAt);
      if (Number.isNaN(seen.getTime())) return reply.status(400).send({ code: 'bad_request', message: 'seenAt' });
      const { rows } = await sql<{ lan_note_seen: string }>`SELECT attendance.lan_note_seen(${row.staffId}::uuid, ${seen}::timestamptz)`.execute(db);
      results.push({ staffId: row.staffId, result: rows[0]?.lan_note_seen ?? 'skipped' });
    }
    reply.header('cache-control', 'no-store');
    return { results };
  });

  return app;
}

export async function listenLanPresence(app: FastifyInstance, dir: string): Promise<void> {
  const sock = join(dir, 'api.sock');
  try {
    unlinkSync(sock);
  } catch {
    /* 처음 */
  }
  await app.listen({ path: sock });
  chmodSync(sock, 0o660);
}
