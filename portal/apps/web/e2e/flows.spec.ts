// 우선순위 흐름(로그인 → 직원 명부 → 연차 달력/신청 → QR 출퇴근 키오스크 → 관리자 대시보드)을 실제 브라우저로 끝까지 눌러 본다.
// 모두 가짜 데이터. 원장 계정은 첫 로그인 때 비밀번호를 바꾸므로 시험은 순서대로(serial) 돈다.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { workableDay } from './owner-helpers';

const NEW_OWNER_PASSWORD = 'E2e-owner-pass-2026';

/** 화면이 외부 주소로 요청을 보내지 않는지(CSP·내부망 전용) 감시 */
function watchExternal(page: Page, base: string): string[] {
  const external: string[] = [];
  page.on('request', (r) => {
    const u = r.url();
    if (!u.startsWith(base) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
  });
  return external;
}

async function stubMessenger(page: Page) {
  // 메신저 앱 주소만. /settings/messenger 는 포털 설정이라 가로채지 않는다.
  await page.route(
    (url) => url.pathname === '/messenger' || url.pathname === '/messenger/',
    (r) => r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><meta charset="utf-8"><h1>가짜 메신저</h1>',
    }),
  );
}

/** 직원 PIN 로그인. 첫 화면은 메신저이므로, 이어서 볼 직원 홈(/me)으로 온다. */
async function openStaffHome(page: Page, name: string) {
  await stubMessenger(page);
  await page.getByRole('button', { name: /직원 로그인/ }).click();
  await page.locator('.card.clickable', { hasText: name }).click();
  for (const d of '7319') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page).toHaveURL(/\/messenger\/?$/);
  await page.goto('/me');
  await expect(page.getByText(`안녕하세요, ${name} 님`)).toBeVisible();
}

/** 연차 달력에서 다음 달의 고를 수 있는 날을 하나 신청한다. */
async function applyNextMonthLeave(page: Page, memo?: string) {
  if (!/\/calendar(?:\?|$)/.test(page.url())) {
    const shortcut = page.getByRole('button', { name: '연차 신청', exact: true });
    if (await shortcut.count()) await shortcut.click();
    else await page.goto('/calendar');
  }
  await expect(page).toHaveURL(/\/calendar/);
  await page.getByRole('button', { name: '다음 달' }).click();
  // 법정 공휴일(미리보기에서는 달력에 회색으로 안 보이는 1/1 등)은 건너뛴다 — 실행일과 상관없게
  const day = await workableDay(page);
  await day.click();
  // 2026-12-01: 날짜를 누르면 그 자리에 신청 창. 종류 버튼이 곧 신청(따로 [신청] 없음)
  const dlg = page.getByRole('dialog');
  if (memo) await dlg.getByLabel('사유').fill(memo);
  await dlg.getByRole('button', { name: '연차', exact: true }).click();
  await expect(page.getByText('연차 신청이 접수되었습니다')).toBeVisible();
}

/** 원장 달력: 연·월 이동은 제목·탭·범례 아래, 요일 바로 위. 한 곳만 있고 화면 가로를 넘지 않는다. */
async function expectMonthNavByGrid(page: Page) {
  const title = page.getByRole('heading', { name: '연차 달력 · 승인' });
  const tabs = page.getByRole('tablist', { name: '보기' });
  const legend = page.locator('.cal-legend');
  const toolbar = page.locator('.cal-toolbar');
  const prev = toolbar.getByRole('button', { name: '이전 달' });
  const dow = page.locator('.cal .dow').first();
  await expect(title).toBeVisible();
  await expect(dow).toBeVisible();
  await expect(prev).toBeVisible();
  await expect(page.getByRole('button', { name: '이전 달' })).toHaveCount(1);
  const placed = await toolbar.evaluate((el) => ({ card: !!el.closest('.cal-card'), scroll: !!el.closest('.cal-scroll') }));
  expect(placed).toEqual({ card: true, scroll: false });
  const [titleBox, tabBox, legendBox, prevBox, dowBox, barBox] = await Promise.all([
    title.boundingBox(),
    tabs.boundingBox(),
    legend.boundingBox(),
    prev.boundingBox(),
    dow.boundingBox(),
    toolbar.boundingBox(),
  ]);
  expect(prevBox!.y).toBeGreaterThan(titleBox!.y + titleBox!.height - 1);
  expect(prevBox!.y).toBeGreaterThanOrEqual(tabBox!.y + tabBox!.height - 1);
  expect(prevBox!.y).toBeGreaterThanOrEqual(legendBox!.y + legendBox!.height - 1);
  expect(dowBox!.y).toBeGreaterThan(prevBox!.y + prevBox!.height - 1);
  const vp = page.viewportSize();
  expect(barBox!.x).toBeGreaterThanOrEqual(-1);
  expect(barBox!.x + barBox!.width).toBeLessThanOrEqual((vp?.width ?? barBox!.width) + 1);
}

async function enroll(browser: Browser, baseURL: string, label: '원장 PC로 보기' | '출퇴근 태블릿으로 보기' | '데스크 PC로 보기' | '대기실 TV로 보기') {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const external = watchExternal(page, baseURL);
  await page.goto('/');
  await expect(page.getByText('등록되지 않은 기기')).toBeVisible();
  await page.getByRole('button', { name: label }).click();
  return { ctx, page, external };
}

test.describe.serial('미리보기 주요 흐름', () => {
  let owner: Page;
  let ownerExternal: string[];

  test.beforeAll(async ({ browser, baseURL }) => {
    const r = await enroll(browser, baseURL!, '원장 PC로 보기');
    owner = r.page;
    ownerExternal = r.external;
  });

  test('0. 로그인 전 원장 PC는 기공 메뉴를 그리고 경영·수술일정은 없다', async () => {
    const menu = owner.waitForResponse((r) => r.url().includes('/portal/nav/menu'));
    await owner.reload();
    expect((await menu).status()).toBe(200);
    const lab = owner.locator('.dnav-link[data-nav="lab"]');
    await expect(lab).toBeVisible();
    await expect(lab).toHaveAttribute('href', /\/reports\/lab-ledger$/);
    await expect(owner.locator('.dnav-link[data-nav="surgery"]')).toHaveCount(0);
    await expect(owner.locator('.dnav-link[data-nav="management"]')).toHaveCount(0);
    await expect(owner.locator('.dnav-gear')).toHaveCount(0);
    await expect(owner.getByRole('button', { name: /관리자 로그인/ })).toBeVisible();
  });

  test('1. 로그인: admin/12345 → 비밀번호 변경·OTP·복구 코드 강제 → 원장 홈', async () => {
    await owner.getByRole('button', { name: /관리자 로그인/ }).click();
    await owner.fill('#id', 'admin');
    await owner.fill('#pw', '12345');
    await owner.getByRole('button', { name: '로그인', exact: true }).click();
    // 초기 비밀번호로는 원장 홈이 열리지 않고 보안 설정으로 간다
    await expect(owner.getByText('첫 로그인 보안 설정')).toBeVisible();
    await owner.goto('/owner');
    await expect(owner.getByText('첫 로그인 보안 설정')).toBeVisible();

    await owner.fill('#cur', '12345');
    await owner.fill('#new', NEW_OWNER_PASSWORD);
    await owner.fill('#again', NEW_OWNER_PASSWORD);
    await owner.getByRole('button', { name: '다음' }).click();
    const code = await owner.locator('.memo.white b').innerText();
    expect(code).toMatch(/^\d{6}$/);
    await owner.fill('input[aria-label="OTP 6자리"]', code);
    await owner.getByRole('button', { name: '확인하고 다음' }).click();
    await owner.evaluate(() => {
      window.print = () => {};
    });
    await owner.getByRole('button', { name: '복구 코드 인쇄' }).click();
    await owner.getByText('인쇄한 코드를 안전한 곳에 보관했습니다').click();
    await stubMessenger(owner);
    await owner.getByRole('button', { name: '설정 완료하고 시작하기' }).click();
    await expect(owner).toHaveURL(/\/messenger\/?$/);
    await owner.goto('/owner');
    await expect(owner.getByText('원장님, 오늘 확인할 내용입니다')).toBeVisible();
    const bar = owner.locator('.dnav');
    await expect(bar.locator('.dnav-who')).toHaveText('원장님');
    await expect(bar.locator('.dnav-gear')).toBeVisible();
    const gearPath = bar.locator('.dnav-gear path');
    await expect(gearPath).toBeVisible();
    const gearBox = await gearPath.boundingBox();
    expect(gearBox?.width ?? 0).toBeGreaterThan(0);
    expect(gearBox?.height ?? 0).toBeGreaterThan(0);
    for (const id of ['messenger', 'surgery', 'lab', 'attendance', 'management']) {
      const link = bar.locator(`.dnav-link[data-nav="${id}"]`);
      await expect(link).toBeVisible();
      await expect(link).toHaveCSS('display', 'flex');
      await expect(link).toHaveCSS('height', '64px');
      const linkBox = await link.boundingBox();
      expect(linkBox?.width ?? 0).toBeGreaterThan(0);
      expect(linkBox?.height ?? 0).toBeGreaterThan(0);
    }
    await expect(bar.locator('[data-nav="home"]')).toHaveCount(0);
    await expect(bar.locator('[data-nav="inventory"]')).toHaveCount(0);
    await expect(bar.locator('[data-nav="patients"]')).toHaveCount(0);
    await owner.goto('/calendar');
    await expect(bar.locator('.dnav-link[data-nav="attendance"]')).toHaveAttribute('aria-current', 'page');
    await expect(bar.locator('.dnav-link[data-nav="management"]')).not.toHaveAttribute('aria-current', 'page');
    await expect(owner.getByRole('button', { name: '← 뒤로' })).toHaveCount(0);
    await expect(owner.getByRole('button', { name: '로그아웃' })).toHaveCount(0);
    await owner.goto('/owner');
  });

  test('2. 직원 명부: 가짜 직원 8명 + 가짜 보존과 원장(0022) + 새 직원 등록 시 초기 PIN·QR 카드 한 번 표시', async () => {
    await owner.goto('/owner/staff');
    await expect(owner.getByRole('heading', { name: '직원 명부' }).first()).toBeVisible();
    await expect(owner.getByText('닥터함치과 · 9명')).toBeVisible();
    await owner.getByRole('button', { name: '+ 직원 추가' }).click();
    await owner.fill('#nm', '시험직원');
    await owner.fill('#hd', '2026-10-01');
    await owner.getByRole('button', { name: '등록하기' }).click();
    await expect(owner.getByText('시험직원 님을 등록했습니다')).toBeVisible();
    await expect(owner.locator('.qr-card svg')).toBeVisible();
    await owner.getByRole('button', { name: '닫기' }).click();
    await expect(owner.getByText('닥터함치과 · 10명')).toBeVisible();
  });

  test('2a. 자동 출석: 동의 뒤 휴대폰 등록, 개인 Wi-Fi 주소는 거절', async () => {
    await owner.getByRole('button', { name: '시험직원 ›' }).click();
    await expect(owner.getByRole('heading', { name: '폰 MAC 주소' })).toBeVisible();
    const today = await owner.evaluate(() => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10));
    await owner.fill('#lan-consent-date', today);
    await owner.getByRole('button', { name: '동의' }).click();
    await expect(owner.getByText(`동의 ${today}`)).toBeVisible();
    await owner.fill('#lan-mac', '02:1a:2b:3c:4d:5e');
    await owner.getByRole('button', { name: '휴대폰 등록' }).click();
    await expect(owner.getByText("이 치과 Wi-Fi에서 '개인 Wi-Fi 주소'를 꺼 주세요.")).toBeVisible();
    await owner.fill('#lan-mac', '00:1a:2b:3c:4d:5e');
    await owner.getByRole('button', { name: '휴대폰 등록' }).click();
    await expect(owner.getByText('00:1a:2b:3c:4d:5e')).toBeVisible();
    await owner.goto('/owner/staff');
    await expect(owner.getByRole('heading', { name: '직원 명부' }).first()).toBeVisible();
  });

  test('2b. 직원 상세: 근로조건 변경(이력 보존) · PIN 초기화 · 카드 재발급 · 퇴사 처리와 지급 기한(14일)', async () => {
    await owner.getByRole('button', { name: '시험직원 ›' }).click();
    await expect(owner.getByRole('heading', { name: '시험직원' })).toBeVisible();
    // 근로조건: 내일부터 주 4일(금 0시간)로 바꾸면 이력이 두 줄
    await owner.getByRole('button', { name: '근로조건 바꾸기' }).click();
    const tomorrow = await owner.evaluate(() => new Date(Date.now() + 9 * 3600_000 + 86_400_000).toISOString().slice(0, 10));
    await owner.fill('#t-start', tomorrow);
    await owner.fill('#t-h4', '0');
    await expect(owner.getByText('주 32시간')).toBeVisible();
    await owner.getByRole('button', { name: '새 조건 저장' }).click();
    await expect(owner.getByText('근로조건을 바꿨습니다')).toBeVisible();
    await expect(owner.getByText(`${tomorrow} ~ 현재`)).toBeVisible();
    // 이전 조건은 새 조건 시작일 전날(오늘)까지 — 끝 날짜는 포함 날짜로 보인다
    const today = await owner.evaluate(() => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10));
    await expect(owner.getByText(`2026-10-01 ~ ${today}`)).toBeVisible();
    // PIN 초기화: 확인 뒤 새 PIN 4자리 한 번 표시
    await owner.getByRole('button', { name: 'PIN 초기화' }).click();
    await owner.locator('.modal').getByRole('button', { name: 'PIN 초기화' }).click();
    await expect(owner.locator('.modal b.num')).toHaveText(/^\d{4}$/);
    await owner.getByRole('button', { name: '확인' }).click();
    // 카드 재발급: 새 QR, 이전 카드는 무효로 이력에 남음
    await owner.getByRole('button', { name: 'QR 카드 재발급' }).click();
    await owner.locator('.modal').getByRole('button', { name: '재발급' }).click();
    await expect(owner.locator('.modal .qr-card svg')).toBeVisible();
    await owner.getByRole('button', { name: '닫기' }).click();
    await expect(owner.getByText(/무효\(분실\)/)).toBeVisible();
    // 퇴사 처리: 오늘이 마지막 근무일 → 퇴직일 내일, 지급 기한은 퇴직일로부터 14일(Q14 결정)
    await owner.locator('section').filter({ hasText: '퇴사 처리' }).getByRole('button', { name: '퇴사 처리' }).click();
    await owner.locator('.modal').getByRole('button', { name: '퇴사 처리' }).click();
    // 결과 창 안에서만 찾는다(뒤 화면의 '퇴사 처리' 안내에도 '14일 이내'가 있어, 새로고침 전이면 두 곳이 잡힘)
    const result = owner.locator('.modal');
    await expect(result.getByText('퇴사 처리했습니다 · 퇴직 정산')).toBeVisible();
    await expect(result.getByText(/퇴직일\(.+\)로부터 14일 이내/)).toBeVisible();
    await expect(result.getByText('근거: 근로기준법 제36조, 근로자퇴직급여 보장법 제9조')).toBeVisible();
    await result.getByRole('button', { name: '확인' }).click();
    await expect(owner.getByText(/퇴사 · 마지막 근무일/)).toBeVisible();
  });

  test('3. 연차 달력: 이름과 종일/반차만, 달 넘기기', async () => {
    await owner.goto('/calendar');
    await expect(owner.getByRole('heading', { name: '연차 달력 · 승인' })).toBeVisible();
    await expectMonthNavByGrid(owner);
    const title = owner.getByRole('combobox', { name: '달 고르기' });
    const before = await title.inputValue();
    await owner.getByRole('button', { name: '다음 달' }).click();
    await expect(title).not.toHaveValue(before);
    await expectMonthNavByGrid(owner);
  });

  // 2026-10-24 원장님 제보: '연차 내역 자세히 보기'를 누르면 화면 전체가 회색으로 덮여 ← 뒤로 가 눌리지 않았다
  // (예정 줄에 붙은 'dim' 클래스가 모달 뒷배경 .dim — 화면 전체 고정 덮개 — 과 겹침). PC·휴대폰 크기 모두.
  for (const viewport of [{ width: 1180, height: 820 }, { width: 390, height: 844 }]) {
    test(`3b. 잔여 연차 전체 내역: 덮개 없이 ← 뒤로·브라우저 뒤로 모두 직원 홈으로 (${viewport.width}px)`, async ({ browser, baseURL }) => {
      const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
      await page.setViewportSize(viewport);
      const toDetail = async () => {
        await page.getByRole('button', { name: /왜 [\d.]+일인가요\?/ }).click();
        await page.getByRole('button', { name: /연차 내역 자세히 보기/ }).click();
        await expect(page).toHaveURL(/\/why$/);
        await expect(page.getByRole('heading', { name: /윤달 님은 왜/ })).toBeVisible();
        // 안내 줄은 없앴다(2026-10-28 16:52 원장님). 표시 범위만 시작일부터 쌓아 보여 줌
        await expect(page.locator('[data-season], [data-season-first]')).toHaveCount(0);
      };
      await openStaffHome(page, '윤달');
      await page.goto('/me'); // 세션 그대로, 기록 첫 칸을 /me로
      await toDetail();
      // 화면을 덮는 고정 덮개가 없어야 한다(모달을 열지 않았으므로)
      await expect(page.locator('.dim')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '← 뒤로' })).toHaveCount(0);
      await page.goBack();
      await expect(page).toHaveURL(/\/me$/);
      await toDetail();
      await page.goBack();
      await expect(page).toHaveURL(/\/me$/);
      await expect(page.getByText('안녕하세요, 윤달 님')).toBeVisible();
      await ctx.close();
    });
  }

  test('3c. 원장 잔여 연차 설명: 직원 칩을 바꿔도 ← 뒤로 한 번에 직원 명부로', async () => {
    await owner.goto('/owner/staff');
    await owner.getByRole('button', { name: /남은 연차 .*›/ }).first().click();
    await expect(owner).toHaveURL(/\/why\/.+/);
    await owner.locator('.chips .chip:not(.on)').first().click();
    await owner.locator('.chips .chip:not(.on)').first().click();
    await expect(owner.locator('.dim')).toHaveCount(0);
    await expect(owner.getByRole('button', { name: '← 뒤로' })).toHaveCount(0);
    await owner.goto('/owner/staff');
    await expect(owner).toHaveURL(/\/owner\/staff$/);
  });

  // 2026-10-24 원장님: 신청 즉시 모든 직원 달력에 '신청 중'으로. 날짜 칸 = 왼쪽 종일 | 오른쪽 위 오전 / 아래 오후 반차
  for (const viewport of [{ width: 1180, height: 820, tag: 'desktop' }, { width: 390, height: 844, tag: 'phone' }]) {
    test(`3d. 직원 달력: 동료의 신청 중이 칸별로 보이고 그날 목록이 열린다 (${viewport.width}px)`, async ({ browser, baseURL }) => {
      const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
      await page.setViewportSize(viewport);
      await openStaffHome(page, '김하늘');
      await page.getByRole('button', { name: /연차 달력 · 동료 연차/ }).click();
      await expect(page).toHaveURL(/\/calendar$/);
      await expect(page.getByText('신청 중(원장 승인 전)')).toBeVisible();
      const pending = page.locator('.cal .name-chip.pending');
      // 이번 달에 없으면 다음 달로(달을 넘긴 뒤 칸이 다 그려질 때까지 기다린 다음 다시 본다 — 바로 세면 0이라 한 달 더 넘어감)
      for (let i = 0; i < 2; i++) {
        if (await pending.first().waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) break;
        await page.getByRole('button', { name: '다음 달' }).click();
      }
      await expect(pending.first()).toBeVisible();
      // 칸 배치: 종일은 왼쪽, 반차는 오른쪽 위/아래
      for (const chip of await page.locator('.cal .name-chip').all()) {
        const label = (await chip.getAttribute('aria-label')) ?? '';
        const zone = await chip.evaluate((el) => el.closest('[data-zone]')?.getAttribute('data-zone'));
        expect(zone).toBe(label.includes('보상') ? 'comp' : label.includes('오전 반차') ? 'half_am' : label.includes('오후 반차') ? 'half_pm' : 'full');
      }
      const cell = page.locator('.cal .cell.has', { has: page.locator('.name-chip.pending') }).first();
      const box = await cell.boundingBox();
      const z = await cell.locator('.zones').boundingBox();
      expect(z!.x + z!.width).toBeLessThanOrEqual(box!.x + box!.width + 1); // 칸 밖으로 넘치지 않음
      if (viewport.tag === 'phone') {
        await expect(pending.first().locator('.short')).toBeVisible();
        // 390px: 7일(일~토)이 모두 화면 안 — 가로 스크롤 없음(2026-11-26 원장 요청)
        const fit = await page.evaluate(() => {
          const scroll = document.querySelector('.cal-scroll') as HTMLElement | null;
          const dows = [...document.querySelectorAll('.cal .dow')].map((e) => e.getBoundingClientRect().right);
          return { inner: window.innerWidth, doc: document.documentElement.scrollWidth, inner2: scroll ? scroll.scrollWidth - scroll.clientWidth : 0, last: Math.max(...dows), n: dows.length };
        });
        expect(fit.n).toBe(7);
        expect(fit.doc).toBeLessThanOrEqual(fit.inner);
        expect(fit.inner2).toBeLessThanOrEqual(1);
        expect(fit.last).toBeLessThanOrEqual(fit.inner);
        await expect(page.locator('.cal .dow', { hasText: '토' })).toBeInViewport();
      }
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/calendar-staff-${viewport.tag}.png`, fullPage: true });
      // 직원 달력에는 보기 탭(승인 대기만·목록)이 없다(리뷰 수정 1차 PR-2)
      await expect(page.getByRole('tablist', { name: '보기' })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: '연차 달력' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '승인', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '시기 변경 요청' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '← 뒤로' })).toHaveCount(0);
      await page.goto('/me');
      await expect(page).toHaveURL(/\/me$/);
      await ctx.close();
    });
  }

  test('3e. 직원 달력: 드래그로 여러 날(손 떼면 창, 반차 숨김), 닫고 하루만 다시 고른 뒤 완료 화면에서 취소', async ({ browser, baseURL }) => {
    const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await openStaffHome(page, '김하늘');
    await page.getByRole('button', { name: '연차 신청', exact: true }).click();
    await expect(page).toHaveURL(/\/calendar/);
    await expect(page.getByRole('heading', { name: '연차 달력' })).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: '보기' })).toHaveCount(0);
    await expect(page.locator('.cal-legend')).toBeVisible();
    await page.getByRole('button', { name: '다음 달' }).click();
    const cells = page.locator('.cal .cell.can-pick');
    await expect(cells.nth(2)).toBeVisible();
    const start = await cells.nth(0).boundingBox();
    const end = await cells.nth(2).boundingBox();
    await page.mouse.move(start!.x + start!.width / 2, start!.y + 8);
    await page.mouse.down();
    await page.mouse.move(end!.x + end!.width / 2, end!.y + 8, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator('.cal .cell.picked')).toHaveCount(3);
    const apply = page.getByRole('dialog');
    await expect(apply.getByRole('button', { name: '연차', exact: true })).toBeEnabled();
    // 여러 날이면 반차는 숨김(끄지 않고 아예 없음)
    await expect(apply.getByRole('button', { name: '오전 반차' })).toHaveCount(0);
    await expect(apply.getByRole('button', { name: '오후 반차' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: '연차 신청' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(apply).toHaveCount(0);
    await expect(page.locator('.cal .cell.picked')).toHaveCount(0);
    await cells.nth(4).click();
    await expect(page.locator('.cal .cell.picked')).toHaveCount(1);
    await expect(apply.getByRole('button', { name: '오전 반차' })).toBeEnabled();
    await apply.getByRole('button', { name: '연차', exact: true }).click();
    await expect(page.getByText('연차 신청이 접수되었습니다')).toBeVisible();
    await page.getByRole('button', { name: '신청 취소' }).click();
    await expect(page.getByRole('main').getByText('신청을 취소했습니다.')).toBeVisible();
    await ctx.close();
  });

  // 2026-10-24 UX 점검: 신청 화면에서 날짜를 고를 때 그날 쉬는 사람(신청 중 포함)이 보여 직원끼리 먼저 조율
  for (const viewport of [{ width: 1180, height: 820, tag: 'desktop' }, { width: 390, height: 844, tag: 'phone' }]) {
    test(`3f. 연차 신청: 날짜마다 쉬는 사람 수, 고르면 이름과 '이 날 이미 N명이 쉽니다' 안내 (${viewport.width}px)`, async ({ browser, baseURL }) => {
      const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
      await page.setViewportSize(viewport);
      await openStaffHome(page, '김하늘');
      await page.getByRole('button', { name: '연차 신청', exact: true }).click();
      await expect(page).toHaveURL(/\/calendar/);
      const busy = page.locator('.cal .cell.can-pick.has');
      await page.waitForTimeout(300);
      for (let i = 0; i < 2 && (await busy.count()) === 0; i++) {
        await page.getByRole('button', { name: '다음 달' }).click();
        await page.waitForTimeout(300);
      }
      await expect(busy.first()).toBeVisible();
      await busy.first().click();
      await expect(page.getByRole('dialog').getByRole('button', { name: '연차', exact: true })).toBeEnabled();
      await expect(page.getByRole('button', { name: '승인', exact: true })).toHaveCount(0);
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/request-others-${viewport.tag}.png`, fullPage: true });
      await ctx.close();
    });
  }

  // 2026-11-02 원장님: 지난 달력은 볼 수만 있고(12개월 전까지), 신청은 오늘부터
  test('3h. 연차 신청: 지난 달은 보기만(고를 수 없음), 12개월 전까지, 안내 문구', async ({ browser, baseURL }) => {
    const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await openStaffHome(page, '김하늘');
    await page.getByRole('button', { name: '연차 신청', exact: true }).click();
    const prev = page.getByRole('button', { name: '이전 달' });
    await expect(prev).toBeEnabled();
    await prev.click();
    await expect(page.locator('.cal .cell.can-pick')).toHaveCount(0);
    for (let i = 0; i < 24 && (await prev.isEnabled()); i++) await prev.click();
    await expect(prev).toBeDisabled();
    await expect(page.locator('.cal .cell.can-pick')).toHaveCount(0);
    await ctx.close();
  });

  // 2026-10-24 원장님 결정 2·3: 직원이 사유(선택)를 적으면 데스크는 승인 대기 건수·사유를 읽기 전용으로 본다. 동료는 못 본다
  for (const viewport of [{ width: 1180, height: 820, tag: 'desktop' }, { width: 390, height: 844, tag: 'phone' }]) {
    test(`3g. 사유(선택) → 데스크 승인 대기 건수·사유(읽기 전용), 동료에게는 안 보임 (${viewport.width}px)`, async ({ browser, baseURL }) => {
      const reason = `가짜 사유 가족 행사 ${viewport.tag}`;
      // 같은 직원이 두 번 신청하면 날짜에 따라 쓸 수 있는 연차가 모자라 막힘(2026-11-03 CI) → 화면 폭마다 다른 직원.
      const who = viewport.tag === 'phone' ? '이바다' : '김하늘';
      const staff = await enroll(browser, baseURL!, '데스크 PC로 보기');
      const page = staff.page;
      await page.setViewportSize(viewport);
      await openStaffHome(page, who);
      await page.getByRole('button', { name: '연차 신청', exact: true }).click();
      const busy = page.locator('.cal .cell.can-pick');
      await page.waitForTimeout(300);
      for (let i = 0; i < 2 && (await busy.count()) === 0; i++) {
        await page.getByRole('button', { name: '다음 달' }).click();
        await page.waitForTimeout(300);
      }
      await busy.first().click();
      const field = page.getByRole('dialog').getByLabel('사유');
      await expect(field).toHaveAttribute('placeholder', '사유(선택)');
      await field.fill(reason);
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/request-notice-reason-${viewport.tag}.png`, fullPage: true });
      await page.getByRole('dialog').getByRole('button', { name: '연차', exact: true }).click();
      await expect(page.getByText('연차 신청이 접수되었습니다')).toBeVisible();
      await page.goto('/me');
      await expect(page.getByText(`내 사유: ${reason}`)).toBeVisible();
      await staff.ctx.close();

      // 데스크 공용 계정: 승인 대기함·사유를 보지 않는다(리뷰 수정 1차 PR-2 — 원장만)
      const desk = await enroll(browser, baseURL!, '데스크 PC로 보기');
      await desk.page.setViewportSize(viewport);
      await stubMessenger(desk.page);
      await desk.page.getByRole('button', { name: /관리자 로그인/ }).click();
      await desk.page.fill('#id', 'desk1');
      await desk.page.fill('#pw', 'Preview-desk-2026');
      await desk.page.getByRole('button', { name: '로그인', exact: true }).click();
      await expect(desk.page).toHaveURL(/\/messenger\/?$/);
      expect((await desk.page.request.get('/api/leave/inbox')).status()).toBe(403);
      await desk.page.goto('/desk');
      await expect(desk.page.getByRole('region', { name: '승인 대기(읽기 전용)' })).toHaveCount(0);
      await expect(desk.page.getByText(reason)).toHaveCount(0);
      await desk.ctx.close();

      // 동료(일반 직원): 대기함은 거부, 달력 화면에 사유 없음
      const peer = await enroll(browser, baseURL!, '데스크 PC로 보기');
      await openStaffHome(peer.page, '강노을');
      expect((await peer.page.request.get('/api/leave/inbox')).status()).toBe(403);
      await peer.page.goto('/calendar');
      await expect(peer.page.getByRole('tablist', { name: '보기' })).toHaveCount(0);
      await expect(peer.page.locator('.cal-legend')).toBeVisible();
      await expect(peer.page.getByRole('heading', { name: '연차 달력' })).toHaveCount(0);
      await expect(peer.page.getByText(reason)).toHaveCount(0);
      await peer.ctx.close();
    });
  }

  test('4. 키오스크: 가짜 카드 찍기 → 출근 → 취소, PIN 로그인 → 연차 신청 → 원장 승인', async ({ browser, baseURL }) => {
    const { ctx, page: kiosk, external } = await enroll(browser, baseURL!, '출퇴근 태블릿으로 보기');
    await expect(kiosk.getByText('직원 QR 카드를 카메라에 대 주세요')).toBeVisible();
    await kiosk.locator('.chips .chip', { hasText: '김하늘' }).click();
    await expect(kiosk.getByRole('heading', { name: '김하늘님' })).toBeVisible();
    await expect(kiosk.getByText(/\d{2}:\d{2} 출근/)).toBeVisible();
    await kiosk.getByRole('button', { name: '취소 · 잘못 찍었어요' }).click();
    await expect(kiosk.getByText('김하늘님 출근 기록을 취소했습니다')).toBeVisible();

    // 카드를 잊었을 때: PIN으로 출퇴근 → 사진 없이 기록, 원장 확인 대기(Q19 결정)
    await kiosk.goto('/kiosk');
    await kiosk.getByRole('button', { name: '카드를 잊었어요 (PIN으로)' }).click();
    await kiosk.locator('.card.clickable', { hasText: '이바다' }).click();
    for (const d of '7319') await kiosk.getByRole('button', { name: d, exact: true }).click();
    await expect(kiosk.getByText(/PIN으로 기록 · 원장 확인 대기/)).toBeVisible();

    // 같은 태블릿에서 직원 로그인(PIN) → 연차 신청
    await kiosk.goto('/');
    await openStaffHome(kiosk, '강노을');
    await applyNextMonthLeave(kiosk);
    expect(external).toEqual([]);
    await ctx.close();

    // 원장 일괄 승인('거절' 버튼은 없다). 2026-10-24: 옛 승인 대기함 주소 → 연차 달력(승인 대기만), 이름순은 '목록으로 보기'
    await owner.goto('/owner/inbox');
    await expect(owner).toHaveURL(/\/calendar\?show=pending$/);
    await owner.getByRole('button', { name: '목록으로 보기' }).click();
    await expect(owner.getByRole('button', { name: '이전 달' })).toHaveCount(0);
    await expect(owner.getByRole('button', { name: '일자별' })).toBeVisible();
    await expect(owner.getByRole('button', { name: '거절' })).toHaveCount(0);
    await owner.locator('[role="checkbox"]', { hasText: '강노을' }).first().click();
    await owner.getByRole('button', { name: /선택한 1건 일괄 승인/ }).click();
    await expect(owner.getByText(/1건을 승인했습니다/)).toBeVisible();
  });

  // 2026-10-24 원장님: 승인 대기함과 연차 달력을 한 화면으로 — 메뉴 하나(대기 건수 배지), 점선 이름을 눌러 사유 보고 바로 승인
  for (const viewport of [{ width: 1180, height: 820, tag: 'desktop' }, { width: 390, height: 844, tag: 'phone' }]) {
    test(`4d. 원장 연차 달력·승인 한 화면: 메뉴 하나, 신청 상세(사유)에서 바로 승인 (${viewport.width}px)`, async ({ browser, baseURL }) => {
      // 직원 윤달이 데스크 PC에서 다음 달 연차 신청
      const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
      await openStaffHome(page, '윤달');
      await applyNextMonthLeave(page);
      await ctx.close();

      await owner.setViewportSize(viewport);
      await owner.goto('/owner');
      await expect(owner.getByRole('button', { name: '승인 대기함' })).toHaveCount(0);
      const menu = owner.getByRole('button', { name: /연차 달력 · 승인/ });
      await expect(menu).toContainText(/승인 대기 \d+건/);
      await owner.getByRole('button', { name: /연차 달력에서 승인/ }).first().click();
      await expect(owner).toHaveURL(/\/calendar\?show=pending$/);
      await expect(owner.locator('.cal .name-chip:not(.pending)')).toHaveCount(0); // 승인 대기만
      await expectMonthNavByGrid(owner);
      await owner.getByRole('button', { name: '달력', exact: true }).click();
      const pending = owner.locator('.cal button.name-chip.pending', { hasText: /윤달|달/ });
      await owner.getByRole('button', { name: '다음 달' }).click(); // 윤달은 다음 달로 신청했다
      await expect(pending.first()).toBeVisible();
      if (process.env.E2E_SHOTS) await owner.screenshot({ path: `${process.env.E2E_SHOTS}/calendar-owner-${viewport.tag}.png`, fullPage: true });
      const label = (await pending.first().getAttribute('aria-label'))!;
      await pending.first().click();
      const dlg = owner.getByRole('dialog');
      await expect(dlg.getByText(/^사유: /)).toBeVisible();
      await expect(dlg.getByRole('button', { name: '거절' })).toHaveCount(0);
      if (process.env.E2E_SHOTS) await owner.screenshot({ path: `${process.env.E2E_SHOTS}/calendar-owner-detail-${viewport.tag}.png` });
      await dlg.getByRole('button', { name: '승인', exact: true }).click();
      const approved = owner.locator(`.cal .name-chip:not(.pending)[aria-label="${label.replace(' 신청 중', '')}"]`).first();
      // 확인 문구와 확정 칸이 같이 보이면 둘 다 잡히므로 하나만 본다.
      await expect(owner.getByText(/연차를 승인했습니다/).or(approved).first()).toBeVisible();
      expect(label).toMatch(/^윤달 /);
      await expect(approved).toBeVisible();
      await expect(owner.getByRole('button', { name: '← 뒤로' })).toHaveCount(0);
      await expect(owner.getByRole('button', { name: '로그아웃' })).toHaveCount(0);
      await owner.goto('/owner');
      await expect(owner).toHaveURL(/\/owner$/);
      await owner.setViewportSize({ width: 1180, height: 820 });
    });
  }

  test('4e. 주소로 바로 연 화면(새 탭)에서도 ← 뒤로는 막히지 않고 원장 홈으로', async () => {
    const tab = await owner.context().newPage();
    await tab.goto('/calendar');
    await expect(tab.getByRole('heading', { name: /연차 달력/ }).first()).toBeVisible();
    await expect(tab.getByRole('button', { name: '← 뒤로' })).toHaveCount(0);
    await expect(tab.locator('.dnav')).toBeVisible();
    await expect(tab).toHaveURL(/\/calendar$/);
    await tab.close();
  });

  // 2026-10-24 원장님 결정 5: 파트타임 비례 연차는 기능만 넣고, 원장님이 말하기 전까지 직원에게 숨김
  for (const viewport of [{ width: 1180, height: 820, tag: 'desktop' }, { width: 390, height: 844, tag: 'phone' }]) {
    test(`4f. 파트타임 비례 연차: 원장 직원 상세에만 '원장님만 보기 (직원에게 숨김)', 파트타임 본인에게는 없음 (${viewport.width}px)`, async ({ browser, baseURL }) => {
      await owner.setViewportSize(viewport);
      await owner.goto('/owner/staff');
      await owner.getByRole('button', { name: '박구름 ›' }).click();
      const box = owner.getByRole('region', { name: '원장님만 보기 (직원에게 숨김)' });
      await expect(box).toBeVisible();
      await expect(box).toContainText('파트타임 법정 비례 연차');
      await expect(box).toContainText('꺼져 있어 직원·데스크 화면에는 보이지 않고');
      await expect(box).toContainText(/지금 잔여\(미리 계산\)/);
      await box.scrollIntoViewIfNeeded();
      if (process.env.E2E_SHOTS) await owner.screenshot({ path: `${process.env.E2E_SHOTS}/owner-parttime-${viewport.tag}.png`, fullPage: true });
      await owner.goto('/owner/staff');
      await owner.getByRole('button', { name: '한솔 ›' }).click();
      await expect(owner.getByRole('region', { name: '원장님만 보기 (직원에게 숨김)' })).toContainText('주 15시간 미만 — 연차 없음');
      // 정규직 상세에는 이 칸이 없다
      await owner.goto('/owner/staff');
      await owner.getByRole('button', { name: '김하늘 ›' }).click();
      await expect(owner.getByRole('heading', { name: '김하늘' })).toBeVisible();
      await expect(owner.getByRole('region', { name: '원장님만 보기 (직원에게 숨김)' })).toHaveCount(0);
      await owner.setViewportSize({ width: 1180, height: 820 });

      // 파트타임 본인(박구름) 화면: 잔여 연차·숨김 칸 없음, 연차 신청 버튼 없음
      const { ctx, page } = await enroll(browser, baseURL!, '데스크 PC로 보기');
      await page.setViewportSize(viewport);
      await openStaffHome(page, '박구름');
      await expect(page.getByText('원장님만 보기')).toHaveCount(0);
      await expect(page.getByText('파트타임 법정 비례 연차')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '연차 신청' })).toHaveCount(0);
      expect((await page.request.get('/api/leave/me')).ok()).toBe(true);
      await ctx.close();
    });
  }

  test('4b. 출퇴근 확인함: PIN 출퇴근 확인(Q19) · 데스크 보정 요청 반영', async () => {
    await owner.goto('/owner');
    await owner.getByRole('button', { name: '출퇴근 확인함' }).first().click();
    await expect(owner.getByRole('heading', { name: '출퇴근 확인함' }).first()).toBeVisible();
    const pin = owner.locator('[role="checkbox"]', { hasText: '이바다' }).filter({ hasText: 'PIN으로 찍음' }).first();
    await pin.click();
    await owner.getByRole('button', { name: /^선택한 \d+건 확인$/ }).click();
    await expect(owner.getByText(/출퇴근 \d+건을 확인했습니다/)).toBeVisible();
    // 가짜 데이터의 데스크 보정 요청 1건 → 반영
    await owner.getByRole('button', { name: '반영' }).first().click();
    await expect(owner.getByText(/보정을 반영했습니다/)).toBeVisible();
  });

  test('4c. 주간 근무시간: 지난주 표 · 15시간 기준 · 기록 수정(사유 필수, 이력)', async () => {
    await owner.goto('/owner/hours');
    await expect(owner.getByRole('heading', { name: '주간 근무시간' }).first()).toBeVisible();
    await expect(owner.getByText(/· 확정$/)).toBeVisible(); // 기본은 지난주
    await expect(owner.locator('[data-staff]')).toHaveCount(9); // 가짜 8명 + 가짜 보존과 원장(0022)
    // 파트타임가 위로
    await expect(owner.locator('[data-staff]').first()).toContainText('파트타임');
    await owner.locator('[data-staff="윤달"]').getByRole('button', { name: '기록 수정' }).click();
    const out = owner.locator('.modal input[type="time"]').nth(1); // 월요일 퇴근
    const before = await out.inputValue();
    await out.fill(before === '18:40' ? '18:50' : '18:40');
    await expect(owner.getByRole('button', { name: '1건 수정 저장' })).toBeDisabled(); // 사유 필수
    await owner.fill('#w-reason', '퇴근 카드를 늦게 찍음(가짜)');
    await owner.getByRole('button', { name: '1건 수정 저장' }).click();
    await expect(owner.getByText(/윤달 님 기록 1건을 고쳤습니다/)).toBeVisible();
    await owner.locator('[data-staff="윤달"]').getByRole('button', { name: '기록 수정' }).click();
    await expect(owner.locator('.modal').getByText('사유: 퇴근 카드를 늦게 찍음(가짜)')).toBeVisible();
    await owner.getByRole('button', { name: '취소' }).click();
  });

  test('5. 관리자 대시보드(ToDo 6장): NAS 마지막 성공·24시간·연결, 퇴직 정산 기한, 서버 상태, 지표·월간 점검, 이력·리허설, 로그, 지금 백업', async () => {
    await owner.goto('/owner');
    // 원장 홈에도 퇴직 정산 기한 임박 알림(가짜 퇴사자 서가을, 기한 5일 뒤)
    await expect(owner.getByText(/서가을 님 퇴직 정산 지급 기한이 5일 남음/)).toBeVisible();
    await owner.goto('/owner/system');
    await expect(owner.getByRole('heading', { name: '관리자 대시보드' }).first()).toBeVisible();
    const backup = owner.locator('section[aria-label="NAS 백업"]');
    await expect(backup.getByText('원내 NAS · 마지막 성공')).toBeVisible();
    await expect(backup.getByText('24시간 안에 성공')).toBeVisible();
    await expect(backup.getByText('연결됨', { exact: true })).toBeVisible();
    await expect(backup.getByText(/클라우드 · 마지막 성공/)).toHaveCount(0);
    const due = owner.locator('section[aria-label="퇴직 정산 지급 기한"]');
    await expect(due.getByText('서가을')).toBeVisible();
    await expect(due.getByText(/D-5 · .+까지 지급/)).toBeVisible();
    // 서버 상태(가짜 감시 기록)
    const health = owner.locator('section[aria-label="서버 상태"]');
    await expect(health.locator('[data-health="disk"]')).toContainText('12% 사용');
    await expect(health.locator('[data-health="nas"]')).toContainText('연결됨');
    await expect(health.getByText('NUC14MNK97', { exact: false })).toBeVisible();
    // 핵심 지표 + 월간 점검
    const ind = owner.locator('section[aria-label="핵심 지표"]');
    await expect(ind.getByText('9명', { exact: true })).toBeVisible(); // 가짜 8명 + 가짜 보존과 원장(0022)
    await ind.getByRole('button', { name: '이번 달 점검 완료로 표시' }).click();
    await expect(ind.getByText(/정기 점검 완료/)).toBeVisible();
    // 백업 이력: 3일 전 실패 1회, 크기·체크섬
    const hist = owner.locator('section[aria-label="백업 이력"]');
    await expect(hist.getByText('실패', { exact: true }).first()).toBeVisible();
    await expect(hist.getByText('확인됨').first()).toBeVisible();
    // 분기 리허설 기록
    const rt = owner.locator('section[aria-label="복원 시험"]');
    await rt.getByLabel('걸린 시간(분)').fill('85');
    await rt.getByRole('button', { name: '성공' }).click();
    await rt.getByLabel('리허설 메모').fill('원장 PC 가상 머신(E2E 가짜)');
    await rt.getByRole('button', { name: '리허설 결과 기록' }).click();
    await expect(rt.getByText(/^\d+\.\d+\(.\) · 분기 리허설 · 원장 PC 가상 머신\(E2E 가짜\)/)).toBeVisible(); // 리허설은 날짜만
    // 로그 필터: 로그인만
    const logs = owner.locator('section[aria-label="최근 로그"]');
    await logs.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(logs.locator('.badge').first()).toHaveText('로그인');
    await expect(logs.getByText(/admin/)).toHaveCount(0); // 아이디는 가림
    // 수동 실행 → 대기열
    await backup.getByRole('button', { name: '지금 백업', exact: true }).click();
    await expect(owner.getByText(/지금 백업을 요청했습니다/)).toBeVisible();
    await expect(backup.getByText(/지금 백업 · .+ · 대기 중/)).toBeVisible();
  });

  test('5b. 대기실 TV: 로그인·입력 없이 대기 순번만, 메신저가 가린 이름(김○수 꼴)·과, 진료 중/대기 중', async ({ browser, baseURL }) => {
    const { ctx, page: tv, external } = await enroll(browser, baseURL!, '대기실 TV로 보기');
    await expect(tv).toHaveURL(/\/display$/);
    const inTreatment = tv.locator('section[aria-label="진료 중"]');
    await expect(inTreatment.locator('.tv-name')).toHaveText(['이○룡 님', '성○향 님']);
    await expect(inTreatment.locator('.tv-room')).toHaveText(['대표원장', '보존과']);
    const waiting = tv.locator('section[aria-label="대기 중"]');
    await expect(waiting.locator('.tv-name')).toHaveText(['홍○동 님', '남○○수 님', 'J○○○ S○○○○ 님', '심○ 님']);
    await expect(waiting.getByText('보존과')).toHaveCount(2);
    await expect(tv.locator('main.tv')).not.toContainText(/\*|10[1-6]번|진료실로 들어오세요/);
    if (process.env.E2E_SHOTS) await tv.screenshot({ path: `${process.env.E2E_SHOTS}/display-tv.png` });
    // 원래 이름은 화면 어디에도 없고, 버튼·입력 칸이 없다
    await expect(tv.locator('main.tv')).not.toContainText(/홍길동|성춘향|이몽룡|남궁민수|John|Smith|심청 /);
    await expect(tv.locator('main.tv button, main.tv input')).toHaveCount(0);
    // 다른 화면으로 가도 TV 화면으로 돌아온다
    await tv.goto('/');
    await expect(tv).toHaveURL(/\/display$/);
    await tv.goto('/login');
    await tv.goto('/');
    await expect(tv).toHaveURL(/\/display$/);
    expect(external).toEqual([]);
    await ctx.close();
  });

  test('5c. 진료실·체어 PC(station, 2026-10-24 원장 결정): 평소엔 공용 상태, 개인 화면은 PIN 로그인, 로그아웃하면 공용 상태로', async ({ browser, baseURL }) => {
    const { ctx, page, external } = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await page.getByRole('button', { name: '기기 바꾸기' }).click();
    await page.getByRole('button', { name: '진료실·체어 PC', exact: true }).click();
    await expect(page.getByText('이 브라우저: 진료실·체어 PC')).toBeVisible();
    // 공용 상태: 시계 + 직원 로그인, 관리자 로그인은 쓸 수 없음
    const publicHome = async () => {
      await expect(page).toHaveURL(new RegExp(`^${baseURL}/?$`));
      await expect(page.getByRole('button', { name: /직원 로그인/ })).toBeVisible();
      await expect(page.getByText('공용 기기에서는 쓸 수 없습니다')).toBeVisible();
      const lab = page.locator('.dnav-link[data-nav="lab"]');
      await expect(lab).toBeVisible();
      await expect(lab).toHaveAttribute('href', /\/reports\/lab-ledger$/);
      await expect(page.locator('.dnav-link[data-nav="surgery"]')).toHaveCount(0);
      await expect(page.locator('.dnav-link[data-nav="management"]')).toHaveCount(0);
    };
    await publicHome();
    // 개인 화면(내 연차·연차 신청·달력)은 로그인 없이 열리지 않고, 공용 첫 화면을 거치지 않고 바로 직원 로그인으로
    // (2026-12-01 원장님 "근태 누르면 직원 로그인만 보이면 되"). 로그인 뒤에는 연차달력으로, 메신저로 되돌리지 않는다.
    for (const path of ['/me', '/me/request', '/calendar']) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login\?next=%2Fcalendar$/);
      await expect(page.getByRole('heading', { name: '이름을 선택하세요' })).toBeVisible();
    }
    await page.locator('.card.clickable', { hasText: '강노을' }).click();
    for (const d of '7319') await page.getByRole('button', { name: d, exact: true }).click();
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(page.locator('.cal-legend')).toBeVisible();
    await expect(page.getByRole('heading', { name: '연차 신청' })).toHaveCount(0);
    await page.locator('.dnav-who').click();
    await page.locator('.dnav-logout').click();
    await publicHome();
    // 근태를 거치지 않은 로그인은 예전처럼 메신저 다음 내 화면
    await openStaffHome(page, '강노을');
    await page.locator('.dnav-who').click();
    await page.locator('.dnav-logout').click();
    await publicHome();
    // 로그아웃 뒤 개인 화면 주소는 다시 직원 로그인으로(공용 상태 그대로, 2026-12-01)
    await page.goto('/me');
    await expect(page).toHaveURL(/\/login\?next=%2Fcalendar$/);
    expect(external).toEqual([]);
    await ctx.close();
  });

  test('5f. 메신저에서 /login?staff=…&next=%2Fmessenger%2F: 직원 미리 선택 → PIN → 연차 신청 → 끝나면 메신저로', async ({ browser, baseURL }) => {
    const { ctx, page, external } = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await page.getByRole('button', { name: '기기 바꾸기' }).click();
    await page.getByRole('button', { name: '진료실·체어 PC', exact: true }).click();
    await expect(page.getByText('이 브라우저: 진료실·체어 PC')).toBeVisible();
    // 메신저는 운영에서 Caddy가 따로 내보냄 — 미리보기 서버에는 없으니 가짜 페이지로 받음
    await stubMessenger(page);
    const board = (await (await page.request.get('/api/kiosk/board?for=leave')).json()) as { staff: { staffId: string; name: string }[] };
    const who = board.staff.find((s) => s.name === '강노을')!;
    // 로그인 전 개인 화면 주소로 와도 staff·next는 로그인 화면까지 따라감
    await page.goto(`/me/request?staff=${encodeURIComponent(who.staffId)}&next=%2Fmessenger%2F`);
    await expect(page).toHaveURL(`${baseURL}/login?staff=${encodeURIComponent(who.staffId)}&next=%2Fmessenger%2F`);
    await expect(page.getByRole('heading', { name: '강노을 님' })).toBeVisible();
    for (const d of '7319') await page.getByRole('button', { name: d, exact: true }).click();
    await expect(page).toHaveURL(/\/messenger\/?$/);
    await page.goto('/me');
    await expect(page.getByText('안녕하세요, 강노을 님')).toBeVisible();
    await applyNextMonthLeave(page);
    await page.getByRole('button', { name: '지금 첫 화면으로' }).click();
    await expect(page).toHaveURL(new RegExp(`^${baseURL}/messenger/`));
    await expect(page.getByRole('heading', { name: '가짜 메신저' })).toBeVisible();
    // 로그아웃됨: 개인 화면은 다시 직원 로그인으로(2026-12-01 — 공용 첫 화면을 거치지 않음)
    await page.goto('/me');
    await expect(page).toHaveURL(/\/login\?next=%2Fcalendar$/);

    // 모르는 staff·외부 next는 조용히 무시: 이름 목록 그대로, 로그인 뒤 끝나면 예전처럼 첫 화면
    await page.goto('/login?staff=no-such-staff&next=%2F%2Fevil.example%2F');
    await expect(page.getByRole('heading', { name: '이름을 선택하세요' })).toBeVisible();
    await page.locator('.card.clickable', { hasText: '강노을' }).click();
    for (const d of '7319') await page.getByRole('button', { name: d, exact: true }).click();
    await expect(page).toHaveURL(/\/messenger\/?$/);
    await page.goto('/me');
    await expect(page.getByText('안녕하세요, 강노을 님')).toBeVisible();
    await applyNextMonthLeave(page);
    await page.getByRole('button', { name: '지금 첫 화면으로' }).click();
    await expect(page).toHaveURL(new RegExp(`^${baseURL}/?$`));
    expect(external).toEqual([]);
    await ctx.close();
  });

  test('5g. 로그인한 / 는 첫 화면(메신저). ?portal=1 은 공통 첫 화면', async ({ browser, baseURL }) => {
    await stubMessenger(owner);
    await owner.goto('/');
    await expect(owner).toHaveURL(/\/messenger\/?$/);
    await expect(owner.getByRole('heading', { name: '가짜 메신저' })).toBeVisible();
    await owner.goto('/owner');
    await expect(owner.getByText('원장님, 오늘 확인할 내용입니다')).toBeVisible();
    await expect(owner.locator('.dnav-link[data-nav="management"]')).toBeVisible();
    await owner.goto('/home');
    await expect(owner.getByRole('heading', { name: '메신저와 할 일' })).toBeVisible();
    await expect(owner.locator('a[data-tile="lab"]')).toHaveAttribute('href', '/reports/lab-stats');

    const desk = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await stubMessenger(desk.page);
    await desk.page.goto('/?portal=1');
    await desk.page.getByRole('button', { name: /관리자 로그인/ }).click();
    await desk.page.fill('#id', 'desk1');
    await desk.page.fill('#pw', 'Preview-desk-2026');
    await desk.page.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(desk.page).toHaveURL(/\/messenger\/?$/);
    await desk.page.goto('/');
    await expect(desk.page).toHaveURL(/\/messenger\/?$/);
    await expect(desk.page.getByRole('heading', { name: '가짜 메신저' })).toBeVisible();
    await desk.page.goto('/?portal=1');
    await expect(desk.page).toHaveURL(new RegExp(`^${baseURL}/home$`));
    await expect(desk.page.getByRole('heading', { name: '메신저와 할 일' })).toBeVisible();
    await expect(desk.page.getByRole('link', { name: /보고서/ })).toHaveCount(0);
    await expect(desk.page.getByRole('link', { name: /기공 통계/ })).toHaveCount(0);
    await desk.ctx.close();
  });

  test('5d. 설정: 자동 로그아웃 시간을 분으로(0 = 안 함, 2026-10-24 22:20·22:21 원장 결정), 원장만 저장', async () => {
    const before = owner.viewportSize();
    await owner.goto('/owner');
    await owner.getByRole('button', { name: /설정/ }).click();
    await expect(owner).toHaveURL(/\/settings$/);
    await owner.locator('.settings-list').getByRole('link', { name: '공통' }).click();
    await expect(owner).toHaveURL(/\/settings\/portal$/);
    const box = (name: RegExp) => owner.getByLabel(name);
    await expect(box(/원장실 PC/)).toHaveValue('0');
    await expect(box(/데스크 PC/)).toHaveValue('0');
    await expect(box(/직원 개인 PIN 로그인/)).toHaveValue('1');
    await expect(owner.getByText('자동 로그아웃 안 함').first()).toBeVisible();
    const logout = owner.getByRole('region', { name: '자동 로그아웃' });
    const save = logout.getByRole('button', { name: '저장', exact: true });
    await expect(save).toBeDisabled(); // 바꾼 것이 없으면 저장 안 됨
    await box(/데스크 PC/).fill('721');
    await expect(owner.getByText(/0~720 사이 정수/)).toBeVisible();
    await expect(save).toBeDisabled();
    await box(/데스크 PC/).fill('30');
    await expect(owner.getByText('30분 동안 조작이 없으면 로그아웃')).toBeVisible();
    await save.click();
    await expect(owner.getByText('자동 로그아웃 시간을 저장했습니다.')).toBeVisible();
    await owner.reload();
    await expect(box(/데스크 PC/)).toHaveValue('30');
    if (process.env.E2E_SHOTS) {
      await owner.setViewportSize({ width: 1280, height: 820 });
      await owner.screenshot({ path: `${process.env.E2E_SHOTS}/settings-desktop.png`, fullPage: true });
      await owner.setViewportSize({ width: 390, height: 844 });
      await owner.screenshot({ path: `${process.env.E2E_SHOTS}/settings-phone.png`, fullPage: true });
      if (before) await owner.setViewportSize(before);
    }
    // 되돌려 둔다(기본값)
    await box(/데스크 PC/).fill('0');
    await save.click();
    await expect(owner.getByText('자동 로그아웃 시간을 저장했습니다.').first()).toBeVisible();
  });

  test('5e. 메신저 설정(0022, 2026-10-25 원장 결정): 보관 90일/영구(새 메시지부터 안내), 직종 숨김, 원장 표시 이름 · 직원 상세 메신저 표시(접두어·표시 이름)', async () => {
    const before = owner.viewportSize();
    const shot = async (name: string) => {
      if (!process.env.E2E_SHOTS) return;
      await owner.setViewportSize({ width: 1280, height: 820 });
      await owner.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-desktop.png`, fullPage: true });
      await owner.setViewportSize({ width: 390, height: 844 });
      await owner.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-phone.png`, fullPage: true });
      if (before) await owner.setViewportSize(before);
    };
    await owner.goto('/settings/messenger');
    await expect(owner).toHaveURL(/\/settings\/messenger$/);
    const keep = owner.locator('section[aria-label="메신저 메시지 보관"]');
    await expect(keep.getByRole('radio', { name: '90일 보관(기본)' })).toHaveAttribute('aria-checked', 'true');
    await expect(keep.getByText('지금 설정: 90일 보관 후 지움')).toBeVisible();
    await expect(keep.locator('[data-note="retention-new-only"]')).toContainText('새로 보내는 메시지부터 적용');
    const saveKeep = keep.getByRole('button', { name: '보관 설정 저장' });
    await expect(saveKeep).toBeDisabled();
    await keep.getByRole('radio', { name: '영구 보관' }).click();
    await saveKeep.click();
    await expect(owner.getByText(/메신저 메시지 보관 설정을 저장했습니다/)).toBeVisible();
    await expect(keep.getByText('지금 설정: 영구 보관(지우지 않음)')).toBeVisible();

    const people = owner.locator('section[aria-label="메신저 사람 목록"]');
    await expect(people.getByRole('radio', { name: '숨김(기본)' })).toHaveAttribute('aria-checked', 'true');
    await expect(people.getByRole('button', { name: '직종 설정 저장' })).toBeDisabled();
    await expect(owner.locator('#owner-display')).toHaveAttribute('placeholder', '대표원장');
    await expect(people.getByText('메신저에 이렇게 보입니다: 대표원장')).toBeVisible();
    await shot('settings-messenger');
    // 되돌려 둔다(기본 90일)
    await keep.getByRole('radio', { name: '90일 보관(기본)' }).click();
    await saveKeep.click();
    await expect(keep.getByText('지금 설정: 90일 보관 후 지움')).toBeVisible();

    // 직원 상세: 데스크 윤달은 자동 '데스크', 가짜 보존과 원장 오솔은 표시 이름
    await owner.goto('/owner/staff');
    await owner.getByRole('button', { name: '윤달 ›' }).click();
    const label = owner.locator('section[aria-label="메신저 표시"]');
    await expect(owner.locator('#l-prefix')).toHaveValue('데스크');
    await expect(label.locator('[data-preview="messenger-display"]')).toHaveText('메신저에 이렇게 보입니다: 데스크 윤달');
    await expect(label.getByText(/자동으로 ‘데스크’가 붙습니다/)).toBeVisible();
    const saveLabel = label.getByRole('button', { name: '메신저 표시 저장' });
    await expect(saveLabel).toBeDisabled();
    await owner.fill('#l-prefix', '데스크팀');
    await expect(label.locator('[data-preview="messenger-display"]')).toHaveText('메신저에 이렇게 보입니다: 데스크팀 윤달');
    await saveLabel.click();
    await expect(owner.getByText('메신저 표시를 저장했습니다.')).toBeVisible();
    await expect(label.getByText(/자동으로/)).toHaveCount(0);
    await owner.fill('#l-prefix', '데스크');
    await saveLabel.click();
    await expect(saveLabel).toBeDisabled();

    await owner.goto('/owner/staff');
    await owner.getByRole('button', { name: '오솔 ›' }).click();
    await expect(owner.locator('#l-name')).toHaveValue('보존과 원장');
    await expect(label.locator('[data-preview="messenger-display"]')).toHaveText('메신저에 이렇게 보입니다: 보존과 원장');
    await label.scrollIntoViewIfNeeded();
    await shot('staff-messenger-label');
  });

  test('5f. 보상반차: 설정에서 대상 저장, 미래 주 오전 반차 입력, 달력에 보상반차', async () => {
    const { mkdirSync } = await import('node:fs');
    const shotDir = '/opt/cursor/artifacts';
    const shot = async (name: string) => {
      try {
        mkdirSync(shotDir, { recursive: true });
        await owner.screenshot({ path: `${shotDir}/${name}.png`, fullPage: true });
      } catch {
        // 화면 기록용 경로가 없는 환경에서는 시험을 막지 않는다
      }
    };
    await owner.goto('/owner/leave-settings/comp');
    const box = owner.locator('section[aria-label="보상반차 대상 직원"]');
    await expect(box.getByRole('heading', { name: '보상반차 대상 직원' })).toBeVisible();
    const sky = box.getByRole('checkbox', { name: /김하늘/ });
    await sky.check();
    await shot('compensatory-settings');
    await box.getByRole('button', { name: '대상 저장' }).click();
    await expect(owner.getByText('보상반차 대상을 저장했습니다.')).toBeVisible();

    await owner.goto('/compensatory');
    await expect(owner.getByRole('heading', { name: '보상반차' })).toBeVisible();
    await owner.locator('#comp-staff').selectOption({ label: '김하늘 · 치과위생사' });
    const day = await owner.evaluate(() => {
      const holidays = new Set([
        '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25',
        '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01',
        '2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12',
        '2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05',
      ]);
      const iso = (t: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
      const start = new Date();
      for (let i = 35; i < 120; i++) {
        const t = new Date(start.getTime() + i * 86400000);
        const id = iso(t);
        const wd = new Date(`${id}T00:00:00Z`).getUTCDay();
        if (wd < 1 || wd > 5) continue;
        const monday = new Date(`${id}T00:00:00Z`);
        monday.setUTCDate(monday.getUTCDate() - (wd - 1));
        let blocked = false;
        for (let k = 0; k < 5; k++) {
          const x = new Date(monday.getTime() + k * 86400000).toISOString().slice(0, 10);
          if (holidays.has(x)) blocked = true;
        }
        if (!blocked) return id;
      }
      return '2026-12-16';
    });
    await owner.locator('#comp-day').fill(day);
    await shot('compensatory-entry');
    await owner.getByRole('button', { name: '보상반차 넣기' }).click();
    await expect(owner.getByText('보상반차를 넣었습니다.')).toBeVisible();
    await expect(owner.locator('section[aria-label="보상반차 목록"]').getByText('김하늘')).toBeVisible();
    await shot('compensatory-saved');

    await owner.goto('/calendar');
    const target = new Date(`${day}T00:00:00Z`);
    const now = new Date();
    const months = (target.getUTCFullYear() - now.getUTCFullYear()) * 12 + (target.getUTCMonth() - now.getUTCMonth());
    for (let i = 0; i < Math.max(months, 0); i++) await owner.getByRole('button', { name: '다음 달' }).click();
    await expect(owner.getByLabel(/김하늘 보상반차/)).toBeVisible();
    await shot('compensatory-calendar');

    const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
    const closureDate = new Date(`${day}T00:00:00Z`);
    closureDate.setUTCDate(closureDate.getUTCDate() + (wd === 1 ? 1 : 1 - wd));
    const closure = closureDate.toISOString().slice(0, 10);
    await owner.goto('/compensatory');
    await owner.getByRole('textbox', { name: '휴진일' }).fill(closure);
    await owner.getByRole('button', { name: '휴진일 등록' }).click();
    await expect(owner.getByText(/김하늘님 \d+월 \d+일 보상반차가 휴진으로 자동 취소됐어요/)).toBeVisible();
    await expect(owner.getByText('이 기간에 보상반차가 없습니다.')).toBeVisible();
    await shot('compensatory-auto-cancel');
    await owner.getByRole('button', { name: '확인', exact: true }).click();
    await expect(owner.getByText(/자동 취소됐어요/)).toHaveCount(0);
  });

  test('5h. 달력 범례: 한 달에 연차·반차·보상반차·공휴일·휴진, 종류만 보기', async () => {
    const { mkdirSync } = await import('node:fs');
    const shotDir = '/opt/cursor/artifacts';
    const shot = async (name: string) => {
      try {
        mkdirSync(shotDir, { recursive: true });
        await owner.screenshot({ path: `${shotDir}/${name}.png`, fullPage: true });
      } catch {
        // 화면 기록용 경로가 없는 환경에서는 시험을 막지 않는다
      }
    };
    const before = owner.viewportSize();
    await owner.evaluate(async () => {
      const list = await fetch('/api/staff?status=active').then((r) => r.json()) as { staff: { id: string; name: string }[] };
      const id = (name: string) => list.staff.find((s) => s.name === name)?.id;
      const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const sky = id('김하늘');
      if (!sky) return;
      await fetch(`/api/staff/${sky}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ compensatoryHalfDayEligible: true }) });
      await post('/api/compensatory', { staffId: sky, day: '2026-12-09' });
      for (const name of ['김하늘', '이바다', '최별', '정바람']) {
        const staffId = id(name);
        if (staffId) await post('/api/leave/owner-entries', { staffId, date: '2026-12-16', unit: 'full' });
      }
      const sea = id('이바다');
      const star = id('최별');
      if (sea) await post('/api/leave/owner-entries', { staffId: sea, date: '2026-12-17', unit: 'half_am' });
      if (star) await post('/api/leave/owner-entries', { staffId: star, date: '2026-12-18', unit: 'half_pm' });
      await post('/api/calendar', { day: '2026-12-28', kind: 'clinic_closed', name: '가짜휴진' });
    });
    await owner.goto('/calendar');
    const monthPick = owner.getByRole('combobox', { name: '달 고르기' });
    for (let i = 0; i < 14 && (await monthPick.inputValue()) !== '2026-12'; i++) {
      const next = owner.getByRole('button', { name: '다음 달' });
      if (await next.isDisabled()) break;
      await next.click();
    }
    await expect(monthPick).toHaveValue('2026-12');
    const legend = owner.locator('[aria-label="달력 범례"]');
    for (const name of ['연차', '오전 반차', '오후 반차', '보상반차', '공휴일', '휴진']) {
      await expect(legend.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await expect(owner.locator('.cal .cell.holiday .num').first()).toBeVisible();
    await expect(owner.locator('.cal .cell.closure').first()).toBeVisible();
    await expect(owner.getByLabel(/보상반차 오전/).first()).toBeVisible();
    await expect(owner.locator('.cal .more').first()).toBeVisible();
    await owner.setViewportSize({ width: 1180, height: 900 });
    await shot('calendar-legend-desktop');
    await owner.setViewportSize({ width: 390, height: 844 });
    await shot('calendar-legend-mobile');
    await legend.getByRole('button', { name: '보상반차', exact: true }).click();
    await expect(legend.getByRole('button', { name: '보상반차', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(owner.locator('.cal .name-chip[data-zone="half_am"]')).toHaveCount(0);
    await expect(owner.locator('.cal .name-chip[data-zone="comp"]').first()).toBeVisible();
    if (before) await owner.setViewportSize(before);
  });

  test('6. 원장 화면 전체에서 외부 주소 요청 없음', async () => {
    expect(ownerExternal).toEqual([]);
  });

  test('7. 확정 메뉴 화면(1280x800, 가짜 데이터)', async ({ browser, baseURL }) => {
    const dir = '/opt/cursor/artifacts';
    await owner.setViewportSize({ width: 1280, height: 800 });
    await owner.goto('/calendar');
    await expect(owner.locator('.dnav-link[data-nav="attendance"]')).toHaveAttribute('aria-current', 'page');
    await expect(owner.locator('.dnav-who')).toHaveText('원장님');
    await expect(owner.getByRole('button', { name: '← 뒤로' })).toHaveCount(0);
    await expect(owner.locator('#dental-subnav .subnav-l2')).toHaveCSS('height', '44px');
    await expect(owner.locator('#dental-subnav .subwell')).toHaveCount(0);
    await expect(owner.locator('#dental-subnav a.alert-action.is-primary')).toHaveCount(0);
    await expect(owner.locator('#dental-subnav').getByRole('link', { name: '연차달력' })).toBeVisible();
    await expect(owner.locator('#dental-subnav').getByRole('link', { name: '연차목록' })).toHaveAttribute('href', /\/calendar\?show=list$/);
    await owner.locator('#dental-subnav').getByRole('link', { name: '연차목록' }).click();
    await expect(owner).toHaveURL(/\/calendar\?show=list$/);
    await expect(owner.getByRole('button', { name: '목록으로 보기' })).toHaveClass(/on/);
    await owner.locator('#dental-subnav').getByRole('link', { name: '연차달력' }).click();
    await expect(owner).toHaveURL(/\/calendar$/);
    await expect(owner.locator('#dental-subnav').getByRole('link', { name: '직원 명부' })).toBeVisible();
    await owner.screenshot({ path: `${dir}/nav-owner-calendar.png` });

    await owner.goto('/owner/leave-settings/menus');
    await expect(owner).toHaveURL(/\/settings\/portal$/);
    await expect(owner.getByRole('heading', { name: '자리별 메뉴' })).toBeVisible();
    await expect(owner.getByRole('heading', { name: '첫 화면' })).toBeVisible();
    await expect(owner.getByText('경영').first()).toBeVisible();
    await expect(owner.getByText('근태').first()).toBeVisible();
    await expect(owner.locator('#dental-subnav .subnav-l3')).toHaveCount(0);
    await owner.screenshot({ path: `${dir}/nav-settings.png` });

    await owner.goto('/owner/staff');
    await owner.locator('#dental-subnav').getByRole('link', { name: '퇴사자', exact: true }).click();
    await expect(owner.getByRole('button', { name: '서가을 ›' })).toBeVisible();
    await owner.screenshot({ path: `${dir}/alumni.png` });
    await owner.getByRole('button', { name: '서가을 ›' }).click();
    await expect(owner.getByRole('region', { name: '퇴사 기록' })).toBeVisible();
    await expect(owner.getByRole('region', { name: '폰 MAC 주소' })).toBeVisible();

    await owner.goto('/owner/staff');
    await owner.getByRole('button', { name: '김하늘 ›' }).click();
    await expect(owner.locator('#d-job')).toBeVisible();
    await expect(owner.getByRole('region', { name: '폰 MAC 주소' })).toBeVisible();
    await expect(owner.locator('#d-job option')).toHaveText(['치과의사', '치과기공사', '치과위생사', '간호조무사', '코디네이터', '없음']);
    await owner.screenshot({ path: `${dir}/staff-job-mac.png` });

    const desk = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await desk.page.setViewportSize({ width: 1280, height: 800 });
    // 등록 클릭은 기기 쿠키가 생기기 전에 돌아온다. 쿠키 없이 /api/auth/me 를 읽으면 device 가 없다.
    await expect(desk.page.getByText('이 브라우저: 데스크 PC')).toBeVisible();
    const me = (await (await desk.page.request.get('/api/auth/me')).json()) as { device: { id: string } };
    const patched = await owner.request.patch(`/api/devices/${me.device.id}`, { data: { reportsRole: 'desk', name: '데스크' } });
    expect(patched.ok()).toBeTruthy();
    await desk.page.goto('/?portal=1');
    await expect(desk.page.locator('.dnav-link[data-nav="messenger"]')).toBeVisible();
    await expect(desk.page.locator('.dnav-link[data-nav="surgery"]')).toBeVisible();
    await expect(desk.page.locator('.dnav-link[data-nav="management"]')).toHaveCount(0);
    await expect(desk.page.locator('.dnav-gear')).toHaveCount(0);
    await expect(desk.page.locator('.dnav-who')).toHaveText('데스크');
    await desk.page.screenshot({ path: `${dir}/nav-desk.png` });
    await desk.ctx.close();
  });

  test('8. 자리별 근태: 켠 메뉴와 탭으로 화면이 열리고, 경영·설정은 원장만', async ({ browser, baseURL }) => {
    test.setTimeout(180_000);
    const docs: string[] = [];
    const watch = (page: Page) => {
      page.on('response', (r) => {
        if (r.request().resourceType() !== 'document') return;
        if (r.status() === 404 || r.status() === 403) docs.push(`${r.status()} ${r.url()}`);
      });
    };
    watch(owner);
    const items = ['messenger', 'surgery', 'attendance', 'management', 'settings', 'patients'].map((id) => ({ id, visible: true }));
    // 기기 쿠키는 화면의 fetch가 심는다. page.request 는 그 HttpOnly 쿠키를 못 보는 경우가 있어, 기기 id 는 페이지 안에서 읽는다.
    const deviceIdOf = async (page: Page) => {
      let id = '';
      await expect.poll(async () => {
        id = await page.evaluate(async () => {
          const res = await fetch('/api/auth/me', { credentials: 'include' });
          if (!res.ok) return '';
          const body = await res.json() as { device?: { id?: string } };
          return body.device?.id ?? '';
        });
        return id;
      }, { timeout: 15_000 }).not.toBe('');
      return id;
    };
    const enable = async (page: Page, reportsRole: 'lab' | 'desk' | 'staff') => {
      const id = await deviceIdOf(page);
      expect((await owner.request.patch(`/api/devices/${id}`, { data: { reportsRole } })).ok()).toBeTruthy();
      expect((await owner.request.put(`/api/nav/config/${id}`, { data: { landingId: 'messenger', items } })).ok()).toBeTruthy();
    };

    await owner.goto('/calendar');
    const ownerNav = owner.locator('#dental-subnav');
    await expect(owner.locator('.dnav-link[data-nav="attendance"]')).toBeVisible();
    await expect(owner.locator('.dnav-link[data-nav="management"]')).toBeVisible();
    await expect(owner.locator('.dnav-gear')).toHaveCount(1);
    await ownerNav.getByRole('link', { name: '출퇴근', exact: true }).click();
    await expect(owner.getByRole('heading', { name: '출퇴근 확인함' })).toBeVisible();
    await ownerNav.getByRole('link', { name: '근무시간', exact: true }).click();
    await expect(owner.getByRole('heading', { name: '주간 근무시간' })).toBeVisible();
    await ownerNav.getByRole('link', { name: '직원 명부', exact: true }).click();
    await expect(owner.getByRole('heading', { name: '직원 명부' }).first()).toBeVisible();
    await owner.locator('.dnav-gear').click();
    await expect(owner).toHaveURL(/\/settings$/);
    await expect(owner.locator('.dnav-gear')).toHaveCount(1);
    const settingsList = owner.locator('.settings-list');
    await expect(settingsList.getByRole('link', { name: '수술일정' })).toHaveAttribute('href', '/reports/settings/surgery');
    await expect(settingsList.getByRole('link', { name: '기공' })).toHaveAttribute('href', '/reports/settings/lab');
    await expect(settingsList.getByRole('link', { name: '메신저', exact: true })).toHaveAttribute('href', '/messenger/settings');
    await settingsList.getByRole('link', { name: '공통' }).click();
    await expect(owner.getByRole('button', { name: '대시보드' })).toBeVisible();
    await expect(owner.getByRole('region', { name: '자동 로그아웃' })).toBeVisible();
    await owner.getByRole('button', { name: '설정' }).click();
    await owner.locator('.settings-list').getByRole('link', { name: '근태' }).click();
    await expect(owner).toHaveURL(/\/settings\/attendance$/);
    await expect(owner.getByRole('region', { name: 'PIN 잠금' })).toBeVisible();
    await expect(owner.getByRole('heading', { name: '보상반차 대상 직원' })).toBeVisible();

    const desk = await enroll(browser, baseURL!, '데스크 PC로 보기');
    watch(desk.page);
    await enable(desk.page, 'desk');
    await stubMessenger(desk.page);
    await desk.page.getByRole('button', { name: /관리자 로그인/ }).click();
    await desk.page.fill('#id', 'desk1');
    await desk.page.fill('#pw', 'Preview-desk-2026');
    await desk.page.getByRole('button', { name: '로그인', exact: true }).click();
    await expect(desk.page).toHaveURL(/\/messenger\/?$/);
    await desk.page.goto('/calendar');
    await expect(desk.page.locator('.dnav-link[data-nav="attendance"]')).toBeVisible();
    await expect(desk.page.locator('.dnav-link[data-nav="management"]')).toHaveCount(0);
    await expect(desk.page.locator('.dnav-gear')).toHaveCount(0);
    const roster = (await (await owner.request.get('/api/staff')).json()) as { staff: { id: string; name: string }[] };
    const sky = roster.staff.find((s) => s.name === '김하늘');
    const moon = roster.staff.find((s) => s.name === '윤달');
    expect(sky && moon).toBeTruthy();
    const deskNav = desk.page.locator('#dental-subnav');
    // 데스크 공용 계정: 연차달력·연차상세(본인)·직원 명부. 다른 직원 연차상세·목록 보기·승인 대기 보기 없음(PR-2)
    await expect(deskNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('href', /\/why$/);
    await expect(deskNav.getByRole('link', { name: '중간관리자', exact: true })).toHaveCount(0);
    await deskNav.getByRole('link', { name: '연차상세', exact: true }).click();
    await expect(desk.page).toHaveURL(/\/why$/);
    await expect(desk.page.getByRole('heading', { name: /윤달 님은 왜/ })).toBeVisible();
    await expect(deskNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('aria-current', 'page');
    await desk.page.goto(`/why/${moon!.id}`);
    await expect(desk.page.getByRole('heading', { name: /윤달 님은 왜/ })).toBeVisible();
    await expect(deskNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('aria-current', 'page');
    // 다른 직원 주소는 본인으로
    await desk.page.goto(`/why/${sky!.id}`);
    await expect(desk.page).toHaveURL(/\/why$/);
    await expect(desk.page.getByRole('heading', { name: /윤달 님은 왜/ })).toBeVisible();
    expect((await desk.page.request.get(`/api/leave/staff/${sky!.id}`)).status()).toBe(403);
    await desk.page.goto('/calendar?show=list&by=person');
    await expect(desk.page.getByRole('button', { name: '일자별' })).toHaveCount(0);
    await expect(desk.page.locator('.cal-legend')).toBeVisible();
    await expect(desk.page.getByRole('button', { name: '목록으로 보기' })).toHaveCount(0);
    await expect(desk.page.getByRole('button', { name: '승인 대기만 보기' })).toHaveCount(0);
    // 데스크 명부에서는 잔여 연차를 조회하지 않는다
    await desk.page.goto('/owner/staff');
    await expect(desk.page.locator('.tr', { hasText: '김하늘' })).toBeVisible();
    // 데스크 명부: 이름·직종·휴대폰만(3-e·10-e). 입사일·구분·주 소정근로 칸 없음
    await expect(desk.page.locator('.tr.th')).toHaveText(/이름\s*직종\s*휴대폰/);
    for (const head of ['입사일', '구분', '주 소정근로', '잔여 연차']) await expect(desk.page.locator('.tr.th', { hasText: head })).toHaveCount(0);
    expect(Object.keys((await (await desk.page.request.get('/api/staff')).json()).staff[0]).sort()).toEqual(['id', 'job_title', 'name', 'phone', 'status']);
    await expect(desk.page.locator('.tr', { hasText: '김하늘' }).getByRole('button', { name: /남은 연차/ })).toHaveCount(0);
    await deskNav.getByRole('link', { name: '연차달력', exact: true }).click();
    await expect(desk.page.locator('.cal-legend')).toBeVisible();
    await expect(desk.page.getByRole('button', { name: '승인', exact: true })).toHaveCount(0);
    await desk.page.goto('/owner/settings');
    await expect(desk.page.getByRole('region', { name: 'PIN 잠금' })).toHaveCount(0);
    await desk.page.goto('/reports/');
    await expect(desk.page.locator('.dnav-link[data-nav="management"]')).toHaveCount(0);
    await desk.ctx.close();

    const staff = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await staff.page.getByRole('button', { name: '기기 바꾸기' }).click();
    await staff.page.getByRole('button', { name: '진료실·체어 PC', exact: true }).click();
    await expect(staff.page.getByText('이 브라우저: 진료실·체어 PC')).toBeVisible();
    watch(staff.page);
    await enable(staff.page, 'staff');
    await stubMessenger(staff.page);
    await staff.page.getByRole('button', { name: /직원 로그인/ }).click();
    await staff.page.locator('.card.clickable', { hasText: '김하늘' }).click();
    for (const d of '7319') await staff.page.getByRole('button', { name: d, exact: true }).click();
    await expect(staff.page).toHaveURL(/\/messenger\/?$/);
    await staff.page.goto('/calendar');
    const staffNav = staff.page.locator('#dental-subnav');
    await expect(staffNav.getByRole('link', { name: '대리 신청', exact: true })).toHaveCount(0);
    await expect(staffNav.getByRole('link', { name: '연차 신청', exact: true })).toHaveCount(0);
    await expect(staffNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('href', /\/why$/);
    await expect(staffNav.getByRole('link', { name: '중간관리자', exact: true })).toHaveCount(0);
    await staffNav.getByRole('link', { name: '연차상세', exact: true }).click();
    await expect(staff.page).toHaveURL(/\/why$/);
    await expect(staff.page.getByRole('heading', { name: /김하늘 님은 왜/ })).toBeVisible();
    await expect(staffNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('aria-current', 'page');
    await staff.page.goto(`/why/${sky!.id}`);
    await expect(staff.page.getByRole('heading', { name: /김하늘 님은 왜/ })).toBeVisible();
    await expect(staffNav.getByRole('link', { name: '연차상세', exact: true })).toHaveAttribute('aria-current', 'page');
    // 다른 직원 주소는 본인 연차상세로(서버도 403)
    await staff.page.goto(`/why/${moon!.id}`);
    await expect(staff.page).toHaveURL(/\/why$/);
    await expect(staff.page.getByRole('heading', { name: /김하늘 님은 왜/ })).toBeVisible();
    expect((await staff.page.request.get(`/api/leave/staff/${moon!.id}`)).status()).toBe(403);
    await staff.page.goto('/calendar?show=list');
    await expect(staff.page.getByRole('button', { name: '일자별' })).toHaveCount(0);
    await expect(staff.page.getByRole('button', { name: '목록으로 보기' })).toHaveCount(0);
    await expect(staff.page.getByRole('button', { name: '승인 대기만 보기' })).toHaveCount(0);
    await staffNav.getByRole('link', { name: '연차달력', exact: true }).click();
    await expect(staff.page.locator('.cal-legend')).toBeVisible();
    await staff.page.goto('/owner/settings');
    await expect(staff.page.getByRole('region', { name: 'PIN 잠금' })).toHaveCount(0);
    await staff.ctx.close();

    const list = (await (await owner.request.get('/api/staff')).json()) as { staff: { id: string; name: string }[] };
    const lead = list.staff.find((s) => s.name === '강노을');
    expect(lead).toBeTruthy();
    expect((await owner.request.patch(`/api/staff/${lead!.id}`, { data: { canRequestLeaveForOthers: true } })).ok()).toBeTruthy();
    // 중간관리자(2026-11-26 Q1, 2026-12-01 원장님 "어디 컴퓨터에서 로그인 하더라도"): 진료실 PC 개인 로그인에서도 '중간관리자'.
    // 본인 연차달력에는 대상 고르기가 없다(다른 직원 대리 신청은 중간관리자 화면에서)
    const proxy = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await proxy.page.getByRole('button', { name: '기기 바꾸기' }).click();
    await proxy.page.getByRole('button', { name: '진료실·체어 PC', exact: true }).click();
    await expect(proxy.page.getByText('이 브라우저: 진료실·체어 PC')).toBeVisible();
    watch(proxy.page);
    await enable(proxy.page, 'staff');
    await stubMessenger(proxy.page);
    await proxy.page.getByRole('button', { name: /직원 로그인/ }).click();
    await proxy.page.locator('.card.clickable', { hasText: '강노을' }).click();
    for (const d of '7319') await proxy.page.getByRole('button', { name: d, exact: true }).click();
    await expect(proxy.page).toHaveURL(/\/messenger\/?$/);
    await proxy.page.goto('/calendar');
    const proxyNav = proxy.page.locator('#dental-subnav');
    await expect(proxyNav.getByRole('link', { name: '연차상세', exact: true })).toBeVisible();
    await expect(proxyNav.getByRole('link', { name: '중간관리자', exact: true })).toHaveAttribute('href', /\/calendar\/manage$/);
    const pick = proxy.page.locator('.cal .cell.can-pick').first();
    await expect(pick).toBeVisible();
    await pick.click();
    await expect(proxy.page.getByRole('combobox', { name: '대상 직원' })).toHaveCount(0);
    await proxy.ctx.close();

    const manager = await enroll(browser, baseURL!, '데스크 PC로 보기');
    watch(manager.page);
    await stubMessenger(manager.page);
    await manager.page.getByRole('button', { name: /직원 로그인/ }).click();
    await manager.page.locator('.card.clickable', { hasText: '강노을' }).click();
    for (const d of '7319') await manager.page.getByRole('button', { name: d, exact: true }).click();
    await expect(manager.page).toHaveURL(/\/messenger\/?$/);
    await manager.page.goto('/calendar');
    const managerNav = manager.page.locator('#dental-subnav');
    await expect(managerNav.getByRole('link', { name: '중간관리자', exact: true })).toHaveAttribute('href', /\/calendar\/manage$/);
    await managerNav.getByRole('link', { name: '중간관리자', exact: true }).click();
    await expect(manager.page).toHaveURL(/\/calendar\/manage$/);
    await expect(manager.page.getByRole('combobox', { name: '대상 직원' })).toBeVisible();
    await expect(manager.page.getByRole('region', { name: '내가 넣은 확정 전 건' })).toBeVisible();
    await manager.ctx.close();
    expect((await owner.request.patch(`/api/staff/${lead!.id}`, { data: { canRequestLeaveForOthers: false } })).ok()).toBeTruthy();

    const lab = await enroll(browser, baseURL!, '데스크 PC로 보기');
    await lab.page.getByRole('button', { name: '기기 바꾸기' }).click();
    await lab.page.getByRole('button', { name: '진료실·체어 PC', exact: true }).click();
    await expect(lab.page.getByText('이 브라우저: 진료실·체어 PC')).toBeVisible();
    watch(lab.page);
    await enable(lab.page, 'lab');
    await lab.page.goto('/');
    await expect(lab.page.locator('.dnav-link[data-nav="attendance"]')).toBeVisible();
    await expect(lab.page.locator('.dnav-link[data-nav="management"]')).toHaveCount(0);
    await expect(lab.page.locator('.dnav-gear')).toHaveCount(0);
    await lab.page.locator('.dnav-link[data-nav="attendance"]').click();
    // 로그인 전 [근태] → 바로 직원 로그인만(2026-12-01 원장님 "근태 누르면 직원 로그인만 보이면 되")
    await expect(lab.page).toHaveURL(/\/login\?next=%2Fcalendar$/);
    await expect(lab.page.getByRole('heading', { name: '이름을 선택하세요' })).toBeVisible();
    await expect(lab.page.locator('main').getByRole('button', { name: /관리자 로그인/ })).toHaveCount(0);
    const surgery = await lab.page.request.get('/reports/surgery');
    expect(surgery.status()).toBeLessThan(400);
    const settings = await lab.page.request.get('/owner/settings');
    expect(settings.status()).toBeLessThan(400);
    await lab.page.goto('/owner/settings');
    await expect(lab.page.getByRole('region', { name: 'PIN 잠금' })).toHaveCount(0);
    await lab.ctx.close();

    // 원장 줄이 경영·설정·수술일정을 켜도, 로그아웃한 원장 PC는 세션이 없으면 안 본다.
    await owner.goto('/calendar');
    await expect(owner.locator('.dnav-link[data-nav="management"]')).toBeVisible();
    await expect(owner.locator('.dnav-gear')).toHaveCount(1);
    await owner.locator('.dnav-who').click();
    await owner.getByRole('button', { name: '로그아웃' }).click();
    await expect(owner.getByRole('button', { name: /관리자 로그인/ })).toBeVisible();
    await expect(owner.locator('.dnav-link[data-nav="management"]')).toHaveCount(0);
    await expect(owner.locator('.dnav-link[data-nav="surgery"]')).toHaveCount(0);
    await expect(owner.locator('.dnav-gear')).toHaveCount(0);
    for (const path of ['/reports/', '/reports/lab-stats', '/reports/settings/surgery', '/reports/settings/lab']) {
      const gate = await owner.request.get('/api/reports/gate', {
        headers: { 'x-dental-reports-method': 'GET', 'x-dental-reports-path': path },
      });
      expect(gate.status(), path).not.toBe(204);
      expect(gate.headers()['x-dental-reports-assertion'] ?? '', path).toBe('');
    }

    expect(docs).toEqual([]);
  });
});
