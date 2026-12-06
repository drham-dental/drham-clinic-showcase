// 보상반차 화면(가짜 직원). 브라우저·서버 시계는 2026-03-18 04:00 KST로 고정.
// 이번 주 = 2026-03-16(월)–03-22(일). 다음 월요일 = 2026-03-23.
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { COMP_CLOCK } from '../playwright.compensatory.config.ts';

const THIS_WEEK = '2026-03-18';
const NEXT_MONDAY = '2026-03-23';
const OWNER_PASSWORD = 'E2e-comp-pass-2026';
const SHOT = '/opt/cursor/artifacts';

test.describe.serial('보상반차 이번 주 화면', () => {
  let owner: Page;
  let proxy: Page;
  let proxyCtx: BrowserContext;

  test.beforeAll(async ({ browser, baseURL }) => {
    mkdirSync(SHOT, { recursive: true });
    const ownerCtx = await fixedContext(browser);
    owner = await ownerCtx.newPage();
    await stubMessenger(owner);
    await enroll(owner, '원장 PC로 보기');
    await finishOwnerSetup(owner);
    await prepareFakeStaff(owner);

    proxyCtx = await fixedContext(browser);
    proxy = await proxyCtx.newPage();
    await stubMessenger(proxy);
    await enroll(proxy, '데스크 PC로 보기');
    await loginStaff(proxy, '강노을');
    await proxy.goto('/compensatory');
    await expect(proxy.getByRole('heading', { name: '보상반차' })).toBeVisible();
    expect(baseURL).toBeTruthy();
  });

  test.afterAll(async () => {
    await proxyCtx?.close();
  });

  test('d. 대리 직원은 이번 주 날짜로 보상반차를 넣는다', async () => {
    await proxy.locator('#comp-staff').selectOption({ label: '최별 · 간호조무사' });
    await proxy.locator('#comp-day').fill(THIS_WEEK);
    await expect(proxy.getByRole('button', { name: '보상반차 넣기' })).toBeEnabled();
    await proxy.getByRole('button', { name: '보상반차 넣기' }).click();
    await expect(proxy.getByText('보상반차를 넣었습니다.')).toBeVisible();
    await expect(weekRow(proxy, '3.18')).toBeVisible();
    await shot(proxy, 'comp-d.png');
  });

  test('a. 대리 직원이 이번 주 보상반차를 보면 취소·날짜 바꾸기가 없다', async () => {
    await proxy.clock.runFor(3_000);
    const row = weekRow(proxy, '3.18');
    await expect(row).toBeVisible();
    await expect(row.getByRole('button', { name: '취소' })).toHaveCount(0);
    await expect(row.getByRole('button', { name: '날짜 바꾸기' })).toHaveCount(0);
    await expect(proxy.getByText('원장님만')).toHaveCount(0);
    await shot(proxy, 'comp-a.png');
  });

  test('b. 대리 직원은 다음 월요일 보상반차를 취소할 수 있다', async () => {
    await proxy.locator('#comp-day').fill(NEXT_MONDAY);
    await proxy.getByRole('button', { name: '보상반차 넣기' }).click();
    await expect(proxy.getByText('보상반차를 넣었습니다.')).toBeVisible();
    const row = weekRow(proxy, '3.23');
    await expect(row.getByRole('button', { name: '날짜 바꾸기' })).toBeEnabled();
    await expect(row.getByRole('button', { name: '취소' })).toBeVisible();
    await shot(proxy, 'comp-b.png');
    await proxy.clock.runFor(3_000);
    const cancelResponse = proxy.waitForResponse((r) => r.url().includes('/api/compensatory/') && r.url().endsWith('/cancel'));
    proxy.once('dialog', (d) => {
      void d.accept();
    });
    await row.getByRole('button', { name: '취소' }).click();
    const res = await cancelResponse;
    expect(res.status(), await res.text()).toBe(200);
    await expect(proxy.getByText('보상반차를 취소했습니다.')).toBeVisible();
    await expect(weekRow(proxy, '3.23')).toHaveCount(0);
  });

  test('c. 원장은 이번 주 보상반차의 취소·날짜 바꾸기가 있다', async () => {
    await owner.goto('/compensatory');
    await expect(owner.getByRole('heading', { name: '보상반차' })).toBeVisible();
    const row = weekRow(owner, '3.18');
    await expect(row).toBeVisible();
    await expect(row.getByRole('button', { name: '날짜 바꾸기' })).toBeEnabled();
    await expect(row.getByRole('button', { name: '취소' })).toBeVisible();
    await shot(owner, 'comp-c.png');
  });
});

function weekRow(page: Page, label: string) {
  return page.locator('[aria-label="보상반차 목록"] .row', { hasText: label });
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: `${SHOT}/${name}`, fullPage: true });
}

async function fixedContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext();
  await ctx.clock.install({ time: new Date(COMP_CLOCK) });
  return ctx;
}

async function stubMessenger(page: Page) {
  await page.route(
    (url) => url.pathname === '/messenger' || url.pathname === '/messenger/',
    (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8"><h1>가짜 메신저</h1>' }),
  );
}

async function enroll(page: Page, label: '원장 PC로 보기' | '데스크 PC로 보기') {
  await page.goto('/');
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  const pick = page.getByRole('button', { name: label });
  await expect(pick).toBeVisible();
  await pick.click();
  await expect(page.getByText('2026년 3월 18일')).toBeVisible();
  await expect(page.getByRole('button', { name: /직원 로그인|관리자 로그인/ }).first()).toBeVisible();
}

async function finishOwnerSetup(page: Page) {
  await page.getByRole('button', { name: /관리자 로그인/ }).click();
  await page.fill('#id', 'admin');
  await page.fill('#pw', '12345');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(page.getByText('첫 로그인 보안 설정')).toBeVisible();
  await page.fill('#cur', '12345');
  await page.fill('#new', OWNER_PASSWORD);
  await page.fill('#again', OWNER_PASSWORD);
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
  await page.getByRole('button', { name: '설정 완료하고 시작하기' }).click();
  await expect(page).toHaveURL(/\/messenger\/?$/);
  await page.goto('/owner');
  await expect(page.getByText('원장님, 오늘 확인할 내용입니다')).toBeVisible();
}

async function loginStaff(page: Page, name: string) {
  await page.getByRole('button', { name: /직원 로그인/ }).click();
  await page.locator('.card.clickable', { hasText: name }).click();
  for (const d of '7319') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page).toHaveURL(/\/messenger\/?$/);
}

async function prepareFakeStaff(page: Page) {
  const staff = await api<{ staff: { id: string; name: string }[] }>(page, 'GET', '/api/staff?status=active');
  expect(staff.status).toBe(200);
  const id = (name: string) => {
    const row = staff.json.staff.find((s) => s.name === name);
    expect(row, name).toBeTruthy();
    return row!.id;
  };
  const target = id('최별');
  expect((await api(page, 'PATCH', `/api/staff/${target}`, { compensatoryHalfDayEligible: true })).status).toBe(200);
  expect((await api(page, 'PATCH', `/api/staff/${id('강노을')}`, { canRequestLeaveForOthers: true })).status).toBe(200);
  const leaves = await api<{ requests: { id: string; leave_date: string; status: string }[] }>(
    page,
    'GET',
    `/api/leave/requests?staffId=${target}&status=approved&from=2026-03-16&to=2026-03-27`,
  );
  expect(leaves.status).toBe(200);
  for (const r of leaves.json.requests) {
    expect((await api(page, 'POST', `/api/leave/requests/${r.id}/cancel`)).status).toBe(200);
  }
  const cal = await api<{ days: { day: string; kind: string }[] }>(page, 'GET', '/api/calendar?year=2026');
  expect(cal.status).toBe(200);
  for (const day of cal.json.days) {
    if (day.kind === 'clinic_closed' && day.day >= '2026-03-16' && day.day <= '2026-03-27') {
      expect((await api(page, 'DELETE', `/api/calendar/${day.day}`)).status).toBe(200);
    }
  }
}

async function api<T>(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  return page.evaluate(
    async (args) => {
      const r = await fetch(args.path, {
        method: args.method,
        headers: args.body === undefined ? {} : { 'content-type': 'application/json' },
        body: args.body === undefined ? undefined : JSON.stringify(args.body),
      });
      const text = await r.text();
      let json = {} as T;
      try {
        if (text) json = JSON.parse(text) as T;
      } catch {
        json = {} as T;
      }
      return { status: r.status, json };
    },
    { method, path, body },
  );
}
