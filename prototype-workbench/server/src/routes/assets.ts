import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import {
  createAsset, createStyleCard, createStyleFromTokens, deleteAsset, deleteStyleCard, extractColorsFromImage,
  extractStyleFromAsset, findAssetById as findAsset, getStyleCard, listAssets, listStyles, patchAsset, patchStyleCard,
} from '../services/assets.js';
import { safeResolve } from '../lib/fs.js';

export async function assetRoutes(app: FastifyInstance, dataDir: string) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/assets', async (req) => ({
    assets: listAssets(req.params.pid),
  }));

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/assets', async (req) => {
    const body = req.body as {
      type: 'url' | 'image' | 'html'; title: string; source_url?: string; html?: string; imageBase64?: string; tags?: string[];
    };
    if (!body?.title?.trim()) return { error: '标题不能为空' };
    if (!['url', 'image', 'html'].includes(body.type)) return { error: '素材类型不正确' };
    try {
      return createAsset(dataDir, req.params.pid, body);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { id: string } }>('/api/assets/:id', async (req, reply) => {
    const asset = findAsset(req.params.id);
    if (!asset) return reply.code(404).send({ error: '素材不存在' });
    return asset;
  });

  app.patch<{ Params: { id: string } }>('/api/assets/:id', async (req) => {
    try {
      return patchAsset(req.params.id, req.body as { title?: string; tags?: string[]; favorite?: number });
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.delete<{ Params: { id: string } }>('/api/assets/:id', async (req) => {
    try {
      deleteAsset(dataDir, req.params.id);
      return { ok: true };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { pid: string } }>('/api/projects/:pid/styles', async (req) => ({
    styles: listStyles(req.params.pid),
  }));

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/styles', async (req) => {
    const body = req.body as {
      name: string;
      colors?: string[];
      tokens?: Record<string, unknown>;
      sourceAssetId?: string | null;
    };
    if (!body?.name?.trim()) return { error: '风格卡名称不能为空' };
    if (body.tokens && typeof body.tokens === 'object') {
      // 显式 token 建卡：直接落双文件，不再走提取
      return createStyleFromTokens(dataDir, req.params.pid, body.name.trim(), body.tokens);
    }
    return createStyleCard(req.params.pid, body.name.trim(), {
      colors: body.colors || [],
      typography: [],
      radius: [],
      spacing: [],
    }, body.sourceAssetId || null);
  });

  app.post<{ Params: { id: string } }>('/api/assets/:id/extract-style', async (req) => {
    const body = (req.body || {}) as { name?: string };
    const asset = findAsset(req.params.id);
    if (!asset) return { error: '素材不存在' };
    try {
      const base = extractStyleFromAsset(asset);
      if (asset.type === 'image' && asset.file_path) {
        try {
          const colors = await extractColorsFromImage(dataDir, asset.id);
          if (colors.length) base.colors = colors;
        } catch {
          // 取色失败时保留默认颜色
        }
      }
      return createStyleCard(asset.project_id, body.name || `${asset.title} · 风格卡`, base, asset.id);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { id: string } }>('/api/styles/:id', async (req, reply) => {
    const card = getStyleCard(req.params.id);
    if (!card) return reply.code(404).send({ error: '风格卡不存在' });
    return card;
  });

  app.patch<{ Params: { id: string } }>('/api/styles/:id', async (req) => {
    try {
      return patchStyleCard(req.params.id, req.body as never);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.delete<{ Params: { id: string } }>('/api/styles/:id', async (req) => {
    try {
      deleteStyleCard(req.params.id);
      return { ok: true };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { id: string } }>('/api/assets/:id/file', async (req, reply) => {
    const asset = findAsset(req.params.id);
    if (!asset?.file_path) return reply.code(404).send();
    try {
      const file = safeResolve(dataDir, asset.file_path);
      if (!fs.existsSync(file)) return reply.code(404).send();
      return reply.type(`image/${path.extname(file).slice(1).replace('jpg', 'jpeg')}`).send(fs.readFileSync(file));
    } catch {
      return reply.code(403).send();
    }
  });
}
