import type { FastifyInstance } from 'fastify';
import { rebuildSearchIndex, searchAll } from '../services/search.js';

export async function searchRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { q?: string; limit?: string } }>('/api/search', async (req) => {
    const q = (req.query.q || '').trim();
    const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 8));
    if (!q) return { query: '', tookMs: 0, strategy: 'like', total: 0, groups: [] };
    try {
      return searchAll(q, limit);
    } catch (err) {
      return { error: (err as Error).message, query: q, total: 0, groups: [] };
    }
  });

  /** 索引删了也能重建；界面上没有入口，留给排查与测试 */
  app.post('/api/search/reindex', async () => {
    try {
      return { ok: true, ...rebuildSearchIndex() };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
}
