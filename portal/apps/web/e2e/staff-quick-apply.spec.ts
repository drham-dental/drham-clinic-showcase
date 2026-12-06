// 2026-12-01 원장님: 직원·중간관리자 달력에서 날짜를 누르거나 끌면 그 자리에 신청 창(연차/오전 반차/오후 반차), 보상반차는 켜기 버튼 → 날짜 → 여러 명.
// 실행일과 상관없게: 서버·브라우저 시계와 가짜 데이터 기준일을 2026-03-18(수)로 고정한 설정(playwright.compensatory.config.ts)에서 돈다.
// 다음 달(2026년 4월)의 날짜를 이름으로 고른다. 4월 가짜 데이터: 정바람 4/1·강노을 4/15(신청 중), 최별 4/16(오전 반차) — 그 날들은 피한다.
// 보상반차 화면 시험(compensatory-week, 최별·2026-03-16 주)과 겹치지 않게 최별·3월은 쓰지 않는다.
// 사진: E2E_SHOTS 가 있으면 그 폴더에 quick-*.png.
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { COMP_CLOCK } from '../playwright.compensatory.config.ts';
import { sqlRows, stubMessenger } from './owner-helpers';

const PIN = '7319';

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/quick-${name}.png`, fullPage: true });
}

async function staffOnCalendar(browser: Browser, name: string, viewport: { width: number; height: number }, touch = false): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ viewport, hasTouch: touch });
  await ctx.clock.install({ time: new Date(COMP_CLOCK) });
  const page = await ctx.newPage();
  await stubMessenger(page);
  await page.goto('/');
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  await page.getByRole('button', { name: '데스크 PC로 보기' }).click();
  await expect(page.getByText('2026년 3월 18일')).toBeVisible();
  await page.getByRole('button', { name: /직원 로그인/ }).click();
  await page.locator('.card.clickable', { hasText: name }).click();
  for (const d of PIN) await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page).toHaveURL(/\/messenger\/?$/);
  return { ctx, page };
}

/** 2026년 4월로 넘기고, '달 고르기'가 4월이 될 때까지 기다린다(#81: 달을 옮긴 뒤 그 달 칸만) */
async function toApril(page: Page) {
  await expect(page.locator('.cal')).toBeVisible();
  await page.getByRole('button', { name: '다음 달' }).click();
  await expect(page.locator('select[aria-label="달 고르기"]')).toHaveValue('2026-4');
}

/** 이번 달 칸(이웃 달 흐린 칸 제외) */
const cell = (page: Page, day: string) => page.locator(`.cal .cell:not(.outside)[data-day="${day}"]`);

async function expectFree(page: Page, days: string[]) {
  for (const d of days) {
    await expect(cell(page, d), `${d} 는 고를 수 있어야 합니다`).toHaveClass(/can-pick/);
    await expect(cell(page, d), `${d} 는 비어 있어야 합니다(칩이 접히지 않게)`).not.toHaveClass(/\bhas\b/);
  }
}

async function drag(page: Page, from: string, to: string) {
  // 아래 줄 날짜도 화면 안에서 끈다(마우스가 화면 밖이면 이벤트가 없다)
  await cell(page, to).scrollIntoViewIfNeeded();
  await cell(page, from).scrollIntoViewIfNeeded();
  const a = (await cell(page, from).locator('.num').boundingBox())!;
  const b = (await cell(page, to).locator('.num').boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

const requests = (name: string, from: string, to: string) =>
  sqlRows<{ d: string; unit: string; status: string; by: string | null }>(
    `SELECT r.leave_date::text AS d, r.unit, r.status, b.name AS by
       FROM leave.request r JOIN core.staff s ON s.id = r.staff_id
       LEFT JOIN core.account a ON a.id = r.requested_by LEFT JOIN core.staff b ON b.id = a.staff_id
      WHERE s.name = $1 AND r.leave_date BETWEEN $2 AND $3 ORDER BY r.leave_date`,
    [name, from, to],
  );

test.describe.serial('달력에서 바로 연차 신청(직원·중간관리자·보상반차 여러 명)', () => {
  test.beforeAll(() => {
    // 가짜 직원 준비: 강노을 = 중간관리자(대리 신청), 김하늘·이바다·강노을 = 보상반차 대상. 원장 화면 대신 미리보기 DB에 직접(가짜 데이터)
    sqlRows(`UPDATE core.staff SET can_request_leave_for_others = true WHERE name = '강노을' RETURNING id`);
    sqlRows(`UPDATE core.staff SET compensatory_half_day_eligible = true WHERE name IN ('김하늘', '이바다', '강노을') RETURNING id`);
    // 가짜 데이터는 2026-03-18 기준으로 만들지만 직원 등록일(created_at)은 DB 의 실제 시각이다. 연차 통장 시작(앱 도입 기준일)이
    // 등록일로 정해지므로, 실행일이 바뀌면 4월 날짜가 '통장 시작 전'이 되어 결과가 달라진다(이바다·윤달은 2026-12-01 실행부터).
    // 이 시험이 쓰는 가짜 직원의 등록일을 고정 기준일로 맞춰 실행일과 상관없게 한다.
    sqlRows(`UPDATE core.staff SET created_at = '2026-03-18T09:00:00+09:00' WHERE name IN ('김하늘', '이바다', '윤달', '강노을') RETURNING id`);
  });

  test('J-1·J-5·J-7: 직원이 날짜를 한 번 누르면 그 자리에 창, 종류 버튼(연차)을 누르면 바로 신청 → 완료 화면 (1180px)', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '김하늘', { width: 1180, height: 820 });
    await page.goto('/calendar');
    await toApril(page);
    await expectFree(page, ['2026-04-07']);
    await cell(page, '2026-04-07').locator('.num').click();
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('heading')).toHaveText('4.7(화)');
    await expect(dlg.getByRole('button')).toHaveText(['연차', '오전 반차', '오후 반차']);
    await expect(dlg.getByLabel('사유')).toHaveAttribute('placeholder', '사유(선택)');
    // 따로 [신청]·[확인] 버튼, 달력 아래 신청 칸은 없다
    await expect(page.getByRole('button', { name: '신청', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '확인', exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: '연차 신청' })).toHaveCount(0);
    // 창은 고른 칸 가까이(화면 안)에 뜨고 가로 스크롤이 없다
    const box = (await dlg.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1180);
    await shot(page, 'staff-click-1180');
    await dlg.getByRole('button', { name: '연차', exact: true }).click();
    await expect(page).toHaveURL(/\/me\/done$/);
    await expect(page.getByText('연차 신청이 접수되었습니다')).toBeVisible();
    expect(requests('김하늘', '2026-04-07', '2026-04-07')).toEqual([{ d: '2026-04-07', unit: 'full', status: 'pending', by: '김하늘' }]);
    await ctx.close();
  });

  test('J-4: 본인 칩을 누르면 예전처럼 \'내 연차\' 칸이고 신청 창은 열리지 않는다', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '김하늘', { width: 1180, height: 820 });
    await page.goto('/calendar');
    await toApril(page);
    const chip = cell(page, '2026-04-07').getByRole('button', { name: /김하늘 .*신청 중/ });
    await expect(chip).toHaveCount(1);
    await chip.click();
    await expect(page.getByRole('region', { name: '내 연차' }).getByRole('button', { name: '신청 취소' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.cal .cell.picked')).toHaveCount(0);
    await ctx.close();
  });

  test('J-2: 끌어서 여러 날 → 손을 떼면 창, 반차는 숨김, 연차를 누르면 고른 날 모두 종일 (1180px)', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '김하늘', { width: 1180, height: 820 });
    await page.goto('/calendar');
    await toApril(page);
    await expectFree(page, ['2026-04-08', '2026-04-09', '2026-04-10']);
    await drag(page, '2026-04-08', '2026-04-10');
    await expect(page.locator('.cal .cell.picked')).toHaveCount(3);
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('heading')).toHaveText('4.8(수), 4.9(목), 4.10(금) · 3일');
    await expect(dlg.getByRole('button')).toHaveText(['연차']);
    await expect(dlg.getByRole('button', { name: '오전 반차' })).toHaveCount(0);
    await shot(page, 'staff-drag-1180');
    await dlg.getByRole('button', { name: '연차', exact: true }).click();
    await expect(page.getByText('연차 신청이 접수되었습니다')).toBeVisible();
    expect(requests('김하늘', '2026-04-08', '2026-04-10').map((r) => [r.d, r.unit, r.status])).toEqual([
      ['2026-04-08', 'full', 'pending'],
      ['2026-04-09', 'full', 'pending'],
      ['2026-04-10', 'full', 'pending'],
    ]);
    await ctx.close();
  });

  test('J-3·J-4: 폰(390px) 터치 — 한 번 누르면 창이 뜨고 그대로 있다, 바깥을 누르면 닫히고 고른 날도 지워진다, 손가락으로 끌어 여러 날 신청', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '이바다', { width: 390, height: 844 }, true);
    await page.goto('/calendar');
    await toApril(page);
    await expect(page.locator('.cal.cal-pick')).toHaveCSS('touch-action', 'none');
    await expectFree(page, ['2026-04-13', '2026-04-14']);
    await cell(page, '2026-04-14').scrollIntoViewIfNeeded();
    await cell(page, '2026-04-14').locator('.num').tap();
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('button')).toHaveText(['연차', '오전 반차', '오후 반차']);
    await page.waitForTimeout(400); // 탭 뒤 따라오는 click 이 창을 닫지 않는지
    await expect(dlg).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(page, 'staff-tap-390');
    // 바깥(어두운 곳, 창 아래쪽)을 누르면 닫힘
    const box = (await dlg.boundingBox())!;
    await page.touchscreen.tap(195, Math.min(box.y + box.height + 40, 830));
    await expect(dlg).toHaveCount(0);
    await expect(page.locator('.cal .cell.picked')).toHaveCount(0);

    // 손가락으로 끌기(포인터 이벤트 = 터치)
    const a = (await cell(page, '2026-04-13').locator('.num').boundingBox())!;
    const b = (await cell(page, '2026-04-14').locator('.num').boundingBox())!;
    const cdp = await ctx.newCDPSession(page);
    const p0 = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
    const p1 = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p0, id: 0 }] });
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p0.x + ((p1.x - p0.x) * i) / 10, y: p0.y + ((p1.y - p0.y) * i) / 10, id: 0 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('.cal .cell.picked')).toHaveCount(2);
    await expect(dlg.getByRole('button')).toHaveText(['연차']);
    await page.waitForTimeout(400);
    await expect(dlg).toBeVisible();
    await shot(page, 'staff-touch-drag-390');
    await dlg.getByRole('button', { name: '연차', exact: true }).tap();
    await expect(page.getByText('연차 신청이 접수되었습니다')).toBeVisible();
    expect(requests('이바다', '2026-04-13', '2026-04-14').map((r) => r.d)).toEqual(['2026-04-13', '2026-04-14']);
    await ctx.close();
  });

  test('J-6: 지난 날·이웃 달 칸·이미 신청한 날은 눌러도 신청 창이 열리지 않는다', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '김하늘', { width: 1180, height: 820 });
    await page.goto('/calendar');
    await expect(page.locator('select[aria-label="달 고르기"]')).toHaveValue('2026-3');
    for (const d of ['2026-03-17', '2026-03-16']) {
      await expect(cell(page, d)).not.toHaveClass(/can-pick/);
      await cell(page, d).locator('.num').click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await toApril(page);
    await expect(cell(page, '2026-04-07')).not.toHaveClass(/can-pick/); // 이미 신청(J-1)
    await expect(page.locator('.cal .cell.outside.can-pick')).toHaveCount(0);
    await page.locator('.cal .cell.outside').first().locator('.num').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await ctx.close();
  });

  for (const viewport of [{ width: 1180, height: 820, tag: '1180' }, { width: 390, height: 844, tag: '390' }]) {
    test(`J-11·J-12: 중간관리자 — 직원 이름을 고르면 달력 위에 그 이름, 누르면 그 이름으로 신청 창 (${viewport.tag}px)`, async ({ browser }) => {
      const touch = viewport.width < 500;
      const { ctx, page } = await staffOnCalendar(browser, '강노을', viewport, touch);
      await page.goto('/calendar/manage');
      const select = page.getByRole('combobox', { name: '대상 직원' });
      await expect(select.locator('option', { hasText: '강노을' })).toHaveCount(0); // 본인은 대상 목록에 없다
      await expect(page.locator('.cal .cell.can-pick')).toHaveCount(0); // 대상을 고르기 전에는 못 고른다
      await select.selectOption({ label: '윤달' });
      const bar = page.locator('[data-manage-bar]');
      await expect(bar.locator('.manage-who')).toHaveText('윤달');
      // 이름 줄은 달력 카드 바로 위
      const [barBox, calBox] = [(await bar.boundingBox())!, (await page.locator('.cal-card').boundingBox())!];
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(calBox.y + 1);
      await toApril(page);
      const [day, dayText] = viewport.tag === '1180' ? ['2026-04-17', '4.17(금)'] : ['2026-04-20', '4.20(월)'];
      await expectFree(page, [day]);
      await cell(page, day).scrollIntoViewIfNeeded();
      if (touch) await cell(page, day).locator('.num').tap();
      else await cell(page, day).locator('.num').click();
      const dlg = page.getByRole('dialog');
      await expect(dlg.getByRole('heading')).toHaveText(`윤달 · ${dayText}`);
      await expect(dlg.getByRole('status', { name: '신청 가능 여부' })).toHaveText(/^신청 가능$/);
      await expect(dlg.getByRole('button')).toHaveText(['연차', '오전 반차', '오후 반차']);
      await expect(dlg.getByRole('button', { name: '오전 반차' })).toBeEnabled();
      await shot(page, `manager-click-${viewport.tag}`);
      if (touch) await dlg.getByRole('button', { name: '오전 반차' }).tap();
      else await dlg.getByRole('button', { name: '오전 반차' }).click();
      await expect(page.getByText(`윤달 ${dayText} 오전 반차 대리 신청을 접수했습니다. 원장님 승인 대기입니다.`)).toBeVisible();
      await expect(dlg).toHaveCount(0);
      await expect(page.getByRole('region', { name: '내가 넣은 확정 전 건' }).getByText(`윤달 · ${dayText} 오전 반차 · `)).toBeVisible();
      expect(requests('윤달', day, day)).toEqual([{ d: day, unit: 'half_am', status: 'pending', by: '강노을' }]);
      await ctx.close();
    });
  }

  test('J-11: 중간관리자 끌어서 여러 날 → 연차만, 그 직원 이름으로 저장', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '강노을', { width: 1180, height: 820 });
    await page.goto('/calendar/manage');
    await page.getByRole('combobox', { name: '대상 직원' }).selectOption({ label: '윤달' });
    await toApril(page);
    await expectFree(page, ['2026-04-28', '2026-04-29', '2026-04-30']);
    await drag(page, '2026-04-28', '2026-04-30');
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('heading')).toHaveText('윤달 · 4.28(화), 4.29(수), 4.30(목) · 3일');
    await expect(dlg.getByRole('button')).toHaveText(['연차']);
    await expect(dlg.getByRole('status', { name: '신청 가능 여부' })).toHaveText(/^신청 가능$/);
    await shot(page, 'manager-drag-1180');
    await dlg.getByRole('button', { name: '연차', exact: true }).click();
    await expect(page.getByText(/^윤달 4\.28\(화\), 4\.29\(수\), 4\.30\(목\) 종일 대리 신청을 접수했습니다/)).toBeVisible();
    expect(requests('윤달', '2026-04-28', '2026-04-30')).toEqual(['2026-04-28', '2026-04-29', '2026-04-30'].map((d) => ({ d, unit: 'full', status: 'pending', by: '강노을' })));
    await ctx.close();
  });

  test('J-13~J-16: 보상반차 켜기 → 날짜 → 여러 명 체크 → 넣기. 같은 주에 이미 있는 사람은 이유와 함께 실패, 나머지는 들어간다', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '강노을', { width: 1180, height: 820 });
    await page.goto('/calendar/manage');
    const toggle = page.getByRole('button', { name: '보상반차 입력' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await shot(page, 'comp-off-1180');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle).toHaveClass(/primary/);
    await expect(page.locator('[data-manage-mode="comp"]')).toHaveText('보상반차 입력 켜짐');
    await expect(page.getByRole('combobox', { name: '대상 직원' })).toBeDisabled();
    // 대상 없이도 고를 수 있다. 지난 날·주말·이웃 달은 못 고른다(3월: 오늘 3/18)
    await expect(cell(page, '2026-03-19')).toHaveClass(/can-pick/);
    for (const d of ['2026-03-17', '2026-03-21', '2026-03-22']) await expect(cell(page, d)).not.toHaveClass(/can-pick/);
    await expect(page.locator('.cal .cell.outside.can-pick')).toHaveCount(0);
    await shot(page, 'comp-on-1180');
    await toApril(page);
    await expectFree(page, ['2026-04-21', '2026-04-23']);

    // 1) 4/21: 김하늘 + 강노을(본인) → 둘 다 들어간다
    await cell(page, '2026-04-21').locator('.num').click();
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByRole('heading')).toHaveText('보상반차 · 4.21(화) 오전');
    const people = dlg.getByRole('group', { name: '보상반차 넣을 직원' });
    // 보상반차 대상만(본인 강노을 포함). 대상이 아닌 윤달·정바람 등은 없다. 최별은 보상반차 화면 시험이 대상으로 켠다
    const eligible = sqlRows<{ name: string }>(`SELECT name FROM core.staff WHERE status = 'active' AND compensatory_half_day_eligible ORDER BY name`).map((r) => r.name);
    expect(eligible).toEqual(expect.arrayContaining(['김하늘', '이바다', '강노을']));
    await expect(people.getByRole('checkbox')).toHaveCount(eligible.length);
    for (const n of eligible) await expect(people.getByRole('checkbox', { name: n })).toBeVisible();
    await expect(people.getByRole('checkbox', { name: '윤달' })).toHaveCount(0);
    // 오전 고정: 오전/오후 고르기·다른 필수 칸 없음
    await expect(dlg.getByText('오후')).toHaveCount(0);
    await expect(dlg.getByRole('combobox')).toHaveCount(0);
    await expect(dlg.getByRole('textbox')).toHaveCount(0);
    await people.getByRole('checkbox', { name: '김하늘' }).check();
    await people.getByRole('checkbox', { name: '강노을' }).check();
    await expect(dlg.getByRole('button', { name: '넣기 (2명)' })).toBeEnabled();
    await shot(page, 'comp-people-1180');
    await dlg.getByRole('button', { name: '넣기 (2명)' }).click();
    await expect(page.getByText('4.21(화) 보상반차를 넣었습니다: 강노을, 김하늘')).toBeVisible();
    await expect(dlg).toHaveCount(0);
    await expect(cell(page, '2026-04-21').getByLabel(/김하늘 보상반차 오전/)).toBeVisible();
    await expect(cell(page, '2026-04-21').getByLabel(/강노을 보상반차 오전/)).toBeVisible();

    // 2) 같은 주 4/23: 김하늘(이미 4/21) + 이바다 → 김하늘만 실패, 이유가 창에 남고 창은 그대로
    await cell(page, '2026-04-23').locator('.num').click();
    await people.getByRole('checkbox', { name: '김하늘' }).check();
    await people.getByRole('checkbox', { name: '이바다' }).check();
    await dlg.getByRole('button', { name: '넣기 (2명)' }).click();
    const alert = dlg.getByRole('alert');
    await expect(alert).toContainText('넣음: 이바다.');
    await expect(alert).toContainText(/넣지 못함: 김하늘\(넣을 수 없습니다: .+\)/);
    await expect(dlg.locator('[data-comp-result="ok"]')).toHaveText(['넣음']);
    await expect(dlg.locator('[data-comp-result="fail"]')).toHaveCount(1);
    await expect(people.getByRole('checkbox', { name: '이바다' })).toBeDisabled();
    await expect(people.getByRole('checkbox', { name: '김하늘' })).toBeChecked();
    await shot(page, 'comp-partial-1180');
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(cell(page, '2026-04-23').getByLabel(/이바다 보상반차 오전/)).toBeVisible();
    await expect(cell(page, '2026-04-23').getByLabel(/김하늘 보상반차/)).toHaveCount(0);
    const saved = sqlRows<{ name: string; d: string }>(
      `SELECT s.name, c.day::text AS d FROM leave.compensatory_half_day c JOIN core.staff s ON s.id = c.staff_id
        WHERE c.status = 'active' AND c.day BETWEEN '2026-04-20' AND '2026-04-24' ORDER BY c.day, s.name`,
    );
    expect(saved).toEqual([{ name: '강노을', d: '2026-04-21' }, { name: '김하늘', d: '2026-04-21' }, { name: '이바다', d: '2026-04-23' }]);

    // 끄면 예전 대리 연차(대상 고르기)로
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('combobox', { name: '대상 직원' })).toBeEnabled();
    await expect(page.locator('.cal .cell.can-pick')).toHaveCount(0);
    await ctx.close();
  });

  test('보상반차 여러 명: 폰(390px)에서도 창 안에서 체크·넣기, 가로 스크롤 없음', async ({ browser }) => {
    const { ctx, page } = await staffOnCalendar(browser, '강노을', { width: 390, height: 844 }, true);
    await page.goto('/calendar/manage');
    await page.getByRole('button', { name: '보상반차 입력' }).tap();
    await toApril(page);
    // 4/27 주는 5/1(노동절, 법정 공휴일)이 끼어 서버가 보상반차를 받지 않는다 → 이바다가 비어 있는 4/6 주
    await expectFree(page, ['2026-04-06']);
    await cell(page, '2026-04-06').scrollIntoViewIfNeeded();
    await cell(page, '2026-04-06').locator('.num').tap();
    const dlg = page.getByRole('dialog');
    await page.waitForTimeout(400);
    await expect(dlg.getByRole('heading')).toHaveText('보상반차 · 4.6(월) 오전');
    await dlg.getByRole('checkbox', { name: '이바다' }).tap();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await shot(page, 'comp-people-390');
    await dlg.getByRole('button', { name: '넣기' }).tap();
    await expect(dlg.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText('4.6(월) 보상반차를 넣었습니다: 이바다')).toBeVisible();
    await ctx.close();
  });
});
