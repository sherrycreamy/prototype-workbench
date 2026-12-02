import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        // E2E 换端口跑时前端也必须跟着换，否则页面会打到本机正在运行的正式服务
        target: process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:4321',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // 唯一超标的是按需加载的 CodeMirror 编辑器 chunk（约 504kB），
    // 文档列表首屏不会拉它，所以把告警线放在它之上，别让真正的主包问题被噪声盖住。
    chunkSizeWarningLimit: 550,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
