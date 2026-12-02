import type { FastifyInstance } from 'fastify';
import { getNumberSetting, setSetting } from '../lib/settings.js';
import {
  captureNow,
  DEBOUNCE_KEY,
  startWatcher,
  stopWatcher,
  watchStatus,
} from '../services/watcher.js';

/**
 * 外部改动监听的开关。
 * 默认开（settings.watch_files=1），关掉后 Agent 直接改文件不会自动存版，只能手动回写。
 */
export async function watchRoutes(app: FastifyInstance, dataDir: string) {
  app.get('/api/settings/watch', async () => {
    const status = watchStatus();
    return { ...status, debounceMs: getNumberSetting(DEBOUNCE_KEY, 3000) };
  });

  app.post('/api/settings/watch', async (req) => {
    const body = req.body as { enabled?: boolean; debounceMs?: number } | undefined;
    try {
      if (typeof body?.debounceMs === 'number') {
        // 夹在 500ms–30s，太小会存一堆碎版本，太大像没反应
        const ms = Math.min(30_000, Math.max(500, Math.round(body.debounceMs)));
        setSetting(DEBOUNCE_KEY, String(ms));
      }
      const status = body?.enabled === false ? await stopWatcher() : await startWatcher(dataDir);
      return { ...status, debounceMs: getNumberSetting(DEBOUNCE_KEY, 3000) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  /** 不等防抖，立刻把当前文件存成一版 */
  app.post<{ Params: { id: string } }>('/api/pages/:id/watch-now', async (req) => {
    try {
      return captureNow(dataDir, req.params.id);
    } catch (err) {
      return { saved: false, reason: (err as Error).message };
    }
  });
}
