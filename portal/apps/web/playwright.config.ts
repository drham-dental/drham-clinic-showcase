// 화면 끝까지 시험(E2E, ToDo 5.12). 가짜 데이터 미리보기 서버를 새로 띄워 브라우저로 실제 흐름을 눌러 본다.
//   pnpm db:up && pnpm test:e2e
// 주의: 미리보기 DB(dental_preview)를 새로 만든다(--reset). 가짜 데이터라 지워져도 괜찮다.
import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: 'e2e',
  // 시계를 고정하는 시험은 playwright.compensatory.config.ts 에서 돈다
  testIgnore: ['**/compensatory-week.spec.ts', '**/staff-quick-apply.spec.ts', '**/manager-comp-edit.spec.ts'],
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    viewport: { width: 1180, height: 820 },
    trace: 'retain-on-failure',
    // 브라우저 위치를 직접 줄 때만(예: 미리 설치된 Chromium). 없으면 Playwright 기본 위치
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  webServer: {
    command: 'node ../../db/src/preview.ts --reset && node ../api/src/main.ts',
    url: `http://localhost:${PORT}/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { PORT: String(PORT), LOG_LEVEL: 'warn' },
  },
});
