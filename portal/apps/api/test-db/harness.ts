// API 통합 테스트 도구: 임시 PostgreSQL DB(가짜 데이터만) + 실제 서버(buildServer) + 요청 도우미.
// 먼저 `pnpm db:up`으로 개발용 DB를 켜야 한다(CI는 PostgreSQL 18 서비스를 띄움).
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type pg from 'pg';
import { createTestDb, type TestDb } from '@dental/db/testing';
import { generateTotpSecret, hashSecret, stepOf, tokenDigest, totpAt } from '@dental/security';
import { loadConfig, type AppConfig } from '../src/config.ts';
import { createDb, type Db } from '../src/db/index.ts';
import { buildServer } from '../src/server.ts';
import { sealTotp } from '../src/services/secrets.ts';
import type { FastifyInstance } from 'fastify';

export const OWNER = { loginId: 'owner1', password: 'Owner-pass-2026x' };
export const DESK = { loginId: 'desk1', password: 'Desk-pass-2026x' };
export const PIN = '7392';

export interface Res {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  headers: Record<string, unknown>;
  raw: Buffer;
}

export interface Harness {
  db: TestDb;
  m: pg.Client;
  app: FastifyInstance;
  appDb: Db;
  config: AppConfig;
  logs: string[];
  /** 서버 시계를 앞으로 돌린다(밀리초) */
  advance(ms: number): void;
  resetClock(): void;
  /** 서버가 쓰는 시계(advance로 돌린 시각) */
  clock: () => Date;
  ownerId: string;
  totpSecret: Buffer;
  device(purpose: 'kiosk' | 'desk' | 'owner' | 'station' | 'display', name?: string, location?: string): Promise<{ id: string; cookie: string }>;
  call(method: string, url: string, opts?: { cookie?: string; body?: unknown; headers?: Record<string, string>; remoteAddress?: string }): Promise<Res>;
  loginOwner(deviceCookie: string): Promise<string>;
  loginDesk(deviceCookie: string, creds?: { loginId: string; password: string }): Promise<string>;
  loginStaff(deviceCookie: string, staffId: string, pin?: string): Promise<string>;
  addStaff(name: string, opts?: { hire?: string; minutes?: number[]; breaks?: number[] | null; desk?: boolean }): Promise<{ staffId: string; accountId: string; deskAccountId?: string }>;
  close(): Promise<void>;
}

export function cookieFrom(res: Res, name: string): string | null {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  for (const c of list) {
    const m = new RegExp(`^${name}=([^;]*)`).exec(String(c));
    if (m && m[1]) return `${name}=${m[1]}`;
  }
  return null;
}

/** 서울 날짜 기준 오늘(YYYY-MM-DD) */
export function seoulToday(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

/** from 다음 날부터 평일(월~금) n개 */
export function nextWeekdays(from: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 1; out.length < n; i++) {
    const day = addDaysIso(from, i);
    const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (dow >= 1 && dow <= 5) out.push(day);
  }
  return out;
}

/** overrides: 설정 일부를 바꿔 서버를 띄운다(예: 업무망 대역·믿을 앞단 주소 시험, 직원 명부 파일 폴더) */
export async function setup(overrides: Partial<Pick<AppConfig, 'lanCidrs' | 'trustedProxies' | 'staffRosterDir'>> = {}): Promise<Harness> {
  const db = await createTestDb();
  const m = await db.connect('migrator');
  const dataDir = mkdtempSync(join(tmpdir(), 'dental-api-'));
  const commandTriggerDir = join(dataDir, 'command-queue');
  const opsAgentTriggerDir = join(dataDir, 'ops-trigger');
  mkdirSync(commandTriggerDir);
  mkdirSync(opsAgentTriggerDir);
  const config = loadConfig({
    PREVIEW_DATABASE_URL: db.url('app_login'),
    PREVIEW_DATA_DIR: dataDir,
    LOG_LEVEL: 'info',
    COMMAND_TRIGGER_DIR: commandTriggerDir,
    OPS_AGENT_TRIGGER_DIR: opsAgentTriggerDir,
    OPS_AGENT_REFRESH_WAIT_MS: '0',
  });
  Object.assign(config, overrides);
  let offset = 0;
  const clock = () => new Date(Date.now() + offset);
  const logs: string[] = [];
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  const appDb = createDb(config.databaseUrl);
  const app = buildServer(config, { db: appDb, clock, logStream });
  await app.ready();

  const totpSecret = generateTotpSecret();
  const owner = await m.query(
    `INSERT INTO core.account (role, login_id, password_hash, setup_completed_at, password_changed_at, totp_secret)
     VALUES ('owner', $1, $2, now(), now(), $3) RETURNING id`,
    [OWNER.loginId, await hashSecret(OWNER.password), sealTotp(config, totpSecret)],
  );
  const pinHash = await hashSecret(PIN);
  const deskHash = await hashSecret(DESK.password);

  const h: Harness = {
    db,
    m,
    app,
    appDb,
    config,
    logs,
    advance: (ms) => {
      offset += ms;
    },
    resetClock: () => {
      offset = 0;
    },
    clock,
    ownerId: owner.rows[0].id,
    totpSecret,
    async device(purpose, name = `${purpose}-${randomBytes(3).toString('hex')}`, location) {
      const token = randomBytes(32).toString('base64url');
      const r = await m.query(`INSERT INTO core.device (name, purpose, token_hash, location) VALUES ($1, $2, $3, $4) RETURNING id`, [
        name,
        purpose,
        tokenDigest(config.secrets.DEVICE_TOKEN_KEY, token),
        location ?? (purpose === 'station' ? `가짜 체어 ${randomBytes(3).toString('hex')}` : null),
      ]);
      return { id: r.rows[0].id, cookie: `dco_device=${token}` };
    },
    async call(method, url, opts = {}) {
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: { ...(opts.cookie ? { cookie: opts.cookie } : {}), ...(opts.headers ?? {}) },
        ...(opts.remoteAddress ? { remoteAddress: opts.remoteAddress } : {}),
        ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
      });
      let body: unknown = null;
      const type = String(res.headers['content-type'] ?? '');
      if (type.includes('json')) body = res.json();
      return { status: res.statusCode, body, headers: res.headers as Record<string, unknown>, raw: res.rawPayload };
    },
    async loginOwner(deviceCookie) {
      await m.query('UPDATE core.account SET totp_last_step = NULL, failed_attempts = 0, locked_until = NULL WHERE id = $1', [h.ownerId]);
      const otp = totpAt(totpSecret, stepOf(clock().getTime()));
      const res = await h.call('POST', '/api/auth/login', { cookie: deviceCookie, body: { ...OWNER, otp } });
      if (res.status !== 200) throw new Error(`원장 로그인 실패: ${res.status} ${JSON.stringify(res.body)}`);
      return `${deviceCookie}; ${cookieFrom(res, 'dco_session')}`;
    },
    async loginDesk(deviceCookie, creds = DESK) {
      const res = await h.call('POST', '/api/auth/login', { cookie: deviceCookie, body: creds });
      if (res.status !== 200) throw new Error(`데스크 로그인 실패: ${res.status} ${JSON.stringify(res.body)}`);
      return `${deviceCookie}; ${cookieFrom(res, 'dco_session')}`;
    },
    async loginStaff(deviceCookie, staffId, pin = PIN) {
      const res = await h.call('POST', '/api/auth/staff', { cookie: deviceCookie, body: { staffId, pin } });
      if (res.status !== 200) throw new Error(`직원 로그인 실패: ${res.status} ${JSON.stringify(res.body)}`);
      return `${deviceCookie}; ${cookieFrom(res, 'dco_session')}`;
    },
    async addStaff(name, opts = {}) {
      const hire = opts.hire ?? '2024-03-04';
      const s = await m.query(`INSERT INTO core.staff (name, job_title, hire_date, phone) VALUES ($1, '치과위생사', $2, '010-0000-0000') RETURNING id`, [name, hire]);
      const staffId: string = s.rows[0].id;
      await m.query(`INSERT INTO core.staff_private (staff_id, gender, birth_date, address) VALUES ($1, 'female', '1990-05-05', '가상시 가상로 7 (가짜)')`, [staffId]);
      await m.query(
        `INSERT INTO core.work_term (staff_id, period, employment_type, daily_minutes, daily_break_minutes) VALUES ($1, daterange($2::date, NULL), 'regular', $3, $4)`,
        [staffId, hire, opts.minutes ?? [480, 480, 480, 480, 480, 0, 0], opts.breaks === undefined ? null : opts.breaks],
      );
      const a = await m.query(`INSERT INTO core.account (staff_id, role, pin_hash, pin_is_initial) VALUES ($1, 'staff', $2, false) RETURNING id`, [staffId, pinHash]);
      let deskAccountId: string | undefined;
      if (opts.desk) {
        const dsk = await m.query(`INSERT INTO core.account (staff_id, role, login_id, password_hash) VALUES ($1, 'desk', $2, $3) RETURNING id`, [
          staffId,
          DESK.loginId,
          deskHash,
        ]);
        deskAccountId = dsk.rows[0].id;
      }
      return { staffId, accountId: a.rows[0].id, deskAccountId };
    },
    async close() {
      await app.close();
      await appDb.destroy();
      await m.end();
      await db.drop();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return h;
}
