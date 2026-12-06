// 공통 2·3·4차 메뉴. 우물이 비면 숨기고, 호스트 스타일이 메뉴를 덮거나 메뉴가 밖으로 새지 않는지 본다.
import { expect, test } from '@playwright/test';

test('subnav 를 그리고 빈 우물은 숨긴다', async ({ page, baseURL }) => {
  const css = `${baseURL}/portal/subnav.css?v=2`;
  const src = `${baseURL}/portal/subnav.js?v=2`;
  const loaded = page.waitForResponse((r) => r.url().includes('/portal/subnav.css') && r.ok());
  await page.setContent(
    `<style>a{color:rgb(255,0,0);font-size:21px}</style>
     <link rel="stylesheet" href="${css}">
     <a class="subnav-item" id="outside">밖</a>
     <div id="dental-subnav">
       <nav class="subnav-l2"><a class="subnav-item" id="inside" href="/calendar">연차 달력</a></nav>
       <svg width="20" height="20" viewBox="0 0 20 20"><path id="gear" fill="#1E2A4A" d="M2 2h10v10H2z"/></svg>
     </div>`,
    { waitUntil: 'load' },
  );
  await loaded;
  await expect(page.locator('#inside')).toHaveCSS('color', 'rgb(91, 100, 120)');
  await expect(page.locator('#inside')).toHaveCSS('font-size', '14px');
  await expect(page.locator('#outside')).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(page.locator('#outside')).toHaveCSS('font-size', '21px');
  await expect(page.locator('#gear')).toHaveAttribute('d', 'M2 2h10v10H2z');
  const box = await page.locator('#gear').boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(0);

  await page.addScriptTag({ url: src });
  await page.evaluate(() => {
    const api = (window as unknown as { DentalSubnav: { render(root: HTMLElement, config: unknown): void } }).DentalSubnav;
    api.render(document.getElementById('dental-subnav')!, {
      l2: [
        { label: '연차 달력', href: '/calendar', active: true, badge: { count: 4 } },
        { label: '출퇴근', href: '/owner/attendance-review' },
      ],
      actions: [{ label: '연차 신청', href: '/me/request', primary: true }],
    });
  });
  await expect(page.locator('#dental-subnav .subnav-l2')).toHaveCSS('height', '44px');
  await expect(page.locator('#dental-subnav .subwell')).toHaveCount(0);
  await expect(page.locator('#dental-subnav .subnav-l2 .is-on .tab-badge')).toHaveText('4');
  await expect(page.locator('#dental-subnav .alert-action.is-primary')).toHaveText('연차 신청');

  await page.evaluate(() => {
    const api = (window as unknown as { DentalSubnav: { render(root: HTMLElement, config: unknown): void } }).DentalSubnav;
    api.render(document.getElementById('dental-subnav')!, {
      alerts: {
        chips: [{ text: '09:30 예약', count: 2, suffix: '건 숨김', dot: true }],
        actions: [{ label: '미완성 가이드', count: 12 }],
      },
    });
  });
  await expect(page.locator('#dental-subnav .subnav-l2')).toHaveCount(0);
  await expect(page.locator('#dental-subnav .subwell.is-alert-only')).toBeVisible();
  await expect(page.locator('#dental-subnav .count-badge')).toHaveText('12');
});
