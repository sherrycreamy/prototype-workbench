import type { ToolContext, ToolDef } from '../types.js';
import { ToolError } from '../types.js';
import { guardHtml, optionalString, requireOneOf, requireString } from '../guard.js';
import { getJson, sendJson } from './projects.js';

/**
 * 原型写入域。
 * 三个工具都只产生新版本，绝不覆盖历史版本；版本号由服务端保证连续。
 */

interface PageRow {
  id: string;
  name: string;
  project_id: string;
  current_version: number;
}

interface VersionRow {
  version_no: number;
  created_at: string;
}

/** 建页或建版本后统一回报，让 Agent 知道文件落在哪 */
async function writeReport(
  ctx: ToolContext,
  projectId: string,
  page: PageRow,
  version: VersionRow,
  extra: Record<string, unknown> = {},
) {
  const pageDir = `${ctx.dataDir}/projects/${projectId}/prototypes/${page.id}`;
  return {
    ok: true,
    pageId: page.id,
    pageName: page.name,
    projectId,
    version: version.version_no,
    file: `${pageDir}/versions/v${version.version_no}/index.html`,
    currentFile: `${pageDir}/index.html`,
    previewUrl: `/api/pages/${page.id}/view`,
    ...extra,
  };
}

const createPrototypeTool: ToolDef = {
  name: 'create_prototype',
  title: '新建原型页面',
  description: '在指定项目下新建一个原型页面，写入 HTML 并生成 v1 版本。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: '项目 ID' },
      name: { type: 'string', description: '页面名称' },
      html: { type: 'string', description: '完整 HTML 源码，需含 <html> 与 </html>' },
      platform: { type: 'string', description: '平台，默认 web', enum: ['web', 'mobile', 'tablet'] },
    },
    required: ['projectId', 'name', 'html'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireString(args, 'projectId', 'projectId');
    const name = requireString(args, 'name', '页面名');
    const html = guardHtml(args.html);
    const created = await sendJson<PageRow>(ctx.api, 'POST', `/api/projects/${projectId}/pages`, {
      name,
      html,
      source: 'agent',
    });
    const versions = await getJson<{ versions: VersionRow[] }>(
      ctx.api,
      `/api/pages/${created.id}/versions`,
    ).catch(() => ({ versions: [] as VersionRow[] }));
    const version = versions.versions?.[0] ?? { version_no: 1, created_at: new Date().toISOString() };
    return writeReport(ctx, projectId, created, version);
  },
};

const revisePrototypeTool: ToolDef = {
  name: 'revise_prototype',
  title: '改版（生成新版本）',
  description:
    '用新的完整 HTML 给已有页面建一个新版本，旧版本保留不动。这是修改页面的唯一正确方式，不要直接覆盖文件。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      pageId: { type: 'string', description: '页面 ID' },
      html: { type: 'string', description: '新的完整 HTML 源码' },
      note: { type: 'string', description: '这一版改了什么，会记在版本记录里' },
      source: { type: 'string', description: '来源标记，例如 claude-code / cursor' },
    },
    required: ['pageId', 'html'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const pageId = requireString(args, 'pageId', 'pageId');
    const html = guardHtml(args.html);
    const raw = optionalString(args, 'note') ?? '';
    const from = optionalString(args, 'source');
    // 来源固定记 agent，具体是哪家 Agent 放进备注
    const note = from ? `${raw}${raw ? ' ' : ''}（来自 ${from}）` : raw;
    const source = 'agent';
    const version = await sendJson<VersionRow>(ctx.api, 'POST', `/api/pages/${pageId}/versions`, {
      html,
      note,
      source,
    });
    const page = await getJson<PageRow>(ctx.api, `/api/pages/${pageId}/meta`);
    return writeReport(ctx, page.project_id, page, version, { note, source });
  },
};

const addPageTool: ToolDef = {
  name: 'add_page',
  title: '在项目下增加页面',
  description: '给已有项目的多页面原型追加一个页面，与 create_prototype 等价，语义上强调「补一页」。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: '项目 ID' },
      name: { type: 'string', description: '页面名称' },
      html: { type: 'string', description: '完整 HTML 源码' },
    },
    required: ['projectId', 'name', 'html'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireString(args, 'projectId', 'projectId');
    const name = requireString(args, 'name', '页面名');
    const html = guardHtml(args.html);
    const created = await sendJson<PageRow>(ctx.api, 'POST', `/api/projects/${projectId}/pages`, {
      name,
      html,
      source: 'agent',
    });
    const versions = await getJson<{ versions: VersionRow[] }>(
      ctx.api,
      `/api/pages/${created.id}/versions`,
    ).catch(() => ({ versions: [] as VersionRow[] }));
    return writeReport(ctx, projectId, created, versions.versions?.[0] ?? { version_no: 1, created_at: '' });
  },
};

export const prototypeTools: ToolDef[] = [createPrototypeTool, revisePrototypeTool, addPageTool];

/** 供测试与其它域复用的断言：页面必须存在 */
export function assertPage(page: PageRow | null | undefined, pageId: string): PageRow {
  if (!page) throw new ToolError(`页面不存在：${pageId}`);
  return page;
}

export { requireOneOf };
