import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { getDb } from '../src/db/index.js';
import { buildPrompt, buildAgentInstruction } from '@workbench/shared';
import { rebuildSearchIndex, searchAll } from '../src/services/search.js';
import { isSelfWrite, markSelfWrite, resetSelfWrites } from '../src/services/selfWrites.js';
import { currentHtml, pageDir, saveVersion } from '../src/services/pages.js';

let root: string;
let dataDir: string;
let app: FastifyInstance;
let projectId: string;
let pageId: string;

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head>
<body><h1 id="title">结算页</h1><button class="primary">提交订单</button></body></html>`;

async function post(url: string, payload: unknown) {
  const res = await app.inject({ method: 'POST', url, payload: payload as never });
  return res.json();
}

function versionCount(id: string): number {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM prototype_versions WHERE page_id = ?').get(id) as {
    n: number;
  }).n;
}

async function waitFor(fn: () => boolean, timeoutMs = 6000, stepMs = 100): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return fn();
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-m5-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  // 同一个 dataDir 只能有一个 app：db 是模块级单例，第二个实例 close 会把连接关掉
  app = await buildApp({ dataDir, logger: false, serveFrontend: false, host: '127.0.0.1', port: 4398, watchFiles: true });
  // 防抖压到 600ms，测试不用等 3 秒
  await app.inject({ method: 'POST', url: '/api/settings/watch', payload: { enabled: true, debounceMs: 600 } });

  const project = (await post('/api/projects', { name: '提示词与搜索验收' })) as { id: string };
  projectId = project.id;
  const page = (await post(`/api/projects/${projectId}/pages`, { name: '结算页', html: PAGE_HTML })) as {
    id: string;
  };
  pageId = page.id;
});

afterAll(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('M5 提示词协议版', () => {
  it('包含项目路径、页面路径、DESIGN.md 路径、约束条款与按元素列出的评论', async () => {
    const card = (await post(`/api/projects/${projectId}/styles/from-builtin`, {
      key: 'achromatic-ledger',
    })) as { id: string };

    await post(`/api/pages/${pageId}/comments`, {
      selector: '#title',
      text: '标题离按钮太近',
      rect: { x: 0, y: 0, w: 0, h: 0 },
      version: 1,
    });

    const res = await post(`/api/projects/${projectId}/prompts/preview`, {
      pageIds: [pageId],
      styleIds: [card.id],
      requirement: '把提交按钮改成主色填充',
      includeComments: true,
    });

    const prompt = res.prompt as string;
    expect(prompt).toContain(path.join(dataDir, 'projects', projectId)); // 项目绝对路径
    expect(prompt).toContain(`/projects/${projectId}/prototypes/${pageId}/index.html`); // 页面绝对路径
    expect(prompt).toContain(path.join(dataDir, 'projects', projectId, 'DESIGN.md')); // DESIGN.md 路径
    expect(prompt).toContain(path.join(dataDir, 'projects', projectId, 'dom-tokens.json'));
    expect(prompt).toContain('把提交按钮改成主色填充');
    expect(prompt).toContain('`#title`'); // 评论按元素列出
    expect(prompt).toContain('标题离按钮太近');
    // 约束条款
    expect(prompt).toContain('输出完整 HTML');
    expect(prompt).toContain('不得新建目录或文件');
    expect(prompt).toContain('不得引入外部 CSS 框架');
    expect(prompt).toContain('不得改');
    // 风格卡的机读 token 仍在，Agent 不必自己解析 md
    expect(prompt).toMatch(/#[0-9a-f]{6}/);
  });

  it('同一输入产生同一份提示词（快照稳定）', async () => {
    const input = {
      projectName: '快照项目',
      projectPath: '/tmp/p/snap',
      designMdPath: '/tmp/p/snap/DESIGN.md',
      tokensPath: '/tmp/p/snap/dom-tokens.json',
      pages: [{ id: 'pg1', name: '首页', version: 3, absolutePath: '/tmp/p/snap/index.html' }],
      styles: [],
      requirement: '改按钮',
      comments: [{ pageName: '首页', selector: '#a', text: '这里留白太大' }],
    };
    expect(buildPrompt(input)).toBe(buildPrompt(input));
    expect(buildPrompt({ ...input, mode: 'legacy' })).toBe(buildPrompt({ ...input, mode: 'legacy' }));
  });

  it('旧版格式仍可切换（mode=legacy）', async () => {
    const res = await post(`/api/projects/${projectId}/prompts/preview`, {
      pageIds: [pageId],
      styleIds: [],
      requirement: '保持原样',
      mode: 'legacy',
    });
    expect(res.prompt).toContain('不要改变所在目录结构');
    expect(res.prompt).toContain('# 任务：修改本地 HTML 原型');
  });

  it('「让 Agent 直接做」的一句话在页面与需求齐了之后才 ready', () => {
    const missing = buildAgentInstruction({
      projectName: 'X',
      pages: [],
      requirement: '',
    });
    expect(missing.ready).toBe(false);
    expect(missing.text).toContain('先勾选');

    const ready = buildAgentInstruction({
      projectName: '结算改版',
      projectPath: '/tmp/p',
      designMdPath: '/tmp/p/DESIGN.md',
      pages: [{ id: 'pg1', name: '结算页', version: 4 }],
      requirement: '把提交按钮改成主色',
      commentCount: 2,
    });
    expect(ready.ready).toBe(true);
    expect(ready.text).toContain('结算页');
    expect(ready.text).toContain('把提交按钮改成主色');
    expect(ready.text).toContain('/tmp/p/DESIGN.md');
    expect(ready.text).toContain('resolve_comment');
    // 建议的工具名要真实存在
    const names = ready.tools.map((t) => t.name);
    expect(names).toContain('revise_prototype');
    expect(names).toContain('get_prototype');
  });
});

describe('M5 文件监听', () => {
  let watchProjectId: string;
  let watchPageId: string;

  beforeAll(async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: '监听验收' },
    });
    watchProjectId = res.json().id;
    const page = await app.inject({
      method: 'POST',
      url: `/api/projects/${watchProjectId}/pages`,
      payload: { name: '监听页', html: PAGE_HTML },
    });
    watchPageId = page.json().id;
  });

  it('连续 3 次外部写入只产生 1 个新版本', async () => {
    resetSelfWrites();
    const before = versionCount(watchPageId);
    const file = path.join(pageDir(dataDir, watchPageId), 'index.html');

    // 三次写入落在同一个防抖窗口里
    for (let i = 1; i <= 3; i += 1) {
      fs.writeFileSync(file, PAGE_HTML.replace('提交订单', `提交订单 ${i}`), 'utf8');
      await new Promise((r) => setTimeout(r, 80));
    }

    const grew = await waitFor(() => versionCount(watchPageId) > before, 8000);
    expect(grew).toBe(true);
    // 再等一个防抖周期，确认没有第二个版本冒出来
    await new Promise((r) => setTimeout(r, 1200));

    expect(versionCount(watchPageId) - before).toBe(1);
    const content = currentHtml(dataDir, watchPageId);
    expect(content).toContain('提交订单 3'); // 存的是最后一次的内容
  });

  it('自己写入不会触发额外版本（自写抑制）', async () => {
    resetSelfWrites();
    const before = versionCount(watchPageId);
    saveVersion(dataDir, watchPageId, PAGE_HTML.replace('提交订单', '程序写的'), 'manual', '接口存版');
    expect(versionCount(watchPageId)).toBe(before + 1);

    // 给监听器足够时间处理这次变更
    await new Promise((r) => setTimeout(r, 1800));
    expect(versionCount(watchPageId)).toBe(before + 1);
  });

  it('内容没变不会存版', async () => {
    const before = versionCount(watchPageId);
    const file = path.join(pageDir(dataDir, watchPageId), 'index.html');
    // 原样重写一遍
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8'), 'utf8');
    await new Promise((r) => setTimeout(r, 1800));
    expect(versionCount(watchPageId)).toBe(before);
  });

  it('关掉监听后外部改动不再自动存版', async () => {
    const off = await app.inject({
      method: 'POST',
      url: '/api/settings/watch',
      payload: { enabled: false },
    });
    expect(off.json().enabled).toBe(false);

    const before = versionCount(watchPageId);
    const file = path.join(pageDir(dataDir, watchPageId), 'index.html');
    fs.writeFileSync(file, PAGE_HTML.replace('提交订单', '关掉监听后改的'), 'utf8');
    await new Promise((r) => setTimeout(r, 1600));
    expect(versionCount(watchPageId)).toBe(before);
  });

  it('自写窗口只认自己写过的内容，且不跨页面', () => {
    resetSelfWrites();
    markSelfWrite('pg-x', '<html>a</html>');
    expect(isSelfWrite('pg-x', '<html>a</html>')).toBe(true);
    expect(isSelfWrite('pg-x', '<html>b</html>')).toBe(false);
    expect(isSelfWrite('pg-y', '<html>a</html>')).toBe(false);
  });
});

describe('M5 全局搜索', () => {
  beforeAll(() => {
    rebuildSearchIndex();
  });

  it('能搜到页面与项目，结果带跳转地址', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/search?q=%E7%BB%93%E7%AE%97' }); // 结算
    const body = res.json();
    expect(body.total).toBeGreaterThan(0);
    const kinds = body.groups.map((g: { kind: string }) => g.kind);
    expect(kinds).toContain('page');
    const pageGroup = body.groups.find((g: { kind: string }) => g.kind === 'page');
    const hit = pageGroup.items[0];
    expect(hit.title).toContain('结算');
    expect(hit.href).toBe(`/project/${projectId}/prototypes?page=${pageId}`);
  });

  it('两个字的中文也能命中（走 LIKE 兜底）', () => {
    const result = searchAll('结算');
    expect(result.strategy).toBe('like');
    expect(result.total).toBeGreaterThan(0);
  });

  it('三个字以上走 FTS', () => {
    const fts = searchAll('结算页');
    expect(fts.strategy).toBe('fts');
    expect(fts.total).toBeGreaterThan(0);

    const miss = searchAll('完全不存在的关键词xyz');
    expect(miss.total).toBe(0);
  });

  it('1000 条数据下查询在 200ms 内返回', () => {
    const db = getDb();
    const insert = db.prepare(
      `INSERT INTO prototype_pages (id, project_id, name, sort_order, current_version, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    );
    const ts = new Date().toISOString();
    db.transaction(() => {
      for (let i = 0; i < 1000; i += 1) {
        insert.run(`bulk${i}`, projectId, `批量页面 ${i} 号`, i, ts, ts);
      }
    })();
    rebuildSearchIndex();

    const started = performance.now();
    const result = searchAll('批量页面', 8);
    const took = performance.now() - started;

    expect(result.total).toBeGreaterThan(0);
    expect(took).toBeLessThan(200);

    // 清掉批量数据，别影响后面的断言
    db.transaction(() => {
      db.prepare("DELETE FROM prototype_pages WHERE id LIKE 'bulk%'").run();
    })();
    rebuildSearchIndex();
  });

  it('索引重建后搜索结果一致', () => {
    const first = searchAll('结算页');
    const firstIds = first.groups.flatMap((g) => g.items.map((i) => `${i.kind}:${i.id}`));

    const counts = rebuildSearchIndex();
    expect(counts.pages).toBeGreaterThan(0);

    const second = searchAll('结算页');
    const secondIds = second.groups.flatMap((g) => g.items.map((i) => `${i.kind}:${i.id}`));
    expect(secondIds).toEqual(firstIds);
  });
});
