import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import {
  activateVersion,
  createPage,
  currentHtml,
  deletePage,
  getPage,
  listPages,
  listVersions,
  renamePage,
  reorderPages,
  saveVersion,
  versionHtml,
} from '../services/pages.js';
import { safeResolve } from '../lib/fs.js';
import { generateThumbnail, hasThumbnail, thumbnailPath, capturePng } from '../workers/thumbnail.js';
import { injectOverlay, overlaySource } from '../services/previewOverlay.js';

export async function pageRoutes(app: FastifyInstance, dataDir: string) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/pages', async (req) => ({
    pages: listPages(req.params.pid),
  }));

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/pages', async (req) => {
    const body = req.body as { name: string; html?: string; sourcePath?: string; source?: string; platform?: string };
    if (!body?.name?.trim()) return { error: '页面名不能为空' };
    try {
      const page = createPage(dataDir, req.params.pid, { ...body, name: body.name.trim() });
      const pageDir = safeResolve(dataDir, 'projects', req.params.pid, 'prototypes', page.id);
      if (body.html) void generateThumbnail(body.html, thumbnailPath(pageDir));
      return page;
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.patch<{ Params: { id: string } }>('/api/pages/:id', async (req) => {
    const body = req.body as { name?: string; order?: string[]; sortOrder?: number };
    try {
      if (body.name) return renamePage(dataDir, req.params.id, body.name);
      if (Array.isArray(body.order)) {
        reorderPages(dataDir, body.order);
        return { ok: true };
      }
      if (typeof body.sortOrder === 'number') {
        const page = getPage(req.params.id);
        if (!page) return { error: '页面不存在' };
        const ids = listPages(page.project_id).map((p) => p.id).filter((id) => id !== page.id);
        ids.splice(Math.max(0, body.sortOrder), 0, page.id);
        reorderPages(dataDir, ids);
        return { ok: true };
      }
      return { error: '没有可更新的字段' };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.delete<{ Params: { id: string } }>('/api/pages/:id', async (req) => {
    try {
      deletePage(dataDir, req.params.id);
      return { ok: true };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { id: string } }>('/api/pages/:id/meta', async (req, reply) => {
    const page = getPage(req.params.id);
    if (!page) return reply.code(404).send({ error: '页面不存在' });
    return page;
  });

  app.get<{ Params: { id: string } }>('/api/pages/:id/versions', async (req) => ({
    versions: listVersions(req.params.id),
  }));

  app.post<{ Params: { id: string } }>('/api/pages/:id/versions', async (req) => {
    const body = req.body as { html: string; source?: string; note?: string };
    if (typeof body?.html !== 'string' || !body.html.trim()) return { error: 'HTML 内容不能为空' };
    try {
      const version = saveVersion(dataDir, req.params.id, body.html, body.source || 'manual', body.note || '');
      const dir = safeResolve(dataDir, 'projects', getPage(req.params.id)!.project_id, 'prototypes', req.params.id);
      void generateThumbnail(body.html, thumbnailPath(dir));
      return version;
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.post<{ Params: { id: string; v: string } }>('/api/pages/:id/versions/:v/activate', async (req) => {
    try {
      activateVersion(dataDir, req.params.id, Number(req.params.v));
      return { ok: true, current_version: Number(req.params.v) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  // 预览：返回 HTML 字符串，前端用 iframe srcDoc 加载（沙箱由前端控制）
  app.get('/api/preview/overlay.js', async (_req, reply) => {
    reply.header('content-type', 'text/javascript; charset=utf-8');
    reply.header('cache-control', 'public, max-age=3600');
    return overlaySource();
  });

  app.get<{ Params: { id: string }; Querystring: { v?: string } }>('/api/pages/:id/preview', async (req) => {
    try {
      const v = req.query.v ? Number(req.query.v) : undefined;
      const html = v ? versionHtml(dataDir, req.params.id, v) : currentHtml(dataDir, req.params.id);
      return { html: injectOverlay(html), version: v ?? getPage(req.params.id)?.current_version ?? 0 };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { id: string }; Querystring: { v1?: string; v2?: string } }>('/api/pages/:id/compare', async (req) => {
    const v1 = Number(req.query.v1 || 1);
    const v2 = Number(req.query.v2 || getPage(req.params.id)?.current_version || 1);
    try {
      return {
        v1,
        v2,
        html1: injectOverlay(versionHtml(dataDir, req.params.id, v1)),
        html2: injectOverlay(versionHtml(dataDir, req.params.id, v2)),
      };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  /**
   * 给文档「截取画面」用：按预览当前视口 + 滚轮位置截一张 PNG。
   * body: { viewport: { width, height, scrollX, scrollY, scrollTarget }, fullPage }
   * 不传时兼容旧调用（1200×800 顶部），参数统一由 normalizeCaptureOptions 夹到安全区间。
   */
  app.post<{ Params: { id: string }; Querystring: { v?: string } }>(
    '/api/pages/:id/screenshot',
    async (req) => {
      try {
        const v = req.query.v ? Number(req.query.v) : undefined;
        const html = v ? versionHtml(dataDir, req.params.id, v) : currentHtml(dataDir, req.params.id);
        const result = await capturePng(html, req.body);
        if (!result.png) {
          return { ok: false, error: result.error || '浏览器截图不可用（Playwright 未就绪）' };
        }
        return {
          ok: true,
          imageBase64: `data:image/png;base64,${result.png.toString('base64')}`,
          viewport: result.viewport,
          scroll: result.applied ?? null,
        };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    },
  );

  const CONTENT_TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.json': 'application/json',
  };

  /**
   * 真实 HTML 预览：以页面目录为根，相对资源（./assets/...）能正常加载。
   * 版本页位于 versions/vN/ 下，注入 <base> 指回页面根，保证资源路径一致。
   */
  app.get<{ Params: { id: string; asset?: string[] } }>('/api/pages/:id/view', async (req, reply) => {
    try {
      const page = getPage(req.params.id);
      if (!page) return reply.code(404).send('页面不存在');
      const dir = safeResolve(dataDir, 'projects', page.project_id, 'prototypes', page.id);
      const file = safeResolve(dir, 'index.html');
      if (!fs.existsSync(file)) return reply.code(404).send('页面文件不存在');
      return reply.type('text/html; charset=utf-8').send(fs.readFileSync(file, 'utf8'));
    } catch {
      return reply.code(403).send();
    }
  });

  app.get<{ Params: { id: string; asset: string[] } }>('/api/pages/:id/view/*', async (req, reply) => {
    try {
      const page = getPage(req.params.id);
      if (!page) return reply.code(404).send();
      const dir = safeResolve(dataDir, 'projects', page.project_id, 'prototypes', page.id);
      const rel = (req.params.asset || []).join('/') || 'index.html';
      const file = safeResolve(dir, rel);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return reply.code(404).send();
      const ext = path.extname(file).toLowerCase();
      if (ext === '.html' || ext === '.htm') {
        let html = fs.readFileSync(file, 'utf8');
        if (rel.startsWith('versions/') && !/<base\s/i.test(html)) {
          const base = `/api/pages/${page.id}/view/`;
          html = /<head(\s[^>]*)?>/i.test(html)
            ? html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n  <base href="${base}">`)
            : `<base href="${base}">\n${html}`;
        }
        return reply.type('text/html; charset=utf-8').send(html);
      }
      return reply.type(CONTENT_TYPES[ext] || 'application/octet-stream').send(fs.readFileSync(file));
    } catch {
      return reply.code(403).send();
    }
  });

  app.get<{ Params: { id: string } }>('/api/pages/:id/thumbnail', async (req, reply) => {
    try {
      const page = getPage(req.params.id);
      if (!page) return reply.code(404).send();
      const dir = safeResolve(dataDir, 'projects', page.project_id, 'prototypes', page.id);
      const thumb = path.join(dir, 'thumbnail.png');
      if (!hasThumbnail(dir) || !fs.existsSync(thumb)) return reply.code(404).send();
      return reply.type('image/png').send(fs.readFileSync(thumb));
    } catch {
      return reply.code(404).send();
    }
  });

  // 预览资产（图片/CSS/JS）：只读静态文件，限制在页面目录内
  app.get<{ Params: { id: string; asset: string[] } }>('/api/pages/:id/assets/*', async (req, reply) => {
    try {
      const page = getPage(req.params.id);
      if (!page) return reply.code(404).send();
      const dir = safeResolve(dataDir, 'projects', page.project_id, 'prototypes', page.id);
      const rel = (req.params.asset || []).join('/');
      const file = safeResolve(dir, rel);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return reply.code(404).send();
      const ext = path.extname(file).toLowerCase();
      const types: Record<string, string> = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
        '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp',
      };
      reply.type(types[ext] || 'application/octet-stream');
      return reply.send(fs.readFileSync(file));
    } catch {
      return reply.code(403).send();
    }
  });
}
