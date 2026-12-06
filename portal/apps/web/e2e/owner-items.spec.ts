// 2026-11-23 원장님 요청 6가지를 역할별로 눌러 보고 화면을 남긴다. 가짜 데이터만 쓴다.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { workableDay } from './owner-helpers';

const ART = '/opt/cursor/artifacts';
/** flows.spec.ts 가 먼저 돌면 원장 비밀번호는 이 값이다. 이 파일만 돌면 첫 로그인에서 같은 값으로 바꾼다. */
const OWNER_PW = 'E2e-owner-pass-2026';
const PIN = '7319';
/**
 * 로그인 횟수 제한은 프로세스·IP당 10분에 30번이다. flows가 같은 서버에서 그 한도를 채우면
 * 김하늘 PIN은 맞는데도 429로 /login에 남는다. 앱 제한은 그대로 두고, 이 파일만 새 프로세스(빈 횟수)에 붙는다.
 * 3101은 보상반차 화면 시험이 쓴다.
 */
const PORT = Number(process.env.E2E_PORT ?? 3100) + 2;
test.use({ baseURL: `http://localhost:${PORT}` });

let loginServer: ChildProcess | undefined;

async function startFreshLoginServer() {
  const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../api');
  const child = spawn(process.execPath, ['src/main.ts'], {
    cwd: apiDir,
    env: { ...process.env, PORT: String(PORT), INTERNAL_PORT: '8082', HOST: '127.0.0.1', LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  loginServer = child;
  let logs = '';
  const keep = (chunk: Buffer) => {
    logs = (logs + chunk.toString()).slice(-2000);
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`로그인용 서버가 바로 끝났습니다(${child.exitCode}): ${logs}`);
    try {
      const res = await fetch(`http://localhost:${PORT}/health`);
      if (res.ok) return;
    } catch {
      // 아직 포트를 열지 않았다.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  child.kill('SIGTERM');
  throw new Error(`로그인용 서버가 뜨지 않았습니다: ${logs}`);
}

async function stopFreshLoginServer() {
  const child = loginServer;
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 3_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const OTP_SCRIPT = `
import pg from 'pg';
import { deriveKey, decrypt, totpAt, stepOf } from '@dental/security';
const admin = process.env.DATABASE_ADMIN_URL ?? 'postgres://postgres:devonly@127.0.0.1:55432/postgres';
const url = new URL(admin);
url.pathname = '/dental_preview';
const client = new pg.Client({ connectionString: url.href });
await client.connect();
try {
  const r = await client.query("SELECT totp_secret, totp_last_step FROM core.account WHERE login_id = 'admin' AND role = 'owner'");
  const row = r.rows[0];
  if (!row || !row.totp_secret) throw new Error('no totp');
  const sealed = Buffer.isBuffer(row.totp_secret) ? row.totp_secret : Buffer.from(row.totp_secret);
  const secret = decrypt(deriveKey('preview-only-session-secret-NOT-for-production-0001', 'totp-secret'), sealed);
  let step = stepOf(Date.now());
  const used = row.totp_last_step === null || row.totp_last_step === undefined ? null : Number(row.totp_last_step);
  if (used !== null && used >= step) {
    const wait = (step + 1) * 30 * 1000 - Date.now() + 300;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    step = stepOf(Date.now());
  }
  process.stdout.write(totpAt(secret, step));
} finally {
  await client.end();
}
`;

/** 이미 등록된 원장 OTP. 미리보기 비밀값으로만 푼다. */
function ownerOtp(): string {
  const api = resolve(dirname(fileURLToPath(import.meta.url)), '../../api');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', OTP_SCRIPT], {
    cwd: api,
    env: process.env,
    encoding: 'utf8',
  }).trim();
  if (!/^\d{6}$/.test(out)) throw new Error(`원장 OTP를 읽지 못했습니다: ${out}`);
  return out;
}

function shot(page: Page, name: string) {
  mkdirSync(ART, { recursive: true });
  return page.screenshot({ path: `${ART}/${name}.png`, fullPage: true });
}

async function enroll(
  browser: Browser,
  baseURL: string,
  label: '원장 PC로 보기' | '데스크 PC로 보기',
  opts?: { viewport?: { width: number; height: number }; hasTouch?: boolean },
) {
  const ctx = await browser.newContext({
    viewport: opts?.viewport,
    hasTouch: opts?.hasTouch,
    isMobile: opts?.hasTouch,
  });
  const page = await ctx.newPage();
  await page.goto(baseURL);
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  await page.getByRole('button', { name: label }).click();
  await expect(page.getByText(`이 브라우저: ${label.replace('로 보기', '')}`)).toBeVisible();
  return { ctx, page };
}

async function stubMessenger(page: Page) {
  await page.route(
    (url) => url.pathname === '/messenger' || url.pathname === '/messenger/',
    (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><h1>가짜 메신저</h1>' }),
  );
}

async function enterPin(page: Page, name: string) {
  const login = page.waitForResponse((r) => r.url().includes('/api/auth/staff') && r.request().method() === 'POST');
  await page.locator('.card.clickable', { hasText: name }).click();
  await expect(page.getByLabel('PIN 0자리 입력됨')).toBeVisible();
  for (const [i, d] of [...PIN].entries()) {
    await page.getByRole('button', { name: d, exact: true }).click();
    await expect(page.getByLabel(`PIN ${i + 1}자리 입력됨`)).toBeVisible();
  }
  const res = await login;
  if (!res.ok()) throw new Error(`직원 로그인 실패 ${res.status()} ${await res.text()}`);
}

async function finishFirstLogin(page: Page) {
  await page.fill('#cur', '12345');
  await page.fill('#new', OWNER_PW);
  await page.fill('#again', OWNER_PW);
  await page.getByRole('button', { name: '다음' }).click();
  const code = await page.locator('.memo.white b').innerText();
  expect(code).toMatch(/^\d{6}$/);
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

/** 첫 로그인이 남아 있으면 보안 설정을 끝내고, 앞 시험이 이미 바꿨으면 그 비밀번호와 OTP로 들어간다. 틀린 비밀번호 시도는 로그인 횟수 제한을 깎으므로 하지 않는다. */
async function setupOwner(page: Page) {
  await page.getByRole('button', { name: /관리자 로그인/ }).click();
  await page.fill('#id', 'admin');
  let otp: string | null = null;
  try {
    otp = ownerOtp();
  } catch (e) {
    if (!String(e).includes('no totp')) throw e;
  }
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

async function staffOf(owner: Page) {
  const list = (await (await owner.request.get('/api/staff')).json()) as { staff: { id: string; name: string }[] };
  const byName = (name: string) => {
    const row = list.staff.find((s) => s.name === name);
    expect(row, name).toBeTruthy();
    return row!;
  };
  return { sky: byName('김하늘'), moon: byName('윤달'), sea: byName('이바다'), lead: byName('강노을') };
}

async function loginStaffOnCalendar(page: Page, name: string) {
  await stubMessenger(page);
  // 로그인하지 않은 자리 기기에는 근태 메뉴가 기본으로 없다(리뷰 1-15, PR-2). 달력 주소로 오면 바로 직원 로그인(2026-12-01), 로그인 뒤 달력으로
  await page.goto('/calendar');
  await expect(page).toHaveURL(/\/login\?next=%2Fcalendar$/);
  await enterPin(page, name);
  await expect(page).toHaveURL(/\/calendar$/, { timeout: 20_000 });
  await expect(page.locator('.cal')).toBeVisible();
}

async function openNextMonth(page: Page) {
  await expect(page).toHaveURL(/\/calendar(\/manage)?$/);
  await expect(page.locator('.cal')).toBeVisible();
  const next = page.getByRole('button', { name: '다음 달' });
  if (await next.isEnabled()) await next.click();
  await expect(page.locator('.cal .cell.can-pick').nth(1)).toBeVisible();
}

type WeekCell = { index: number; day: string; className: string };

/** 한 주(7칸)씩. 화면 아래 줄도 첫 칸을 보이게 한 뒤 날짜·클래스를 읽는다. */
async function weekRows(page: Page): Promise<WeekCell[][]> {
  const cells = page.locator('.cal .cell');
  const n = await cells.count();
  const rows: WeekCell[][] = [];
  for (let i = 0; i < n; i += 7) {
    await cells.nth(i).scrollIntoViewIfNeeded();
    const row: WeekCell[] = [];
    for (let j = i; j < Math.min(i + 7, n); j++) {
      const cell = cells.nth(j);
      await cell.boundingBox();
      row.push({
        index: j,
        day: (await cell.getAttribute('data-day')) ?? '',
        className: (await cell.getAttribute('class')) ?? '',
      });
    }
    rows.push(row);
  }
  return rows;
}

function canPickRuns(row: WeekCell[]): WeekCell[][] {
  const runs: WeekCell[][] = [];
  let cur: WeekCell[] = [];
  for (const cell of row) {
    if (cell.className.split(/\s+/).includes('can-pick')) cur.push(cell);
    else if (cur.length) {
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length) runs.push(cur);
  return runs;
}

function describeRows(rows: WeekCell[][]): string {
  return rows.map((row, i) => `줄 ${i + 1}: ${row.map((c) => `${c.day || '?'} [${c.className}]`).join(' | ')}`).join('\n');
}

test.describe.serial('원장 요청 6가지', () => {
  test.describe.configure({ timeout: 180_000 });
  let owner: Page;
  let staffPage: Page;
  let deskPage: Page;

  test.beforeAll(async ({ browser, baseURL }) => {
    await startFreshLoginServer();
    const r = await enroll(browser, baseURL!, '원장 PC로 보기');
    owner = r.page;
    await setupOwner(owner);
  });

  test.afterAll(async () => {
    await staffPage?.context().close();
    await deskPage?.context().close();
    await owner?.context().close();
    await stopFreshLoginServer();
  });

  test('1. 직원 근태 로그인은 연차 달력(범례·달력)이고 원장 화면 윗부분·보기 탭은 없다', async ({ browser, baseURL }) => {
    const { page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
    // 로그인 전 자리 기기: 근태 메뉴는 기본으로 없다(리뷰 1-15). 달력 주소로 오면 바로 직원 로그인(2026-12-01), 로그인 뒤 달력으로
    await expect(page.locator('.dnav-link[data-nav="messenger"]')).toBeVisible();
    await expect(page.locator('.dnav-link[data-nav="attendance"]')).toHaveCount(0);
    await page.goto('/calendar');
    await expect(page).toHaveURL(/\/login\?next=%2Fcalendar$/);
    await enterPin(page, '김하늘');
    await expect(page).toHaveURL(/\/calendar$/, { timeout: 20_000 });
    await expect(page).not.toHaveURL(/request/);
    // 리뷰 수정 1차 PR-2: 직원 달력에는 '승인 대기만 보기'·'목록으로 보기'가 없다
    await expect(page.getByRole('tablist', { name: '보기' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '승인 대기만 보기' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '목록으로 보기' })).toHaveCount(0);
    await expect(page.locator('.cal-legend')).toBeVisible();
    await expect(page.locator('.cal')).toBeVisible();
    await expect(page.getByRole('heading', { name: '연차 달력 · 승인' })).toHaveCount(0);
    await expect(page.getByText(/점선 이름을 누르면 승인/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '승인', exact: true })).toHaveCount(0);
    await shot(page, 'item1-staff');
    staffPage = page;
  });

  test('2. 근태 메뉴: 원장은 연차달력·연차목록, 직원·데스크는 연차달력·연차상세', async ({ browser, baseURL }) => {
    await owner.goto('/calendar');
    const ownerNav = owner.locator('#dental-subnav');
    await expect(ownerNav.getByRole('link', { name: /^연차달력/ })).toHaveAttribute('href', /\/calendar$/);
    await expect(ownerNav.getByRole('link', { name: '연차목록', exact: true })).toHaveAttribute('href', /\/calendar\?show=list$/);
    await shot(owner, 'item2-owner');

    const desk = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await desk.page.getByRole('button', { name: /관리자 로그인/ }).click();
    await desk.page.fill('#id', 'desk1');
    await desk.page.fill('#pw', 'Preview-desk-2026');
    await desk.page.getByRole('button', { name: '로그인', exact: true }).click();
    await stubMessenger(desk.page);
    await expect(desk.page).toHaveURL(/\/messenger\/?$/);
    await desk.page.goto('/calendar');
    const deskNav = desk.page.locator('#dental-subnav');
    await expect(deskNav.getByRole('link', { name: '연차달력', exact: true })).toBeVisible();
    await expect(deskNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('href', /\/why$/);
    await shot(desk.page, 'item2-desk');
    deskPage = desk.page;

    await staffPage.goto('/calendar');
    const staffNav = staffPage.locator('#dental-subnav');
    await expect(staffNav.getByRole('link', { name: '연차달력', exact: true })).toHaveAttribute('href', /\/calendar$/);
    await expect(staffNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('href', /\/why$/);
    await expect(staffNav.getByRole('link', { name: '연차 신청', exact: true })).toHaveCount(0);
    await expect(staffNav.getByRole('link', { name: '중간관리자', exact: true })).toHaveCount(0);
    await shot(staffPage, 'item2-staff');
  });

  test('3. 연차상세는 본인 잔여 연차 설명이고 직원은 다른 사람을 열지 못한다', async () => {
    const { sky, moon } = await staffOf(owner);
    const page = staffPage;
    await page.goto('/calendar');
    const nav = page.locator('#dental-subnav');
    await expect(nav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('href', /\/why$/);
    await nav.getByRole('link', { name: '연차상세', exact: true }).click();
    await expect(page).toHaveURL(/\/why$/);
    await expect(page.getByRole('heading', { name: /김하늘 님은 왜 [\d.]+일인가요/ })).toBeVisible();
    await expect(page.getByText(/남은 연차/)).toBeVisible();
    await expect(page.locator('.timeline .ev').first()).toBeVisible();
    await expect(page.getByRole('region', { name: '내 연차 신청' })).toBeVisible();
    await expect(nav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('aria-current', 'page');
    await shot(page, 'item3-staff');
    await page.goto(`/why/${sky.id}`);
    await expect(page.getByRole('heading', { name: /김하늘 님은 왜/ })).toBeVisible();
    await expect(nav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('aria-current', 'page');
    // 다른 직원 주소는 본인 연차상세로(서버도 403)
    await page.goto(`/why/${moon.id}`);
    await expect(page).toHaveURL(/\/why$/);
    await expect(page.getByRole('heading', { name: /김하늘 님은 왜/ })).toBeVisible();
    expect((await page.request.get(`/api/leave/staff/${moon.id}`)).status()).toBe(403);
  });

  test('4. 연차달력에서 클릭은 하루만, 다른 날을 누르면 바뀌고, 드래그는 여러 날이다', async () => {
    const page = staffPage;
    await page.goto('/calendar');
    await openNextMonth(page);
    const cells = page.locator('.cal .cell.can-pick');
    const first = await cells.nth(0).getAttribute('data-day');
    const second = await cells.nth(1).getAttribute('data-day');
    expect(first && second && first !== second).toBeTruthy();
    // 2026-12-01: 누르면 바로 신청 창. 닫으면(Escape) 고른 날도 지워지고, 다른 날을 누르면 그 하루만
    await cells.nth(0).locator('.num').click();
    await expect(page.locator('.cal .cell.picked')).toHaveCount(1);
    await expect(page.locator('.cal .cell.picked')).toHaveAttribute('data-day', first!);
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.cal .cell.picked')).toHaveCount(0);
    await cells.nth(1).locator('.num').click();
    await expect(page.locator('.cal .cell.picked')).toHaveCount(1);
    await expect(page.locator('.cal .cell.picked')).toHaveAttribute('data-day', second!);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const from = await cells.nth(1).boundingBox();
    const to = await cells.nth(4).boundingBox();
    expect(from && to).toBeTruthy();
    await page.mouse.move(from!.x + from!.width / 2, from!.y + 12);
    await page.mouse.down();
    await page.mouse.move(to!.x + to!.width / 2, to!.y + 12, { steps: 12 });
    await page.mouse.up();
    await expect.poll(async () => page.locator('.cal .cell.picked').count()).toBe(4);
    await expect(page.getByRole('dialog').getByRole('button', { name: '연차', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('button', { name: '오전 반차' })).toHaveCount(0);
    const selection = await page.evaluate(() => ({
      text: window.getSelection()?.toString() ?? '',
      userSelect: getComputedStyle(document.querySelector('.cal.cal-pick .cell.picked .num')!).userSelect,
    }));
    expect(selection.text).toBe('');
    expect(selection.userSelect).toBe('none');
    await shot(page, 'item4-staff');
  });

  test('4b. 휴대폰 너비에서 터치로 여러 날을 고른다', async ({ browser, baseURL }) => {
    const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기', {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    await loginStaffOnCalendar(page, '김하늘');
    const monthSelect = page.locator('select[aria-label="달 고르기"]');
    const notes: string[] = [];
    let run: WeekCell[] = [];
    let fallbackMonth = '';
    for (let month = 0; month < 14 && run.length < 4; month++) {
      await openNextMonth(page);
      const year = (await page.locator('.cal-card .num').first().innerText()).trim();
      const which = await monthSelect.inputValue();
      const rows = await weekRows(page);
      notes.push(`${year} ${which}\n${describeRows(rows)}`);
      const best = rows.flatMap(canPickRuns).sort((a, b) => b.length - a.length)[0];
      if (best && best.length >= 4) {
        run = best;
        break;
      }
      if (best && best.length >= 3 && !fallbackMonth) fallbackMonth = which;
      if (!(await page.getByRole('button', { name: '다음 달' }).isEnabled())) break;
    }
    if (run.length < 4 && fallbackMonth) {
      if ((await monthSelect.inputValue()) !== fallbackMonth) {
        await monthSelect.selectOption(fallbackMonth);
        await expect(page.locator('.cal .cell.can-pick').nth(1)).toBeVisible();
      }
      const rows = await weekRows(page);
      notes.push(`다시 ${fallbackMonth}\n${describeRows(rows)}`);
      run = rows.flatMap(canPickRuns).sort((a, b) => b.length - a.length)[0] ?? [];
    }
    const detail = notes.join('\n\n');
    expect(run.length, `연속으로 고를 날이 3일 미만입니다.\n${detail}`).toBeGreaterThanOrEqual(3);
    const cells = page.locator('.cal .cell');
    await cells.nth(run[0]!.index).evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'start' }));
    const vp = page.viewportSize()!;
    const points: { x: number; y: number }[] = [];
    for (const cell of run) {
      const box = await cells.nth(cell.index).boundingBox();
      if (!box) break;
      const x = box.x + box.width / 2;
      const y = box.y + 12;
      if (x < 8 || x > vp.width - 8 || y < 8 || y > vp.height - 8) break;
      points.push({ x, y });
      if (points.length === 4) break;
    }
    expect(points.length, `화면 안에서 이을 수 있는 날이 3일 미만입니다.\n${detail}`).toBeGreaterThanOrEqual(3);
    const start = points[0]!;
    const end = points[points.length - 1]!;
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y, id: 0 }] });
    for (let i = 1; i <= 12; i++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: start.x + (end.x - start.x) * (i / 12), y: start.y + (end.y - start.y) * (i / 12), id: 0 }],
      });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const picked = await page.locator('.cal .cell.picked').count();
    const selection = await page.evaluate(() => window.getSelection()?.toString() ?? '');
    expect(selection).toBe('');
    expect(picked, `여러 날(${points.length}일)이 선택되지 않았습니다.\n${detail}`).toBe(points.length);
    // 손을 떼면 신청 창(여러 날이라 연차만). 손가락 탭이 바로 바깥 누름으로 창을 닫지 않는다
    await expect(page.getByRole('dialog').getByRole('button', { name: '연차', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('button', { name: '오전 반차' })).toHaveCount(0);
    await shot(page, 'item4-staff-mobile');
    await ctx.close();
  });

  test('5. 중간관리자(데스크 자리 개인 로그인)는 다른 사람 연차·반차·보상반차를 넣고, 데스크 공용 계정은 못 한다. 확정 삭제는 원장만(사유)', async ({ browser, baseURL }) => {
    const { sky, sea, lead } = await staffOf(owner);
    expect((await owner.request.patch(`/api/staff/${lead.id}`, { data: { canRequestLeaveForOthers: true } })).ok()).toBeTruthy();
    expect((await owner.request.patch(`/api/staff/${sea.id}`, { data: { compensatoryHalfDayEligible: true } })).ok()).toBeTruthy();

    const proxy = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await loginStaffOnCalendar(proxy.page, '강노을');
    await proxy.page.goto('/calendar/manage');
    await proxy.page.getByRole('combobox', { name: '대상 직원' }).selectOption({ label: '이바다' });
    await openNextMonth(proxy.page);
    const day = await workableDay(proxy.page);
    await day.locator('.num').click();
    // 2026-12-01: 누르면 그 직원 이름으로 신청 창. 보상반차는 창의 종류가 아니라 위의 [보상반차] 켜기 버튼
    const box = proxy.page.getByRole('dialog');
    await expect(box).toBeVisible();
    await expect(box.getByRole('heading')).toContainText('이바다');
    await expect(box.getByRole('button', { name: '연차', exact: true })).toBeVisible();
    await expect(box.getByRole('button', { name: '오전 반차' })).toBeVisible();
    await expect(box.getByRole('button', { name: '오후 반차' })).toBeVisible();
    await expect(box.getByRole('button', { name: '보상반차' })).toHaveCount(0);
    await expect(proxy.page.getByRole('button', { name: '보상반차 입력' })).toHaveCount(1);
    // 다른 직원은 '신청 가능 여부'만 보인다(잔여 숫자 없음)
    await expect(box.getByRole('status', { name: '신청 가능 여부' })).toHaveText(/신청 가능|신청할 수 없음/);
    await shot(proxy.page, 'item5-manager');
    await box.getByRole('button', { name: '오전 반차' }).click();
    await expect(proxy.page.getByText('대리 신청을 접수했습니다. 원장님 승인 대기입니다.')).toBeVisible();
    const mine = proxy.page.getByRole('region', { name: '내가 넣은 확정 전 건' });
    await expect(mine.getByText(/이바다/)).toBeVisible();

    const days = await proxy.page.locator('.cal .cell.can-pick').evaluateAll((els) => els.map((el) => el.getAttribute('data-day')).filter((d): d is string => !!d));
    let compOk = false;
    for (const day of days) {
      const res = await proxy.page.request.post('/api/compensatory', { data: { staffId: sea.id, day } });
      if (res.ok()) {
        compOk = true;
        break;
      }
    }
    expect(compOk).toBeTruthy();

    const dates = await proxy.page.evaluate(() => {
      const out: string[] = [];
      for (let i = 1; out.length < 12 && i < 50; i++) {
        const d = new Date(Date.now() + 9 * 3600_000 + i * 86_400_000);
        const wd = d.getUTCDay();
        if (wd === 0 || wd === 6) continue;
        out.push(d.toISOString().slice(0, 10));
      }
      return out;
    });
    let approvedId = '';
    for (const date of dates) {
      const res = await owner.request.post('/api/leave/owner-entries', { data: { staffId: sky.id, date, unit: 'full' } });
      if (res.ok()) {
        approvedId = ((await res.json()) as { request: { id: string } }).request.id;
        break;
      }
    }
    expect(approvedId).not.toBe('');
    const denied = await proxy.page.request.post(`/api/leave/requests/${approvedId}/cancel`);
    expect(denied.status()).toBe(403);
    await proxy.ctx.close();

    // 데스크 공용 계정: 대상 고르기 없음, 대리·보상반차 API 403
    await deskPage.goto('/calendar');
    await openNextMonth(deskPage);
    const deskDay = deskPage.locator('.cal .cell.can-pick').first();
    await deskDay.locator('.num').click();
    const deskBox = deskPage.getByRole('region', { name: '연차 신청' });
    await expect(deskBox.getByRole('combobox', { name: '대상 직원' })).toHaveCount(0);
    await expect(deskBox.getByRole('button', { name: '보상반차' })).toHaveCount(0);
    await shot(deskPage, 'item5-desk');
    expect((await deskPage.request.post('/api/leave/requests', { data: { staffId: sky.id, date: dates[0], unit: 'full' } })).status()).toBe(403);
    expect((await deskPage.request.post('/api/compensatory', { data: { staffId: sea.id, day: dates[0] } })).status()).toBe(403);
    const deskDenied = await deskPage.request.post(`/api/leave/requests/${approvedId}/cancel`);
    expect(deskDenied.status()).toBe(403);

    // 원장: 확정 건 취소(사유는 묻지 않음 — 2026-11-27 원장님)
    await owner.goto(`/owner/staff/${sky.id}`);
    const entry = owner.getByRole('region', { name: '연차 넣기' });
    await expect(entry.getByRole('button', { name: '취소' }).first()).toBeVisible();
    await shot(owner, 'item5-owner');
    // 확인 창 하나. 사유 칸 없이 '연차 취소하기'가 바로 눌린다
    await entry.getByRole('button', { name: '취소' }).first().click();
    const cancelDlg = owner.getByRole('dialog');
    await expect(cancelDlg.getByLabel('사유')).toHaveCount(0);
    await cancelDlg.getByRole('button', { name: '연차 취소하기' }).click();
    await expect(owner.getByText(/연차를 취소했습니다/)).toBeVisible();
    expect((await owner.request.patch(`/api/staff/${lead.id}`, { data: { canRequestLeaveForOthers: false } })).ok()).toBeTruthy();
  });

  test('6. 신청한 사람은 승인 전에 자기 신청을 취소할 수 있다', async () => {
    const page = staffPage;
    await page.goto('/calendar');
    await openNextMonth(page);
    const pick = await workableDay(page);
    const day = await pick.getAttribute('data-day');
    await pick.locator('.num').click();
    await page.getByRole('dialog').getByRole('button', { name: '연차', exact: true }).click();
    await expect(page.getByText('연차 신청이 접수되었습니다')).toBeVisible();
    await page.goto('/calendar');
    await openNextMonth(page);
    const chip = page.locator(`.cal [data-day="${day}"]`).getByRole('button', { name: /김하늘 .*신청 중/ });
    await expect(chip).toHaveCount(1);
    await chip.click();
    const cancel = page.getByRole('region', { name: '내 연차' }).getByRole('button', { name: '신청 취소' });
    await expect(cancel).toBeVisible();
    await shot(page, 'item6-staff');
    await cancel.click();
    await expect(page.getByText('신청을 취소했습니다.')).toBeVisible();
    await expect(page.locator(`.cal [data-day="${day}"] button.name-chip.pending`)).toHaveCount(0);
  });

  // 2026-12-01 직원 달력 신청 창: 원장 달력(고르기 없음·취소/바꾸기 창)과 데스크 공용 계정(달력 아래 신청 칸)은 그대로
  for (const viewport of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
    test(`7. 원장·데스크 달력은 날짜를 눌러도 새 신청 창이 뜨지 않는다 (${viewport.tag}px)`, async () => {
      await owner.setViewportSize(viewport);
      await owner.goto('/calendar');
      await expect(owner.locator('.cal')).toBeVisible();
      await expect(owner.locator('.cal.cal-pick')).toHaveCount(0);
      const ownerDay = owner.locator('.cal .cell:not(.outside):not(.has):not(.holiday):not(.closure):not(.sunday)').last();
      await ownerDay.locator('.num').click();
      await expect(owner.locator('[data-leave-apply-dialog]')).toHaveCount(0);
      await expect(owner.locator('[data-comp-people-dialog]')).toHaveCount(0);
      await shot(owner, `item7-owner-${viewport.tag}`);
      await owner.setViewportSize({ width: 1180, height: 820 });

      await deskPage.setViewportSize(viewport);
      await deskPage.goto('/calendar');
      await openNextMonth(deskPage);
      await deskPage.locator('.cal .cell.can-pick').first().locator('.num').click();
      const deskBox = deskPage.getByRole('region', { name: '연차 신청' });
      await expect(deskBox.getByRole('button', { name: '신청', exact: true })).toBeVisible();
      await expect(deskBox.getByLabel('사유')).toBeVisible();
      await expect(deskPage.locator('[data-leave-apply-dialog]')).toHaveCount(0);
      await expect(deskPage.getByRole('dialog')).toHaveCount(0);
      await shot(deskPage, `item7-desk-${viewport.tag}`);
      await deskPage.setViewportSize({ width: 1180, height: 820 });
    });
  }
});
