import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import {
  EXPORT_FIDELITY,
  EXPORT_FORMATS,
  bundleDirFor,
  exportDesignBundle,
  readBundleManifest,
  zipDesignBundle,
} from '../services/designBundle.js';
import { getPage } from '../services/pages.js';
import { safeResolve } from '../lib/fs.js';

/**
 * 设计包导出：POST 生成，GET 查清单，/bundle 下载 zip，/file 读单个产物。
 * 全部落在 projects/<pid>/exports/ 下，不写 index.html，不产生新版本。
 */
export async function exportRoutes(app: FastifyInstance, dataDir: string) {
  app.get('/api/export/formats', async () => ({
    schema: 'design-bundle/1',
    formats: EXPORT_FORMATS,
    fidelity: EXPORT_FIDELITY,
    targets: [
      { id: 'figma-plugin', name: '本地 Figma 插件', local: true, status: '待导入侧实现', input: 'tree.json + tokens.json + assets/' },
      { id: 'figma-mcp', name: 'Figma 官方 MCP', local: false, status: '需联网与 Figma 账号，本项目不接入', input: '运行中的原型 URL' },
      { id: 'axure', name: 'Axure', local: true, status: '只能给可粘贴中间物或图片元件', input: 'page.svg / page.png' },
    ],
    note: '.fig 与 .rp 都是私有格式且无公开写入 API；本接口只产出可消费的中间格式，不伪装成能直接打开的文件。',
  }));

  app.post<{ Params: { id: string } }>('/api/pages/:id/export', async (req, reply) => {
    const body = (req.body || {}) as { version?: number; viewport?: { width?: number; height?: number } };
    if (!getPage(req.params.id)) return reply.code(404).send({ error: `页面不存在：${req.params.id}` });
    if (body.version !== undefined && (!Number.isInteger(body.version) || body.version < 1)) {
      return reply.code(400).send({ error: 'version 必须是正整数' });
    }
    const w = body.viewport?.width;
    const h = body.viewport?.height;
    if ((w !== undefined && (!Number.isFinite(w) || w < 200 || w > 3840)) ||
        (h !== undefined && (!Number.isFinite(h) || h < 200 || h > 4000))) {
      return reply.code(400).send({ error: 'viewport 宽高需在 200–3840 / 200–4000 之间' });
    }
    try {
      const result = await exportDesignBundle(dataDir, req.params.id, {
        version: body.version,
        viewport: w && h ? { width: w, height: h } : undefined,
      });
      return result;
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get<{ Params: { id: string } }>('/api/pages/:id/export', async (req, reply) => {
    if (!getPage(req.params.id)) return reply.code(404).send({ error: `页面不存在：${req.params.id}` });
    const manifest = readBundleManifest(dataDir, req.params.id);
    return manifest ? { exists: true, manifest } : { exists: false, manifest: null };
  });

  app.get<{ Params: { id: string }; Querystring: { name?: string } }>('/api/pages/:id/export/file', async (req, reply) => {
    const page = getPage(req.params.id);
    if (!page) return reply.code(404).send({ error: '页面不存在' });
    const name = req.query.name;
    if (!name) return reply.code(400).send({ error: '缺少 name' });
    const dir = bundleDirFor(dataDir, page.project_id, page.id);
    let file: string;
    try {
      file = safeResolve(dir, name);
    } catch {
      return reply.code(403).send({ error: '路径越界' });
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return reply.code(404).send({ error: '产物不存在' });
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.json' ? 'application/json; charset=utf-8'
      : ext === '.svg' ? 'image/svg+xml'
        : ext === '.png' ? 'image/png'
          : 'application/octet-stream';
    return reply.type(type).send(fs.readFileSync(file));
  });

  app.get<{ Params: { id: string } }>('/api/pages/:id/export/bundle', async (req, reply) => {
    const page = getPage(req.params.id);
    if (!page) return reply.code(404).send({ error: '页面不存在' });
    const dir = bundleDirFor(dataDir, page.project_id, page.id);
    try {
      const zip = await zipDesignBundle(dataDir, page.id, dir);
      if (!zip) return reply.code(404).send({ error: '还没有导出过设计包，请先点「导出设计包」' });
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(zip.name)}`);
      reply.type('application/zip');
      return reply.send(zip.buffer);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
}
