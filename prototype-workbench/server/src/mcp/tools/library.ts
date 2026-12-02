import fs from 'node:fs';
import path from 'node:path';
import { completeTokens, tokensToJson, tokensToMarkdown, type DesignTokens } from '@workbench/shared';
import { BUILTIN_STYLES, getBuiltinStyle } from '../../services/builtinStyles.js';
import { tokensFromLegacyCard } from '../../services/migrate.js';
import type { ToolDef } from '../types.js';
import { ToolError } from '../types.js';
import { guardExistingFile, guardHtml, optionalString, requireString } from '../guard.js';
import { getJson, sendJson } from './projects.js';

/** 风格卡、设计元素与文档域。风格卡读双文件（DESIGN.md + dom-tokens.json），内置卡按 builtin:<key> 引用。 */

const BUILTIN_PREFIX = 'builtin:';

interface StyleRow {
  id: string;
  name: string;
  colors: string[];
  typography?: unknown[];
  radius?: number[];
  spacing?: number[];
  updated_at?: string;
}

function builtinDetail(key: string) {
  const style = getBuiltinStyle(key);
  if (!style) throw new ToolError(`内置风格不存在：${key}`);
  return {
    id: `${BUILTIN_PREFIX}${key}`,
    name: style.tokens.name,
    builtin: true,
    designMd: tokensToMarkdown(style.tokens),
    tokens: style.tokens,
  };
}

const listStylesTool: ToolDef = {
  name: 'list_styles',
  title: '列出风格卡',
  description: '列出内置风格卡与指定项目自建风格卡。内置卡用 builtin:<key> 作为 id 传给 get_style。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { projectId: { type: 'string', description: '项目 ID，传了就只返回该项目的卡' } },
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = optionalString(args, 'projectId');
    const builtin = BUILTIN_STYLES.map((s) => ({
      id: `${BUILTIN_PREFIX}${s.key}`,
      name: s.tokens.name,
      builtin: true,
      colors: s.tokens.colors,
    }));
    let projectStyles: StyleRow[] = [];
    if (projectId) {
      const data = await getJson<{ styles: StyleRow[] }>(ctx.api, `/api/projects/${projectId}/styles`);
      projectStyles = data.styles ?? [];
    }
    return {
      builtin,
      project: projectStyles.map((s) => ({
        id: s.id,
        name: s.name,
        builtin: false,
        colors: s.colors,
      })),
      hint: '内置卡的 DESIGN.md 可直接给 Agent 当样式约束；项目卡可用 get_style 取同样格式的内容',
    };
  },
};

const getStyleTool: ToolDef = {
  name: 'get_style',
  title: '读取风格卡',
  description: '返回风格卡的 DESIGN.md 与 dom-tokens.json 内容。id 可以是 builtin:<key> 或项目风格卡 id。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { styleId: { type: 'string', description: 'builtin:<key> 或风格卡 id' } },
    required: ['styleId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const styleId = requireString(args, 'styleId', 'styleId');
    if (styleId.startsWith(BUILTIN_PREFIX)) {
      return builtinDetail(styleId.slice(BUILTIN_PREFIX.length));
    }
    const card = await getJson<StyleRow & { project_id: string }>(ctx.api, `/api/styles/${styleId}`);
    const detail = await styleDetail(ctx.dataDir, card);
    return { ...card, ...detail };
  },
};

/** 优先读盘上的双文件，缺失才用卡片字段现生成 */
function styleDetail(dataDir: string, card: StyleRow & { project_id: string }) {
  const dir = path.join(dataDir, 'projects', card.project_id, 'styles', card.id);
  const mdFile = path.join(dir, 'DESIGN.md');
  const jsonFile = path.join(dir, 'dom-tokens.json');
  if (fs.existsSync(mdFile) && fs.existsSync(jsonFile)) {
    return {
      designMd: fs.readFileSync(mdFile, 'utf8'),
      tokens: JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as DesignTokens,
      source: 'file',
    };
  }
  const tokens: DesignTokens = tokensFromLegacyCard({
    name: card.name,
    colors_json: JSON.stringify(card.colors ?? []),
  });
  return { designMd: tokensToMarkdown(tokens), tokens, source: 'derived' };
}

const createStyleTool: ToolDef = {
  name: 'create_style',
  title: '新建风格卡',
  description:
    '从 HTML、图片路径或显式 token 建一张风格卡。三种输入任选其一：html 提取、imagePath 取色、tokens 直接指定。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: '项目 ID' },
      name: { type: 'string', description: '风格卡名称' },
      html: { type: 'string', description: '参考页面 HTML，自动提取颜色字号圆角' },
      imagePath: { type: 'string', description: '本地图片路径，必须在数据目录内' },
      tokens: {
        type: 'object',
        description: '显式 token，形如 { colors: { bg, surface, text, muted, border, primary, accent } }',
      },
    },
    required: ['projectId', 'name'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireString(args, 'projectId', 'projectId');
    const name = requireString(args, 'name', '风格卡名称');
    const html = optionalString(args, 'html');
    const imagePath = optionalString(args, 'imagePath');
    const tokens = args.tokens as Record<string, unknown> | undefined;

    if (tokens && typeof tokens === 'object') {
      const merged = completeTokens({ ...tokens, name } as Partial<DesignTokens>);
      return sendJson(ctx.api, 'POST', `/api/projects/${projectId}/styles`, { name, tokens: merged });
    }

    if (html) {
      const safeHtml = guardHtml(html);
      const asset = await sendJson<{ id: string }>(ctx.api, 'POST', `/api/projects/${projectId}/assets`, {
        type: 'html',
        title: name,
        html: safeHtml,
      });
      return sendJson(ctx.api, 'POST', `/api/assets/${asset.id}/extract-style`, { name });
    }

    if (imagePath) {
      const file = guardExistingFile(ctx.dataDir, imagePath, '图片');
      const base64 = fs.readFileSync(file).toString('base64');
      const asset = await sendJson<{ id: string }>(ctx.api, 'POST', `/api/projects/${projectId}/assets`, {
        type: 'image',
        title: name,
        imageBase64: base64,
      });
      return sendJson(ctx.api, 'POST', `/api/assets/${asset.id}/extract-style`, { name });
    }

    throw new ToolError('需要提供 html、imagePath 或 tokens 之一');
  },
};

interface ElementRow {
  id: string;
  project_id: string;
  type: 'url' | 'image' | 'html';
  title: string;
  source_url: string | null;
  file_path: string | null;
  raw_html: string | null;
  tags: string[];
  favorite: number;
  created_at: string;
}

/** 列表只给摘要：正文不进上下文，要吃正文按 id 取 */
function elementSummary(a: ElementRow) {
  return {
    id: a.id,
    title: a.title,
    type: a.type,
    tags: a.tags ?? [],
    favorite: Boolean(a.favorite),
    sourceUrl: a.source_url ?? undefined,
    createdAt: a.created_at,
    hasHtml: Boolean(a.raw_html),
    filePath: a.file_path ?? undefined,
  };
}

const listElementsTool: ToolDef = {
  name: 'list_elements',
  title: '列出设计元素',
  description:
    '列出项目里收集的设计元素（网页素材 / 图片 / HTML 片段）。只返回摘要，取正文用 get_element。可按类型、标签、收藏过滤。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: '项目 ID' },
      type: { type: 'string', enum: ['url', 'image', 'html'], description: '只看这一种类型' },
      tag: { type: 'string', description: '只看带这个标签的元素' },
      favoriteOnly: { type: 'boolean', description: '只看已收藏的' },
      limit: { type: 'number', description: '最多返回条数，默认 50，上限 200' },
    },
    required: ['projectId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireString(args, 'projectId', 'projectId');
    const type = optionalString(args, 'type');
    const tag = optionalString(args, 'tag');
    const favoriteOnly = args.favoriteOnly === true;
    const rawLimit = Number(args.limit ?? 50);
    const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 50, 1), 200);

    const data = await getJson<{ assets: ElementRow[] }>(ctx.api, `/api/projects/${projectId}/assets`);
    let rows = data.assets ?? [];
    if (type) rows = rows.filter((a) => a.type === type);
    if (tag) rows = rows.filter((a) => (a.tags ?? []).includes(tag));
    if (favoriteOnly) rows = rows.filter((a) => a.favorite);

    return {
      projectId,
      total: rows.length,
      returned: Math.min(rows.length, limit),
      elements: rows.slice(0, limit).map(elementSummary),
      hint: '元数据够用时不必取正文；要参考具体写法再按 id 调 get_element',
    };
  },
};

const getElementTool: ToolDef = {
  name: 'get_element',
  title: '读取设计元素',
  description:
    '读取单个设计元素：HTML 片段返回源码，图片返回本地绝对路径，网页素材返回来源网址与该页截取的 HTML。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { elementId: { type: 'string', description: '元素 ID，来自 list_elements' } },
    required: ['elementId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const elementId = requireString(args, 'elementId', 'elementId');
    const a = await getJson<ElementRow>(ctx.api, `/api/assets/${elementId}`);
    return {
      ...elementSummary(a),
      projectId: a.project_id,
      html: a.raw_html ?? undefined,
      fileUrl: a.file_path ? `/api/assets/${a.id}/file` : undefined,
    };
  },
};

interface DocRow {
  id: string;
  title: string;
  markdown?: string;
  updated_at?: string;
  project_id?: string;
}

const listDocsTool: ToolDef = {
  name: 'list_docs',
  title: '列出需求文档',
  description: '列出某项目下的需求文档。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { projectId: { type: 'string', description: '项目 ID' } },
    required: ['projectId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireString(args, 'projectId', 'projectId');
    const data = await getJson<{ docs: DocRow[] }>(ctx.api, `/api/projects/${projectId}/docs`);
    return {
      projectId,
      total: (data.docs ?? []).length,
      docs: (data.docs ?? []).map((d) => ({
        id: d.id,
        title: d.title,
        updatedAt: d.updated_at,
        filePath: `${ctx.dataDir}/projects/${projectId}/docs/${d.id}.md`,
      })),
    };
  },
};

const getDocTool: ToolDef = {
  name: 'get_doc',
  title: '读取文档',
  description: '返回文档 Markdown 正文、版本历史与所属项目。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: { docId: { type: 'string', description: '文档 ID' } },
    required: ['docId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const docId = requireString(args, 'docId', 'docId');
    const doc = await getJson<DocRow>(ctx.api, `/api/docs/${docId}`);
    return {
      id: doc.id,
      title: doc.title,
      markdown: doc.markdown ?? '',
      projectId: doc.project_id,
      updatedAt: doc.updated_at,
      filePath: doc.project_id ? `${ctx.dataDir}/projects/${doc.project_id}/docs/${doc.id}.md` : undefined,
    };
  },
};

const createDocTool: ToolDef = {
  name: 'create_doc',
  title: '新建文档',
  description: '在项目下新建需求文档，可指定模板（不传则用默认 PRD 模板）。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: '项目 ID' },
      title: { type: 'string', description: '文档标题' },
      templateId: { type: 'string', description: '模板 ID，可选' },
    },
    required: ['projectId', 'title'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = requireString(args, 'projectId', 'projectId');
    const title = requireString(args, 'title', '文档标题');
    const templateId = optionalString(args, 'templateId') ?? null;
    const doc = await sendJson<DocRow>(ctx.api, 'POST', `/api/projects/${projectId}/docs`, { title, templateId });
    return { ok: true, docId: doc.id, title: doc.title, filePath: `${ctx.dataDir}/projects/${projectId}/docs/${doc.id}.md` };
  },
};

const updateDocTool: ToolDef = {
  name: 'update_doc',
  title: '更新文档正文',
  description: '用新的 Markdown 覆盖文档正文，并生成一个新版本。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      docId: { type: 'string', description: '文档 ID' },
      markdown: { type: 'string', description: '新的 Markdown 正文' },
      note: { type: 'string', description: '本次修改说明' },
    },
    required: ['docId', 'markdown'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const docId = requireString(args, 'docId', 'docId');
    const markdown = args.markdown;
    if (typeof markdown !== 'string' || !markdown.trim()) throw new ToolError('markdown 不能为空');
    // 与界面走同一条通道：更新正文 + 落 .md 文件 + 生成版本
    const doc = await sendJson<DocRow & { current_version?: number }>(ctx.api, 'PATCH', `/api/docs/${docId}`, {
      markdown,
    });
    return {
      ok: true,
      docId,
      title: doc.title,
      version: doc.current_version ?? 0,
      filePath: doc.project_id ? `${ctx.dataDir}/projects/${doc.project_id}/docs/${doc.id}.md` : undefined,
    };
  },
};

export const libraryTools: ToolDef[] = [
  listStylesTool,
  getStyleTool,
  createStyleTool,
  listElementsTool,
  getElementTool,
  listDocsTool,
  getDocTool,
  createDocTool,
  updateDocTool,
];

export { tokensToJson };
