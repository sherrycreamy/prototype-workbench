import { defineConfig, devices } from '@playwright/test';

// 端口可配：本机可能已经开着正式服务（真实数据目录），测试要能换端口跑而不碰它
const apiBase = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';
const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:5173';
const apiPort = Number(new URL(apiBase).port || 80);
const webPort = Number(new URL(baseURL).port || 80);

export default defineConfig({
  testDir: './e2e',
  timeout: 40_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    ...devices['Desktop Chrome'],
    locale: 'zh-CN',
    permissions: ['clipboard-read', 'clipboard-write'],
  },
  webServer: process.env.E2E_NO_SERVER
    ? undefined
    : [
        {
          command: `rm -rf /tmp/pw-e2e-data && SD_DATA_DIR=/tmp/pw-e2e-data SD_NO_OPEN=1 SD_SKIP_THUMBNAIL=1 SD_PORT=${apiPort} node server/dist/index.js`,
          url: `${apiBase}/api/health`,
          reuseExistingServer: false,
          timeout: 30_000,
          cwd: '..',
        },
        {
          command: `VITE_API_PROXY_TARGET=${apiBase} npx vite --host 127.0.0.1 --port ${webPort}`,
          url: baseURL,
          reuseExistingServer: false,
          timeout: 30_000,
          cwd: '.',
        },
      ],
});
