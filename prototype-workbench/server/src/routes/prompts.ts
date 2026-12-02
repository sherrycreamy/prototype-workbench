import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/index.js';
import { safeResolve } from '../lib/fs.js';
import { listPages } from '../services/pages.js';
import { listStyles } from '../services/assets.js';
import {
  listPromptSessions,
  preparePrompt,
  savePromptSession,
  writeBack,
  type SelectionInput,
} from '../services/prompts.js';
import { listDocs } from '../services/docs.js';

export async function promptRoutes(app: FastifyInstance, dataDir: string) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/prompt-context', async (req) => {
    const root = path.join(dataDir, 'projects', req.params.pid);
    const project = getDb().prepare('SELECT name FROM projects WHERE id = ?').get(req.params.pid) as
      | { name: string }
      | undefined;
    return {
      pages: listPages(req.params.pid),
      styles: listStyles(req.params.pid),
      docs: listDocs(req.params.pid).map((d) => ({ id: d.id, title: d.title })),
      files: {
        projectPath: root,
        designMdPath: path.join(root, 'DESIGN.md'),
        tokensPath: path.join(root, 'dom-tokens.json'),
        designMdExists: fs.existsSync(path.join(root, 'DESIGN.md')),
      },
      projectName: project?.name ?? '',
    };
  });

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/prompts/preview', async (req) => {
    const body = req.body as SelectionInput;
    try {
      const prepared = preparePrompt(dataDir, req.params.pid, body);
      savePromptSession(req.params.pid, body, prepared.prompt);
      return prepared;
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: { pid: string } }>('/api/projects/:pid/prompts/history', async (req) => ({
    sessions: listPromptSessions(req.params.pid),
  }));

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/prompts/writeback', async (req) => {
    const body = req.body as { pageId: string; html?: string; sourcePath?: string; note?: string };
    if (!body?.pageId) return { error: '请选择目标页面' };
    try {
      let html = body.html;
      if (!html && body.sourcePath) {
        const abs = safeResolve(
          dataDir,
          body.sourcePath.startsWith('/')
            ? path.relative(dataDir, body.sourcePath)
            : body.sourcePath,
        );
        html = fs.readFileSync(abs, 'utf8');
      }
      if (!html) return { error: '请粘贴 HTML 或选择本机文件' };
      const version = writeBack(dataDir, body.pageId, html, body.note);
      return { ok: true, version, pageId: body.pageId };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
}
