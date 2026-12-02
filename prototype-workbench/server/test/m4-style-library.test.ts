import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { validateTokens } from '@workbench/shared';
import { buildApp } from '../src/app.js';
import { BUILTIN_STYLES } from '../src/services/builtinStyles.js';
import { captureUrl, UrlCaptureError } from '../src/services/urlCapture.js';
import { diffStyles, readStyleState, saveStyleState } from '../src/services/styleFiles.js';
import { getStyleCard, styleFilePaths } from '../src/services/assets.js';

let root: string;
let dataDir: string;
let app: FastifyInstance;
let projectId: string;
let server: http.Server;
let base = '';

const FIXTURE_HTML = `<!doctype html><html><head><style>
body{background:#faf9f7;color:#1a1a1a;font-family:"Noto Serif SC",Georgia,serif;font-size:16px;line-height:1.7}
.card{padding:24px;border-radius:12px;margin-bottom:16px;background:#ffffff;border:1px solid #e7e2da}
h1{font-size:40px;font-weight:700}
button{background:#b4472a;color:#ffffff;border-radius:6px;padding:12px 20px}
.muted{color:#8a7f72;font-size:13px}
</style></head><body><h1>Serif 杂志</h1><div class="card">正文</div><button>提交</button></body></html>`;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-m4b-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  // 本地 fixture 站点，测试不碰外网
  server = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(FIXTURE_HTML);
      return;
    }
    if (req.url === '/forbidden') {
      res.writeHead(403, { 'content-type': 'text/html' });
      res.end('<h1>login required</h1>');
      return;
    }
    if (req.url === '/slow') {
      return; // 永不响应，用来撞超时
    }
    if (req.url === '/huge') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html><body>${'x'.repeat(4000)}</body></html>`);
      return;
    }
    res.writeHead(404).end('nope');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  app = await buildApp({ dataDir, logger: false, serveFrontend: false, host: '127.0.0.1', port: 4397 });
  const project = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '风格项目' } });
  projectId = project.json().id;
});

afterAll(async () => {
  await app.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
});

describe('M4 内置风格库', () => {
  it('12 套内置风格结构完整、取值合法', () => {
    expect(BUILTIN_STYLES).toHaveLength(12);
    expect(new Set(BUILTIN_STYLES.map((s) => s.key)).size).toBe(12);
    for (const item of BUILTIN_STYLES) {
      expect(validateTokens(item.tokens).errors).toEqual([]);
      for (const color of Object.values(item.tokens.colors)) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/);
      }
      expect(item.tokens.typography.scale.length).toBeGreaterThanOrEqual(3);
      for (const size of item.tokens.typography.scale) {
        expect(size).toBeGreaterThan(8);
        expect(size).toBeLessThan(120);
      }
      for (const weight of item.tokens.typography.weights) {
        expect(weight % 100).toBe(0);
        expect(weight).toBeGreaterThanOrEqual(100);
        expect(weight).toBeLessThanOrEqual(900);
      }
      expect(item.tokens.radius.card).toBeGreaterThanOrEqual(0);
      expect(item.tokens.radius.card).toBeLessThanOrEqual(999);
    }
  });

  it('内置库接口给出 12 套卡片与可访问的预览图', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/styles/builtin' });
    const styles = res.json().styles as { key: string; preview: string }[];
    expect(styles).toHaveLength(12);
    expect(styles[0].preview).toBe('/api/builtin-styles/achromatic-ledger/preview.png');
    const png = await app.inject({ method: 'GET', url: '/api/builtin-styles/achromatic-ledger/preview.png' });
    expect(png.statusCode).toBe(200);
    expect(png.headers['content-type']).toContain('image/png');
  });

  it('复制内置风格到项目后变成可编辑的卡，预览图一起带过来', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/from-builtin`,
      payload: { key: 'warm-paper' },
    });
    const card = res.json();
    expect(card.id).toBeTruthy();

    const paths = styleFilePaths(dataDir, projectId, card.id);
    expect(fs.existsSync(paths.designMd)).toBe(true);
    expect(fs.existsSync(paths.tokensJson)).toBe(true);
    expect(fs.existsSync(paths.preview)).toBe(true);

    const state = readStyleState(dataDir, projectId, card.id);
    expect(state.fromFile).toBe(true);
    expect(validateTokens(state.tokens).errors).toEqual([]);
  });
});

describe('M4 网址抓取风格', () => {
  it('抓取公开页面并归一化为合法 token', async () => {
    const result = await captureUrl(`${base}/page`);
    expect(result.bytes).toBeGreaterThan(100);
    expect(validateTokens(result.tokens).errors).toEqual([]);
    expect(result.tokens.typography.fontFamily).toContain('Noto Serif SC');
    const palette = Object.values(result.tokens.colors).map((c) => c.toLowerCase());
    expect(palette).toContain('#b4472a');
    expect(result.tokens.radius.card).toBeGreaterThan(0);
  });

  it('只接受 http/https', async () => {
    await expect(captureUrl('file:///etc/passwd')).rejects.toMatchObject({ code: 'invalid-url' });
    await expect(captureUrl('不是网址')).rejects.toMatchObject({ code: 'invalid-url' });
  });

  it('需要登录的页面给出明确提示', async () => {
    const err = await captureUrl(`${base}/forbidden`).catch((e: UrlCaptureError) => e);
    expect(err).toBeInstanceOf(UrlCaptureError);
    expect((err as UrlCaptureError).code).toBe('auth');
    expect((err as UrlCaptureError).hint).toContain('粘贴 HTML');
  });

  it('超时与体积超限分别报错', async () => {
    const timeout = await captureUrl(`${base}/slow`, { timeoutMs: 200 }).catch((e: UrlCaptureError) => e);
    expect((timeout as UrlCaptureError).code).toBe('timeout');

    const huge = await captureUrl(`${base}/huge`, { maxBytes: 1000 }).catch((e: UrlCaptureError) => e);
    expect((huge as UrlCaptureError).code).toBe('too-large');
  });

  it('通过接口抓取会建卡并生成预览图', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/capture`,
      payload: { url: `${base}/page`, name: '杂志风' },
    });
    const card = res.json();
    expect(card.id).toBeTruthy();
    expect(card.name).toBe('杂志风');
    expect(card.capture.colorCount).toBeGreaterThan(0);

    const preview = await app.inject({ method: 'GET', url: `/api/styles/${card.id}/preview` });
    expect(preview.statusCode).toBe(200);
    expect(preview.headers['content-type']).toContain('image/png');
  });

  it('抓取失败时接口返回可读原因与建议', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/capture`,
      payload: { url: `${base}/forbidden` },
    });
    const body = res.json();
    expect(body.error).toContain('拒绝');
    expect(body.code).toBe('auth');
    expect(body.hint).toContain('粘贴 HTML');
  });
});

describe('M4 风格卡文件同步、套用与对比', () => {
  it('保存 token 会写双文件，外部改文件后能重载回来', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/from-builtin`,
      payload: { key: 'dark-focus' },
    });
    const id = created.json().id as string;

    const state = readStyleState(dataDir, projectId, id);
    const edited = { ...state.tokens, name: '深色专注（改）', colors: { ...state.tokens.colors, accent: '#2f8f6f' } };
    saveStyleState(dataDir, projectId, id, edited);

    const paths = styleFilePaths(dataDir, projectId, id);
    const onDisk = JSON.parse(fs.readFileSync(paths.tokensJson, 'utf8'));
    expect(onDisk.colors.accent).toBe('#2f8f6f');
    expect(fs.readFileSync(paths.designMd, 'utf8')).toContain('深色专注（改）');

    const external = JSON.parse(fs.readFileSync(paths.tokensJson, 'utf8'));
    external.colors.accent = '#aa3366';
    fs.writeFileSync(paths.tokensJson, JSON.stringify(external, null, 2));

    const reloaded = await app.inject({ method: 'POST', url: `/api/styles/${id}/reload` });
    expect(reloaded.json().changed).toBe(true);
    expect(reloaded.json().tokens.colors.accent).toBe('#aa3366');
    expect(getStyleCard(id)?.colors).toContain('#aa3366');
  });

  it('套用到项目会写项目根的 DESIGN.md 与 dom-tokens.json', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/from-builtin`,
      payload: { key: 'terminal-green' },
    });
    const id = created.json().id as string;

    const applied = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/styles/${id}/apply` });
    expect(applied.json().ok).toBe(true);

    const rootDir = path.join(dataDir, 'projects', projectId);
    const design = fs.readFileSync(path.join(rootDir, 'DESIGN.md'), 'utf8');
    const tokens = JSON.parse(fs.readFileSync(path.join(rootDir, 'dom-tokens.json'), 'utf8'));
    expect(design).toContain('## 颜色');
    expect(design).toContain('终端绿');
    expect(validateTokens(tokens).errors).toEqual([]);

    const project = await app.inject({ method: 'GET', url: `/api/projects/${projectId}` });
    expect(project.json().style_id).toBe(id);
  });

  it('两张卡的差异只列出不同项', async () => {
    const a = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/styles/from-builtin`, payload: { key: 'big-type' } });
    const b = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/styles/from-builtin`, payload: { key: 'minimal-air' } });

    const res = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/styles/diff?a=${a.json().id}&b=${b.json().id}` });
    const rows = res.json().rows as { path: string; kind: string }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.kind === 'changed')).toBe(true);
    expect(rows.some((r) => r.path.startsWith('colors.'))).toBe(true);

    const left = readStyleState(dataDir, projectId, a.json().id).tokens;
    expect(diffStyles(left, left)).toEqual([]);
  });
});

describe('M4 风格混合', () => {
  async function card(key: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/from-builtin`,
      payload: { key },
    });
    return (res.json() as { id: string }).id;
  }

  it('按逐项取舍合成新卡，未选的项跟左边', async () => {
    const a = await card('achromatic-ledger');
    const b = await card('warm-paper');
    const diff = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/styles/diff?a=${a}&b=${b}`,
    });
    const rows = (diff.json() as { rows: Array<{ path: string; a: string; b: string }> }).rows;
    expect(rows.length).toBeGreaterThan(1);

    const rowsA = rows.filter((r) => r.path.startsWith('colors.')).slice(0, 2);
    const rowsB = rows.filter((r) => !r.path.startsWith('colors.')).slice(0, 1);
    const picks = Object.fromEntries([...rowsA, ...rowsB].map((r) => [r.path, 'b']));

    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/mix`,
      payload: { a, b, name: '混合卡', picks },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; styleId: string; styleName: string };
    expect(body.ok).toBe(true);
    expect(body.styleName).toBe('混合卡');

    const left = readStyleState(dataDir, projectId, a).tokens;
    const right = readStyleState(dataDir, projectId, b).tokens;
    const mixed = readStyleState(dataDir, projectId, body.styleId).tokens;

    // 取右边的项用右值，其余与左边一致；名称一定是新名字
    const get = (obj: Record<string, unknown>, p: string) =>
      p.split('.').reduce<unknown>((acc, k) => (acc as Record<string, unknown>)?.[k], obj);
    for (const r of rowsA) expect(String(get(mixed as never, r.path))).toBe(r.b);
    expect(mixed.name).toBe('混合卡');
    const untouched = rows.find((r) => !picks[r.path]);
    if (untouched) {
      expect(String(get(mixed as never, untouched.path))).toBe(String(get(left as never, untouched.path)));
    }
    expect(right.name).not.toBe(mixed.name);
  });

  it('两张相同的卡、缺失参数都拒绝', async () => {
    const a = await card('cool-slate');
    const same = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/mix`,
      payload: { a, b: a, picks: {} },
    });
    expect(same.statusCode).toBe(400);
    expect((same.json() as { error: string }).error).toContain('相同');

    const missing = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/mix`,
      payload: { a },
    });
    expect(missing.statusCode).toBe(400);

    const ghost = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/styles/mix`,
      payload: { a, b: 'not-exist', picks: {} },
    });
    expect(ghost.statusCode).toBe(404);
  });
});
