import { defineConfig } from 'vitest/config';

// test-db/는 진짜 PostgreSQL 18에 임시 데이터베이스를 만들어 검사한다. DB 역할 설정이 겹치지 않도록 파일을 하나씩 실행한다.
export default defineConfig({
  test: { testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false },
});
