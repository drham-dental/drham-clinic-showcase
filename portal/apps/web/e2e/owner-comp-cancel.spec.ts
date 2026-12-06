// 원장 보상반차 취소(2026-12-01 원장님: "연차상세의 [취소]를 보상반차에도 적용. 원장 계정만 가능, 기한 제한 없음(지난 날짜 포함).
// 데스크와 직원 계정은 취소할 수 없어야 한다"). 원장 화면 세 곳 — 연차상세(/why/:id)·연차달력(칩·그날 목록)·목록으로 보기 —
// 에서 지난·미래 보상반차에 [취소]가 보이고, 사유 칸 없이 바로 취소되며, 누르면 사라지고 연차 잔여는 그대로인지 1180·390px 로 본다.
// 직원·중간관리자 화면에는 이 버튼이 없다. 가짜 데이터(미리보기, 최별)만. 사진: E2E_SHOTS 가 있으면 owner-comp-*.png.
// 날짜(#81 교훈): 아무도 쉬지 않는 평일(연차·신청 중·보상반차·공휴일·휴진 없음)만 고르고, 최별의 그 주에 다른 보상반차가 없는 날.
// 달을 옮기면 '달 고르기'가 그 달이 될 때까지 기다리고 그 달 칸만(.outside 제외) 누른다.
import { mkdirSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { enroll, loginOwner, sqlRows, startServer, stopServer, stubMessenger } from './owner-helpers';

const PORT = Number(process.env.E2E_PORT ?? 3100) + 5; // 3101 보상반차, 3102 owner-items, 3103 owner-past-cancel, 3104 retention
test.use({ baseURL: `http://localhost:${PORT}` });
const BASE = `http://localhost:${PORT}`;
const PIN = '7319';
let server: ChildProcess | undefined;
let ownerSession: { ctx: BrowserContext; page: Page } | undefined;
const taken = new Set<string>();

async function ownerPage(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
  if (!ownerSession) {
    ownerSession = await enroll(browser, BASE, '원장 PC로 보기', viewport);
    await loginOwner(ownerSession.page);
  }
  await ownerSession.page.setViewportSize(viewport);
  return ownerSession.page;
}

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/owner-comp-${name}.png`, fullPage: true });
}

const staffId = () => sqlRows<{ id: string }>(`SELECT id FROM core.staff WHERE name = '최별'`)[0]!.id;

/**
 * 최별 보상반차 한 건(활성)을 미리보기 DB 에 바로 넣는다(가짜 자료 준비 — 입력 화면은 이 시험 대상이 아님).
 * dir: 'past' 는 오늘-20일 이전(14일 창보다 오래전), 'future' 는 오늘+10일 이후. 아무도 쉬지 않는 평일, 최별의 그 주는 비어 있어야 한다.
 */
function seedComp(dir: 'past' | 'future'): { id: string; day: string } {
  const rows = sqlRows<{ day: string }>(
    `SELECT d::date::text AS day
       FROM generate_series(
              CASE WHEN $1 = 'past' THEN (now() AT TIME ZONE 'Asia/Seoul')::date - 200 ELSE (now() AT TIME ZONE 'Asia/Seoul')::date + 10 END,
              CASE WHEN $1 = 'past' THEN (now() AT TIME ZONE 'Asia/Seoul')::date - 20 ELSE (now() AT TIME ZONE 'Asia/Seoul')::date + 200 END,
              interval '1 day') AS d
      WHERE extract(isodow FROM d) BETWEEN 1 AND 5
        AND NOT EXISTS (SELECT 1 FROM core.closed_day c WHERE c.day = d::date)
        AND NOT EXISTS (SELECT 1 FROM leave.request r WHERE r.leave_date = d::date AND r.status IN ('pending', 'approved', 'reschedule_requested'))
        AND NOT EXISTS (SELECT 1 FROM leave.compensatory_half_day c WHERE c.day = d::date AND c.status = 'active')
        AND NOT EXISTS (SELECT 1 FROM leave.compensatory_half_day c WHERE c.staff_id = $2 AND c.status = 'active'
                          AND date_trunc('week', c.day) = date_trunc('week', d::date))
        AND NOT (d::date::text = ANY($3::text[]))
      ORDER BY CASE WHEN $1 = 'past' THEN -extract(epoch FROM d) ELSE extract(epoch FROM d) END
      LIMIT 1`,
    [dir, staffId(), [...taken]],
  );
  const day = rows[0]?.day;
  if (!day) throw new Error(`${dir} 쪽에 빈 평일이 없습니다`);
  taken.add(day);
  const id = sqlRows<{ id: string }>(
    `INSERT INTO leave.compensatory_half_day (staff_id, day, entered_by)
     VALUES ($1, $2, (SELECT id FROM core.account WHERE role = 'owner' LIMIT 1)) RETURNING id`,
    [staffId(), day],
  )[0]!.id;
  return { id, day };
}
const statusOf = (id: string) => sqlRows<{ status: string; cancel_reason: string | null }>(`SELECT status, cancel_reason FROM leave.compensatory_half_day WHERE id = $1`, [id])[0]!;

/** 연차상세 제목 '최별 님은 왜 N일인가요?' 의 N(연차 잔여) */
async function remainingDays(page: Page): Promise<number> {
  const t = await page.locator('h1.title-l').innerText();
  const m = /왜 ([\d.]+)일/.exec(t);
  if (!m) throw new Error(`잔여를 읽지 못했습니다: ${t}`);
  return Number(m[1]);
}

/** 대상 날짜의 달로 옮기고, '달 고르기' 값이 그 달이 될 때까지 기다린다(달마다 한 칸씩, 매번 확인) */
async function goMonth(page: Page, d: string) {
  const monthOf = (x: string) => Number(x.slice(0, 4)) * 12 + Number(x.slice(5, 7));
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
}
const cellOf = (page: Page, d: string) => page.locator(`.cal .cell[data-day="${d}"]:not(.outside)`);

/** 창: 사유 칸·바꾸기 없이 [보상반차 취소하기] */
async function confirmCompCancel(page: Page, name: string, fromDayList = false) {
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByText('이 보상반차를 취소할까요? 되돌릴 수 없습니다.')).toBeVisible();
  await expect(dlg.getByRole('textbox')).toHaveCount(0);
  await expect(dlg.getByLabel('사유')).toHaveCount(0);
  await expect(dlg.getByRole('button', { name: '날짜·종류 바꾸기' })).toHaveCount(0);
  await expect(dlg).not.toContainText('통장');
  await shot(page, name);
  await dlg.getByRole('button', { name: '보상반차 취소하기' }).click();
  await expect(page.getByText(/보상반차를 취소했습니다\./)).toBeVisible();
  if (!fromDayList) {
    await expect(dlg).toHaveCount(0);
    return;
  }
  // 그날 목록에서 연 창: 취소 뒤에는 (연차 취소와 같이) 그날 목록이 다시 보이고, 그 보상반차 줄은 없다
  await expect(dlg.getByRole('button', { name: '보상반차 취소하기' })).toHaveCount(0);
  await expect(dlg.locator('[data-day-zone="comp"] .day-row', { hasText: '최별' })).toHaveCount(0);
  await dlg.getByRole('button', { name: '닫기' }).click();
  await expect(dlg).toHaveCount(0);
}

test.describe.serial('원장 보상반차 취소(연차상세·연차달력·목록으로 보기)', () => {
  test.beforeAll(async () => {
    server = await startServer(PORT, 8085);
  });
  test.afterAll(async () => {
    await ownerSession?.ctx.close();
    await stopServer(server);
  });

  for (const viewport of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
    test(`연차상세: 지난(14일보다 오래전)·미래 보상반차에 [취소], 사유 없이 바로 취소, 사라지고 연차 잔여는 그대로 (${viewport.tag}px)`, async ({ browser }) => {
      const page = await ownerPage(browser, viewport);
      const past = seedComp('past');
      const future = seedComp('future');
      await page.goto(`/why/${staffId()}`);
      const list = page.locator('[data-owner-requests]');
      const pastRow = list.locator(`[data-compensatory="${past.id}"]`);
      const futureRow = list.locator(`[data-compensatory="${future.id}"]`);
      await expect(pastRow).toContainText('보상반차');
      await expect(pastRow).toContainText('지난 날짜');
      await expect(futureRow).toContainText('보상반차');
      // 보상반차는 [취소]만(바꾸기 없음)
      await expect(pastRow.getByRole('button')).toHaveText(['취소']);
      await expect(futureRow.getByRole('button')).toHaveText(['취소']);
      const before = await remainingDays(page);
      await pastRow.scrollIntoViewIfNeeded();
      await shot(page, `why-before-${viewport.tag}`);
      await pastRow.getByRole('button', { name: '취소' }).click();
      await confirmCompCancel(page, `why-dialog-${viewport.tag}`);
      await expect(pastRow).toHaveCount(0);
      await expect.poll(() => remainingDays(page)).toBe(before);
      await futureRow.getByRole('button', { name: '취소' }).click();
      await confirmCompCancel(page, `why-dialog-future-${viewport.tag}`);
      await expect(futureRow).toHaveCount(0);
      await expect.poll(() => remainingDays(page)).toBe(before);
      await shot(page, `why-after-${viewport.tag}`);
      expect(statusOf(past.id)).toEqual({ status: 'cancelled', cancel_reason: 'manual' });
      expect(statusOf(future.id)).toEqual({ status: 'cancelled', cancel_reason: 'manual' });
    });

    test(`연차달력: 미래 보상반차 칩, 지난 보상반차 그날 목록에 [취소] (${viewport.tag}px)`, async ({ browser }) => {
      const page = await ownerPage(browser, viewport);
      const past = seedComp('past');
      const future = seedComp('future');
      await page.goto('/calendar');
      // 미래: 칩을 누르면 취소 창
      await goMonth(page, future.day);
      const chip = cellOf(page, future.day).getByRole('button', { name: /최별 보상반차 오전/ });
      await expect(chip).toHaveCount(1);
      await chip.scrollIntoViewIfNeeded();
      await shot(page, `cal-chip-${viewport.tag}`);
      await chip.click();
      await confirmCompCancel(page, `cal-chip-dialog-${viewport.tag}`);
      await expect(cellOf(page, future.day).getByLabel(/최별 보상반차/)).toHaveCount(0);
      // 지난: 칸을 누르면 그날 목록, 보상반차 줄에 [취소]
      await goMonth(page, past.day);
      await cellOf(page, past.day).locator('.num').click();
      const day = page.getByRole('dialog');
      const row = day.locator('[data-day-zone="comp"] .day-row', { hasText: '최별' });
      await expect(row.getByRole('button', { name: '취소', exact: true })).toBeVisible();
      await shot(page, `cal-day-${viewport.tag}`);
      await row.getByRole('button', { name: '취소', exact: true }).click();
      await confirmCompCancel(page, `cal-day-dialog-${viewport.tag}`, true);
      await expect(cellOf(page, past.day).getByLabel(/최별 보상반차/)).toHaveCount(0);
      expect(statusOf(past.id).status).toBe('cancelled');
      expect(statusOf(future.id).status).toBe('cancelled');
    });
  }

  test('목록으로 보기: 보상반차 줄(comp:)에도 원장 [취소], 누르면 보상반차 취소 API(1180·390px)', async ({ browser }) => {
    for (const viewport of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
      const page = await ownerPage(browser, viewport);
      const c = seedComp('future');
      await page.goto('/calendar?show=list');
      const btn = page.locator(`[data-owner-cancel="comp:${c.id}"]`);
      await expect(btn).toBeVisible();
      await btn.scrollIntoViewIfNeeded();
      await shot(page, `list-${viewport.tag}`);
      const res = page.waitForResponse((r) => r.url().endsWith(`/api/compensatory/${c.id}/cancel`));
      await btn.click();
      await confirmCompCancel(page, `list-dialog-${viewport.tag}`);
      expect((await res).status()).toBe(200);
      await expect(btn).toHaveCount(0);
      expect(statusOf(c.id).status).toBe('cancelled');
    }
  });

  test('직원·중간관리자 화면에는 원장 보상반차 [취소]가 없다(1180·390px). 데스크·직원 API 는 403', async ({ browser }) => {
    const c = seedComp('future');
    // 직원(최별 본인): 연차상세에 보상반차 취소·취소 요청 없음, 달력 보상반차 칩은 버튼이 아니다
    for (const viewport of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
      const { ctx, page } = await enroll(browser, BASE, '데스크 PC로 보기', viewport);
      await stubMessenger(page);
      await page.getByRole('button', { name: /직원 로그인/ }).click();
      await page.locator('.card.clickable', { hasText: '최별' }).click();
      for (const d of PIN) await page.getByRole('button', { name: d, exact: true }).click();
      await expect(page).toHaveURL(/\/messenger\/?$/);
      await page.goto('/why');
      await expect(page.locator('h1.title-l')).toBeVisible();
      await expect(page.locator('[data-compensatory]')).toHaveCount(0);
      await expect(page.locator('[data-owner-requests]')).toHaveCount(0);
      await page.goto('/calendar');
      await goMonth(page, c.day);
      const chip = cellOf(page, c.day).getByLabel(/최별 보상반차 오전/);
      await expect(chip).toHaveCount(1);
      await expect(cellOf(page, c.day).getByRole('button', { name: /보상반차/ })).toHaveCount(0);
      await shot(page, `staff-${viewport.tag}`);
      const denied = await page.request.post(`/api/compensatory/${c.id}/cancel`);
      expect(denied.status()).toBe(403);
      await ctx.close();
    }
    // 중간관리자(강노을, 데스크 자리 개인 로그인): 달력에 원장 버튼 없음(보상반차 id 를 받지 않는다)
    sqlRows(`UPDATE core.staff SET can_request_leave_for_others = true WHERE name = '강노을' RETURNING id`);
    const { ctx, page } = await enroll(browser, BASE, '데스크 PC로 보기', { width: 1180, height: 820 });
    await stubMessenger(page);
    await page.getByRole('button', { name: /직원 로그인/ }).click();
    await page.locator('.card.clickable', { hasText: '강노을' }).click();
    for (const d of PIN) await page.getByRole('button', { name: d, exact: true }).click();
    await expect(page).toHaveURL(/\/messenger\/?$/);
    // 연차달력(공용)에는 버튼 없음
    await page.goto('/calendar');
    await goMonth(page, c.day);
    await expect(cellOf(page, c.day).getByLabel(/최별 보상반차 오전/)).toHaveCount(1);
    await expect(cellOf(page, c.day).getByRole('button', { name: /보상반차/ })).toHaveCount(0);
    await expect(page.locator('[data-owner-cancel]')).toHaveCount(0);
    // 중간관리자 화면: 원장 [취소]는 없고, 보상반차 칩은 중간관리자 창(다음 주 월요일 이후만 취소·날짜 바꾸기 — 2026-12-01)을 연다
    await page.goto('/calendar/manage');
    await goMonth(page, c.day);
    await expect(page.locator('[data-owner-cancel]')).toHaveCount(0);
    await cellOf(page, c.day).getByRole('button', { name: /최별 보상반차 오전/ }).click();
    await expect(page.locator(`[data-comp-edit-dialog="${c.id}"]`)).toBeVisible();
    await expect(page.locator('[data-owner-leave-dialog]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    const cal = await page.request.get(`/api/leave/calendar?from=${c.day}&to=${c.day}`);
    expect(((await cal.json()) as { days: { unit: string; compId?: string }[] }).days.filter((x) => x.unit === 'comp_am' && x.compId)).toEqual([]);
    await shot(page, 'manager-1180');
    sqlRows(`UPDATE core.staff SET can_request_leave_for_others = false WHERE name = '강노을' RETURNING id`);
    await ctx.close();
    expect(statusOf(c.id).status).toBe('active');
  });
});
