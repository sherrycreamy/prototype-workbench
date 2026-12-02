import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 每个用例会启动 Fastify + SQLite + 临时目录，串行执行避免资源竞争导致偶发超时
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ['test/**/*.test.ts'],
  },
});
