import type { FastifyInstance } from 'fastify';
import { buildContextMarkdown, buildContextPack } from '../services/contextPack.js';

/** 上下文包：预览一份 md，或直接下载 md / 含正文原件的 zip */
export async function contextRoutes(app: FastifyInstance, dataDir: string) {
  app.get<{ Params: { pid: string }; Querystring: { pageIds?: string; includeDocs?: string; docExcerptChars?: string } }>(
    '/api/projects/:pid/context-preview',
    async (req, reply) => {
      try {
        const q = req.query || {};
        const result = buildContextMarkdown(dataDir, req.params.pid, {
          pageIds: q.pageIds ? q.pageIds.split(',').filter(Boolean) : undefined,
          includeDocs: q.includeDocs !== '0',
          docExcerptChars: q.docExcerptChars ? Number(q.docExcerptChars) : 0,
        });
        return { ...result, name: '上下文包.md' };
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  app.get<{ Params: { pid: string }; Querystring: { assets?: string; pageIds?: string; includeDocs?: string; docExcerptChars?: string } }>(
    '/api/projects/:pid/context-pack',
    async (req, reply) => {
      try {
        const q = req.query || {};
        const result = await buildContextPack(dataDir, req.params.pid, {
          includeAssets: q.assets === '1',
          pageIds: q.pageIds ? q.pageIds.split(',').filter(Boolean) : undefined,
          includeDocs: q.includeDocs !== '0',
          docExcerptChars: q.docExcerptChars ? Number(q.docExcerptChars) : 0,
        });
        reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.name)}`);
        reply.header('X-Pack-Stats', JSON.stringify(result.stats));
        reply.type(result.type === 'zip' ? 'application/zip' : 'text/markdown; charset=utf-8');
        return reply.send(result.buffer);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
}
