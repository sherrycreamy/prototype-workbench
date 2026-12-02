import type { ToolDef } from '../types.js';
import { requireString } from '../guard.js';
import { getJson, sendJson } from './projects.js';

/**
 * 设计包导出域。
 * 只往 projects/<pid>/exports/ 写派生产物，不改原型文件、不生成新版本。
 * Agent 拿到的是本机绝对路径，可直接读 tree.json / tokens.json。
 */

interface ExportResult {
  ok: true;
  dir: string;
  pageId: string;
  pageName: string;
  version: number;
  files: Array<{ path: string; bytes: number; kind: string }>;
  counts: { nodes: number; images: number; assets: number; externalResources: number };
  warnings: string[];
}

const exportDesignBundleTool: ToolDef = {
  name: 'export_design_bundle',
  title: '导出设计包',
  description:
    '把某个原型页面（可指定历史版本）导出成 design-bundle 中间格式：tree.json 节点树、tokens.json 令牌映射、page.svg 结构图、page.png 实拍图、assets/ 资源与 manifest.json。返回本机绝对路径，供下游 Figma/Axure 导入工具消费；不生成 .fig / .rp，不联网，不改动原型版本。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      pageId: { type: 'string', description: '页面 ID' },
      version: { type: 'number', description: '要导出的版本号，不传则导出当前版本', minimum: 1 },
      viewportWidth: { type: 'number', description: '采集视口宽度，默认 1200', minimum: 200, maximum: 3840 },
      viewportHeight: { type: 'number', description: '采集视口高度，默认 800', minimum: 200, maximum: 4000 },
    },
    required: ['pageId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const pageId = requireString(args, 'pageId', 'pageId');
    const payload: Record<string, unknown> = {};
    if (typeof args.version === 'number') payload.version = args.version;
    if (typeof args.viewportWidth === 'number' && typeof args.viewportHeight === 'number') {
      payload.viewport = { width: args.viewportWidth, height: args.viewportHeight };
    }
    const result = await sendJson<ExportResult>(
      ctx.api,
      'POST',
      `/api/pages/${encodeURIComponent(pageId)}/export`,
      payload,
    );
    return {
      ...result,
      manifestFile: `${result.dir}/manifest.json`,
      treeFile: `${result.dir}/tree.json`,
      tokensFile: `${result.dir}/tokens.json`,
      downloadUrl: `/api/pages/${pageId}/export/bundle`,
      hint: '这是中间格式而非 .fig/.rp；导入 Figma 需要本地插件读 tree.json，Axure 只能消费 page.svg / page.png。',
    };
  },
};

const listExportFormatsTool: ToolDef = {
  name: 'list_export_formats',
  title: '列出设计包格式',
  description: '列出 design-bundle 支持的输出文件、下游目标与保真度边界（哪些 CSS/交互转不了）。导出前先看这个，避免承诺做不到的转换。',
  write: false,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  async handler(_args, ctx) {
    return getJson(ctx.api, '/api/export/formats');
  },
};

export const exportTools: ToolDef[] = [listExportFormatsTool, exportDesignBundleTool];
