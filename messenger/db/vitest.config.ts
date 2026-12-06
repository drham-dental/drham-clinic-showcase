import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // 시험 파일마다 같은 개발 DB·클러스터 역할을 처음부터 다시 만든다 — 동시에 돌면 서로 지우므로 파일은 하나씩
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
