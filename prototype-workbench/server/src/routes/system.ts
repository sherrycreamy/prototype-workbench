import type { FastifyInstance } from 'fastify';
import { DATA_VERSION } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { readDataVersion, needsMigration, migrateData, rollbackMigration, readReport } from '../services/migrate.js';
import { rebuildIndex } from '../services/reindex.js';
import { BUILTIN_STYLES } from '../services/builtinStyles.js';
import { listRecentCalls, recordCallDb } from '../mcp/log.js';
import { emitEvent } from '../services/events.js';
import type { CallRecord } from '../mcp/types.js';

export async function systemRoutes(app: FastifyInstance, dataDir: string) {
  app.get('/api/system', async () => {
    const db = getDb();
    const counts = {
      projects: (db.prepare('SELECT COUNT(*) AS n FROM projects WHERE deleted_at IS NULL').get() as { n: number }).n,
      pages: (db.prepare('SELECT COUNT(*) AS n FROM prototype_pages WHERE deleted_at IS NULL').get() as { n: number }).n,
      docs: (db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number }).n,
      styles: (db.prepare('SELECT COUNT(*) AS n FROM style_cards').get() as { n: number }).n,
      openComments: (db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'open'").get() as { n: number }).n,
    };
    return {
      appVersion: '0.2.0',
      dataVersion: readDataVersion(),
      targetDataVersion: DATA_VERSION,
      needsMigration: needsMigration(),
      dataDir,
      builtinStyles: BUILTIN_STYLES.map((s) => ({ key: s.key, name: s.tokens.name })),
      counts,
    };
  });

  app.post('/api/migrate', async () => {
    try {
      return await migrateData(dataDir);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  app.get('/api/migrate/report', async () => ({ report: readReport(dataDir) }));

  app.post('/api/migrate/rollback', async () => {
    try {
      return await rollbackMigration(dataDir);
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // MCP 进程不碰 SQLite，调用记录由它上报到这里入库
  app.post('/api/mcp/calls', async (req) => {
    const body = req.body as Partial<CallRecord> | undefined;
    if (!body?.tool) return { error: '缺少 tool' };
    recordCallDb({
      tool: String(body.tool),
      argsDigest: String(body.argsDigest ?? ''),
      ok: body.ok !== false,
      error: body.error ? String(body.error) : undefined,
      durationMs: Number(body.durationMs ?? 0),
    });
    emitEvent('mcp.call', {
      message: `${String(body.tool)} ${body.ok === false ? '失败' : '成功'}`,
      data: { tool: String(body.tool), ok: body.ok !== false, durationMs: Number(body.durationMs ?? 0) },
    });
    return { ok: true };
  });

  app.get<{ Querystring: { limit?: string } }>('/api/mcp/calls', async (req) => ({
    calls: listRecentCalls(Number(req.query.limit || 50)),
  }));

  app.post('/api/index/rebuild', async () => {
    try {
      return { ok: true, ...rebuildIndex(dataDir) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
}
