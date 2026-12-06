// 리뷰 수정 1차 PR-4: 출퇴근 태블릿에서 이름을 고르면 그 직원 PIN 종류의 자판이 나온다(숫자 4칸 기본·숫자 6칸·영문 자판).
// 가짜 데이터만. 이름 목록 응답의 pinKind 만 바꿔(서버 저장값은 API 시험이 확인) 화면 자판과 보내는 값을 본다.
// PIN 출퇴근 요청은 가로채 기록하지 않는다(다른 시험의 출퇴근·로그인 횟수에 영향 없음).
import { expect, test, type Page } from '@playwright/test';

async function kioskWithKinds(page: Page, kinds: Record<string, 'digit4' | 'digit6' | 'alnum'>) {
  await page.route('**/api/kiosk/board*', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { staff: { name: string; pinKind?: string }[] };
    for (const s of body.staff) if (kinds[s.name]) s.pinKind = kinds[s.name];
    await route.fulfill({ response: res, json: body });
  });
  const sent: { staffId: string; pin: string }[] = [];
  await page.route('**/api/kiosk/pin-punch', async (route) => {
    sent.push(route.request().postDataJSON() as { staffId: string; pin: string });
    await route.fulfill({ status: 401, json: { code: 'login_failed', message: '시험: PIN이 맞지 않습니다' } });
  });
  await page.goto('/');
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  await page.getByRole('button', { name: '출퇴근 태블릿으로 보기' }).click();
  await expect(page.getByText('직원 QR 카드를 카메라에 대 주세요')).toBeVisible();
  return sent;
}

test('키오스크: 영문 PIN 직원은 영문 자판, 6자리 직원은 6칸, 나머지는 4칸 숫자', async ({ page }) => {
  const sent = await kioskWithKinds(page, { 정바람: 'alnum', 한솔: 'digit6' });

  // 영문+숫자 PIN 직원
  await page.getByRole('button', { name: '카드를 잊었어요 (PIN으로)' }).click();
  await page.locator('.card.clickable', { hasText: '정바람' }).click();
  await expect(page.getByText(/영문\+숫자 6~12자/)).toBeVisible();
  const keys = page.getByRole('group', { name: '영문 자판' });
  await expect(keys).toBeVisible();
  await expect(page.locator('[data-pin-kind="alnum"]')).toBeVisible();
  await expect(page.locator('.pin-dots')).toHaveCount(0);
  for (const k of ['q', 'w', 'a', 'z', '1', '0']) await expect(keys.getByRole('button', { name: k, exact: true })).toBeVisible();
  const ok = keys.getByRole('button', { name: '확인' });
  await expect(ok).toBeDisabled();
  // 대문자 B → 소문자 ada → 숫자 2026
  await keys.getByRole('button', { name: '대문자' }).click();
  await keys.getByRole('button', { name: 'B', exact: true }).click();
  await keys.getByRole('button', { name: '소문자' }).click();
  for (const k of 'ada2026') await keys.getByRole('button', { name: k, exact: true }).click();
  await expect(page.getByLabel('PIN 8자 입력됨')).toBeVisible();
  await expect(ok).toBeEnabled();
  await ok.click();
  await expect(page.getByText('시험: PIN이 맞지 않습니다')).toBeVisible();
  expect(sent.at(-1)?.pin).toBe('Bada2026');

  // 숫자 6자리 직원: 점 6개, 여섯 번째 숫자에서 자동 제출
  await page.getByRole('button', { name: 'QR 화면으로' }).click();
  await page.getByRole('button', { name: '카드를 잊었어요 (PIN으로)' }).click();
  await page.locator('.card.clickable', { hasText: '한솔' }).click();
  await expect(page.getByText('PIN 6자리를 입력하세요')).toBeVisible();
  await expect(page.locator('[data-pin-kind="digit6"] .pin-dots span')).toHaveCount(6);
  await expect(page.getByRole('group', { name: '영문 자판' })).toHaveCount(0);
  for (const d of '73015') await page.getByRole('button', { name: d, exact: true }).click();
  await page.waitForTimeout(400);
  expect(sent).toHaveLength(1);
  await page.getByRole('button', { name: '9', exact: true }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent.at(-1)?.pin).toBe('730159');

  // 기본(숫자 4자리)
  await page.getByRole('button', { name: 'QR 화면으로' }).click();
  await page.getByRole('button', { name: '카드를 잊었어요 (PIN으로)' }).click();
  await page.locator('.card.clickable', { hasText: '최별' }).click();
  await expect(page.getByText('PIN 4자리를 입력하세요')).toBeVisible();
  await expect(page.locator('[data-pin-kind="digit4"] .pin-dots span')).toHaveCount(4);
});
