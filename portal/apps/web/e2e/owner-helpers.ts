// 원장 화면 시험 도우미(가짜 데이터 미리보기 서버). 시험 파일마다 새 서버 프로세스에 붙어 로그인 횟수 제한을 나누지 않는다.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';

export const OWNER_PW = 'E2e-owner-pass-2026';
export const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../api');

export async function startServer(port: number, internalPort: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['src/main.ts'], {
    cwd: API_DIR,
    env: { ...process.env, PORT: String(port), INTERNAL_PORT: String(internalPort), HOST: '127.0.0.1', LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  const keep = (c: Buffer) => (logs = (logs + c.toString()).slice(-2000));
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`시험용 서버가 바로 끝났습니다(${child.exitCode}): ${logs}`);
    try {
      if ((await fetch(`http://localhost:${port}/health`)).ok) return child;
    } catch {
      // 아직 포트를 열지 않았다
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill('SIGTERM');
  throw new Error(`시험용 서버가 뜨지 않았습니다: ${logs}`);
}

export async function stopServer(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((r) => {
    const t = setTimeout(() => (child.kill('SIGKILL'), r()), 3_000);
    child.once('exit', () => (clearTimeout(t), r()));
  });
}

/** 미리보기 DB 에 SQL 한 줄(시험 자료 준비용). 결과 행을 JSON 으로 */
export function sqlRows<T = Record<string, unknown>>(query: string, params: unknown[] = []): T[] {
  const script = `
import pg from 'pg';
const admin = process.env.DATABASE_ADMIN_URL ?? 'postgres://postgres:devonly@127.0.0.1:55432/postgres';
const url = new URL(admin); url.pathname = '/dental_preview';
const c = new pg.Client({ connectionString: url.href }); await c.connect();
try { const r = await c.query(process.env.Q, JSON.parse(process.env.P)); process.stdout.write(JSON.stringify(r.rows)); } finally { await c.end(); }`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: API_DIR, env: { ...process.env, Q: query, P: JSON.stringify(params) }, encoding: 'utf8' });
  return JSON.parse(out) as T[];
}

const OTP_SCRIPT = `
import pg from 'pg';
import { deriveKey, decrypt, totpAt, stepOf } from '@dental/security';
const admin = process.env.DATABASE_ADMIN_URL ?? 'postgres://postgres:devonly@127.0.0.1:55432/postgres';
const url = new URL(admin); url.pathname = '/dental_preview';
const client = new pg.Client({ connectionString: url.href }); await client.connect();
try {
  const r = await client.query("SELECT totp_secret, totp_last_step FROM core.account WHERE login_id = 'admin' AND role = 'owner'");
  const row = r.rows[0];
  if (!row || !row.totp_secret) throw new Error('no totp');
  const sealed = Buffer.isBuffer(row.totp_secret) ? row.totp_secret : Buffer.from(row.totp_secret);
  const secret = decrypt(deriveKey('preview-only-session-secret-NOT-for-production-0001', 'totp-secret'), sealed);
  let step = stepOf(Date.now());
  const used = row.totp_last_step == null ? null : Number(row.totp_last_step);
  if (used !== null && used >= step) {
    const wait = (step + 1) * 30 * 1000 - Date.now() + 300;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    step = stepOf(Date.now());
  }
  process.stdout.write(totpAt(secret, step));
} finally { await client.end(); }`;

function ownerOtp(): string | null {
  try {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', OTP_SCRIPT], { cwd: API_DIR, env: process.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return /^\d{6}$/.test(out) ? out : null;
  } catch (e) {
    if (String(e).includes('no totp') || String((e as { stdout?: string }).stdout ?? '') === '') return null;
    throw e;
  }
}

export async function stubMessenger(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/messenger' || url.pathname === '/messenger/',
    (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><h1>가짜 메신저</h1>' }),
  );
}

export async function enroll(browser: Browser, baseURL: string, label: '원장 PC로 보기' | '데스크 PC로 보기', viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await page.goto(baseURL);
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  await page.getByRole('button', { name: label }).click();
  await expect(page.getByText(`이 브라우저: ${label.replace('로 보기', '')}`)).toBeVisible();
  return { ctx, page };
}

async function finishFirstLogin(page: Page) {
  await page.fill('#cur', '12345');
  await page.fill('#new', OWNER_PW);
  await page.fill('#again', OWNER_PW);
  await page.getByRole('button', { name: '다음' }).click();
  const code = await page.locator('.memo.white b').innerText();
  await page.fill('input[aria-label="OTP 6자리"]', code);
  await page.getByRole('button', { name: '확인하고 다음' }).click();
  await page.evaluate(() => {
    window.print = () => {};
  });
  await page.getByRole('button', { name: '복구 코드 인쇄' }).click();
  await page.getByText('인쇄한 코드를 안전한 곳에 보관했습니다').click();
  await stubMessenger(page);
  await page.getByRole('button', { name: '설정 완료하고 시작하기' }).click();
  await expect(page).toHaveURL(/\/messenger\/?$/);
}

/** 첫 로그인이 남아 있으면 보안 설정을 끝내고, 앞 시험이 이미 바꿨으면 그 비밀번호와 OTP로 들어간다 */
export async function loginOwner(page: Page): Promise<void> {
  await page.getByRole('button', { name: /관리자 로그인/ }).click();
  await page.fill('#id', 'admin');
  const otp = ownerOtp();
  if (!otp) {
    await page.fill('#pw', '12345');
    await page.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(page.getByText('첫 로그인 보안 설정')).toBeVisible();
    await finishFirstLogin(page);
    return;
  }
  await stubMessenger(page);
  await page.fill('#pw', OWNER_PW);
  await page.fill('#otp', otp);
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(page).toHaveURL(/\/(messenger\/?|owner\/?)$/);
}

/**
 * 달력에서 실제로 신청할 수 있는 첫 칸(.can-pick). 미리보기 가짜 데이터는 법정 공휴일(core.kr_public_holiday)을
 * 달력 표(core.calendar_day)에 옮기지 않아(운영은 공휴일 갱신이 옮김) 1/1 같은 날이 고를 수 있게 보이지만 서버는 거절한다.
 * 실행일에 따라 다음 달 첫 칸이 그런 날이 되므로(2026-12-01 → 2027-01-01) 법정 공휴일은 건너뛴다.
 */
export async function workableDay(page: Page): Promise<Locator> {
  const cells = page.locator('.cal .cell.can-pick:not(.outside)');
  await expect(cells.first()).toBeVisible();
  const days = await cells.evaluateAll((els) => els.map((el) => el.getAttribute('data-day') ?? '').filter(Boolean));
  const off = new Set<string>();
  for (const year of new Set(days.map((d) => d.slice(0, 4)))) {
    const res = await page.request.get(`/api/holidays?year=${year}`);
    expect(res.ok()).toBeTruthy();
    for (const h of ((await res.json()) as { days: { day: string }[] }).days) off.add(String(h.day).slice(0, 10));
  }
  const day = days.find((d) => !off.has(d));
  expect(day, `법정 공휴일이 아닌 고를 수 있는 날이 없습니다: ${days.join(', ')}`).toBeTruthy();
  return page.locator(`.cal .cell.can-pick[data-day="${day}"]`);
}
