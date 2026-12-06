import { defineConfig } from 'vitest/config';

// DB 테스트는 진짜 PostgreSQL 18에 임시 데이터베이스를 만들어 검사하므로 일반 테스트보다 오래 걸린다.
export default defineConfig({
  test: { testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false },
});
