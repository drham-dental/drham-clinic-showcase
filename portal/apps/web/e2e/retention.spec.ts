// Q29 ③ 원장 '퇴사 3년이 지난 직원' 목록 — 폰(390px)에서 날짜가 한 줄, 이름·날짜·삭제가 겹치지 않고 가로 스크롤이 없다.
// 1180px 은 표 모양 그대로. 자료는 가짜 퇴사자(마지막 근무일 고정 2020-01-15 → 3년 지난 날 2023-01-15)라 오늘 날짜와 상관없이 늘 대상이다.
// 사진: E2E_SHOTS 가 있으면 그 폴더에 retention-*.png.
import { mkdirSync } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { enroll, loginOwner, sqlRows, startServer, stopServer } from './owner-helpers';

const PORT = Number(process.env.E2E_PORT ?? 3100) + 4; // 3101 보상반차, 3102 owner-items, 3103 owner-past-cancel
test.use({ baseURL: `http://localhost:${PORT}` });
let server: ChildProcess | undefined;

const FAKE = [
  { name: '가짜퇴사가', last: '2020-01-15', due: '2023-01-15' },
  // 이름이 긴 경우도(칸이 좁아져도 날짜는 한 줄이어야 한다)
  { name: '가짜퇴사자이름길어', last: '2020-11-30', due: '2023-11-30' },
];

async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/retention-${name}.png`, fullPage: true });
}

/** 상자 두 개가 겹치는지(1px 여유) */
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x + a.width > b.x + 1 && b.x + b.width > a.x + 1 && a.y + a.height > b.y + 1 && b.y + b.height > a.y + 1;

test.describe.serial('퇴사 3년이 지난 직원 목록', () => {
  test.beforeAll(async () => {
    server = await startServer(PORT, 8084);
    // 가짜 퇴사자를 넣고 알림 줄을 만든다(일일 작업과 같은 함수). 이미 있으면 그대로
    for (const f of FAKE) {
      sqlRows(
        `INSERT INTO core.staff (name, job_title, hire_date, status, last_work_date)
         SELECT $1, '치과위생사', '2018-03-02', 'retired', $2::date WHERE NOT EXISTS (SELECT 1 FROM core.staff WHERE name = $1) RETURNING id`,
        [f.name, f.last],
      );
    }
    sqlRows(`SELECT ops.refresh_retention_cases(now()) AS n`);
  });
  test.afterAll(async () => {
    await stopServer(server);
  });

  for (const viewport of [{ width: 390, height: 844, tag: '390' }, { width: 1180, height: 820, tag: '1180' }]) {
    test(`날짜 한 줄·겹침 없음·가로 스크롤 없음 (${viewport.tag}px)`, async ({ browser }) => {
      const { ctx, page } = await enroll(browser, `http://localhost:${PORT}`, '원장 PC로 보기', viewport);
      await loginOwner(page);
      await page.goto('/owner/retention');
      const table = page.getByLabel('퇴사 3년이 지난 직원');
      await expect(table).toBeVisible();
      for (const f of FAKE) {
        const row = table.locator('[data-retention-row]', { hasText: f.name });
        await expect(row).toHaveCount(1);
        const name = row.locator('[data-col="name"]');
        const dates = [row.locator('[data-col="last"]'), row.locator('[data-col="due"]')];
        const del = row.getByRole('button', { name: '삭제' });
        await expect(dates[0]!).toContainText(f.last);
        await expect(dates[1]!).toContainText(f.due);
        await expect(del).toBeVisible();
        // 날짜는 한 줄: 글자 높이가 줄 높이 하나, 잘림(넘침) 없음
        for (const d of dates) {
          const m = await d.locator('.num').evaluate((el) => {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5;
            const parent = el.parentElement!.getBoundingClientRect();
            return { h: r.height, lh, right: r.right, parentRight: parent.right, overflow: el.scrollWidth > el.clientWidth + 1 };
          });
          expect(m.h, `${f.name} 날짜 높이 ${m.h} / 줄 높이 ${m.lh}`).toBeLessThan(m.lh * 1.5);
          expect(m.overflow).toBe(false);
          expect(m.right).toBeLessThanOrEqual(m.parentRight + 1);
        }
        // 이름·날짜·삭제 버튼 서로 겹치지 않고 화면 안
        const boxes = await Promise.all([name, ...dates, del].map((l) => l.boundingBox()));
        for (let i = 0; i < boxes.length; i++) {
          expect(boxes[i]!.x).toBeGreaterThanOrEqual(-1);
          expect(boxes[i]!.x + boxes[i]!.width).toBeLessThanOrEqual(viewport.width + 1);
          for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!), `칸 ${i}·${j} 겹침`).toBe(false);
        }
      }
      // 가로 스크롤 없음
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      if (viewport.width >= 1000) {
        // 넓은 화면은 표 모양 그대로: 머리줄이 보이고 한 줄에 이름·날짜 둘·삭제가 나란히
        await expect(table.getByText('마지막 근무일', { exact: true }).first()).toBeVisible();
        const row = table.locator('[data-retention-row]').first();
        const ys = await Promise.all(['name', 'last', 'due'].map(async (c) => (await row.locator(`[data-col="${c}"]`).boundingBox())!.y));
        expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(8);
      }
      await shot(page, viewport.tag);
      await ctx.close();
    });
  }
});
