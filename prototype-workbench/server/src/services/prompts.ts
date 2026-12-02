import path from 'node:path';
import {
  buildAgentInstruction,
  buildPrompt,
  type AgentInstruction,
  type PromptCommentInput,
  type PromptDocInput,
  type PromptInput,
  type PromptPageInput,
  type PromptStyleInput,
} from '@workbench/shared';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';
import { getPage, pageDir, saveVersion } from './pages.js';
import { listStyles } from './assets.js';
import { listComments } from './comments.js';
import { listDocs } from './docs.js';

export interface SelectionInput {
  pageIds: string[];
  styleIds: string[];
  requirement: string;
  /** 勾选「带上待处理评论」时，把 open 状态的元素评论按页面列进提示词 */
  includeComments?: boolean;
  /** 勾选「带上需求文档」时，把文档标题与摘要带进提示词 */
  includeDocs?: boolean;
  /** protocol（默认）| legacy（第一版模板） */
  mode?: 'protocol' | 'legacy';
}

export interface PreparedPrompt {
  prompt: string;
  /** 已接入 Agent 时可粘贴的一句话 */
  instruction: AgentInstruction;
  paths: { pageId: string; name: string; version: number; absolutePath: string }[];
  files: { projectPath: string; designMdPath: string; tokensPath: string };
  projectName: string;
}

function projectDir(dataDir: string, projectId: string): string {
  return path.join(dataDir, 'projects', projectId);
}

/** 文档摘要：标题 + 头两段，避免把整篇 md 塞进提示词 */
function docSummary(markdown: string): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.slice(0, 120);
}

/** 拼装提示词：写入绝对路径、版本、风格 JSON、需求与硬性约束 */
export function preparePrompt(
  dataDir: string,
  projectId: string,
  selection: SelectionInput,
): PreparedPrompt {
  const project = getDb().prepare('SELECT name, platform FROM projects WHERE id = ?').get(projectId) as
    | { name: string; platform: string }
    | undefined;
  if (!project) throw new Error('项目不存在');

  const pages: PromptPageInput[] = [];
  const paths: PreparedPrompt['paths'] = [];
  for (const pageId of selection.pageIds || []) {
    const page = getPage(pageId);
    if (!page || page.project_id !== projectId) continue;
    const absolutePath = path.join(pageDir(dataDir, pageId), 'index.html');
    pages.push({ id: page.id, name: page.name, version: page.current_version, absolutePath });
    paths.push({ pageId, name: page.name, version: page.current_version, absolutePath });
  }

  const allStyles = listStyles(projectId);
  const styles: PromptStyleInput[] = allStyles
    .filter((s) => (selection.styleIds || []).includes(s.id))
    .map((s) => ({
      name: s.name,
      colors: s.colors,
      typography: s.typography,
      radius: s.radius,
      spacing: s.spacing,
    }));

  const comments: PromptCommentInput[] = [];
  if (selection.includeComments) {
    for (const pageId of selection.pageIds || []) {
      const page = getPage(pageId);
      if (!page || page.project_id !== projectId) continue;
      for (const c of listComments(dataDir, { pageId, status: 'open' })) {
        comments.push({ pageName: page.name, selector: c.selector, text: c.text });
      }
    }
  }

  const docs: PromptDocInput[] = selection.includeDocs
    ? listDocs(projectId).map((d) => ({ title: d.title, summary: docSummary(d.markdown || '') }))
    : [];

  const root = projectDir(dataDir, projectId);
  const files = {
    projectPath: root,
    designMdPath: path.join(root, 'DESIGN.md'),
    tokensPath: path.join(root, 'dom-tokens.json'),
  };

  const input: PromptInput = {
    projectName: project.name,
    projectPath: files.projectPath,
    designMdPath: files.designMdPath,
    tokensPath: files.tokensPath,
    pages,
    styles,
    docs,
    requirement: selection.requirement || '',
    platform: project.platform,
    comments,
    mode: selection.mode === 'legacy' ? 'legacy' : 'protocol',
  };

  const instruction = buildAgentInstruction({
    projectName: project.name,
    projectPath: files.projectPath,
    designMdPath: files.designMdPath,
    pages: pages.map((p) => ({ id: p.id, name: p.name, version: p.version })),
    requirement: selection.requirement || '',
    commentCount: comments.length,
  });

  return {
    prompt: buildPrompt(input),
    instruction,
    paths,
    files,
    projectName: project.name,
  };
}

export function savePromptSession(projectId: string, selection: SelectionInput, prompt: string): void {
  getDb()
    .prepare(
      'INSERT INTO prompt_sessions (id, project_id, selected_json, requirement_text, prompt_text, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(newId(), projectId, JSON.stringify(selection), selection.requirement || '', prompt, now());
}

export function listPromptSessions(projectId: string) {
  return getDb()
    .prepare('SELECT * FROM prompt_sessions WHERE project_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(projectId);
}

/** 校验 HTML 基本结构，避免把空内容或二进制写成版本 */
export function validateHtml(html: string): { valid: boolean; error?: string } {
  if (!html || !html.trim()) return { valid: false, error: 'HTML 内容为空' };
  if (html.length > 10 * 1024 * 1024) return { valid: false, error: 'HTML 超过 10MB 限制' };
  if (!/<(html|div|body|section|main|header|form|style|script)\b/i.test(html)) {
    return { valid: false, error: '内容看起来不是 HTML' };
  }
  return { valid: true };
}

export function writeBack(dataDir: string, pageId: string, html: string, note = '提示词工作台回写') {
  const check = validateHtml(html);
  if (!check.valid) throw new Error(check.error || 'HTML 校验失败');
  return saveVersion(dataDir, pageId, html, 'agent-writeback', note);
}
