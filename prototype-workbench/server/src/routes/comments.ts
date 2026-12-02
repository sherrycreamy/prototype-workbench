import type { FastifyInstance } from 'fastify';
import type { CommentRect } from '@workbench/shared';
import {
  addComment,
  deleteComment,
  listComments,
  markStale,
  reindexPageComments,
  updateComment,
} from '../services/comments.js';

/** 评论接口。界面点元素留评论、Agent 读评论改完标解决，都走这里。 */

export async function commentRoutes(app: FastifyInstance, dataDir: string) {
  app.get<{ Querystring: { projectId?: string; pageId?: string; status?: string } }>(
    '/api/comments',
    async (req) => ({
      comments: listComments(dataDir, {
        projectId: req.query.projectId,
        pageId: req.query.pageId,
        status: req.query.status,
      }),
    }),
  );

  app.post<{ Params: { id: string } }>('/api/pages/:id/comments', async (req) => {
    const body = req.body as { selector: string; text: string; rect?: CommentRect; version?: number };
    try {
      return addComment(dataDir, req.params.id, body);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.patch<{ Params: { id: string } }>('/api/comments/:id', async (req) => {
    const body = req.body as { status?: string; resolved_version?: number; resolved_by?: string; text?: string };
    try {
      return updateComment(dataDir, req.params.id, {
        status: body.status,
        resolvedVersion: body.resolved_version,
        resolvedBy: body.resolved_by,
        text: body.text,
      });
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.delete<{ Params: { id: string } }>('/api/comments/:id', async (req) => {
    try {
      deleteComment(dataDir, req.params.id);
      return { ok: true };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  /** 换版后调用：传回当前仍能命中的选择器列表，命中不了的 open 评论转 stale */
  app.post<{ Params: { id: string } }>('/api/pages/:id/comments/validate', async (req) => {
    const body = (req.body || {}) as { selectors?: string[] };
    try {
      if (!Array.isArray(body.selectors)) return { error: 'selectors 必须是数组' };
      const result = markStale(dataDir, req.params.id, new Set(body.selectors));
      return { ok: true, ...result };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.post<{ Params: { id: string } }>('/api/pages/:id/comments/reindex', async (req) => {
    try {
      return { ok: true, count: reindexPageComments(dataDir, req.params.id) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
}
