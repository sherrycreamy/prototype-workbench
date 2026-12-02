import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDb, closeDb, getDb } from './db/index.js';
import { projectRoutes } from './routes/projects.js';
import { settingsRoutes } from './routes/settings.js';
import { pageRoutes } from './routes/pages.js';
import { assetRoutes } from './routes/assets.js';
import { promptRoutes } from './routes/prompts.js';
import { docRoutes } from './routes/docs.js';
import { todoRoutes } from './routes/todos.js';
import { systemRoutes } from './routes/system.js';
import { commentRoutes } from './routes/comments.js';
import { agentRoutes } from './routes/agents.js';
import { styleRoutes } from './routes/styles.js';
import { eventRoutes } from './routes/events.js';
import { watchRoutes } from './routes/watch.js';
import { searchRoutes } from './routes/search.js';
import { contextRoutes } from './routes/context.js';
import { exportRoutes } from './routes/export.js';
import { ensureDataReady } from './services/migrate.js';
import { startWatcherIfEnabled, stopWatcher } from './services/watcher.js';
import { rebuildSearchIndex } from './services/search.js';

export interface BuildAppOptions {
  serveFrontend?: boolean;
  logger?: boolean;
  dataDir?: string;
  host?: string;
  port?: number;
  /**
   * 是否启动外部改动监听。
   * 不传时按 settings.watch_files（默认开）；测试环境默认不起，
   * 需要验证监听的用例显式传 true，避免别的用例被自动存版干扰。
   */
  watchFiles?: boolean;
}

/** 构建 Fastify 实例，导出给测试用 inject，避免启动真实端口 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  // 本地单机应用：截图/图片以 base64 走 JSON，默认 1MiB 装不下一张 1200×800 的 PNG
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 12 * 1024 * 1024 });
  const dataDir = options.dataDir || process.env.SD_DATA_DIR || path.join(process.env.HOME || '', 'SpaceDesignLocal');
  const host = options.host || '127.0.0.1';
  const port = options.port || Number(process.env.SD_PORT || 4321);

  initDb(dataDir);
  await ensureDataReady(dataDir);

  // 索引空了就重建一次（删掉 app.db 后重启、或迁移后第一次启动都会走到这）
  const indexed = getDb().prepare('SELECT COUNT(*) AS n FROM search_docs').get() as { n: number };
  if (indexed.n === 0) rebuildSearchIndex();

  const wantWatch = options.watchFiles ?? !process.env.VITEST;
  if (wantWatch) await startWatcherIfEnabled(dataDir);

  await app.register(
    async (instance) => {
      instance.get('/health', async () => ({
        ok: true,
        version: '0.2.0',
        service: 'prototype-workbench',
      }));
    },
    { prefix: '/api' },
  );

  await app.register(async (instance) => systemRoutes(instance, dataDir));

  await app.register(async (instance) => projectRoutes(instance, dataDir));
  await app.register(async (instance) => settingsRoutes(instance, dataDir, host, port));
  await app.register(async (instance) => pageRoutes(instance, dataDir));
  await app.register(async (instance) => assetRoutes(instance, dataDir));
  await app.register(async (instance) => promptRoutes(instance, dataDir));
  await app.register(async (instance) => docRoutes(instance, dataDir));
  await app.register(async (instance) => todoRoutes(instance));
  await app.register(async (instance) => commentRoutes(instance, dataDir));
  await app.register(async (instance) => agentRoutes(instance, dataDir, host, port));
  await app.register(async (instance) => styleRoutes(instance, dataDir));
  await app.register(async (instance) => eventRoutes(instance));
  await app.register(async (instance) => watchRoutes(instance, dataDir));
  await app.register(async (instance) => searchRoutes(instance));
  await app.register(async (instance) => contextRoutes(instance, dataDir));
  await app.register(async (instance) => exportRoutes(instance, dataDir));

  app.addHook('onClose', async () => {
    await stopWatcher();
    closeDb();
  });

  if (options.serveFrontend) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(here, '../../web/dist'),
      path.resolve(here, '../web/dist'),
      path.resolve(process.cwd(), '../web/dist'),
    ];
    const webDist = candidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
    if (webDist) {
      await app.register(fastifyStatic, { root: webDist, prefix: '/' });
      app.setNotFoundHandler((_req, reply) => {
        reply.sendFile('index.html');
      });
    }
  }

  return app;
}
