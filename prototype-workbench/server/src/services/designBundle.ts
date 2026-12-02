import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import type { Browser } from 'playwright';
import type { DesignTokens } from '@workbench/shared';
import { COLOR_USAGE, markdownToTokens, tokensFromJson } from '@workbench/shared';
import { atomicWrite, readJson, safeResolve, writeJson } from '../lib/fs.js';
import { hashBuffer } from '../lib/hash.js';
import { defaultProjectTokens } from './builtinStyles.js';
import { getPage, pageDir, pageProjectDir, versionHtml } from './pages.js';

/**
 * design-bundle：把一份 HTML 原型转成下游设计工具能消费的中间格式。
 *
 * 纯本地：浏览器只加载本机文件，虚构域名 http://sd.local 的所有请求都从磁盘读；
 * 任何外域请求直接拦掉并记进清单，绝不联网抓取，也不把原型内容发出去。
 * 导出目录在 projects/<pid>/exports/ 下，不碰 index.html，因此不会触发存版。
 */

export const DESIGN_BUNDLE_SCHEMA = 'design-bundle/1';
export const LOCAL_ORIGIN = 'http://sd.local';
export const DEFAULT_VIEWPORT = { width: 1200, height: 800 } as const;
export const MAX_CAPTURE_HEIGHT = 4000;

export interface ExportFormat {
  id: string;
  file: string;
  description: string;
  consumer: string;
}

/** 下游工具拿得到的格式清单；MCP 的 list_export_formats 直接复用 */
export const EXPORT_FORMATS: ExportFormat[] = [
  { id: 'tree', file: 'tree.json', description: '带实测 bbox、computedStyle、文本、图片与层级的节点树', consumer: '本地 Figma 插件 / Axure 插件 / Agent' },
  { id: 'tokens', file: 'tokens.json', description: '项目 DESIGN.md + dom-tokens.json 映射成 Figma Variables 与 Axure 样式', consumer: '变量与样式导入' },
  { id: 'svg', file: 'page.svg', description: '按节点树重建的可编辑矢量结构图（非浏览器渲染截图）', consumer: 'createNodeFromSvg / 图片元件' },
  { id: 'png', file: 'page.png', description: '本机浏览器实拍位图，用于像素级对照', consumer: '人工对照 / 图片元件' },
  { id: 'assets', file: 'assets/', description: '页面引用的本地图片资源，按内容哈希重命名', consumer: '图层贴图' },
  { id: 'manifest', file: 'manifest.json', description: '导出元信息、文件清单、计数与保真度警告', consumer: '所有下游' },
];

export const EXPORT_FIDELITY = {
  supported: [
    '浏览器实测的布局位置与尺寸（bbox）',
    '颜色、字号、字重、行高、圆角、间距、阴影',
    '文本内容、图片引用与 DOM 层级',
    '元素选择器（与评论锚点同一套规则）',
  ],
  unsupported: [
    'CSS 动画、过渡、伪元素与响应式断点',
    'JS 交互、动态状态与表单行为',
    'Axure 的动态面板 / 中继器 / 条件逻辑（必须在 Axure 里重做）',
    '外链资源：纯本地原则下不下载，只在清单里标记',
  ],
  note: '本包是「结构 + 样式 + 令牌」中间格式，不是 .fig / .rp；两种私有格式都没有公开写入 API，需要导入侧插件。',
};

// ---------------------------------------------------------------- 类型

export interface BBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BundleNode {
  id: string;
  parentId: string | null;
  depth: number;
  tag: string;
  selector: string;
  bbox: BBox | null;
  visible: boolean;
  text: string | null;
  label: string | null;
  attributes: Record<string, string>;
  style: Record<string, string>;
  colors: { color: string | null; backgroundColor: string | null; borderColor: string | null };
  image: { src: string; kind: 'img' | 'background'; external?: boolean } | null;
  normalizedFont?: string;
}

export interface CaptureResult {
  mode: 'browser' | 'static';
  title: string;
  viewport: { width: number; height: number };
  docSize: { width: number; height: number };
  nodes: BundleNode[];
  fontFamilies: string[];
  externalResources: string[];
  warnings: string[];
  png: Buffer | null;
}

export interface CaptureInput {
  html: string;
  pageDir: string;
  viewport: { width: number; height: number };
}

/** 可注入：单测用假采集器验完整导出链路，生产用 Playwright */
export interface DesignBundleCapture {
  capture(input: CaptureInput): Promise<CaptureResult>;
}

export interface TokenBundle {
  schema: string;
  source: { domTokens: boolean; designMd: boolean; fallback: string | null };
  tokens: DesignTokens;
  figma: {
    collection: string;
    variables: Array<{ name: string; type: 'COLOR' | 'FLOAT'; value: string | number; rgba?: { r: number; g: number; b: number; a: number } }>;
    textStyles: Array<{ name: string; fontFamily: string; fontSize: number; fontWeight: number; lineHeightPx: number; lineHeightUnitless: number; color: string }>;
    effects: Array<{ name: string; type: 'DROP_SHADOW'; value: string }>;
  };
  axure: {
    palette: Array<{ name: string; hex: string; usage: string }>;
    styles: Array<{ name: string; fontFamily: string; fontSize: number; fontWeight: number; color: string; lineHeight: number }>;
    radius: Record<string, number>;
    space: number[];
    note: string;
  };
  fontNormalization: { source: string; primary: string; fallback: string; rule: string };
}

export interface BundleManifest {
  schema: string;
  pageId: string;
  projectId: string;
  pageName: string;
  version: number;
  generatedAt: string;
  mode: CaptureResult['mode'];
  source: { htmlFile: string; htmlSha256: string };
  viewport: { width: number; height: number };
  counts: { nodes: number; images: number; assets: number; externalResources: number };
  files: Array<{ path: string; bytes: number; kind: string }>;
  /** manifest 无法列出自己的字节数，清单只列数据产物 */
  filesNote: string;
  formats: ExportFormat[];
  fidelity: typeof EXPORT_FIDELITY;
  warnings: string[];
}

export interface ExportOptions {
  version?: number;
  viewport?: { width: number; height: number };
  capture?: DesignBundleCapture;
}

export interface DesignBundleResult extends Omit<BundleManifest, 'source' | 'fidelity'> {
  ok: true;
  dir: string;
  source: { htmlFile: string; htmlSha256: string };
  formats: ExportFormat[];
}

// ---------------------------------------------------------------- 令牌映射

function hexToRgba(hex: string): { r: number; g: number; b: number; a: number } {
  const v = hex.replace('#', '');
  const full = v.length === 3 ? v.split('').map((c) => c + c).join('') : v;
  return {
    r: parseInt(full.slice(0, 2), 16) / 255,
    g: parseInt(full.slice(2, 4), 16) / 255,
    b: parseInt(full.slice(4, 6), 16) / 255,
    a: 1,
  };
}

/** 字体归一：把系统字体栈收成一个目标字体栈，避免下游找不到字体 */
export function normalizeFontFamily(family: string): string {
  const first = (family || '').split(',')[0].trim().replace(/^["']|["']$/g, '');
  if (!first) return 'system-ui, sans-serif';
  const lower = first.toLowerCase();
  if (/pingfang|yahei|hiragino/.test(lower)) return 'PingFang SC, system-ui, sans-serif';
  if (/mono|courier|sfmono/.test(lower)) return 'ui-monospace, monospace';
  if (/serif|songti|georgia|times/.test(lower) && !/sans-serif/.test(lower)) return 'Georgia, serif';
  if (/system-ui|apple-system|blinkmac|segoe|helvetica|arial|roboto|sans-serif/.test(lower)) {
    return 'system-ui, sans-serif';
  }
  return first;
}

/** 读项目双文件：dom-tokens.json 优先，其次 DESIGN.md，最后默认 token；降级会如实记在 source.fallback */
export function buildTokenBundle(projectDir: string): TokenBundle {
  const tokensFile = path.join(projectDir, 'dom-tokens.json');
  const designFile = path.join(projectDir, 'DESIGN.md');
  const hasJson = fs.existsSync(tokensFile);
  const hasMd = fs.existsSync(designFile);
  let tokens: DesignTokens = defaultProjectTokens();
  let fallback: string | null = null;

  if (hasJson) {
    try {
      tokens = tokensFromJson(fs.readFileSync(tokensFile, 'utf8'));
    } catch {
      fallback = 'dom-tokens.json 解析失败';
    }
  }
  if (!hasJson || fallback) {
    if (hasMd) {
      tokens = markdownToTokens(fs.readFileSync(designFile, 'utf8')).tokens;
      fallback = fallback ? `${fallback}，已改用 DESIGN.md` : '缺少 dom-tokens.json，已改用 DESIGN.md';
    } else {
      fallback = fallback ? `${fallback}，且缺少 DESIGN.md，已用默认 token` : '未套用风格，已用默认 token';
    }
  }

  const variables: TokenBundle['figma']['variables'] = [];
  for (const [key, value] of Object.entries(tokens.colors)) {
    variables.push({ name: `color/${key}`, type: 'COLOR', value, rgba: hexToRgba(value) });
  }
  tokens.typography.scale.forEach((size) => variables.push({ name: `type/size/${size}`, type: 'FLOAT', value: size }));
  tokens.typography.weights.forEach((weight) => variables.push({ name: `type/weight/${weight}`, type: 'FLOAT', value: weight }));
  for (const [key, value] of Object.entries(tokens.radius)) {
    variables.push({ name: `radius/${key}`, type: 'FLOAT', value });
  }
  tokens.space.forEach((space, i) => variables.push({ name: `space/${i + 1}/${space}`, type: 'FLOAT', value: space }));

  const textStyles = tokens.typography.scale.map((size, i) => ({
    name: `text/${size}`,
    fontFamily: tokens.typography.fontFamily,
    fontSize: size,
    fontWeight: tokens.typography.weights[Math.min(i, tokens.typography.weights.length - 1)] ?? 400,
    lineHeightPx: Math.round(size * tokens.typography.lineHeight.body),
    lineHeightUnitless: tokens.typography.lineHeight.body,
    color: tokens.colors.text,
  }));

  const effects: TokenBundle['figma']['effects'] = [];
  if (tokens.shadow.card !== 'none') effects.push({ name: 'shadow/card', type: 'DROP_SHADOW', value: tokens.shadow.card });
  if (tokens.shadow.popover !== 'none') effects.push({ name: 'shadow/popover', type: 'DROP_SHADOW', value: tokens.shadow.popover });

  return {
    schema: `${DESIGN_BUNDLE_SCHEMA}/tokens`,
    source: { domTokens: hasJson, designMd: hasMd, fallback },
    tokens,
    figma: { collection: tokens.name, variables, textStyles, effects },
    axure: {
      palette: Object.entries(tokens.colors).map(([name, hex]) => ({ name, hex, usage: COLOR_USAGE[name] || '自定义' })),
      styles: textStyles.map((s) => ({
        name: `正文 ${s.fontSize}`, fontFamily: s.fontFamily, fontSize: s.fontSize,
        fontWeight: s.fontWeight, color: s.color, lineHeight: s.lineHeightUnitless,
      })),
      radius: { ...tokens.radius },
      space: [...tokens.space],
      note: 'Axure .rp 无公开写入 API；这份样式表供人工建元件样式或插件读取，交互逻辑需在 Axure 内重做。',
    },
    fontNormalization: {
      source: tokens.typography.fontFamily,
      primary: normalizeFontFamily(tokens.typography.fontFamily),
      fallback: 'system-ui, sans-serif',
      rule: '节点 tree.json 的 normalizedFont 已按同规则归一；找不到自定义字体时一律回退 system-ui，不联网拉字体。',
    },
  };
}

// ---------------------------------------------------------------- 浏览器采集

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.css': 'text/css', '.js': 'text/javascript',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon',
};

function extractScriptPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../assets/design-bundle-extract.js'),
    path.resolve(here, '../../src/assets/design-bundle-extract.js'),
    path.resolve(process.cwd(), 'server/src/assets/design-bundle-extract.js'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

/** 强制把所有相对路径解析到虚构的本地域名，由 route 从磁盘兑现 */
export function injectLocalBase(html: string): string {
  const cleaned = html.replace(/<base\b[^>]*>/gi, '');
  const tag = `<base href="${LOCAL_ORIGIN}/">`;
  if (/<head(\s[^>]*)?>/i.test(cleaned)) {
    return cleaned.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${tag}`);
  }
  return `${tag}\n${cleaned}`;
}

interface ExtractScriptResult {
  title: string;
  viewport: { width: number; height: number };
  docSize: { width: number; height: number };
  nodeCount: number;
  truncated: boolean;
  fontFamilies: string[];
  externalResources: string[];
  nodes: BundleNode[];
}

export const playwrightCapture: DesignBundleCapture = {
  async capture({ html, pageDir: dir, viewport }) {
    // playwright 体积大、加载慢，只在真要导出时才加载
    const { chromium } = await import('playwright');
    let browser: Browser | undefined;
    const external: string[] = [];
    try {
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });

      await page.route('**/*', async (route) => {
        const raw = route.request().url();
        try {
          const url = new URL(raw);
          if (url.origin !== LOCAL_ORIGIN) {
            if (/^https?:$/.test(url.protocol) && external.indexOf(url.href) < 0) external.push(url.href);
            await route.abort();
            return;
          }
          let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
          // 通过 /api/pages/:id/view/ 打开的页面会用绝对路径引用资源
          const viewPrefix = /^api\/pages\/[^/]+\/view\/(.*)$/.exec(rel);
          if (viewPrefix) rel = viewPrefix[1];
          if (!rel) rel = 'index.html';
          const file = safeResolve(dir, rel);
          if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
            await route.fulfill({ status: 404, body: '' });
            return;
          }
          await route.fulfill({
            status: 200,
            body: fs.readFileSync(file),
            contentType: CONTENT_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
          });
        } catch {
          await route.abort();
        }
      });

      await page.setContent(injectLocalBase(html), { waitUntil: 'load', timeout: 15000 });
      const raw = (await page.evaluate(fs.readFileSync(extractScriptPath(), 'utf8'))) as ExtractScriptResult;
      const height = Math.min(Math.max(viewport.height, raw.docSize.height || viewport.height), MAX_CAPTURE_HEIGHT);
      const png = await page.screenshot({
        type: 'png',
        clip: { x: 0, y: 0, width: viewport.width, height },
      });

      const warnings: string[] = [];
      if (raw.truncated) warnings.push(`页面节点超过 2000 个，tree.json 只保留前 ${raw.nodeCount} 个`);
      if (height >= MAX_CAPTURE_HEIGHT) warnings.push(`页面高于 ${MAX_CAPTURE_HEIGHT}px，page.png 只截到该高度`);
      return {
        mode: 'browser',
        title: raw.title,
        viewport,
        docSize: raw.docSize,
        nodes: raw.nodes,
        fontFamilies: raw.fontFamilies,
        externalResources: [...new Set([...external, ...(raw.externalResources || [])])],
        warnings,
        png,
      };
    } finally {
      await browser?.close().catch(() => {});
    }
  },
};

// ---------------------------------------------------------------- 资源本地化

function safeExt(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

function extFromMime(mime: string): string {
  const map: Record<string, string> = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/webp': '.webp',
  };
  return map[mime.toLowerCase()] || '.png';
}

function writeAsset(bundleDir: string, buf: Buffer, ext: string): string {
  const filename = `${hashBuffer(buf)}${ext}`;
  fs.mkdirSync(path.join(bundleDir, 'assets'), { recursive: true });
  atomicWrite(path.join(bundleDir, 'assets', filename), buf);
  return `assets/${filename}`;
}

/**
 * 把节点里的图片引用收进 design-bundle/assets/：
 * 本机文件按内容哈希复制，data URI 解码落成文件，外链一律不下载但照样记进清单。
 */
export function localizeAssets(
  nodes: BundleNode[],
  pageDirPath: string,
  bundleDir: string,
): { assets: string[]; external: string[]; warnings: string[] } {
  const rewritten = new Map<string, string | null>();
  const assets = new Set<string>();
  const external: string[] = [];
  const warnings: string[] = [];

  const resolve = (src: string): string | null => {
    if (!src) return null;
    if (rewritten.has(src)) return rewritten.get(src) ?? null;

    let buf: Buffer | null = null;
    let ext = '';
    if (/^data:image\//i.test(src)) {
      const m = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/is.exec(src);
      if (m) {
        buf = Buffer.from(m[2], 'base64');
        ext = extFromMime(`image/${m[1]}`);
      }
    } else if (src.startsWith(LOCAL_ORIGIN)) {
      try {
        const url = new URL(src);
        let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        const viewPrefix = /^api\/pages\/[^/]+\/view\/(.*)$/.exec(rel);
        if (viewPrefix) rel = viewPrefix[1];
        const file = safeResolve(pageDirPath, rel);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) {
          buf = fs.readFileSync(file);
          ext = safeExt(file);
        }
      } catch {
        /* 路径越界或畸形 URL：当找不到处理 */
      }
    } else if (/^https?:\/\//i.test(src)) {
      if (external.indexOf(src) < 0) external.push(src);
      rewritten.set(src, null);
      return null;
    }

    if (!buf) {
      rewritten.set(src, null);
      return null;
    }
    const ref = writeAsset(bundleDir, buf, ext || '.png');
    rewritten.set(src, ref);
    assets.add(ref);
    return ref;
  };

  for (const node of nodes) {
    if (node.image?.src) {
      const ref = resolve(node.image.src);
      if (ref) node.image.src = ref;
      else if (/^https?:\/\//i.test(node.image.src)) node.image.external = true;
    }
    const bg = node.style?.backgroundImage;
    if (bg && bg !== 'none') {
      node.style.backgroundImage = bg.replace(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi, (whole, url: string) => {
        const ref = resolve(url);
        return ref ? `url(${ref})` : whole;
      });
    }
  }

  if (external.length) {
    warnings.push(`有 ${external.length} 个外链资源未下载（纯本地导出不联网），详见 tree.json 的 externalResources`);
  }
  return { assets: [...assets], external, warnings };
}

/** 给每个节点补归一字体；下游不用再猜系统字体名 */
export function normalizeNodeFonts(nodes: BundleNode[]): void {
  for (const node of nodes) {
    const family = node.style?.fontFamily;
    if (family) node.normalizedFont = normalizeFontFamily(family);
  }
}

// ---------------------------------------------------------------- SVG 结构图

function xml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 由节点树重建可编辑矢量结构图。
 * 注意：这是「按 bbox 画矩形 + 文本 + 图片」的结构重建，不是浏览器像素渲染；
 * 像素级对照请看 page.png。不会用 foreignObject 塞 HTML 假装是图。
 */
export function renderStructureSvg(tree: {
  title: string;
  viewport: { width: number; height: number };
  docSize: { width: number; height: number };
  nodes: BundleNode[];
}, tokens: DesignTokens): string {
  const width = Math.max(1, Math.round(tree.viewport.width));
  const height = Math.min(MAX_CAPTURE_HEIGHT, Math.round(Math.max(tree.viewport.height, tree.docSize.height)));
  const lines: string[] = [];
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  lines.push(`<title>${xml(tree.title || 'design bundle')}</title>`);
  lines.push(`<desc>由 design-bundle 节点树重建的结构图，坐标为浏览器实测 bbox；非像素级渲染。</desc>`);
  lines.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${xml(tokens.colors.bg)}"/>`);

  for (const node of tree.nodes) {
    if (!node.bbox || !node.visible) continue;
    const { x, y, width: w, height: h } = node.bbox;
    if (w <= 0 || h <= 0 || y > height) continue;
    const fill = node.colors?.backgroundColor;
    const stroke = node.colors?.borderColor;
    const radius = parseFloat(node.style?.borderRadius || '0') || 0;
    if (fill || (stroke && parseFloat(node.style?.borderTopWidth || '0') > 0)) {
      lines.push(
        `<rect data-node="${xml(node.id)}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" ` +
        `fill="${xml(fill || 'none')}" stroke="${xml(stroke || 'none')}" stroke-width="${stroke ? 1 : 0}"/>`,
      );
    }
    if (node.image?.src && !node.image.external && node.tag === 'img') {
      lines.push(`<image data-node="${xml(node.id)}" x="${x}" y="${y}" width="${w}" height="${h}" href="${xml(node.image.src)}"/>`);
    }
    if (node.text) {
      const size = parseFloat(node.style?.fontSize || '14') || 14;
      const weight = parseInt(node.style?.fontWeight || '400', 10) || 400;
      const family = node.normalizedFont || normalizeFontFamily(tokens.typography.fontFamily);
      const px = x + (parseFloat(node.style?.paddingLeft || '0') || 0);
      const py = y + Math.min(h, size + (parseFloat(node.style?.paddingTop || '0') || 0));
      lines.push(
        `<text data-node="${xml(node.id)}" x="${px}" y="${py}" fill="${xml(node.colors?.color || tokens.colors.text)}" ` +
        `font-family="${xml(family)}" font-size="${size}" font-weight="${weight}">${xml(node.text)}</text>`,
      );
    }
  }
  lines.push('</svg>');
  return lines.join('\n');
}

// ---------------------------------------------------------------- 导出

export function bundleDirFor(dataDir: string, projectId: string, pageId: string): string {
  return safeResolve(dataDir, 'projects', projectId, 'exports', 'design-bundle', pageId);
}

export function readBundleManifest(dataDir: string, pageId: string): BundleManifest | null {
  const page = getPage(pageId);
  if (!page) return null;
  return readJson<BundleManifest | null>(path.join(bundleDirFor(dataDir, page.project_id, pageId), 'manifest.json'), null);
}

function listFiles(dir: string, root: string): Array<{ path: string; bytes: number; kind: string }> {
  const out: Array<{ path: string; bytes: number; kind: string }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (entry.isDirectory()) {
      out.push(...listFiles(abs, root));
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    out.push({ path: rel, bytes: fs.statSync(abs).size, kind: ext.slice(1) || 'file' });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export async function exportDesignBundle(
  dataDir: string,
  pageId: string,
  options: ExportOptions = {},
): Promise<DesignBundleResult> {
  const page = getPage(pageId);
  if (!page) throw new Error(`页面不存在：${pageId}`);
  const version = options.version ?? page.current_version;
  const html = versionHtml(dataDir, pageId, version);
  const viewport = options.viewport ?? { width: DEFAULT_VIEWPORT.width, height: DEFAULT_VIEWPORT.height };
  const dir = pageDir(dataDir, pageId);
  const projectDir = pageProjectDir(dataDir, pageId);
  const bundleDir = bundleDirFor(dataDir, page.project_id, pageId);

  const capture = options.capture ?? playwrightCapture;
  const result = await capture.capture({ html, pageDir: dir, viewport });
  normalizeNodeFonts(result.nodes);

  // 先清干净再写，避免上一次导出的旧资源残留；只删这个页面自己的导出目录
  fs.rmSync(bundleDir, { recursive: true, force: true });
  fs.mkdirSync(bundleDir, { recursive: true });

  const localized = localizeAssets(result.nodes, dir, bundleDir);
  const tokenBundle = buildTokenBundle(projectDir);
  const externalResources = [...new Set([...result.externalResources, ...localized.external])];
  const tree = {
    schema: `${DESIGN_BUNDLE_SCHEMA}/tree`,
    mode: result.mode,
    title: result.title,
    viewport: result.viewport,
    docSize: result.docSize,
    nodeCount: result.nodes.length,
    fontFamilies: result.fontFamilies,
    externalResources,
    nodes: result.nodes,
  };
  const svg = renderStructureSvg(tree, tokenBundle.tokens);

  writeJson(path.join(bundleDir, 'tree.json'), tree);
  writeJson(path.join(bundleDir, 'tokens.json'), tokenBundle);
  atomicWrite(path.join(bundleDir, 'page.svg'), svg);
  if (result.png) atomicWrite(path.join(bundleDir, 'page.png'), result.png);

  const warnings = [
    ...result.warnings,
    ...localized.warnings,
    ...(tokenBundle.source.fallback ? [`令牌来源降级：${tokenBundle.source.fallback}`] : []),
    ...(!result.png ? ['浏览器未产出截图，page.png 缺失'] : []),
  ];
  const generatedAt = new Date().toISOString();
  const files = listFiles(bundleDir, bundleDir);
  const manifest: BundleManifest = {
    schema: DESIGN_BUNDLE_SCHEMA,
    pageId,
    projectId: page.project_id,
    pageName: page.name,
    version,
    generatedAt,
    mode: result.mode,
    source: {
      htmlFile: path.join(dir, 'versions', `v${version}`, 'index.html'),
      htmlSha256: crypto.createHash('sha256').update(html, 'utf8').digest('hex'),
    },
    viewport,
    counts: {
      nodes: result.nodes.length,
      images: result.nodes.filter((n) => !!n.image).length,
      assets: localized.assets.length,
      externalResources: externalResources.length,
    },
    files,
    filesNote: '清单只列数据产物，不含 manifest.json 自身（它无法记录自己的字节数）',
    formats: EXPORT_FORMATS,
    fidelity: EXPORT_FIDELITY,
    warnings,
  };
  writeJson(path.join(bundleDir, 'manifest.json'), manifest);

  return {
    ok: true,
    schema: manifest.schema,
    pageId,
    projectId: page.project_id,
    pageName: page.name,
    version,
    generatedAt,
    mode: result.mode,
    viewport,
    counts: manifest.counts,
    files: manifest.files,
    filesNote: manifest.filesNote,
    formats: EXPORT_FORMATS,
    warnings,
    dir: bundleDir,
    source: manifest.source,
  };
}

/** 把整个 design-bundle 目录打成 zip 供界面下载 */
export async function zipDesignBundle(dataDir: string, pageId: string, bundleDir: string): Promise<{ buffer: Buffer; name: string } | null> {
  const manifest = readBundleManifest(dataDir, pageId);
  if (!manifest || !fs.existsSync(bundleDir)) return null;
  const archiver = (await import('archiver')).default;
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolve());
    archive.on('error', reject);
    archive.directory(bundleDir, 'design-bundle');
    void archive.finalize();
  });
  const safeName = manifest.pageName.replace(/[\\/:*?"<>|]/g, '_');
  return { buffer: Buffer.concat(chunks), name: `${safeName}-design-bundle.zip` };
}

