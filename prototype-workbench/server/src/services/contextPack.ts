import fs from 'node:fs';
import path from 'node:path';
import type { CommentItem, Document, PrototypePage } from '@workbench/shared';
import { DATA_VERSION } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { safeResolve } from '../lib/fs.js';
import { listComments } from './comments.js';
import { getDoc, syncDocFromFile } from './docs.js';
import { currentHtml, listPages } from './pages.js';
import { getProject } from './project.js';
import { readStyleState } from './styleFiles.js';

/**
 * 上下文包：把一个项目的「该知道的都写清楚」整理成一份 markdown，
 * 需要正文原件时再连同页面 HTML 打包成 zip。
 * 目标使用者是 Agent —— 拿到这一份就知道项目长什么样、约束是什么、还有什么没处理。
 */

export interface ContextPackInput {
  /** 只导出指定页面；不传等于全部 */
  pageIds?: string[];
  /** 是否把页面 HTML、协议文件、文档正文一起打进 zip */
  includeAssets?: boolean;
  /** 是否附上需求文档正文 */
  includeDocs?: boolean;
  /** 需求文档正文超过这个字数就只留开头 */
  docExcerptChars?: number;
}

export interface ContextPackResult {
  type: 'md' | 'zip';
  name: string;
  buffer: Buffer;
  stats: {
    pages: number;
    docs: number;
    comments: number;
    hasStyle: boolean;
    bytes: number;
  };
}

function formatTime(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function projectRoot(dataDir: string, projectId: string): string {
  return safeResolve(dataDir, 'projects', projectId);
}

/** 待处理评论按页面分组，页面上找不到的归到「未关联页面」 */
function groupComments(items: CommentItem[], pages: PrototypePage[]): Array<{ page: PrototypePage | null; items: CommentItem[] }> {
  const byPage = new Map<string, CommentItem[]>();
  for (const item of items) {
    const key = item.pageId || '';
    const list = byPage.get(key) ?? [];
    list.push(item);
    byPage.set(key, list);
  }
  const groups: Array<{ page: PrototypePage | null; items: CommentItem[] }> = [];
  for (const page of pages) {
    const list = byPage.get(page.id);
    if (list?.length) {
      groups.push({ page, items: list });
      byPage.delete(page.id);
    }
  }
  for (const [key, list] of byPage) {
    const page = pages.find((p) => p.id === key) ?? null;
    groups.push({ page, items: list });
  }
  return groups;
}

export function buildContextMarkdown(dataDir: string, projectId: string, input: ContextPackInput = {}): {
  markdown: string;
  stats: ContextPackResult['stats'];
} {
  const project = getProject(projectId);
  if (!project) throw new Error('项目不存在');
  const name = project.name as string;
  const allPages = listPages(projectId);
  const pages = input.pageIds?.length ? allPages.filter((p) => input.pageIds!.includes(p.id)) : allPages;
  const includeDocs = input.includeDocs !== false;
  const docs: Document[] = includeDocs
    ? (getDb().prepare('SELECT * FROM documents WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as Document[])
    : [];
  const comments = listComments(dataDir, { projectId, status: 'open' });
  const root = projectRoot(dataDir, projectId);
  const designMdFile = path.join(root, 'DESIGN.md');
  const tokensFile = path.join(root, 'dom-tokens.json');
  const hasStyle = fs.existsSync(designMdFile) || fs.existsSync(tokensFile);

  const lines: string[] = [];
  lines.push(`# ${name} · 上下文包`);
  lines.push('');
  lines.push(`> 生成时间：${formatTime()} 数据版本：v${DATA_VERSION}`);
  lines.push(`> 项目根目录：\`${root}\``);
  lines.push(`> 改动前先读本目录下的 \`DESIGN.md\` 与 \`dom-tokens.json\`，视觉约束以文件为准。`);
  lines.push('');

  lines.push('## 1. 项目概况');
  lines.push('');
  lines.push(`- 平台：${project.platform as string}`);
  lines.push(`- 页面：${pages.length} 个${pages.length !== allPages.length ? `（共 ${allPages.length} 个，本次只取 ${pages.length} 个）` : ''}`);
  lines.push(`- 需求文档：${docs.length} 篇`);
  lines.push(`- 待处理评论：${comments.length} 条`);
  lines.push(`- 视觉约束：${hasStyle ? '已套用风格（DESIGN.md + dom-tokens.json）' : '尚未套用风格'}`);
  if (project.description) lines.push(`- 说明：${project.description as string}`);
  lines.push('');

  lines.push('## 2. 页面清单');
  lines.push('');
  if (!pages.length) {
    lines.push('（暂无页面）');
  } else {
    lines.push('| # | 页面 ID | 名称 | 当前版本 | 原型文件 |');
    lines.push('| --- | --- | --- | --- | --- |');
    pages.forEach((p, i) => {
      lines.push(
        `| ${i + 1} | \`${p.id}\` | ${p.name.replace(/\|/g, '\\|')} | v${p.current_version} | \`prototypes/${p.id}/index.html\` |`,
      );
    });
  }
  lines.push('');

  lines.push('## 3. 风格约束');
  lines.push('');
  if (!hasStyle) {
    lines.push('还没有套用风格卡。需要新视觉时先去「风格库」套一套，或直接按现有页面的写法保持一致。');
  } else {
    if (fs.existsSync(designMdFile)) {
      lines.push('### DESIGN.md');
      lines.push('');
      lines.push('```md');
      lines.push(fs.readFileSync(designMdFile, 'utf8').trim());
      lines.push('```');
      lines.push('');
    }
    if (fs.existsSync(tokensFile)) {
      lines.push('### dom-tokens.json');
      lines.push('');
      lines.push('```json');
      lines.push(fs.readFileSync(tokensFile, 'utf8').trim());
      lines.push('```');
      lines.push('');
    }
    const styleId = project.style_id as string | null;
    if (styleId) {
      try {
        const state = readStyleState(dataDir, projectId, styleId);
        lines.push(`- 当前套用风格：**${state.tokens.name}**${state.fromFile ? '' : '（文件缺失，数据来自索引）'}`);
        lines.push('');
      } catch {
        // 风格卡被删了就当没有，不影响导出
      }
    }
  }

  lines.push('## 4. 待处理评论');
  lines.push('');
  if (!comments.length) {
    lines.push('（没有待处理的评论）');
  } else {
    const groups = groupComments(comments, pages);
    for (const group of groups) {
      const title = group.page ? `${group.page.name}（\`${group.page.id}\`）` : '未关联页面';
      lines.push(`### ${title}`);
      lines.push('');
      for (const item of group.items) {
        const where = item.selector ? `\`${item.selector}\`` : '整页';
        const at = (item.createdAt || '').slice(0, 10);
        lines.push(`- **${where}** ${item.text}${at ? ` —— ${at}` : ''}`);
      }
      lines.push('');
    }
  }

  lines.push('## 5. 需求文档');
  lines.push('');
  if (!docs.length) {
    lines.push('（暂无需求文档）');
  } else {
    const limit = input.docExcerptChars ?? 0;
    for (const doc of docs) {
      // 导出前先吃掉文件侧的外部改动，保证拿到的是最新正文
      syncDocFromFile(dataDir, doc.id);
      const fresh = getDoc(doc.id) ?? doc;
      const body = (fresh.markdown as string) || '';
      const truncated = limit > 0 && body.length > limit;
      lines.push(`### ${fresh.title}（v${fresh.current_version}，${fresh.status}）`);
      lines.push('');
      lines.push(truncated ? `${body.slice(0, limit)}\n\n…（正文共 ${body.length} 字，已截断；完整正文见 docs/${fresh.id}.md）` : body);
      lines.push('');
    }
  }

  const markdown = lines.join('\n');
  return {
    markdown,
    stats: { pages: pages.length, docs: docs.length, comments: comments.length, hasStyle, bytes: Buffer.byteLength(markdown, 'utf8') },
  };
}

export async function buildContextPack(dataDir: string, projectId: string, input: ContextPackInput = {}): Promise<ContextPackResult> {
  const project = getProject(projectId);
  if (!project) throw new Error('项目不存在');
  const { markdown, stats } = buildContextMarkdown(dataDir, projectId, input);
  const baseName = `${project.name as string}-上下文包`;

  if (!input.includeAssets) {
    const buffer = Buffer.from(markdown, 'utf8');
    return { type: 'md', name: `${baseName}.md`, buffer, stats: { ...stats, bytes: buffer.byteLength } };
  }

  const root = projectRoot(dataDir, projectId);
  const allPages = listPages(projectId);
  const pages = input.pageIds?.length ? allPages.filter((p) => input.pageIds!.includes(p.id)) : allPages;

  const archiver = (await import('archiver')).default;
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolve());
    archive.on('error', reject);

    archive.append(markdown, { name: 'context.md' });
    for (const file of ['DESIGN.md', 'dom-tokens.json', 'project.json']) {
      const abs = path.join(root, file);
      if (fs.existsSync(abs)) archive.file(abs, { name: file });
    }
    const pagesFile = path.join(root, 'prototypes', 'pages.json');
    if (fs.existsSync(pagesFile)) archive.file(pagesFile, { name: 'prototypes/pages.json' });

    for (const page of pages) {
      const html = currentHtml(dataDir, page.id);
      if (html) archive.append(html, { name: `prototypes/${page.id}/index.html` });
      const commentsFile = path.join(root, 'prototypes', page.id, 'comments.json');
      if (fs.existsSync(commentsFile)) {
        archive.file(commentsFile, { name: `prototypes/${page.id}/comments.json` });
      }
    }

    if (input.includeDocs !== false) {
      const rows = getDb().prepare('SELECT id FROM documents WHERE project_id = ?').all(projectId) as { id: string }[];
      const docsDir = path.join(root, 'docs');
      for (const row of rows) {
        const abs = path.join(docsDir, `${row.id}.md`);
        if (fs.existsSync(abs)) archive.file(abs, { name: `docs/${row.id}.md` });
      }
      const docsJson = path.join(docsDir, 'docs.json');
      if (fs.existsSync(docsJson)) archive.file(docsJson, { name: 'docs/docs.json' });
    }
    void archive.finalize();
  });

  const buffer = Buffer.concat(chunks);
  return { type: 'zip', name: `${baseName}.zip`, buffer, stats: { ...stats, bytes: buffer.byteLength } };
}
