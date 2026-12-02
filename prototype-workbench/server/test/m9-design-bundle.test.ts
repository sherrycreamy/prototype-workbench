import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_TOKENS, tokensToJson, tokensToMarkdown } from '@workbench/shared';
import { buildApp } from '../src/app.js';
import {
  EXPORT_FIDELITY,
  EXPORT_FORMATS,
  buildTokenBundle,
  bundleDirFor,
  exportDesignBundle,
  injectLocalBase,
  localizeAssets,
  normalizeFontFamily,
  normalizeNodeFonts,
  playwrightCapture,
  readBundleManifest,
  renderStructureSvg,
  type BundleNode,
  type CaptureResult,
  type DesignBundleCapture,
} from '../src/services/designBundle.js';
import { getPage, pageDir, versionHtml } from '../src/services/pages.js';
import { defaultProjectTokens } from '../src/services/builtinStyles.js';
import { runTool, ALL_TOOLS } from '../src/mcp/index.js';
import { injectApi } from '../src/mcp/bridge.js';
import type { ToolContext } from '../src/mcp/types.js';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);
const DATA_URI = `data:image/png;base64,${PNG_1X1.toString('base64')}`;

const FIXTURE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>导出样例 &amp; 测试</title><style>
body{background:#f7f8fa;color:#141414;font-family:-apple-system,"PingFang SC",sans-serif;font-size:16px}
.card{background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:16px}
</style></head><body>
<h1 id="title">Hello &amp; "World"</h1>
<div class="card"><p>正文内容</p><img src="./assets/dot.png" alt="点"><img src="${DATA_URI}" alt="内嵌"></div>
<img src="https://example.invalid/remote.png" alt="外链">
</body></html>`;

let root: string;
let dataDir: string;
let app: FastifyInstance;
let projectId: string;
let pageId: string;
let ctx: ToolContext;

function fixtureDir(): string {
  return pageDir(dataDir, pageId);
}

function fakeNodes(): BundleNode[] {
  return [
    {
      id: 'n0', parentId: null, depth: 0, tag: 'body', selector: 'body',
      bbox: { x: 0, y: 0, width: 1200, height: 800 }, visible: true,
      text: null, label: null, attributes: {}, style: { fontFamily: '-apple-system, sans-serif', fontSize: '16px' },
      colors: { color: '#141414', backgroundColor: '#f7f8fa', borderColor: null }, image: null,
    },
    {
      id: 'n1', parentId: 'n0', depth: 1, tag: 'img', selector: 'body > img:nth-of-type(1)',
      bbox: { x: 10, y: 10, width: 20, height: 20 }, visible: true,
      text: null, label: '点', attributes: { alt: '点' }, style: {},
      colors: { color: null, backgroundColor: null, borderColor: null },
      image: { src: 'http://sd.local/assets/dot.png', kind: 'img' },
    },
    {
      id: 'n2', parentId: 'n0', depth: 1, tag: 'img', selector: 'body > img:nth-of-type(2)',
      bbox: { x: 40, y: 10, width: 20, height: 20 }, visible: true,
      text: null, label: '内嵌', attributes: {}, style: {},
      colors: { color: null, backgroundColor: null, borderColor: null },
      image: { src: DATA_URI, kind: 'img' },
    },
    {
      id: 'n3', parentId: 'n0', depth: 1, tag: 'img', selector: 'body > img:nth-of-type(3)',
      bbox: { x: 70, y: 10, width: 20, height: 20 }, visible: true,
      text: null, label: '外链', attributes: {}, style: {},
      colors: { color: null, backgroundColor: null, borderColor: null },
      image: { src: 'https://example.invalid/remote.png', kind: 'img' },
    },
  ];
}

function fakeCapture(overrides: Partial<CaptureResult> = {}): DesignBundleCapture {
  return {
    async capture() {
      return {
        mode: 'browser', title: '导出样例', viewport: { width: 1200, height: 800 },
        docSize: { width: 1200, height: 800 }, nodes: fakeNodes(),
        fontFamilies: ['-apple-system, "PingFang SC", sans-serif'], externalResources: [],
        warnings: [], png: PNG_1X1, ...overrides,
      };
    },
  };
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-m9-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  app = await buildApp({ dataDir, logger: false, serveFrontend: false });
  const project = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '导出项目' } });
  projectId = project.json().id;
  const projectRoot = path.join(dataDir, 'projects', projectId);
  fs.writeFileSync(path.join(projectRoot, 'dom-tokens.json'), tokensToJson(DEFAULT_TOKENS));
  fs.writeFileSync(path.join(projectRoot, 'DESIGN.md'), tokensToMarkdown(DEFAULT_TOKENS));

  const page = await app.inject({
    method: 'POST', url: `/api/projects/${projectId}/pages`,
    payload: { name: '示例页', html: FIXTURE_HTML },
  });
  pageId = page.json().id;
  // 本地图片：ingestAssets 建页时找不到会保留原引用，这里补上文件供 route 兑现
  const assets = path.join(fixtureDir(), 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(assets, 'dot.png'), PNG_1X1);

  ctx = { dataDir, api: injectApi((opts) => app.inject(opts as never)) };
});

afterAll(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('M9 设计包：令牌映射与纯函数', () => {
  it('双文件齐全时映射出 Figma Variables / textStyles / Axure palette', () => {
    const projectRoot = path.join(dataDir, 'projects', projectId);
    const bundle = buildTokenBundle(projectRoot);
    expect(bundle.source).toEqual({ domTokens: true, designMd: true, fallback: null });
    expect(bundle.tokens.name).toBe(DEFAULT_TOKENS.name);

    const bg = bundle.figma.variables.find((v) => v.name === 'color/bg');
    expect(bg?.type).toBe('COLOR');
    expect(bg?.value).toBe(DEFAULT_TOKENS.colors.bg);
    expect(bg?.rgba?.a).toBe(1);
    expect(bg?.rgba?.r).toBeGreaterThanOrEqual(0);
    expect(bg?.rgba?.r).toBeLessThanOrEqual(1);
    expect(bundle.figma.variables.filter((v) => v.type === 'COLOR')).toHaveLength(Object.keys(DEFAULT_TOKENS.colors).length);
    expect(bundle.figma.variables.some((v) => v.name === 'type/size/16' && v.value === 16)).toBe(true);
    expect(bundle.figma.textStyles).toHaveLength(DEFAULT_TOKENS.typography.scale.length);
    const firstSize = DEFAULT_TOKENS.typography.scale[0];
    expect(bundle.figma.textStyles[0].fontSize).toBe(firstSize);
    expect(bundle.figma.textStyles[0].lineHeightPx).toBe(Math.round(firstSize * DEFAULT_TOKENS.typography.lineHeight.body));
    expect(bundle.axure.palette.map((p) => p.name)).toEqual(Object.keys(DEFAULT_TOKENS.colors));
    expect(bundle.axure.space).toEqual(DEFAULT_TOKENS.space);
    expect(bundle.fontNormalization.fallback).toBeTruthy();
  });

  it('dom-tokens.json 缺失时回退 DESIGN.md，并如实记在 source.fallback', () => {
    const dir = fs.mkdtempSync(path.join(root, 'tokens-md-'));
    fs.writeFileSync(path.join(dir, 'DESIGN.md'), tokensToMarkdown({ ...DEFAULT_TOKENS, name: '纸感风格' }));
    const bundle = buildTokenBundle(dir);
    expect(bundle.tokens.name).toBe('纸感风格');
    expect(bundle.source.domTokens).toBe(false);
    expect(bundle.source.designMd).toBe(true);
    expect(bundle.source.fallback).toContain('DESIGN.md');
  });

  it('两个文件都没有时用默认 token，且明确标记降级', () => {
    const dir = fs.mkdtempSync(path.join(root, 'tokens-empty-'));
    const bundle = buildTokenBundle(dir);
    // 未套用风格时用的是工作台的项目默认风格，不是协议层的兜底默认
    expect(bundle.tokens.colors.bg).toBe(defaultProjectTokens().colors.bg);
    expect(bundle.source.fallback).toContain('默认 token');
  });

  it('dom-tokens.json 损坏时不抛错，回退 DESIGN.md 并说明原因', () => {
    const dir = fs.mkdtempSync(path.join(root, 'tokens-broken-'));
    fs.writeFileSync(path.join(dir, 'dom-tokens.json'), '{ not json');
    fs.writeFileSync(path.join(dir, 'DESIGN.md'), tokensToMarkdown(DEFAULT_TOKENS));
    const bundle = buildTokenBundle(dir);
    expect(bundle.source.fallback).toContain('解析失败');
    expect(bundle.source.fallback).toContain('DESIGN.md');
    expect(bundle.tokens.colors.bg).toBe(DEFAULT_TOKENS.colors.bg);
  });

  it('字体归一：系统字体栈、中文栈、等宽各自收敛', () => {
    expect(normalizeFontFamily('-apple-system, "PingFang SC", sans-serif')).toBe('system-ui, sans-serif');
    expect(normalizeFontFamily('"PingFang SC", sans-serif')).toBe('PingFang SC, system-ui, sans-serif');
    expect(normalizeFontFamily('SFMono-Regular, monospace')).toBe('ui-monospace, monospace');
    expect(normalizeFontFamily('Georgia, serif')).toBe('Georgia, serif');
    const nodes = fakeNodes();
    normalizeNodeFonts(nodes);
    expect(nodes[0].normalizedFont).toBe('system-ui, sans-serif');
  });

  it('SVG 是节点重建的矢量图，文本做 XML 转义，不塞 HTML', () => {
    const svg = renderStructureSvg({
      title: 'a <b> & c',
      viewport: { width: 1200, height: 800 },
      docSize: { width: 1200, height: 900 },
      nodes: fakeNodes(),
    }, DEFAULT_TOKENS);
    expect(svg).toContain('viewBox="0 0 1200 900"');
    expect(svg).toContain('<rect');
    expect(svg).toContain('data-node="n0"');
    expect(svg).not.toContain('foreignObject');
    // 标题里的尖括号与 & 不能破坏 SVG 结构
    const titleLine = svg.split('\n').find((l) => l.includes('<title>'));
    expect(titleLine).toContain('a &lt;b&gt; &amp; c');
  });

  it('injectLocalBase 会替换已有 base，并把相对资源锁到本机虚构域', () => {
    const out = injectLocalBase('<html><head><base href="https://evil.invalid/"></head><body></body></html>');
    expect(out).not.toContain('evil.invalid');
    expect(out).toContain('<base href="http://sd.local/">');
    expect(injectLocalBase('<body>x</body>')).toMatch(/^<base href="http:\/\/sd\.local\/">/);
  });

  it('资源本地化：本机文件与 data URI 收进 assets，外链不下载但如实标记', () => {
    const dir = fixtureDir();
    const bundleDir = fs.mkdtempSync(path.join(root, 'localize-'));
    const nodes = fakeNodes();
    const result = localizeAssets(nodes, dir, bundleDir);
    // 本地文件与 data URI 是同一张 1x1 PNG，按内容哈希只落一份，这是预期去重
    expect(result.assets).toHaveLength(1);
    expect(result.external).toContain('https://example.invalid/remote.png');
    expect(result.warnings.join('')).toContain('未下载');
    expect(nodes[1].image?.src).toMatch(/^assets\/[0-9a-f]+\.png$/);
    expect(nodes[2].image?.src).toMatch(/^assets\//);
    expect(nodes[3].image?.external).toBe(true);
    for (const ref of result.assets) {
      expect(fs.existsSync(path.join(bundleDir, ref))).toBe(true);
    }
  });

  it('格式清单与保真度契约不夸大能力', () => {
    expect(EXPORT_FORMATS.map((f) => f.file)).toEqual(
      expect.arrayContaining(['tree.json', 'tokens.json', 'page.svg', 'page.png', 'assets/', 'manifest.json']),
    );
    expect(EXPORT_FIDELITY.unsupported.some((s) => s.includes('动态面板'))).toBe(true);
    expect(EXPORT_FIDELITY.note).toContain('.fig');
    expect(EXPORT_FIDELITY.note).toContain('.rp');
  });
});

describe('M9 设计包：真实浏览器采集', () => {
  it('实测 bbox / computedStyle / 截图 / 外链拦截，选择器与评论同规则', async () => {
    const result = await playwrightCapture.capture({
      html: FIXTURE_HTML, pageDir: fixtureDir(), viewport: { width: 1200, height: 800 },
    });
    expect(result.mode).toBe('browser');
    expect(result.title).toContain('导出样例');
    expect(result.nodes.length).toBeGreaterThan(3);
    const title = result.nodes.find((n) => n.selector === '#title');
    expect(title?.text).toBe('Hello & "World"');
    expect(title?.bbox?.width).toBeGreaterThan(0);
    expect(title?.colors.color).toBe('#141414');
    const card = result.nodes.find((n) => n.selector.includes('div.card'));
    expect(card?.colors.backgroundColor).toBe('#ffffff');
    expect(card?.style.borderRadius).toBe('8px');
    expect(result.png?.subarray(0, 4).toString('hex')).toBe('89504e47');
    expect(result.externalResources).toContain('https://example.invalid/remote.png');
    expect(result.fontFamilies.length).toBeGreaterThan(0);
  }, 30_000);
});

describe('M9 设计包：完整导出链路', () => {
  it('产物齐全、外链入清单、重复导出不留旧文件，且不产生新版本', async () => {
    const result = await exportDesignBundle(dataDir, pageId, { capture: fakeCapture() });
    const dir = result.dir;
    expect(result.ok).toBe(true);
    expect(result.mode).toBe('browser');
    expect(result.version).toBe(getPage(pageId)!.current_version);
    for (const file of ['tree.json', 'tokens.json', 'page.svg', 'page.png', 'manifest.json']) {
      expect(fs.existsSync(path.join(dir, file))).toBe(true);
    }
    expect(result.files.map((f) => f.path)).toEqual(expect.arrayContaining(['tree.json', 'tokens.json', 'page.svg', 'page.png']));
    // manifest 无法列出自身字节数，清单只列数据产物；文件本身当然存在
    expect(result.files.some((f) => f.path === 'manifest.json')).toBe(false);
    expect(result.counts.nodes).toBe(4);
    expect(result.counts.assets).toBe(1); // 两个同内容的图片按哈希去重
    expect(result.counts.externalResources).toBe(1);
    expect(result.warnings.join('')).toContain('外链资源未下载');

    const tree = JSON.parse(fs.readFileSync(path.join(dir, 'tree.json'), 'utf8'));
    expect(tree.schema).toContain('design-bundle/1/tree');
    expect(tree.nodes[0].normalizedFont).toBe('system-ui, sans-serif');
    expect(tree.nodes[1].image.src).toMatch(/^assets\//);
    expect(tree.externalResources).toContain('https://example.invalid/remote.png');
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(manifest.files.map((f: { path: string }) => f.path)).toEqual(result.files.map((f) => f.path));
    expect(manifest.filesNote).toContain('不含 manifest.json');
    expect(manifest.fidelity.note).toContain('.fig');
    expect(readBundleManifest(dataDir, pageId)?.pageId).toBe(pageId);

    // 不碰原型文件、不生成版本
    const versionsBefore = (await app.inject({ url: `/api/pages/${pageId}/versions` })).json().versions.length;
    const htmlBefore = fs.readFileSync(path.join(fixtureDir(), 'index.html'), 'utf8');
    fs.writeFileSync(path.join(dir, 'stale.txt'), '上次导出的残留');
    await exportDesignBundle(dataDir, pageId, { capture: fakeCapture() });
    expect(fs.existsSync(path.join(dir, 'stale.txt'))).toBe(false);
    expect((await app.inject({ url: `/api/pages/${pageId}/versions` })).json().versions.length).toBe(versionsBefore);
    expect(fs.readFileSync(path.join(fixtureDir(), 'index.html'), 'utf8')).toBe(htmlBefore);
  });

  it('指定历史版本导出时，manifest 指向那一版的 HTML 哈希', async () => {
    const v1Html = versionHtml(dataDir, pageId, 1);
    const created = await app.inject({
      method: 'POST', url: `/api/pages/${pageId}/versions`,
      payload: { html: `${FIXTURE_HTML}<p>v2 追加</p>`, source: 'manual' },
    });
    expect(created.json().version_no).toBe(2);
    const result = await exportDesignBundle(dataDir, pageId, { version: 1, capture: fakeCapture() });
    expect(result.version).toBe(1);
    const manifest = JSON.parse(fs.readFileSync(path.join(result.dir, 'manifest.json'), 'utf8'));
    expect(manifest.source.htmlFile).toContain('versions/v1/index.html');
    expect(manifest.source.htmlSha256).toHaveLength(64);
    expect(v1Html).toContain('Hello');
    expect(getPage(pageId)!.current_version).toBe(2);
  });

  it('静态采集（无截图）时不伪造 page.png，并在 warnings 说明', async () => {
    const result = await exportDesignBundle(dataDir, pageId, {
      capture: fakeCapture({ mode: 'static', png: null, warnings: ['静态解析，无实测 bbox'] }),
    });
    expect(result.mode).toBe('static');
    expect(fs.existsSync(path.join(result.dir, 'page.png'))).toBe(false);
    expect(result.files.some((f) => f.path === 'page.png')).toBe(false);
    expect(result.warnings.join('')).toContain('page.png 缺失');
    expect(result.warnings.join('')).toContain('静态解析');
  });

  it('页面不存在直接抛错，不留半个目录', async () => {
    await expect(exportDesignBundle(dataDir, 'not-a-page', { capture: fakeCapture() })).rejects.toThrow('页面不存在');
  });
});

describe('M9 设计包：HTTP 与 MCP', () => {
  it('GET /api/export/formats 给出格式、下游目标与保真度边界', async () => {
    const res = await app.inject({ url: '/api/export/formats' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.formats).toHaveLength(6);
    expect(body.targets.find((t: { id: string }) => t.id === 'figma-mcp').local).toBe(false);
    expect(body.fidelity.unsupported.some((s: string) => s.includes('Axure'))).toBe(true);
    expect(body.note).toContain('中间格式');
  });

  it('POST 导出 → GET 清单 → 读单个产物 → 下载 zip → 非法 version 拒绝', async () => {
    // 前面的用例已经导出过，这里显式清掉，才能验证「未导出」态
    fs.rmSync(bundleDirFor(dataDir, getPage(pageId)!.project_id, pageId), { recursive: true, force: true });
    const before = await app.inject({ url: `/api/pages/${pageId}/export` });
    expect(before.json().exists).toBe(false);

    const post = await app.inject({ method: 'POST', url: `/api/pages/${pageId}/export`, payload: { version: 1 } });
    expect(post.statusCode).toBe(200);
    const result = post.json();
    expect(result.mode).toBe('browser');
    expect(result.counts.nodes).toBeGreaterThan(3);
    expect(result.dir).toBe(bundleDirFor(dataDir, getPage(pageId)!.project_id, pageId));

    const after = await app.inject({ url: `/api/pages/${pageId}/export` });
    expect(after.json().exists).toBe(true);
    expect(after.json().manifest.version).toBe(1);

    const tree = await app.inject({ url: `/api/pages/${pageId}/export/file?name=tree.json` });
    expect(tree.statusCode).toBe(200);
    expect(tree.json().nodes.length).toBe(result.counts.nodes);
    const escaped = await app.inject({ url: `/api/pages/${pageId}/export/file?name=../index.html` });
    expect(escaped.statusCode).toBe(403);

    const zip = await app.inject({ url: `/api/pages/${pageId}/export/bundle` });
    expect(zip.statusCode).toBe(200);
    expect(zip.headers['content-type']).toContain('zip');
    expect(zip.rawPayload.subarray(0, 2).toString()).toBe('PK');

    const bad = await app.inject({ method: 'POST', url: `/api/pages/${pageId}/export`, payload: { version: 0 } });
    expect(bad.statusCode).toBe(400);
    const missing = await app.inject({ method: 'POST', url: '/api/pages/nope/export', payload: {} });
    expect(missing.statusCode).toBe(404);
  }, 30_000);

  it('MCP 两个新工具：list_export_formats 与 export_design_bundle', async () => {
    expect(ALL_TOOLS.map((t) => t.name)).toEqual(expect.arrayContaining(['list_export_formats', 'export_design_bundle']));
    const formats = await runTool('list_export_formats', {}, ctx);
    expect(formats.ok).toBe(true);
    expect((formats.data as { formats: unknown[] }).formats).toHaveLength(6);

    const exported = await runTool('export_design_bundle', { pageId, version: 1 }, ctx);
    expect(exported.ok).toBe(true);
    const data = exported.data as { dir: string; treeFile: string; tokensFile: string; downloadUrl: string; version: number };
    expect(data.version).toBe(1);
    expect(fs.existsSync(data.treeFile)).toBe(true);
    expect(fs.existsSync(data.tokensFile)).toBe(true);
    expect(data.downloadUrl).toContain('/export/bundle');
    expect(fs.readFileSync(data.treeFile, 'utf8')).toContain('nodes');
  }, 30_000);
});
