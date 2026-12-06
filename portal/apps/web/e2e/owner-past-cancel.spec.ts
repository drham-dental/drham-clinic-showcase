// 원장 '지난 연차 취소' 화면(2026-11-27 원장님: "취소버튼 없어 / 다시 확인 후 만들어줘", 권한표 B).
// 원장 화면 세 곳(연차상세 /why/:id · 연차달력 칩과 그날 목록 · 목록으로 보기)에서
//   (a) 확정·지난 (b) 확정·미래 (c) 미확정·지난 (d) 미확정·미래 건마다 취소 버튼이 보이는지,
//   사유 칸이 없고 버튼이 바로 눌리는지(2026-11-27 원장님 "원장이 취소하는 경우 사유 묻지말아줘"), 누르면 그 건이 사라지고 잔여 연차가 바뀌는지,
//   실패 이유(다른 창에서 먼저 취소 → 409)가 창에 보이는지를 1180px·390px 로 누르고 사진을 남긴다.
// 직원·중간관리자 화면에는 원장 버튼이 없는지도 본다. 가짜 데이터(미리보기)만 쓴다.
// 사진: E2E_SHOTS 가 있으면 그 폴더에 owner-cancel-*.png.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const OWNER_PW = 'E2e-owner-pass-2026';
const PIN = '7319';
/** 로그인 횟수 제한(프로세스·IP당)을 다른 시험과 나누지 않게 새 서버 프로세스에 붙는다. 3101 보상반차, 3102 owner-items */
const PORT = Number(process.env.E2E_PORT ?? 3100) + 3;
test.use({ baseURL: `http://localhost:${PORT}` });

const API_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../api');
let server: ChildProcess | undefined;
/** 원장 로그인은 이 파일에서 한 번만(OTP 는 30초 단계마다 한 번 → 시험마다 로그인하면 최대 30초씩 기다림) */
let ownerSession: { ctx: BrowserContext; page: Page } | undefined;
async function ownerPage(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  if (!ownerSession) {
    const s = await enroll(browser, `http://localhost:${PORT}`, '원장 PC로 보기', viewport);
    await loginOwner(s.page);
    ownerSession = s;
  }
  await ownerSession.page.setViewportSize(viewport);
  return ownerSession.page;
}

async function startServer() {
  const child = spawn(process.execPath, ['src/main.ts'], {
    cwd: API_DIR,
    env: { ...process.env, PORT: String(PORT), INTERNAL_PORT: '8083', HOST: '127.0.0.1', LOG_LEVEL: 'warn' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server = child;
  let logs = '';
  const keep = (c: Buffer) => (logs = (logs + c.toString()).slice(-2000));
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`시험용 서버가 바로 끝났습니다(${child.exitCode}): ${logs}`);
    try {
      if ((await fetch(`http://localhost:${PORT}/health`)).ok) return;
    } catch {
      // 아직 포트를 열지 않았다
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill('SIGTERM');
  throw new Error(`시험용 서버가 뜨지 않았습니다: ${logs}`);
}
async function stopServer() {
  const child = server;
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise<void>((r) => {
    const t = setTimeout(() => (child.kill('SIGKILL'), r()), 3_000);
    child.once('exit', () => (clearTimeout(t), r()));
  });
}

/** 미리보기 DB 에 SQL 한 줄(시험 자료 준비용). 결과 행을 JSON 으로 */
function sqlRows<T = Record<string, unknown>>(query: string, params: unknown[] = []): T[] {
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
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', OTP_SCRIPT], { cwd: API_DIR, env: process.env, encoding: 'utf8' }).trim();
    return /^\d{6}$/.test(out) ? out : null;
  } catch (e) {
    if (String(e).includes('no totp')) return null;
    throw e;
  }
}

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/owner-cancel-${name}.png`, fullPage: true });
}

async function stubMessenger(page: Page) {
  await page.route(
    (url) => url.pathname === '/messenger' || url.pathname === '/messenger/',
    (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><h1>가짜 메신저</h1>' }),
  );
}

async function enroll(browser: Browser, baseURL: string, label: '원장 PC로 보기' | '데스크 PC로 보기', viewport: { width: number; height: number }) {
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

async function loginOwner(page: Page) {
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

async function loginStaff(page: Page, name: string, to: string) {
  await stubMessenger(page);
  await page.goto(to);
  // 로그인 전 직원 근태 주소는 바로 직원 로그인 화면(2026-12-01)
  await expect(page).toHaveURL(/\/login\?next=/);
  const login = page.waitForResponse((r) => r.url().includes('/api/auth/staff') && r.request().method() === 'POST');
  await page.locator('.card.clickable', { hasText: name }).click();
  for (const d of PIN) await page.getByRole('button', { name: d, exact: true }).click();
  const res = await login;
  if (!res.ok()) throw new Error(`직원 로그인 실패 ${res.status()} ${await res.text()}`);
}

const seoulToday = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
/**
 * 주말·공휴일·휴진이 아니고 **아무도 쉬지 않는** 날(from 부터 step 방향).
 * 달력 칸은 사람이 넷 이상이면 둘만 보이고 나머지는 '+N'으로 접는다(LeaveCalendar.tsx fitDay·DayZones, 신청 중이 먼저).
 * 앞 시험(flows·owner-items)이 '다음 달 첫 고를 수 있는 날'에 연차를 여럿 넣으므로, 그날과 겹치면 최별 칩이 '+N' 뒤로 숨는다
 * (2026-11-28 main 실패: 12/01 에 이바다 신청 중·강노을·윤달 확정 + 최별 → 최별이 '+1'). 그래서 다른 사람이 쉬는 날은 고르지 않는다.
 */
function freeWorkday(staffId: string, from: string, step: 1 | -1, taken: Set<string>): string {
  void staffId; // 누구의 연차든 겹치면 피한다(위 설명)
  const busy = new Set(
    sqlRows<{ d: string }>(
      `SELECT leave_date::text AS d FROM leave.request WHERE status IN ('pending','approved','reschedule_requested')
       UNION SELECT day::text FROM core.kr_public_holiday UNION SELECT day::text FROM core.calendar_day UNION SELECT day::text FROM leave.compensatory_half_day`,
    ).map((r) => r.d.slice(0, 10)),
  );
  for (let i = 0; i < 200; i++) {
    const d = addDays(from, i * step);
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (w === 0 || w === 6 || busy.has(d) || taken.has(d)) continue;
    taken.add(d);
    return d;
  }
  throw new Error('빈 평일이 없습니다');
}

interface Cases { staffId: string; a: { id: string; day: string }; b: { id: string; day: string }; c: { id: string; day: string }; d: { id: string; day: string } }

/** (a)~(d) 네 건을 최별에게 만든다. (a)(b)는 원장 API(통장 기록 포함), (c)(d)는 미확정 신청 행 */
async function seedCases(owner: Page): Promise<Cases> {
  const staffId = sqlRows<{ id: string }>(`SELECT id FROM core.staff WHERE name = '최별'`)[0]!.id;
  const account = sqlRows<{ id: string }>(`SELECT id FROM core.account WHERE staff_id = $1 AND role = 'staff'`, [staffId])[0]!.id;
  const today = seoulToday();
  const taken = new Set<string>();
  const aDay = freeWorkday(staffId, addDays(today, -2), -1, taken);
  const cDay = freeWorkday(staffId, addDays(today, -2), -1, taken);
  const bDay = freeWorkday(staffId, addDays(today, 3), 1, taken);
  const dDay = freeWorkday(staffId, addDays(today, 3), 1, taken);
  const a = await owner.request.post('/api/leave/past-entries', { data: { staffId, date: aDay, unit: 'full' } });
  expect(a.status(), await a.text()).toBe(200);
  const b = await owner.request.post('/api/leave/owner-entries', { data: { staffId, date: bDay, unit: 'full' } });
  expect(b.status(), await b.text()).toBe(200);
  const ins = (day: string) =>
    sqlRows<{ id: string }>(
      `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by, memo) VALUES ($1, $2, 'full', 480, 'self', $3, '가짜 사유') RETURNING id`,
      [staffId, day, account],
    )[0]!.id;
  return {
    staffId,
    a: { id: (await a.json()).request.id, day: aDay },
    b: { id: (await b.json()).request.id, day: bDay },
    c: { id: ins(cDay), day: cDay },
    d: { id: ins(dDay), day: dDay },
  };
}

/** 연차상세 제목의 'N일' */
async function remainingDays(page: Page): Promise<number> {
  const t = await page.getByRole('heading', { level: 1 }).innerText();
  const m = /왜 ([\d.]+)일/.exec(t);
  expect(m, t).toBeTruthy();
  return Number(m![1]);
}

test.describe.serial('원장 지난 연차 취소 화면', () => {
  test.beforeAll(async () => {
    await startServer();
  });
  test.afterAll(async () => {
    await ownerSession?.ctx.close();
    await stopServer();
  });

  for (const viewport of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
    test(`연차상세: (a)~(d) 취소 버튼, 사유 칸 없이 바로 취소, 사라지고 잔여 변화, 409 이유 표시 (${viewport.tag}px)`, async ({ browser }) => {
      const page = await ownerPage(browser, viewport);
      const cs = await seedCases(page);
      await page.goto(`/why/${cs.staffId}`);
      const list = page.locator('[data-owner-requests]');
      await expect(list).toBeVisible();
      for (const k of ['a', 'b', 'c', 'd'] as const) await expect(list.locator(`[data-owner-cancel="${cs[k].id}"]`)).toBeVisible();
      // 확정 건(a·b)에는 '바꾸기'도
      await expect(list.locator(`[data-owner-change="${cs.a.id}"]`)).toBeVisible();
      await expect(list.locator(`[data-owner-change="${cs.c.id}"]`)).toHaveCount(0);
      // 화면 가로 넘침 없음
      // 이번에 넣은 원장 목록·지난 연차 보기가 화면 가로를 넘지 않는다(위쪽 근태 2·3차 메뉴는 이 변경과 무관)
      const over = await page.evaluate(() => {
        const w = window.innerWidth; const out: string[] = [];
        for (const el of document.querySelectorAll('main.page *')) { const r = el.getBoundingClientRect(); if (r.right > w + 1 && r.width > 0) out.push(`${el.tagName}.${(el as HTMLElement).className} right=${Math.round(r.right)} ${(el.textContent || '').slice(0, 40)}`); }
        return out.slice(0, 12);
      });
      expect(over, over.join('\n')).toEqual([]);
      await list.locator(`[data-owner-cancel="${cs.a.id}"]`).scrollIntoViewIfNeeded();
      await shot(page, `why-list-${viewport.tag}`);

      // (a) 확정·지난: 사유 칸 없음, 버튼이 바로 눌림 → 목록에서 사라지고 잔여 +1일
      const before = await remainingDays(page);
      await list.locator(`[data-owner-cancel="${cs.a.id}"]`).click();
      const dlg = page.getByRole('dialog');
      const go = dlg.getByRole('button', { name: '연차 취소하기' });
      await expect(dlg.getByLabel('사유')).toHaveCount(0);
      await expect(dlg.locator('textarea')).toHaveCount(0);
      await expect(go).toBeEnabled();
      await shot(page, `why-confirm-${viewport.tag}`);
      await go.click();
      await expect(dlg).toHaveCount(0);
      await expect(list.locator(`[data-owner-cancel="${cs.a.id}"]`)).toHaveCount(0);
      await expect.poll(() => remainingDays(page)).toBe(before + 1);
      await shot(page, `why-after-cancel-${viewport.tag}`);

      // (d) 미확정·미래: 사유 칸 없이 확인 한 번
      await list.locator(`[data-owner-cancel="${cs.d.id}"]`).click();
      await expect(dlg.getByLabel('사유')).toHaveCount(0);
      await dlg.getByRole('button', { name: '연차 취소하기' }).click();
      await expect(list.locator(`[data-owner-cancel="${cs.d.id}"]`)).toHaveCount(0);

      // 실패 이유: (b)를 창에 연 사이 다른 창(API)에서 먼저 취소 → 409 이유가 창 안에
      await list.locator(`[data-owner-cancel="${cs.b.id}"]`).click();
      await expect(dlg.getByLabel('사유')).toHaveCount(0);
      const first = await page.request.post(`/api/leave/requests/${cs.b.id}/cancel`, { data: {} });
      expect(first.status()).toBe(200);
      await dlg.getByRole('button', { name: '연차 취소하기' }).click();
      await expect(dlg.getByRole('alert')).toContainText('이미 취소된 연차입니다');
      await shot(page, `why-409-${viewport.tag}`);
      await dlg.getByRole('button', { name: '닫기' }).click();

      // (c) 미확정·지난: 목록에서 사유 없이 바로 취소
      await list.locator(`[data-owner-cancel="${cs.c.id}"]`).click();
      await expect(dlg.getByLabel('사유')).toHaveCount(0);
      await expect(dlg.getByRole('button', { name: '연차 취소하기' })).toBeEnabled();
      await dlg.getByRole('button', { name: '연차 취소하기' }).click();
      await expect(list.locator(`[data-owner-cancel="${cs.c.id}"]`)).toHaveCount(0);
    });

    test(`연차달력: 확정 칩·지난 미확정 칩·그날 목록에 취소, 목록으로 보기 원장 줄에 취소 (${viewport.tag}px)`, async ({ browser }) => {
      const page = await ownerPage(browser, viewport);
      const cs = await seedCases(page);
      await page.goto('/calendar');
      const monthOf = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
      /** 대상 날짜의 달로 옮기고, '달 고르기' 값이 그 달이 될 때까지 기다린다(달마다 한 칸씩, 매번 확인) */
      const goMonth = async (d: string) => {
        const picker = page.getByLabel('달 고르기');
        await expect(picker).toBeVisible();
        const [cy, cm] = (await picker.inputValue()).split('-').map(Number) as [number, number];
        const diff = monthOf(d) - (cy * 12 + cm);
        for (let i = 1; i <= Math.abs(diff); i++) {
          await page.getByRole('button', { name: diff > 0 ? '다음 달' : '이전 달' }).first().click();
          const t = cy * 12 + (cm - 1) + (diff > 0 ? i : -i);
          await expect(picker).toHaveValue(`${Math.floor(t / 12)}-${(t % 12) + 1}`);
        }
        await expect(picker).toHaveValue(`${Number(d.slice(0, 4))}-${Number(d.slice(5, 7))}`);
      };
      /** 그 달 화면의 칸(다른 달 칸 .outside 는 고르지 않는다) */
      const cellOf = (d: string) => page.locator(`.cal .cell[data-day="${d}"]:not(.outside)`);
      // (b) 확정·미래 칩 → 취소·바꾸기 창
      await goMonth(cs.b.day);
      const cellB = cellOf(cs.b.day);
      await expect(cellB).toHaveCount(1);
      await cellB.scrollIntoViewIfNeeded();
      await cellB.locator('button.name-chip:not(.pending)', { hasText: /최별|별/ }).first().click();
      const dlg = page.getByRole('dialog');
      await expect(dlg.locator(`[data-owner-leave-dialog="${cs.b.id}"]`)).toBeVisible();
      await expect(dlg.getByRole('button', { name: '날짜·종류 바꾸기' })).toBeVisible();
      await expect(dlg.getByLabel('사유')).toHaveCount(0);
      await expect(dlg.getByRole('button', { name: '연차 취소하기' })).toBeEnabled();
      await shot(page, `calendar-approved-chip-${viewport.tag}`);
      await dlg.getByRole('button', { name: '닫기' }).click();
      // 그날 목록(칸 누르기) → 확정 건에 '취소·변경'
      await cellB.click({ position: { x: 4, y: 4 } });
      await expect(dlg.locator(`[data-owner-cancel="${cs.b.id}"]`)).toBeVisible();
      await shot(page, `calendar-day-list-${viewport.tag}`);
      await dlg.locator(`[data-owner-cancel="${cs.b.id}"]`).click();
      // 그날 목록은 닫히고 취소 창 하나만
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(dlg.locator(`[data-owner-leave-dialog="${cs.b.id}"]`)).toBeVisible();
      await dlg.getByRole('button', { name: '닫기' }).click();
      // (c) 지난 미확정 칩 → 승인과 취소가 함께
      await page.goto('/calendar');
      await goMonth(cs.c.day);
      const cellC = cellOf(cs.c.day);
      await expect(cellC).toHaveCount(1);
      await cellC.scrollIntoViewIfNeeded();
      await cellC.locator('button.name-chip.pending', { hasText: /최별|별/ }).first().click();
      await expect(dlg.getByRole('button', { name: '승인', exact: true })).toBeVisible();
      await expect(dlg.locator(`[data-owner-cancel="${cs.c.id}"]`)).toBeVisible();
      await shot(page, `calendar-past-pending-${viewport.tag}`);
      await dlg.locator(`[data-owner-cancel="${cs.c.id}"]`).click();
      await expect(dlg.getByLabel('사유')).toHaveCount(0);
      await dlg.getByRole('button', { name: '연차 취소하기' }).click();
      await expect(cellC.locator('button.name-chip.pending', { hasText: /최별|별/ })).toHaveCount(0);

      // 목록으로 보기: 원장 줄(확정·지난 a, 확정·미래 b, 미확정·미래 d)에 취소
      await page.goto('/calendar?show=list');
      for (const k of ['a', 'b', 'd'] as const) await expect(page.locator(`[data-leave-list] [data-owner-cancel="${cs[k].id}"]`)).toHaveCount(1);
      await page.locator(`[data-leave-list] [data-owner-cancel="${cs.a.id}"]`).scrollIntoViewIfNeeded();
      await shot(page, `list-${viewport.tag}`);
      await page.locator(`[data-leave-list] [data-owner-cancel="${cs.a.id}"]`).click();
      await expect(dlg.getByLabel('사유')).toHaveCount(0);
      await dlg.getByRole('button', { name: '연차 취소하기' }).click();
      await expect(page.locator(`[data-leave-list] [data-owner-cancel="${cs.a.id}"]`)).toHaveCount(0);
      // 정리: 남은 건 취소(다음 시험이 같은 날을 다시 쓰지 않게)
      for (const k of ['b', 'd'] as const) await page.request.post(`/api/leave/requests/${cs[k].id}/cancel`, { data: {} });
    });
  }

  // 2026-11-27 수정: 지난 연차 연도에 쓴 확정 연차를 같은 연도 안 다른 날로 바꾸면 이번 연도 잔여가 그대로여야 한다(예전엔 1일 줄었다).
  // 다른 연차 연도(이번 연도)로 옮기면 그때 이번 연도 잔여가 줄어든다. 미리보기 최별(입사 11/13, 오늘 등록 → 통장은 이번 연차 연도부터).
  for (const viewport of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
    test(`연차상세 바꾸기: 지난 연도 건을 같은 연도 안에서 옮기면 잔여 그대로, 이번 연도로 옮기면 1일 줄어듦 (${viewport.tag}px)`, async ({ browser }) => {
      const page = await ownerPage(browser, viewport);
      const staffId = sqlRows<{ id: string }>(`SELECT id FROM core.staff WHERE name = '최별'`)[0]!.id;
      const account = sqlRows<{ id: string }>(`SELECT id FROM core.account WHERE staff_id = $1 AND role = 'staff'`, [staffId])[0]!.id;
      const hire = sqlRows<{ d: string }>(`SELECT hire_date::text AS d FROM core.staff WHERE id = $1`, [staffId])[0]!.d.slice(0, 10);
      const today = seoulToday();
      let y = Number(today.slice(0, 4));
      if (`${y}${hire.slice(4)}` > today) y -= 1;
      const yearStart = `${y}${hire.slice(4)}`;
      const taken = new Set<string>();
      // 지난 연차 연도의 확정 건 하나(직원 신청 모양, 통장 시작 전이라 이번 연도 잔여에 들어가지 않음)
      const oldDay = freeWorkday(staffId, addDays(yearStart, -20), -1, taken);
      const newDay = freeWorkday(staffId, addDays(yearStart, -30), -1, taken);
      const oldId = sqlRows<{ id: string }>(
        `INSERT INTO leave.request (staff_id, leave_date, unit, minutes, channel, requested_by, memo) VALUES ($1, $2, 'full', 480, 'self', $3, '가짜') RETURNING id`,
        [staffId, oldDay, account],
      )[0]!.id;
      sqlRows(`UPDATE leave.request SET status = 'approved', decided_at = now(), decided_by = (SELECT id FROM core.account WHERE role = 'owner' ORDER BY created_at LIMIT 1) WHERE id = $1 RETURNING id`, [oldId]);
      await page.goto(`/why/${staffId}`);
      const list = page.locator('[data-owner-requests]');
      await expect(list.locator(`[data-owner-change="${oldId}"]`)).toBeVisible();
      const before = await remainingDays(page);
      await list.locator(`[data-owner-change="${oldId}"]`).click();
      const dlg = page.getByRole('dialog');
      await dlg.getByLabel('새 날짜').fill(newDay);
      await shot(page, `change-same-year-${viewport.tag}`);
      await dlg.getByRole('button', { name: '바꾸기', exact: true }).click();
      await expect(dlg).toHaveCount(0);
      // 알림에 바뀐 뒤 잔여, 제목 숫자도 그대로
      await expect(page.getByText(/이번 연차 연도 잔여/).first()).toBeVisible();
      await expect.poll(() => remainingDays(page)).toBe(before);
      await shot(page, `change-same-year-after-${viewport.tag}`);
      // 같은 건(바뀐 새 건)을 이번 연도 날로 옮기면 이번 연도에서 1일 차감
      const movedId = sqlRows<{ id: string }>(`SELECT id FROM leave.request WHERE staff_id = $1 AND leave_date = $2 AND status = 'approved'`, [staffId, newDay])[0]!.id;
      const thisYearDay = freeWorkday(staffId, addDays(today, -1), -1, taken);
      expect(thisYearDay >= yearStart).toBe(true);
      await list.locator(`[data-owner-change="${movedId}"]`).click();
      await dlg.getByLabel('새 날짜').fill(thisYearDay);
      await dlg.getByRole('button', { name: '바꾸기', exact: true }).click();
      await expect(dlg).toHaveCount(0);
      await expect.poll(() => remainingDays(page)).toBe(before - 1);
      await shot(page, `change-cross-year-after-${viewport.tag}`);
      // 정리: 이번 연도로 옮긴 건 취소(다음 시험이 같은 날을 쓰지 않게)
      const lastId = sqlRows<{ id: string }>(`SELECT id FROM leave.request WHERE staff_id = $1 AND leave_date = $2 AND status = 'approved'`, [staffId, thisYearDay])[0]!.id;
      await page.request.post(`/api/leave/requests/${lastId}/cancel`, { data: {} });
    });
  }

  test('직원·중간관리자 화면에는 원장 취소 버튼이 없다', async ({ browser, baseURL }) => {
    const owner = await ownerPage(browser, { width: 1180, height: 820 });
    const cs = await seedCases(owner);
    // 중간관리자 표시(가짜 직원 강노을)
    sqlRows(`UPDATE core.staff SET can_request_leave_for_others = true WHERE name = '강노을' RETURNING id`);
    for (const who of [{ name: '최별', tag: 'staff' }, { name: '강노을', tag: 'manager' }]) {
      const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기', { width: 390, height: 844 });
      await loginStaff(page, who.name, '/why');
      await page.goto('/why');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('[data-owner-requests]')).toHaveCount(0);
      await expect(page.locator('[data-owner-cancel]')).toHaveCount(0);
      await shot(page, `why-${who.tag}-390`);
      await page.goto('/calendar');
      await expect(page.locator('.cal')).toBeVisible();
      await expect(page.locator('[data-owner-cancel]')).toHaveCount(0);
      await shot(page, `calendar-${who.tag}-390`);
      // 같은 경로를 직접 불러도 막힌다(지난 확정 건)
      const r = await page.request.post(`/api/leave/requests/${cs.a.id}/cancel`, { data: {} });
      expect([403, 409]).toContain(r.status());
      await ctx.close();
    }
    for (const k of ['a', 'b', 'c', 'd'] as const) await owner.request.post(`/api/leave/requests/${cs[k].id}/cancel`, { data: {} });
  });
});
