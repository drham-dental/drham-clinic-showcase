// 중간관리자 달력의 보상반차 [취소]·[날짜 바꾸기](2026-12-01 18:33 원장님: "중간관리자 메뉴에서 보상반차 넣고 수정이랑 취소 기능이 빠졌어
// … 그 기간 전에는 수정/취소 가능한 버튼이 있어야해"). 기한(2026-11-24 #68): 원장이 아니면 다음 주 월요일(서울) 이후만.
// 시계 고정 설정(playwright.compensatory.config.ts, 2026-03-18 수 04:00 KST)에서 돈다: 이번 주 3/16~3/22, 다음 월요일 3/23. 공휴일 없는 주(3/23~27, 3/30~4/3).
// 가짜 인물만: 중간관리자 강노을(데스크 PC + 개인 로그인), 대상 최별·김하늘, 일반 직원 이바다, 데스크 공용 계정(미리보기 desk1).
// 보상반차 화면 시험(compensatory-week: 최별 3/18 넣기, 3/23 넣고 취소)과 같은 DB 를 쓰므로, 있으면 그대로 두고 없을 때만 넣는다.
// 사진: E2E_SHOTS 가 있으면 mgr-comp-*.png.
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { COMP_CLOCK } from '../playwright.compensatory.config.ts';
import { PREVIEW_DESK_LOGIN } from '../../../db/seed/fake-data.ts';
import { sqlRows, stubMessenger } from './owner-helpers';

const PIN = '7319';
const LOCK = '이번 주와 그 전 보상반차는 원장님만 취소하거나 날짜를 바꿀 수 있습니다.';

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/mgr-comp-${name}.png`, fullPage: true });
}

async function onDeskPc(browser: Browser, viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport });
  await ctx.clock.install({ time: new Date(COMP_CLOCK) });
  const page = await ctx.newPage();
  await stubMessenger(page);
  await page.goto('/');
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  await page.getByRole('button', { name: '데스크 PC로 보기' }).click();
  await expect(page.getByText('2026년 3월 18일')).toBeVisible();
  return { ctx, page };
}
/** 진료실·체어 PC(station)로 등록(미리보기 기기 바꾸기). 2026-12-01: 중간관리자는 어느 자리에서든 */
async function onStationPc(browser: Browser, viewport: { width: number; height: number }): Promise<{ ctx: BrowserContext; page: Page }> {
  const s = await onDeskPc(browser, viewport);
  await s.page.getByRole('button', { name: '기기 바꾸기' }).click();
  await s.page.getByRole('button', { name: '진료실·체어 PC', exact: true }).click();
  await expect(s.page.getByText('이 브라우저: 진료실·체어 PC')).toBeVisible();
  return s;
}
async function staffLogin(browser: Browser, name: string, viewport: { width: number; height: number }, seat: 'desk' | 'station' = 'desk') {
  const s = seat === 'station' ? await onStationPc(browser, viewport) : await onDeskPc(browser, viewport);
  await s.page.getByRole('button', { name: /직원 로그인/ }).click();
  await s.page.locator('.card.clickable', { hasText: name }).click();
  for (const d of PIN) await s.page.getByRole('button', { name: d, exact: true }).click();
  await expect(s.page).toHaveURL(/\/messenger\/?$/);
  return s;
}

/** 활성 보상반차가 없으면 넣고 id 를 돌려준다(가짜 자료 준비) */
function ensureComp(name: string, day: string): string {
  sqlRows(
    `INSERT INTO leave.compensatory_half_day (staff_id, day, entered_by)
     SELECT s.id, $2::date, (SELECT id FROM core.account WHERE role = 'owner' LIMIT 1) FROM core.staff s
      WHERE s.name = $1 AND NOT EXISTS (SELECT 1 FROM leave.compensatory_half_day c WHERE c.staff_id = s.id AND c.day = $2::date AND c.status = 'active')
     RETURNING id`,
    [name, day],
  );
  return compId(name, day)!;
}
function compId(name: string, day: string): string | undefined {
  return sqlRows<{ id: string }>(
    `SELECT c.id FROM leave.compensatory_half_day c JOIN core.staff s ON s.id = c.staff_id WHERE s.name = $1 AND c.day = $2::date AND c.status = 'active'`,
    [name, day],
  )[0]?.id;
}
const rowOf = (id: string) => sqlRows<{ status: string; cancel_reason: string | null; day: string }>(`SELECT status, cancel_reason, day::text AS day FROM leave.compensatory_half_day WHERE id = $1`, [id])[0]!;
/**
 * 화면(브라우저) 안에서 API 호출. 이 설정은 서버 시계가 2026-03-18 로 고정이라 기기 쿠키 만료도 그 기준이고,
 * 실제 시계를 쓰는 page.request 에는 쿠키가 실리지 않는다(→ '등록되지 않은 기기' 403). 화면과 같은 쿠키로 부른다.
 */
async function api(page: Page, method: 'POST' | 'PATCH', path: string, body?: unknown): Promise<{ status: number; code?: string; message?: string }> {
  return page.evaluate(async (a) => {
    const r = await fetch(a.path, { method: a.method, headers: a.body === undefined ? {} : { 'content-type': 'application/json' }, body: a.body === undefined ? undefined : JSON.stringify(a.body) });
    const j = (await r.json().catch(() => ({}))) as { code?: string; message?: string };
    return { status: r.status, code: j.code, message: j.message };
  }, { method, path, body });
}
/** 권한으로 막힌 403(기기 미등록 403 이 아님). 데스크·직원은 입력 권한 문구, 주 잠금 문구가 아님 */
function expectNoPermission(r: { status: number; code?: string; message?: string }) {
  expect(r.status, JSON.stringify(r)).toBe(403);
  expect(r.code).toBe('forbidden');
  expect(r.message).toMatch(/원장님과 중간관리자/);
  expect(r.message).not.toBe(LOCK);
}
const cell = (page: Page, day: string) => page.locator(`.cal .cell:not(.outside)[data-day="${day}"]`);
const chipButton = (page: Page, day: string, name: string) => cell(page, day).getByRole('button', { name: new RegExp(`${name} 보상반차 오전`) });

const SIZES = [{ width: 1180, height: 900, tag: '1180' }, { width: 390, height: 844, tag: '390' }] as const;
// 크기마다 다른 사람·주(한 직원 한 주에 한 건): 1180 최별 3/24 → 3/31, 390 김하늘 3/26 → 3/30
const CASES = { '1180': { name: '최별', from: '2026-03-24', fromText: '3.24(화)', to: '2026-03-31' }, '390': { name: '김하늘', from: '2026-03-26', fromText: '3.26(목)', to: '2026-03-30' } } as const;

test.describe.serial('중간관리자 달력: 보상반차 취소·날짜 바꾸기(다음 주 월요일 이후만)', () => {
  test.beforeAll(() => {
    sqlRows(`UPDATE core.staff SET can_request_leave_for_others = true WHERE name = '강노을' RETURNING id`);
    sqlRows(`UPDATE core.staff SET compensatory_half_day_eligible = true WHERE name IN ('최별', '김하늘') RETURNING id`);
    // 가짜 데이터 기준일은 2026-03-18 이지만 직원 등록일(created_at)은 DB 실제 시각이라, 연차 통장 시작이 실행일에 따라 바뀐다
    // (staff-quick-apply 와 같은 이유). 대리 연차를 넣는 가짜 직원의 등록일을 고정 기준일로 맞춘다.
    sqlRows(`UPDATE core.staff SET created_at = '2026-03-18T09:00:00+09:00' WHERE name IN ('윤달', '강노을') RETURNING id`);
    ensureComp('최별', '2026-03-18'); // 이번 주(잠김)
    ensureComp(CASES['1180'].name, CASES['1180'].from);
    ensureComp(CASES['390'].name, CASES['390'].from);
  });

  for (const size of SIZES) {
    const c = CASES[size.tag];
    test(`K-1·K-4·K-6·K-2·K-3: 중간관리자 — 다음 주 칩은 [취소][날짜 바꾸기], 이번 주 칩은 안내만, 날짜 바꾸기 후 취소 (${size.tag}px)`, async ({ browser }) => {
      const { ctx, page } = await staffLogin(browser, '강노을', size);
      await page.goto('/calendar/manage');
      await expect(page.getByLabel('달 고르기')).toHaveValue('2026-3');

      // K-4: 이번 주(3/18) 보상반차 → 버튼 없이 잠금 안내
      const locked = chipButton(page, '2026-03-18', '최별');
      await expect(locked).toHaveCount(1);
      await locked.click();
      const dlg = page.getByRole('dialog');
      await expect(dlg.getByRole('heading')).toHaveText('최별 · 3.18(수) 보상반차(오전)');
      await expect(dlg.getByRole('note')).toHaveText(LOCK);
      await expect(dlg.getByRole('button', { name: '취소', exact: true })).toHaveCount(0);
      await expect(dlg.getByRole('button', { name: '날짜 바꾸기' })).toHaveCount(0);
      await expect(dlg.getByRole('button', { name: '보상반차 취소하기' })).toHaveCount(0);
      await shot(page, `locked-${size.tag}`);
      await dlg.getByRole('button', { name: '닫기' }).click();
      await expect(dlg).toHaveCount(0);

      // K-1: 다음 주 보상반차 → [취소][날짜 바꾸기]
      const chip = chipButton(page, c.from, c.name);
      await chip.scrollIntoViewIfNeeded();
      await chip.click();
      await expect(dlg.getByRole('heading')).toHaveText(`${c.name} · ${c.fromText} 보상반차(오전)`);
      await expect(dlg.getByRole('button', { name: '취소', exact: true })).toBeVisible();
      await expect(dlg.getByRole('button', { name: '날짜 바꾸기' })).toBeVisible();
      await expect(dlg.getByRole('textbox')).toHaveCount(0); // 사유 칸 없음
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await shot(page, `open-${size.tag}`);

      // K-6(화면): 날짜 고르기 최소 = 다음 월요일 3/23, 이번 주 날짜(3/20)는 막힘
      await dlg.getByRole('button', { name: '날짜 바꾸기' }).click();
      const input = dlg.getByLabel('새 날짜');
      await expect(input).toHaveAttribute('min', '2026-03-23');
      await input.fill('2026-03-20');
      await expect(dlg.locator('[data-move-blocked]')).toHaveText(LOCK);
      await expect(dlg.getByRole('button', { name: '바꾸기', exact: true })).toBeDisabled();
      await input.fill('2026-03-28'); // 토요일
      await expect(dlg.locator('[data-move-blocked]')).toHaveText('월~금만 고를 수 있습니다.');

      // K-2: 날짜 바꾸기 → PATCH 200, 달력에서 새 날짜로
      await input.fill(c.to);
      await expect(dlg.locator('[data-move-blocked]')).toHaveCount(0);
      const id = compId(c.name, c.from)!;
      const moved = page.waitForResponse((r) => r.url().endsWith(`/api/compensatory/${id}`) && r.request().method() === 'PATCH');
      await dlg.getByRole('button', { name: '바꾸기', exact: true }).click();
      expect((await moved).status()).toBe(200);
      await expect(dlg).toHaveCount(0);
      await expect(chipButton(page, c.from, c.name)).toHaveCount(0);
      await expect(chipButton(page, c.to, c.name)).toHaveCount(1);
      expect(rowOf(id)).toEqual({ status: 'active', cancel_reason: null, day: c.to });

      // K-3: 취소(사유 없음) → POST 200, 달력에서 빠짐, DB cancelled/manual
      await chipButton(page, c.to, c.name).scrollIntoViewIfNeeded();
      await chipButton(page, c.to, c.name).click();
      await expect(dlg.getByText('이 보상반차를 취소할까요? 되돌릴 수 없습니다.')).toBeVisible();
      await expect(dlg.getByRole('textbox')).toHaveCount(0);
      await shot(page, `cancel-${size.tag}`);
      const cancelled = page.waitForResponse((r) => r.url().endsWith(`/api/compensatory/${id}/cancel`));
      await dlg.getByRole('button', { name: '보상반차 취소하기' }).click();
      expect((await cancelled).status()).toBe(200);
      await expect(dlg).toHaveCount(0);
      await expect(cell(page, c.to).getByLabel(new RegExp(`${c.name} 보상반차`))).toHaveCount(0);
      expect(rowOf(id)).toEqual({ status: 'cancelled', cancel_reason: 'manual', day: c.to });
      await shot(page, `after-${size.tag}`);
      await ctx.close();
    });
  }

  test('K-12: 보상반차 입력 켜짐·대상 고른 상태에서도 칩을 누르면 창(날짜 고르기를 시작하지 않음). K-10: 넣은 보상반차 목록 링크', async ({ browser }) => {
    const id = ensureComp('최별', '2026-04-01'); // 3/30 주, 최별
    const { ctx, page } = await staffLogin(browser, '강노을', { width: 1180, height: 900 });
    await page.goto('/calendar/manage');
    await page.getByRole('button', { name: '보상반차 입력' }).click();
    await page.getByRole('button', { name: '다음 달' }).click();
    await expect(page.getByLabel('달 고르기')).toHaveValue('2026-4');
    await chipButton(page, '2026-04-01', '최별').click();
    await expect(page.locator(`[data-comp-edit-dialog="${id}"]`)).toBeVisible();
    await expect(page.locator('[data-comp-people-dialog]')).toHaveCount(0); // 넣기 창이 아님
    await expect(page.locator('.cal .cell.picked')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '보상반차 입력' }).click(); // 끔
    await page.getByRole('combobox', { name: '대상 직원' }).selectOption({ label: '윤달' });
    await chipButton(page, '2026-04-01', '최별').click();
    await expect(page.locator(`[data-comp-edit-dialog="${id}"]`)).toBeVisible();
    await expect(page.locator('[data-leave-apply-dialog]')).toHaveCount(0);
    await expect(page.locator('.cal .cell.picked')).toHaveCount(0);
    await page.keyboard.press('Escape');
    // K-10: /compensatory 목록(기존 취소·날짜 바꾸기)으로
    await page.locator('[data-comp-list-link]').click();
    await expect(page).toHaveURL(/\/compensatory$/);
    await expect(page.getByRole('heading', { name: '보상반차', level: 1 })).toBeVisible();
    const row = page.locator('[aria-label="보상반차 목록"] .row', { hasText: '4.1' });
    await expect(row.getByRole('button', { name: '날짜 바꾸기' })).toBeVisible();
    await expect(row.getByRole('button', { name: '취소' })).toBeVisible();
    await shot(page, 'list-link');
    // 다른 시험(4월 달력)에 남지 않게 원장 권한 없이 중간관리자 API 로 정리(다음 주 이후라 허용)
    await page.goto('/calendar/manage');
    const cleanup = await api(page, 'POST', `/api/compensatory/${id}/cancel`);
    expect(cleanup.status, JSON.stringify(cleanup)).toBe(200);
    await ctx.close();
  });

  // 2026-12-01 18:38 원장님: "컴퓨터 위치에 따라 권한을 주지 말고 … 어디 컴퓨터에서 로그인 하더라도" — 진료실 PC 에서도 중간관리자
  const STATION = {
    '1180': { leave: '2026-03-25', leaveText: '3.25(수)', comp: '김하늘', put: '2026-03-24', moveTo: '2026-03-26' },
    '390': { leave: '2026-03-30', leaveText: '3.30(월)', comp: '김하늘', put: '2026-03-25', moveTo: '2026-03-27' },
  } as const;
  for (const size of SIZES) {
    const c = STATION[size.tag];
    test(`K-14~K-16: 진료실 PC 에서 로그인한 중간관리자 — '중간관리자' 메뉴, 대리 연차, 보상반차 넣기·날짜 바꾸기·취소, 이번 주는 잠김 (${size.tag}px)`, async ({ browser }) => {
      sqlRows(`UPDATE core.staff SET compensatory_half_day_eligible = true WHERE name = $1 RETURNING id`, [c.comp]);
      const { ctx, page } = await staffLogin(browser, '강노을', size, 'station');
      await page.goto('/calendar');
      const sub = page.locator('#dental-subnav');
      await expect(sub.getByRole('link', { name: '중간관리자', exact: true })).toBeVisible();
      await shot(page, `station-menu-${size.tag}`);
      await sub.getByRole('link', { name: '중간관리자', exact: true }).click();
      await expect(page).toHaveURL(/\/calendar\/manage$/);
      // K-15: 대리 연차(윤달, 오전 반차) → 원장 승인 대기, 신청자 = 강노을
      await page.getByRole('combobox', { name: '대상 직원' }).selectOption({ label: '윤달' });
      await cell(page, c.leave).scrollIntoViewIfNeeded();
      await cell(page, c.leave).locator('.num').click();
      const dlg = page.getByRole('dialog');
      await expect(dlg.getByRole('heading')).toHaveText(`윤달 · ${c.leaveText}`);
      await expect(dlg.getByRole('button', { name: '오전 반차' })).toBeEnabled();
      await dlg.getByRole('button', { name: '오전 반차' }).click();
      await expect(page.getByText(`윤달 ${c.leaveText} 오전 반차 대리 신청을 접수했습니다. 원장님 승인 대기입니다.`)).toBeVisible();
      const made = sqlRows<{ status: string; channel: string; by: string }>(
        `SELECT r.status, r.channel, b.name AS by FROM leave.request r JOIN core.staff s ON s.id = r.staff_id
           JOIN core.account a ON a.id = r.requested_by JOIN core.staff b ON b.id = a.staff_id
          WHERE s.name = '윤달' AND r.leave_date = $1 AND r.status = 'pending'`,
        [c.leave],
      );
      expect(made).toEqual([{ status: 'pending', channel: 'desk_proxy', by: '강노을' }]);
      await page.getByRole('combobox', { name: '대상 직원' }).selectOption({ label: '선택' });
      // K-16: 보상반차 넣기(다음 주) → 날짜 바꾸기 → 취소
      await page.getByRole('button', { name: '보상반차 입력' }).click();
      await cell(page, c.put).scrollIntoViewIfNeeded();
      await cell(page, c.put).locator('.num').click();
      await dlg.getByRole('checkbox', { name: c.comp }).check();
      await dlg.getByRole('button', { name: /^넣기/ }).click();
      await expect(dlg).toHaveCount(0);
      const id = compId(c.comp, c.put)!;
      expect(id).toBeTruthy();
      await page.getByRole('button', { name: '보상반차 입력' }).click(); // 끔
      await chipButton(page, c.put, c.comp).click();
      await dlg.getByRole('button', { name: '날짜 바꾸기' }).click();
      await dlg.getByLabel('새 날짜').fill(c.moveTo);
      await dlg.getByRole('button', { name: '바꾸기', exact: true }).click();
      await expect(dlg).toHaveCount(0);
      await expect(chipButton(page, c.moveTo, c.comp)).toHaveCount(1);
      expect(rowOf(id).day).toBe(c.moveTo);
      await chipButton(page, c.moveTo, c.comp).click();
      await shot(page, `station-comp-${size.tag}`);
      await dlg.getByRole('button', { name: '보상반차 취소하기' }).click();
      await expect(dlg).toHaveCount(0);
      expect(rowOf(id)).toEqual({ status: 'cancelled', cancel_reason: 'manual', day: c.moveTo });
      // 이번 주 건은 기한 그대로(화면 잠금 + API 403 주 잠금)
      await chipButton(page, '2026-03-18', '최별').click();
      await expect(dlg.getByRole('note')).toHaveText(LOCK);
      await page.keyboard.press('Escape');
      const locked = await api(page, 'POST', `/api/compensatory/${compId('최별', '2026-03-18')}/cancel`);
      expect(locked).toMatchObject({ status: 403, message: LOCK });
      await ctx.close();
    });
  }

  for (const size of SIZES) {
    test(`K-18: 플래그 없는 일반 직원은 데스크 PC·진료실 PC 모두 '중간관리자' 메뉴 없음, 안내문, 대리 신청·보상반차 API 403 (${size.tag}px)`, async ({ browser }) => {
      const ids = sqlRows<{ id: string }>(`SELECT id FROM core.staff WHERE name = '윤달'`);
      for (const seat of ['desk', 'station'] as const) {
        const { ctx, page } = await staffLogin(browser, '이바다', size, seat);
        await page.goto('/calendar');
        await expect(page.locator('#dental-subnav').getByRole('link', { name: '연차달력', exact: true })).toBeVisible();
        await expect(page.locator('#dental-subnav').getByRole('link', { name: '중간관리자', exact: true })).toHaveCount(0);
        await page.goto('/calendar/manage');
        await expect(page.getByText('중간관리자 화면은 원장님이 지정한 중간관리자가 개인 로그인했을 때만 열립니다.')).toBeVisible();
        await expect(page.getByRole('combobox', { name: '대상 직원' })).toHaveCount(0);
        await shot(page, `plain-${seat}-${size.tag}`);
        const leave = await api(page, 'POST', '/api/leave/requests', { staffId: ids[0]!.id, date: '2026-04-02', unit: 'full' });
        expect(leave.status, JSON.stringify(leave)).toBe(403);
        expect(leave.code).toBe('forbidden');
        expectNoPermission(await api(page, 'POST', '/api/compensatory', { staffId: ids[0]!.id, day: '2026-04-02' }));
        await ctx.close();
      }
    });
  }

  for (const size of SIZES) {
    test(`K-7·K-8: 일반 직원·데스크 공용 계정 달력에는 보상반차 버튼 없음, API 취소·변경 403 (${size.tag}px)`, async ({ browser }) => {
      const open = ensureComp('최별', '2026-03-24');
      const lockedId = compId('최별', '2026-03-18')!;
      // 일반 직원
      const staff = await staffLogin(browser, '이바다', size);
      await staff.page.goto('/calendar');
      await expect(cell(staff.page, '2026-03-24').getByLabel(/최별 보상반차 오전/)).toHaveCount(1);
      await expect(cell(staff.page, '2026-03-24').getByRole('button', { name: /보상반차/ })).toHaveCount(0);
      await expect(cell(staff.page, '2026-03-18').getByRole('button', { name: /보상반차/ })).toHaveCount(0);
      await shot(staff.page, `staff-${size.tag}`);
      for (const id of [open, lockedId]) {
        expectNoPermission(await api(staff.page, 'POST', `/api/compensatory/${id}/cancel`));
        expectNoPermission(await api(staff.page, 'PATCH', `/api/compensatory/${id}`, { day: '2026-04-02' }));
      }
      await staff.ctx.close();
      // 데스크 공용 계정
      const desk = await onDeskPc(browser, size);
      await desk.page.getByRole('button', { name: /관리자 로그인/ }).click();
      await desk.page.fill('#id', PREVIEW_DESK_LOGIN.loginId);
      await desk.page.fill('#pw', PREVIEW_DESK_LOGIN.password);
      await desk.page.getByRole('button', { name: '로그인', exact: true }).click();
      await expect(desk.page).toHaveURL(/\/messenger\/?$/);
      await desk.page.goto('/calendar');
      await expect(cell(desk.page, '2026-03-24').getByLabel(/최별 보상반차 오전/)).toHaveCount(1);
      await expect(cell(desk.page, '2026-03-24').getByRole('button', { name: /보상반차/ })).toHaveCount(0);
      await shot(desk.page, `desk-${size.tag}`);
      for (const id of [open, lockedId]) {
        expectNoPermission(await api(desk.page, 'POST', `/api/compensatory/${id}/cancel`));
        expectNoPermission(await api(desk.page, 'PATCH', `/api/compensatory/${id}`, { day: '2026-04-02' }));
      }
      await desk.ctx.close();
      expect(rowOf(open).status).toBe('active');
      expect(rowOf(lockedId).status).toBe('active');
    });
  }
});
