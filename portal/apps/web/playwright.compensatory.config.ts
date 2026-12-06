// 시계를 고정해야 하는 화면 시험. 미리보기 시계·가짜 데이터 기준일을 2026-03-18(수)로 고정한다.
// 12/25가 있는 주와 CI 실행일을 피한다. 기본 e2e 설정과는 포트를 나눈다.
// - compensatory-week: 보상반차 이번 주 화면
// - manager-comp-edit: 중간관리자 달력 보상반차 취소·날짜 바꾸기(2026-12-01, 다음 주 월요일 이후만)
// - staff-quick-apply: 달력에서 바로 연차 신청·중간관리자 대리 신청·보상반차 여러 명(2026-12-01, 실행일과 무관하게 같은 날짜로)
import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.COMP_E2E_PORT ?? 3101);

export const COMP_CLOCK = '2026-03-18T04:00:00+09:00';

export default defineConfig({
  testDir: 'e2e',
  testMatch: ['compensatory-week.spec.ts', 'manager-comp-edit.spec.ts', 'staff-quick-apply.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    viewport: { width: 1180, height: 900 },
    trace: 'retain-on-failure',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  webServer: {
    command: 'node ../../db/src/preview.ts --reset --today 2026-03-18 && node ../api/src/main.ts',
    url: `http://127.0.0.1:${PORT}/health`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      ...process.env,
      PORT: String(PORT),
      LOG_LEVEL: 'warn',
      PREVIEW_CLOCK: COMP_CLOCK,
    },
  },
});
