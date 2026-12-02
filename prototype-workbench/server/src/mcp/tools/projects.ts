import type { DesignTokens } from '@workbench/shared';
import { DATA_VERSION, tokensSummary } from '@workbench/shared';
import { defaultProjectTokens, DEFAULT_STYLE_KEY, BUILTIN_STYLES } from '../../services/builtinStyles.js';
import type { ApiClient, ToolContext, ToolDef } from '../types.js';
import { ToolError } from '../types.js';
import { optionalString, requireOneOf } from '../guard.js';

/**
 * 项目与原型读取域。
 * Agent 第一次连上来调 workbench_session 就能拿到全部上下文，不必摸索。
 */

/** 调用 API 并把 { error } 形式的业务失败转成 ToolError */
export async function getJson<T = unknown>(api: ApiClient, path: string): Promise<T> {
  const res = await api.request('GET', path);
  const body = res.body as { error?: string } | null;
  if (body && typeof body === 'object' && body.error) throw new ToolError(body.error);
  if (res.status >= 400) throw new ToolError(`接口返回 ${res.status}：${path}`);
  return body as T;
}

export async function sendJson<T = unknown>(
  api: ApiClient,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  payload?: unknown,
): Promise<T> {
  const res = await api.request(method, path, payload);
  const body = res.body as { error?: string } | null;
  if (body && typeof body === 'object' && body.error) throw new ToolError(body.error);
  if (res.status >= 400) throw new ToolError(`接口返回 ${res.status}：${path}`);
  return body as T;
}

interface ProjectRow {
  id: string;
  name: string;
  platform: string;
  updated_at: string;
  page_count?: number;
  open_comment_count?: number;
}

async function listProjectRows(api: ApiClient, keyword?: string): Promise<ProjectRow[]> {
  const q = keyword ? `?search=${encodeURIComponent(keyword)}` : '';
  const data = await getJson<{ projects: ProjectRow[] }>(api, `/api/projects${q}`);
  return data.projects ?? [];
}

const sessionTool: ToolDef = {
  name: 'workbench_session',
  title: '读取工作台上下文',
  description:
    '返回本机工作台的数据目录、项目清单、默认设计约束与回写约定。任何会话一开始应先调用它，拿到全部上下文再动手。',
  write: false,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  async handler(_args, ctx: ToolContext) {
    const projects = await listProjectRows(ctx.api);
    const tokens: DesignTokens = defaultProjectTokens();
    return {
      dataDir: ctx.dataDir,
      protocolVersion: DATA_VERSION,
      baseUrl: process.env.SD_PORT ? `http://127.0.0.1:${process.env.SD_PORT}` : 'http://127.0.0.1:4321',
      projectCount: projects.length,
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        platform: p.platform,
        updatedAt: p.updated_at,
      })),
      defaultStyle: { key: DEFAULT_STYLE_KEY, name: tokens.name, tokens: tokensSummary(tokens) },
      builtinStyles: BUILTIN_STYLES.map((s) => ({ key: s.key, name: s.tokens.name })),
      writeBackPath: `${ctx.dataDir}/projects/<projectId>/prototypes/<pageId>/versions/vN/index.html`,
      conventions: [
        '新页面必须沿用项目 DESIGN.md 与 dom-tokens.json 里的颜色、字号、圆角，不要自造 token。',
        '一个页面一个完整 HTML 文件，必须包含 <html> 与 </html>，单文件不超过 10MB。',
        '不要引用外域脚本；图片请用相对路径，写入时会自动按内容哈希收进页面 assets。',
        '改已有页面请用 revise_prototype 建新版本，不要覆盖旧版本。',
        '不要写数据目录以外的任何路径，也不要删除项目或版本（这些只允许人在界面上操作）。',
      ],
    };
  },
};

const listProjectsTool: ToolDef = {
  name: 'list_projects',
  title: '列出项目',
  description: '列出本机所有原型项目，可用 keyword 按名称模糊筛选。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { keyword: { type: 'string', description: '按项目名筛选的关键字' } },
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const keyword = optionalString(args, 'keyword');
    const projects = await listProjectRows(ctx.api, keyword);
    return {
      total: projects.length,
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        platform: p.platform,
        pageCount: p.page_count ?? 0,
        openComments: p.open_comment_count ?? 0,
        updatedAt: p.updated_at,
      })),
    };
  },
};

interface PageRow {
  id: string;
  name: string;
  current_version: number;
  platform?: string;
  updated_at?: string;
}

interface StyleRow {
  id: string;
  name: string;
  colors: string[];
  favorite?: number;
}

async function projectDetail(api: ApiClient, projectId: string) {
  const project = await getJson<ProjectRow & { error?: string }>(api, `/api/projects/${projectId}`);
  const [pages, docs, styles] = await Promise.all([
    getJson<{ pages: PageRow[] }>(api, `/api/projects/${projectId}/pages`),
    getJson<{ docs: Array<{ id: string; title: string; updated_at: string }> }>(api, `/api/projects/${projectId}/docs`),
    getJson<{ styles: StyleRow[] }>(api, `/api/projects/${projectId}/styles`),
  ]);
  const comments = await getJson<{ comments: Array<{ id: string; status: string }> }>(
    api,
    `/api/comments?projectId=${encodeURIComponent(projectId)}&status=open`,
  ).catch(() => ({ comments: [] as Array<{ id: string; status: string }> }));
  return {
    project: {
      id: project.id,
      name: project.name,
      platform: project.platform,
      updatedAt: project.updated_at,
    },
    pages: (pages.pages ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      currentVersion: p.current_version,
      updatedAt: p.updated_at,
    })),
    docs: (docs.docs ?? []).map((d) => ({ id: d.id, title: d.title, updatedAt: d.updated_at })),
    styles: (styles.styles ?? []).map((s) => ({ id: s.id, name: s.name, colors: s.colors })),
    openComments: (comments.comments ?? []).length,
  };
}

const getProjectTool: ToolDef = {
  name: 'get_project',
  title: '读取项目详情',
  description: '返回指定项目的页面、文档、风格卡与待处理评论数。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { projectId: { type: 'string', description: '项目 ID' } },
    required: ['projectId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireOneOf(args, ['projectId']);
    return projectDetail(ctx.api, projectId);
  },
};

const listPrototypesTool: ToolDef = {
  name: 'list_prototypes',
  title: '列出项目下的原型页面',
  description: '列出某项目的全部原型页面及其当前版本号。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { projectId: { type: 'string', description: '项目 ID' } },
    required: ['projectId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireOneOf(args, ['projectId']);
    const data = await getJson<{ pages: PageRow[] }>(ctx.api, `/api/projects/${projectId}/pages`);
    return {
      projectId,
      total: (data.pages ?? []).length,
      pages: (data.pages ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        currentVersion: p.current_version,
        filePath: `${ctx.dataDir}/projects/${projectId}/prototypes/${p.id}/index.html`,
      })),
    };
  },
};

interface VersionRow {
  version_no: number;
  note?: string;
  source?: string;
  created_at: string;
  asset_count?: number;
}

async function prototypeDetail(ctx: ToolContext, args: Record<string, unknown>) {
  const pageId = optionalString(args, 'pageId');
  const projectId = optionalString(args, 'projectId');
  let targetPageId = pageId;
  let pageName = '';

  if (!targetPageId) {
    if (!projectId) throw new ToolError('需要提供 projectId 或 pageId');
    const pages = await getJson<{ pages: PageRow[] }>(ctx.api, `/api/projects/${projectId}/pages`);
    const first = (pages.pages ?? [])[0];
    if (!first) throw new ToolError(`项目 ${projectId} 还没有原型页面`);
    targetPageId = first.id;
    pageName = first.name;
  }

  const [preview, versions] = await Promise.all([
    getJson<{ html: string; version: number }>(ctx.api, `/api/pages/${targetPageId}/preview`),
    getJson<{ versions: VersionRow[] }>(ctx.api, `/api/pages/${targetPageId}/versions`),
  ]);

  const projectIdResolved = projectId || (await resolveProjectIdOfPage(ctx.api, targetPageId));
  const [project, style, comments] = await Promise.all([
    getJson<ProjectRow>(ctx.api, `/api/projects/${projectIdResolved}`).catch(() => null),
    getJson<{ styles: StyleRow[] }>(ctx.api, `/api/projects/${projectIdResolved}/styles`).catch(() => ({
      styles: [] as StyleRow[],
    })),
    getJson<{ comments: Array<Record<string, unknown>> }>(
      ctx.api,
      `/api/comments?pageId=${encodeURIComponent(targetPageId)}&status=open`,
    ).catch(() => ({ comments: [] })),
  ]);

  return {
    pageId: targetPageId,
    pageName: pageName || undefined,
    projectId: projectIdResolved,
    projectName: project?.name,
    currentVersion: preview.version,
    html: preview.html,
    versions: (versions.versions ?? []).map((v) => ({
      version: v.version_no,
      note: v.note ?? '',
      source: v.source ?? '',
      assetCount: v.asset_count ?? 0,
      createdAt: v.created_at,
    })),
    designConstraints: {
      note: `样式只按 ${ctx.dataDir}/projects/${projectIdResolved}/DESIGN.md 与 dom-tokens.json 执行`,
      styles: (style.styles ?? []).map((s) => ({ id: s.id, name: s.name, colors: s.colors })),
    },
    openComments: comments.comments ?? [],
  };
}

async function resolveProjectIdOfPage(api: ApiClient, pageId: string): Promise<string> {
  const data = await getJson<{ project_id?: string }>(api, `/api/pages/${pageId}/meta`).catch(() => null);
  if (data?.project_id) return data.project_id;
  throw new ToolError(`找不到页面 ${pageId} 所属的项目，请显式传 projectId`);
}

const getPrototypeTool: ToolDef = {
  name: 'get_prototype',
  title: '读取原型详情',
  description: '返回页面当前 HTML、版本历史、待处理评论与生效的设计约束。只给 projectId 时取该项目第一个页面。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: '项目 ID（与 pageId 二选一）' },
      pageId: { type: 'string', description: '页面 ID（与 projectId 二选一）' },
    },
    additionalProperties: false,
  },
  async handler(args, ctx) {
    return prototypeDetail(ctx, args);
  },
};

export const projectTools: ToolDef[] = [
  sessionTool,
  listProjectsTool,
  getProjectTool,
  listPrototypesTool,
  getPrototypeTool,
];
