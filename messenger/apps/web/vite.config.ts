import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// 화면은 /messenger/ 아래에서 열린다(Caddy 경로 /messenger). 개발 중 API는 서버(3000)로 넘긴다.
const apiTarget = `http://127.0.0.1:${process.env.PORT ?? '3000'}`;

export default defineConfig({
  base: '/messenger/',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/messenger/api': { target: apiTarget, ws: true },
      '/messenger/dev': { target: apiTarget }, // [개발 전용] 가짜 포털 세션 쿠키
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
  },
});
