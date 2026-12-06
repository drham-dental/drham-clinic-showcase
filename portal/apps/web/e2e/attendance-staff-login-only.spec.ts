// 로그인 전 [근태] → 직원 로그인만(2026-12-01 19:53 원장님: "직원이 근태메뉴 누르면 로그인/수술일정/관리자 로그인 이런거 뜨던데 메뉴정리 필요 /
// 근태 누르면 직원 로그인만 보이면 되"). 로그인 전에 직원 근태 주소(/calendar 등)로 오면 공통 첫 화면(/) 대신 바로 /login.
// 공통 첫 화면은 그대로(관리자 로그인·수술일정·출퇴근 입구), 직원 로그인 화면 [←] 로 거기에 닿는다. 대기실 TV 는 예전처럼 /display.
// 기기·좌석 조건은 바꾸지 않는다. 가짜 데이터(미리보기)만. 사진: test-results/att-login-*.png
import type { ChildProcess } from 'node:child_process';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { sqlRows, startServer, stopServer, stubMessenger } from './owner-helpers';

const PORT = Number(process.env.E2E_PORT ?? 3100) + 6; // 3101 보상반차, 3102 owner-items, 3103 owner-past-cancel, 3104 retention, 3105 owner-comp-cancel
const BASE = `http://localhost:${PORT}`;
test.use({ baseURL: BASE });
let server: ChildProcess | undefined;

type Seat = 'desk' | 'owner' | 'station' | 'station-surgery';
const LABEL: Record<Seat, string> = { desk: '데스크 PC로 보기', owner: '원장 PC로 보기', station: '데스크 PC로 보기', 'station-surgery': '데스크 PC로 보기' };

async function onDevice(browser: Browser, seat: Seat, viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  await stubMessenger(page);
  await page.goto('/');
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  await page.getByRole('button', { name: LABEL[seat] }).click();
  if (seat === 'station' || seat === 'station-surgery') {
    await page.getByRole('button', { name: '기기 바꾸기' }).click();
    await page.getByRole('button', { name: '진료실·체어 PC', exact: true }).click();
    await expect(page.getByText('이 브라우저: 진료실·체어 PC')).toBeVisible();
    const me = (await (await page.request.get('/api/auth/me')).json()) as { device: { id: string } };
    // 진료실 PC 의 수술일정 좌석(있음/없음) — 원장 기기 설정 대신 미리보기 DB 에 바로(가짜 자료 준비)
    sqlRows(`UPDATE core.device SET reports_role = $2 WHERE id = $1 RETURNING id`, [me.device.id, seat === 'station-surgery' ? 'staff' : null]);
    await page.reload();
  } else {
    await expect(page.getByText(`이 브라우저: ${seat === 'owner' ? '원장 PC' : '데스크 PC'}`)).toBeVisible();
  }
  return { ctx, page };
}

/** 직원 로그인 화면만: 머리줄 '직원 로그인' + '이름을 선택하세요' + 이름 칸. 수술일정·관리자 로그인·출퇴근 칸 없음 */
async function expectStaffLoginOnly(page: Page) {
  await expect(page).toHaveURL(/\/login\?next=%2Fcalendar$/);
  const main = page.locator('main');
  await expect(page.getByRole('heading', { name: '이름을 선택하세요' })).toBeVisible();
  await expect(main.locator('.card.clickable').first()).toBeVisible();
  for (const name of [/관리자 로그인/, /출퇴근 찍기/]) await expect(main.getByRole('button', { name })).toHaveCount(0);
  await expect(main.locator('[data-tile="surgery"]')).toHaveCount(0);
  await expect(main.getByText('수술일정')).toHaveCount(0);
  await expect(main.getByText('공용 기기에서는 쓸 수 없습니다')).toHaveCount(0);
}

test.describe.serial('로그인 전 [근태] → 직원 로그인만', () => {
  test.beforeAll(async () => {
    server = await startServer(PORT, 8086);
  });
  test.afterAll(async () => {
    await stopServer(server);
  });

  for (const size of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
    for (const seat of ['desk', 'owner', 'station', 'station-surgery'] as const) {
      test(`${seat} PC: 로그인 전 /calendar → 직원 로그인 화면만 → PIN → /calendar, [←] 은 공통 첫 화면 (${size.tag}px)`, async ({ browser }) => {
        const { ctx, page } = await onDevice(browser, seat, size);
        // 공통 첫 화면은 그대로(타일 변화 없음)
        await page.goto('/');
        await expect(page.getByRole('button', { name: /직원 로그인/ })).toBeVisible();
        if (seat === 'desk' || seat === 'owner') await expect(page.getByRole('button', { name: /관리자 로그인/ })).toBeEnabled();
        else await expect(page.getByText('공용 기기에서는 쓸 수 없습니다')).toBeVisible();
        if (seat === 'station-surgery') await expect(page.locator('main [data-tile="surgery"]')).toBeVisible();
        if (seat === 'station') await expect(page.locator('main [data-tile="surgery"]')).toHaveCount(0);
        await page.screenshot({ path: test.info().outputPath(`att-login-home-${seat}-${size.tag}.png`), fullPage: true });

        // 로그인 전 [근태](= /calendar) → 바로 직원 로그인
        await page.goto('/calendar');
        await expectStaffLoginOnly(page);
        await page.screenshot({ path: test.info().outputPath(`att-login-${seat}-${size.tag}.png`), fullPage: true });

        // [←] → 공통 첫 화면, 데스크·원장실 PC 는 관리자 로그인으로 들어갈 수 있다
        await page.getByRole('button', { name: /뒤로/ }).first().click();
        await expect(page).toHaveURL(new RegExp(`^${BASE}/?$`));
        if (seat === 'desk' || seat === 'owner') {
          await page.getByRole('button', { name: /관리자 로그인/ }).click();
          await expect(page.getByRole('heading', { name: '관리자 로그인', level: 1 })).toBeVisible();
        }

        // 다시 근태 → 가짜 직원 이름 + PIN → 연차달력
        await page.goto('/calendar');
        await expectStaffLoginOnly(page);
        await page.locator('.card.clickable', { hasText: '김하늘' }).click();
        for (const d of '7319') await page.getByRole('button', { name: d, exact: true }).click();
        await expect(page).toHaveURL(/\/calendar$/);
        await expect(page.locator('.cal-legend')).toBeVisible();
        await ctx.close();
      });
    }
  }

  test('다른 직원 근태 주소(/me, /why, /calendar?show=list)도 직원 로그인으로, 원장 전용 주소는 공통 첫 화면, 대기실 TV 는 /display', async ({ browser }) => {
    const { ctx, page } = await onDevice(browser, 'desk', { width: 1180, height: 820 });
    for (const [path, next] of [['/me', '%2Fcalendar'], ['/why', '%2Fcalendar'], ['/calendar?show=list', '%2Fcalendar%3Fshow%3Dlist'], ['/me/request', '%2Fcalendar']] as const) {
      await page.goto(path);
      await expect(page, path).toHaveURL(new RegExp(`/login\\?next=${next.replace(/[?]/g, '\\?')}$`));
    }
    for (const path of ['/owner', '/hourly-work', '/settings']) {
      await page.goto(path);
      await expect(page, path).toHaveURL(new RegExp(`^${BASE}/?$`));
    }
    await ctx.close();

    const tv = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    const tvPage = await tv.newPage();
    await tvPage.goto('/');
    await tvPage.getByRole('button', { name: '대기실 TV로 보기' }).click();
    await tvPage.goto('/calendar');
    await expect(tvPage).toHaveURL(/\/display$/);
    await tvPage.screenshot({ path: test.info().outputPath('att-login-display.png') });
    await tv.close();
  });
});
