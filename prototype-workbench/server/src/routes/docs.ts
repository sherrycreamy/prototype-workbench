import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import {
  createDoc, createTemplate, DEFAULT_TEMPLATE, deleteDoc, deleteTemplate, ensureDefaultTemplate,
  docFilePath, exportDoc, getDoc, listDocVersions, listDocs, listTemplates, patchTemplate, saveDocVersion,
  saveScreenshot, syncDocFromFile, updateDoc,
} from '../services/docs.js';
import { getPage, pageDir } from '../services/pages.js';
import { DOCX_MIME, wordToMarkdown } from '../services/docFormats.js';
import { safeResolve } from '../lib/fs.js';

export async function docRoutes(app: FastifyInstance, dataDir: string) {
  ensureDefaultTemplate();

  app.get('/api/templates', async () => ({ templates: listTemplates() }));
  app.post('/api/templates', async (req) => {
    const body = req.body as { name: string; content?: string };
    if (!body?.name?.trim()) return { error: '模板名称不能为空' };
    return createTemplate(body.name.trim(), body.content || DEFAULT_TEMPLATE);
  });
  app.patch<{ Params: { id: string } }>('/api/templates/:id', async (req) => {
    try { return patchTemplate(req.params.id, req.body as { name?: string; content?: string }); }
    catch (err) { return { error: (err as Error).message }; }
  });
  app.delete<{ Params: { id: string } }>('/api/templates/:id', async (req) => {
    try { deleteTemplate(req.params.id); return { ok: true }; }
    catch (err) { return { error: (err as Error).message }; }
  });
  /** Word 模板导入：转成 Markdown 后再入库，模板表依旧只存纯文本 */
  app.post('/api/templates/import', async (req) => {
    const body = req.body as { name?: string; ext?: string; base64?: string };
    const ext = (body?.ext || '').toLowerCase();
    // 与项目其它路由一致：返回 ok:false + 可读原因，让前端能直接显示，而不是只报 HTTP 400
    if (ext !== 'doc' && ext !== 'docx') {
      return { ok: false, error: '只支持导入 .doc / .docx；.md 请用原来的导入入口' };
    }
    const name = (body.name || '').trim().replace(/\.(docx?|md|markdown|txt)$/i, '');
    if (!name) return { ok: false, error: '模板名称不能为空' };
    const base64 = body.base64 || '';
    if (!base64 || base64.length > 12 * 1024 * 1024 || !/^[A-Za-z0-9+/=\s]+$/.test(base64)) {
      return { ok: false, error: '文件内容不合法或超过 12MB' };
    }
    const buffer = Buffer.from(base64, 'base64');
    if (!buffer.length) return { ok: false, error: '文件内容为空' };
    try {
      const result = await wordToMarkdown(buffer, ext);
      const template = createTemplate(name, result.markdown);
      return { ok: true, template, warnings: result.warnings };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  app.get<{ Params: { pid: string } }>('/api/projects/:pid/docs', async (req) => ({ docs: listDocs(req.params.pid) }));

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/docs', async (req) => {
    const body = req.body as { title: string; templateId?: string | null; markdown?: string };
    if (!body?.title?.trim()) return { error: '文档标题不能为空' };
    try { return createDoc(dataDir, req.params.pid, { ...body, title: body.title.trim() }); }
    catch (err) { return { error: (err as Error).message }; }
  });

  app.get<{ Params: { id: string } }>('/api/docs/:id', async (req, reply) => {
    const result = syncDocFromFile(dataDir, req.params.id);
    if (!result) return reply.code(404).send({ error: '文档不存在' });
    // pulledFromFile：这次读取顺带把磁盘上的外部改动合并进来了
    return { ...result.doc, pulledFromFile: result.pulledFromFile };
  });

  app.patch<{ Params: { id: string } }>('/api/docs/:id', async (req) => {
    try {
      const body = req.body as { title?: string; markdown?: string; status?: string; saveVersion?: boolean };
      return updateDoc(dataDir, req.params.id, body, body.saveVersion !== false);
    } catch (err) { return { error: (err as Error).message }; }
  });

  app.delete<{ Params: { id: string } }>('/api/docs/:id', async (req) => {
    try { deleteDoc(dataDir, req.params.id); return { ok: true }; }
    catch (err) { return { error: (err as Error).message }; }
  });

  app.get<{ Params: { id: string } }>('/api/docs/:id/versions', async (req) => ({
    versions: listDocVersions(req.params.id),
  }));

  app.post<{ Params: { id: string } }>('/api/docs/:id/versions', async (req) => {
    const body = req.body as { markdown: string };
    if (typeof body?.markdown !== 'string') return { error: '内容不能为空' };
    return saveDocVersion(req.params.id, body.markdown);
  });

  app.post<{ Params: { pid: string; id: string } }>('/api/projects/:pid/docs/:id/screenshot', async (req) => {
    const body = req.body as { imageBase64: string };
    try {
      const relative = saveScreenshot(dataDir, req.params.pid, req.params.id, body.imageBase64);
      return { ok: true, path: relative };
    } catch (err) { return { error: (err as Error).message }; }
  });

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>('/api/docs/:id/export', async (req, reply) => {
    try {
      const result = await exportDoc(dataDir, req.params.id, req.query.format === 'docx' ? 'docx' : 'md');
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.name)}`);
      if (result.warnings.length) reply.header('X-Export-Warnings', encodeURIComponent(result.warnings.join('；')));
      reply.type(
        result.type === 'zip' ? 'application/zip'
          : result.type === 'docx' ? DOCX_MIME : 'text/markdown; charset=utf-8',
      );
      return reply.send(result.buffer);
    } catch (err) { return reply.code(400).send({ error: (err as Error).message }); }
  });

  // 读取文档引用的图片资源
  app.get<{ Params: { pid: string; file: string } }>('/api/projects/:pid/assets/:file', async (req, reply) => {
    try {
      const file = safeResolve(dataDir, 'projects', req.params.pid, 'assets', req.params.file);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return reply.code(404).send();
      return reply.type(`image/${path.extname(file).slice(1).replace('jpg', 'jpeg')}`).send(fs.readFileSync(file));
    } catch { return reply.code(403).send(); }
  });

  /**
   * 生成「写文档」提示词：目标是**这篇文档自己的 .md 文件**，不是原型页面。
   * 之前这里复用了原型提示词，会让 Agent 去产出 HTML，等于不回写 PRD。
   */
  app.post<{ Params: { pid: string; id: string } }>('/api/projects/:pid/docs/:id/doc-prompt', async (req) => {
    const doc = getDoc(req.params.id);
    if (!doc) return { error: '文档不存在' };
    const body = (req.body || {}) as { pageIds?: string[]; requirement?: string };
    const pages = (body.pageIds || [])
      .map((id) => {
        const p = getPage(id);
        if (!p || p.project_id !== req.params.pid) return null;
        return { name: p.name, version: p.current_version, absolutePath: path.join(pageDir(dataDir, id), 'index.html') };
      })
      .filter(Boolean) as { name: string; version: number; absolutePath: string }[];
    const docPath = docFilePath(dataDir, doc);

    const lines = [
      `# 写需求文档：${doc.title}`,
      '',
      '## 目标文件',
      `- ${docPath}`,
      `  这是本文档唯一的正文文件，请把完整的 Markdown 写回这里（改完工作台会自动记一版）。`,
      `  也可以用 MCP 工具 update_doc（docId: ${doc.id}）覆盖正文。`,
      '',
      '## 参考资料（只读，不要改）',
      ...(pages.length
        ? pages.map((p) => `- 原型《${p.name}》当前 v${p.version}：${p.absolutePath}`)
        : ['- 项目还没有原型页面，按下面的需求补充描述。']),
      '',
      '## 现有正文',
      `读 ${docPath} 看已有内容，在此基础上补全、重排，不要另起一份。`,
      '',
      '## 写法要求',
      '- 输出完整 Markdown，不要省略、不要用「…」「同上」占位。',
      '- 建议结构：背景 → 目标与非目标 → 用户与场景 → 页面清单与流程 → 每个页面的交互细节 → 边界与异常 → 验收标准。',
      '- 页面章节与上面的原型一一对应，写清控件、状态、跳转和文案。',
      '- 只改这一个 .md；不得改原型 HTML、DESIGN.md、dom-tokens.json，不得新建目录或联网上传。',
      '',
      '## 本次补充',
      (body.requirement || '').trim() || '按现有原型补全文档。',
      '',
    ];
    return { prompt: lines.join('\n'), docPath };
  });
}
