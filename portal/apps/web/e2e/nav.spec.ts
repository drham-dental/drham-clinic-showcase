// 메뉴 막대. iframe 안에서는 그리지 않는다. 포털 화면은 frame-ancestors none 이라
// 스크립트만 iframe 에 넣어 window.top !== window 를 확인한다.
import { expect, test } from '@playwright/test';

test('iframe 안에서는 메뉴를 그리지 않는다', async ({ page, baseURL }) => {
  const src = `${baseURL}/portal/nav.js`;
  const loaded = page.waitForResponse((r) => r.url().endsWith('/portal/nav.js') && r.ok());
  await page.setContent(
    `<iframe srcdoc="<div id=&quot;dental-nav&quot;></div><script src=&quot;${src}&quot;></script>" style="width:800px;height:200px"></iframe>`,
  );
  await loaded;
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('#dental-nav')).toBeAttached();
  await expect(frame.locator('#dental-nav a')).toHaveCount(0);
  await expect(frame.locator('nav.dental-nav')).toHaveCount(0);
});
