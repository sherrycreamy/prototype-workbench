import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { completeTokens, tokensSummary, type DesignTokens } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { atomicWrite } from '../lib/fs.js';
import { builtinStyleDir, BUILTIN_STYLES, getBuiltinStyle } from '../services/builtinStyles.js';
import { createStyleFromTokens, getStyleCard, listStyles, styleFilePaths } from '../services/assets.js';
import {
  applyStyleToProject,
  diffStyles,
  mixStyles,
  readStyleState,
  reloadStyleFromFile,
  saveStyleState,
} from '../services/styleFiles.js';
import { ensurePreviewPng } from '../services/stylePreview.js';
import { captureUrl, UrlCaptureError } from '../services/urlCapture.js';
import { emitEvent } from '../services/events.js';

/** 风格卡 v2：双文件读写、内置库、网址抓取、套用与对比 */
export async function styleRoutes(app: FastifyInstance, dataDir: string) {
  /* ----------------------------- 内置风格库 ----------------------------- */

  app.get('/api/styles/builtin', async () => ({
    styles: BUILTIN_STYLES.map((item) => ({
      key: item.key,
      name: item.tokens.name,
      description: item.tokens.description,
      colors: item.tokens.colors,
      summary: tokensSummary(item.tokens),
      preview: `/api/builtin-styles/${item.key}/preview.png`,
      tokens: item.tokens,
    })),
  }));

  app.get<{ Params: { key: string } }>('/api/builtin-styles/:key/preview.png', async (req, reply) => {
    const file = path.join(builtinStyleDir(dataDir, req.params.key), 'preview.png');
    if (!fs.existsSync(file)) return reply.code(404).send();
    return reply.type('image/png').header('cache-control', 'public, max-age=3600').send(fs.readFileSync(file));
  });

  /** 复制内置风格到项目，变成可改的卡 */
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/styles/from-builtin', async (req) => {
    const body = req.body as { key?: string } | undefined;
    const builtin = getBuiltinStyle(body?.key || '');
    if (!builtin) return { error: '没有这个内置风格' };
    try {
      const card = createStyleFromTokens(dataDir, req.params.pid, builtin.tokens.name, {
        ...builtin.tokens,
        name: builtin.tokens.name,
      });
      const target = styleFilePaths(dataDir, req.params.pid, card.id);
      const source = path.join(builtinStyleDir(dataDir, builtin.key), 'preview.png');
      if (fs.existsSync(source)) {
        fs.mkdirSync(target.dir, { recursive: true });
        fs.copyFileSync(source, target.preview);
        getDb()
          .prepare('UPDATE style_cards SET preview_path = ?, builtin_key = ? WHERE id = ?')
          .run(`styles/${card.id}/preview.png`, builtin.key, card.id);
      }
      emitEvent('style.updated', { projectId: req.params.pid, message: `新增风格卡：${card.name}` });
      return getStyleCard(card.id);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  /* ------------------------------- 网址抓取 ------------------------------- */

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/styles/capture', async (req) => {
    const body = req.body as { url?: string; name?: string } | undefined;
    if (!body?.url?.trim()) return { error: '请填写网址' };
    try {
      const captured = await captureUrl(body.url);
      const name = body.name?.trim() || captured.tokens.name;
      const card = createStyleFromTokens(dataDir, req.params.pid, name, { ...captured.tokens, name });
      const target = styleFilePaths(dataDir, req.params.pid, card.id);
      fs.mkdirSync(target.dir, { recursive: true });
      await ensurePreviewPng(captured.tokens, target.preview);
      getDb()
        .prepare('UPDATE style_cards SET preview_path = ? WHERE id = ?')
        .run(fs.existsSync(target.preview) ? `styles/${card.id}/preview.png` : null, card.id);
      emitEvent('style.updated', { projectId: req.params.pid, message: `抓取风格：${name}` });
      return {
        ...getStyleCard(card.id),
        capture: { finalUrl: captured.finalUrl, bytes: captured.bytes, colorCount: captured.colorCount },
      };
    } catch (err) {
      if (err instanceof UrlCaptureError) {
        return { error: err.message, code: err.code, hint: err.hint };
      }
      return { error: (err as Error).message };
    }
  });

  /* --------------------------- 卡片文件态与编辑 --------------------------- */

  app.get<{ Params: { id: string } }>('/api/styles/:id/state', async (req, reply) => {
    const card = getStyleCard(req.params.id);
    if (!card) return reply.code(404).send({ error: '风格卡不存在' });
    try {
      const state = readStyleState(dataDir, card.project_id, card.id);
      return {
        ...card,
        tokens: state.tokens,
        fromFile: state.fromFile,
        warnings: state.warnings,
        designMd: fs.existsSync(styleFilePaths(dataDir, card.project_id, card.id).designMd)
          ? fs.readFileSync(styleFilePaths(dataDir, card.project_id, card.id).designMd, 'utf8')
          : null,
      };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.put<{ Params: { id: string } }>('/api/styles/:id/tokens', async (req, reply) => {
    const card = getStyleCard(req.params.id);
    if (!card) return reply.code(404).send({ error: '风格卡不存在' });
    const body = req.body as { tokens?: Partial<DesignTokens> } | undefined;
    if (!body?.tokens) return { error: '缺少 tokens' };
    try {
      const tokens = saveStyleState(dataDir, card.project_id, card.id, completeTokens(body.tokens));
      emitEvent('style.updated', { projectId: card.project_id, message: `更新风格卡：${tokens.name}` });
      return { ok: true, tokens };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.post<{ Params: { id: string } }>('/api/styles/:id/reload', async (req, reply) => {
    const card = getStyleCard(req.params.id);
    if (!card) return reply.code(404).send({ error: '风格卡不存在' });
    try {
      return reloadStyleFromFile(dataDir, card.project_id, card.id);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { id: string } }>('/api/styles/:id/preview', async (req, reply) => {
    const card = getStyleCard(req.params.id);
    if (!card) return reply.code(404).send();
    const file = styleFilePaths(dataDir, card.project_id, card.id).preview;
    if (!fs.existsSync(file)) return reply.code(404).send();
    return reply.type('image/png').header('cache-control', 'public, max-age=600').send(fs.readFileSync(file));
  });

  /* ------------------------------ 套用与对比 ------------------------------ */

  app.post<{ Params: { pid: string; id: string } }>('/api/projects/:pid/styles/:id/apply', async (req) => {
    try {
      const result = applyStyleToProject(dataDir, req.params.pid, req.params.id);
      emitEvent('style.updated', { projectId: req.params.pid, message: `已套用风格：${result.styleName}` });
      return result;
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { pid: string }; Querystring: { a?: string; b?: string } }>(
    '/api/projects/:pid/styles/diff',
    async (req) => {
      const { a, b } = req.query;
      if (!a || !b) return { error: '需要两张卡片的 id' };
      const cardA = getStyleCard(a);
      const cardB = getStyleCard(b);
      if (!cardA || !cardB) return { error: '风格卡不存在' };
      try {
        const left = readStyleState(dataDir, cardA.project_id, cardA.id).tokens;
        const right = readStyleState(dataDir, cardB.project_id, cardB.id).tokens;
        return { a: { id: cardA.id, name: left.name }, b: { id: cardB.id, name: right.name }, rows: diffStyles(left, right) };
      } catch (err) {
        return { error: (err as Error).message };
      }
    },
  );

  /** 逐项取舍合成新卡：picks 里标 'b' 的 token 取右边，其余沿用左边 */
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/styles/mix', async (req, reply) => {
    const body = req.body as {
      a?: string;
      b?: string;
      name?: string;
      picks?: Record<string, 'a' | 'b'>;
    };
    if (!body?.a || !body?.b) return reply.code(400).send({ error: '需要两张风格卡的 id' });
    if (body.a === body.b) return reply.code(400).send({ error: '两张卡相同，没有可混合的差异' });
    const cardA = getStyleCard(body.a);
    const cardB = getStyleCard(body.b);
    if (!cardA || !cardB) return reply.code(404).send({ error: '风格卡不存在' });
    try {
      const left = readStyleState(dataDir, cardA.project_id, cardA.id).tokens;
      const right = readStyleState(dataDir, cardB.project_id, cardB.id).tokens;
      const name = (body.name || '').trim() || `${left.name} × ${right.name}`;
      const mixed = mixStyles(left, right, body.picks ?? {}, name);
      const card = createStyleFromTokens(dataDir, req.params.pid, name, mixed as unknown as Record<string, unknown>);
      return { ok: true, styleId: card.id, styleName: name, style: card };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get<{ Params: { pid: string } }>('/api/projects/:pid/styles/summary', async (req) => {
    const project = getDb().prepare('SELECT style_id FROM projects WHERE id = ?').get(req.params.pid) as
      | { style_id: string | null }
      | undefined;
    return { styles: listStyles(req.params.pid), appliedStyleId: project?.style_id ?? null };
  });

  /** 项目根的 DESIGN.md 内容，给界面展示「Agent 会读到什么」 */
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/design-md', async (req) => {
    const file = path.join(dataDir, 'projects', req.params.pid, 'DESIGN.md');
    if (!fs.existsSync(file)) return { content: null };
    return { content: fs.readFileSync(file, 'utf8') };
  });

  app.put<{ Params: { pid: string } }>('/api/projects/:pid/design-md', async (req) => {
    const body = req.body as { content?: string } | undefined;
    if (typeof body?.content !== 'string') return { error: '缺少 content' };
    const file = path.join(dataDir, 'projects', req.params.pid, 'DESIGN.md');
    atomicWrite(file, body.content);
    return { ok: true };
  });
}
