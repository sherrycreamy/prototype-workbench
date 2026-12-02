import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { closeDb } from '../src/db/index.js';
import { ALL_TOOLS, findTool, listToolDefinitions, runTool } from '../src/mcp/index.js';
import { injectApi } from '../src/mcp/bridge.js';
import { findExternalScripts, guardHtml, guardPath } from '../src/mcp/guard.js';
import type { CallRecord, ToolContext } from '../src/mcp/types.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let ctx: ToolContext;
let calls: CallRecord[];

const HTML = (text: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${text}</title></head><body><h1>${text}</h1></body></html>`;

async function call(name: string, args: Record<string, unknown> = {}) {
  return runTool(name, args, ctx);
}

async function createProject(name = 'MCP 项目'): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  return (res.json() as { id: string }).id;
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m1-'));
  app = await buildApp({ dataDir: tmp });
  calls = [];
  ctx = {
    dataDir: tmp,
    api: injectApi((opts) => app.inject(opts as never)),
    record: (entry) => calls.push(entry),
  };
});

afterEach(async () => {
  await app.close();
  closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M1 工具清单', () => {
  it('注册 21 个工具，名称唯一，写操作标注正确', () => {
    // M9 加了 list_export_formats / export_design_bundle 两个设计包工具
    expect(ALL_TOOLS).toHaveLength(21);
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(21);
    expect(names).toContain('list_elements');
    expect(names).toContain('get_element');
    expect(names).toContain('list_export_formats');
    expect(names).toContain('export_design_bundle');
    expect(names).toContain('workbench_session');
    expect(names).toContain('resolve_comment');

    const writes = ALL_TOOLS.filter((t) => t.write).map((t) => t.name).sort();
    expect(writes).toEqual(
      [
        'add_page',
        'create_doc',
        'create_prototype',
        'create_style',
        'export_design_bundle',
        'resolve_comment',
        'revise_prototype',
        'update_doc',
      ].sort(),
    );

    // 每个工具都要有描述与合法 JSON Schema，否则客户端展示不出来
    for (const def of listToolDefinitions()) {
      expect(def.description.length).toBeGreaterThan(10);
      expect(def.inputSchema.type).toBe('object');
      expect(def.inputSchema.properties).toBeTypeOf('object');
    }
  });

  it('破坏性操作不通过 MCP 暴露', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    for (const forbidden of ['delete_project', 'delete_page', 'delete_version', 'restore_backup']) {
      expect(names).not.toContain(forbidden);
    }
  });
});

describe('M1 会话与读取工具', () => {
  it('workbench_session 一次给出目录、项目、默认风格与回写约定', async () => {
    await createProject('会话项目');
    const res = await call('workbench_session');
    expect(res.ok).toBe(true);
    const data = res.data as Record<string, unknown>;
    expect(data.dataDir).toBe(tmp);
    expect(data.protocolVersion).toBe(2);
    expect(data.projectCount).toBe(1);
    expect((data.projects as Array<{ name: string }>)[0].name).toBe('会话项目');
    expect((data.defaultStyle as { key: string }).key).toBe('achromatic-ledger');
    expect(data.writeBackPath).toContain('/prototypes/<pageId>/versions/vN/index.html');
    expect((data.conventions as string[]).length).toBeGreaterThanOrEqual(4);
  });

  it('list_projects 支持关键字，get_project 带出页面与风格卡', async () => {
    const pid = await createProject('搜索目标');
    await createProject('无关项目');
    await call('create_prototype', { projectId: pid, name: '首页', html: HTML('首页') });

    const filtered = await call('list_projects', { keyword: '搜索' });
    expect(filtered.ok).toBe(true);
    expect((filtered.data as { total: number }).total).toBe(1);

    const detail = await call('get_project', { projectId: pid });
    expect(detail.ok).toBe(true);
    const d = detail.data as { pages: Array<{ name: string; currentVersion: number }>; openComments: number };
    expect(d.pages).toHaveLength(1);
    expect(d.pages[0].currentVersion).toBe(1);
    expect(d.openComments).toBe(0);
  });

  it('get_prototype 返回当前 HTML、版本历史与设计约束', async () => {
    const pid = await createProject('原型项目');
    const created = await call('create_prototype', { projectId: pid, name: '详情页', html: HTML('详情') });
    const pageId = (created.data as { pageId: string }).pageId;

    const got = await call('get_prototype', { pageId });
    expect(got.ok).toBe(true);
    const data = got.data as {
      html: string;
      currentVersion: number;
      versions: Array<{ version: number }>;
      designConstraints: { note: string };
    };
    expect(data.html).toContain('<h1>详情</h1>');
    expect(data.currentVersion).toBe(1);
    expect(data.versions).toHaveLength(1);
    expect(data.designConstraints.note).toContain('DESIGN.md');

    // 只给 projectId 时取第一个页面
    const byProject = await call('get_prototype', { projectId: pid });
    expect((byProject.data as { pageId: string }).pageId).toBe(pageId);
  });
});

describe('M1 写入工具', () => {
  it('create_prototype 建 v1，revise_prototype 连续改两次版本号递增且旧版不动', async () => {
    const pid = await createProject();
    const created = await call('create_prototype', { projectId: pid, name: '列表页', html: HTML('v1') });
    expect(created.ok).toBe(true);
    const pageId = (created.data as { pageId: string }).pageId;

    const v2 = await call('revise_prototype', { pageId, html: HTML('v2'), note: '第二版', source: 'vitest' });
    const v3 = await call('revise_prototype', { pageId, html: HTML('v3'), note: '第三版' });
    expect((v2.data as { version: number }).version).toBe(2);
    expect((v3.data as { version: number }).version).toBe(3);

    const versions = await app.inject({ method: 'GET', url: `/api/pages/${pageId}/versions` });
    const list = versions.json() as { versions: Array<{ version_no: number }> };
    expect(list.versions.map((v) => v.version_no).sort()).toEqual([1, 2, 3]);

    // 旧版本文件仍保留原内容
    const v1 = await app.inject({ method: 'GET', url: `/api/pages/${pageId}/preview?v=1` });
    expect((v1.json() as { html: string }).html).toContain('<h1>v1</h1>');
    const cur = await app.inject({ method: 'GET', url: `/api/pages/${pageId}/preview` });
    expect((cur.json() as { html: string }).html).toContain('<h1>v3</h1>');
  });

  it('并发两次 revise_prototype 不产生重复版本号', async () => {
    const pid = await createProject();
    const created = await call('create_prototype', { projectId: pid, name: '并发页', html: HTML('base') });
    const pageId = (created.data as { pageId: string }).pageId;

    const results = await Promise.all([
      call('revise_prototype', { pageId, html: HTML('并发A') }),
      call('revise_prototype', { pageId, html: HTML('并发B') }),
    ]);
    expect(results.every((r) => r.ok)).toBe(true);
    const nums = results.map((r) => (r.data as { version: number }).version).sort();
    expect(nums).toEqual([2, 3]);
  });

  it('add_page 给已有项目补一页', async () => {
    const pid = await createProject();
    await call('create_prototype', { projectId: pid, name: '第一页', html: HTML('一') });
    const added = await call('add_page', { projectId: pid, name: '第二页', html: HTML('二') });
    expect(added.ok).toBe(true);
    const pages = await app.inject({ method: 'GET', url: `/api/projects/${pid}/pages` });
    expect((pages.json() as { pages: unknown[] }).pages).toHaveLength(2);
  });

  it('create_style 可从 tokens 建卡并落双文件；get_style 读得到 DESIGN.md', async () => {
    const pid = await createProject();
    const created = await call('create_style', {
      projectId: pid,
      name: '深色尝试',
      tokens: { colors: { bg: '#101014', surface: '#1b1b22', text: '#f5f5f7', accent: '#6ea8ff' } },
    });
    expect(created.ok).toBe(true);
    const styleId = (created.data as { id: string }).id;

    const dir = path.join(tmp, 'projects', pid, 'styles', styleId);
    expect(fs.existsSync(path.join(dir, 'DESIGN.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'dom-tokens.json'))).toBe(true);

    const got = await call('get_style', { styleId });
    const data = got.data as { designMd: string; tokens: { colors: { bg: string } } };
    expect(data.designMd).toContain('## 颜色');
    expect(data.tokens.colors.bg).toBe('#101014');
  });

  it('get_style 支持 builtin:<key>', async () => {
    const got = await call('get_style', { styleId: 'builtin:achromatic-ledger' });
    expect(got.ok).toBe(true);
    const data = got.data as { builtin: boolean; designMd: string };
    expect(data.builtin).toBe(true);
    expect(data.designMd).toContain('#141414');
  });

  it('create_doc / update_doc / get_doc / list_docs 串起来可用', async () => {
    const pid = await createProject();
    const created = await call('create_doc', { projectId: pid, title: '需求 A' });
    const docId = (created.data as { docId: string }).docId;

    const updated = await call('update_doc', { docId, markdown: '# 需求 A\n\n正文第一版' });
    expect(updated.ok).toBe(true);
    expect((updated.data as { version: number }).version).toBeGreaterThanOrEqual(1);

    const got = await call('get_doc', { docId });
    expect((got.data as { markdown: string }).markdown).toContain('正文第一版');
    expect((got.data as { filePath: string }).filePath).toContain(`${docId}.md`);

    const list = await call('list_docs', { projectId: pid });
    expect((list.data as { total: number }).total).toBe(1);
  });
});

describe('M1 评论工具闭环', () => {
  it('list_comments 读 open，resolve_comment 后状态落盘并出现在 resolved 列表', async () => {
    const pid = await createProject();
    const created = await call('create_prototype', { projectId: pid, name: '带评论页', html: HTML('评论目标') });
    const pageId = (created.data as { pageId: string }).pageId;

    const res = await app.inject({
      method: 'POST',
      url: `/api/pages/${pageId}/comments`,
      payload: { selector: 'body > h1', text: '标题太大，缩小一档', rect: { x: 0, y: 0, w: 10, h: 10 } },
    });
    expect(res.statusCode).toBe(200);
    const commentId = (res.json() as { id: string }).id;

    const open = await call('list_comments', { projectId: pid });
    expect((open.data as { total: number }).total).toBe(1);

    const resolved = await call('resolve_comment', { commentId, resolvedVersion: 2 });
    expect(resolved.ok).toBe(true);

    const stillOpen = await call('list_comments', { projectId: pid });
    expect((stillOpen.data as { total: number }).total).toBe(0);
    const done = await call('list_comments', { projectId: pid, status: 'resolved' });
    expect((done.data as { total: number }).total).toBe(1);

    // comments.json 为唯一事实来源
    const file = JSON.parse(
      fs.readFileSync(
        path.join(tmp, 'projects', pid, 'prototypes', pageId, 'comments.json'),
        'utf8',
      ),
    ) as { items: Array<{ id: string; status: string }> };
    expect(file.items.find((c) => c.id === commentId)?.status).toBe('resolved');

    // 未知评论给出可读错误
    const bad = await call('resolve_comment', { commentId: 'nope' });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('评论不存在');
  });
});

describe('M1 守卫', () => {
  it('越界路径被拒，目录内路径放行', () => {
    expect(() => guardPath(tmp, path.join(tmp, 'projects', 'x'))).not.toThrow();
    expect(() => guardPath(tmp, '/etc/passwd')).toThrow(/越界/);
    expect(() => guardPath(tmp, '../../etc/passwd')).toThrow(/越界/);
  });

  it('超限与非法 HTML 被拒，且不在磁盘留下半个版本', async () => {
    const pid = await createProject();
    const created = await call('create_prototype', { projectId: pid, name: '守卫页', html: HTML('ok') });
    const pageId = (created.data as { pageId: string }).pageId;

    const noClose = await call('revise_prototype', { pageId, html: '<html><body>缺闭合' });
    expect(noClose.ok).toBe(false);
    expect(noClose.error).toContain('</html>');

    const huge = await call('revise_prototype', { pageId, html: `<html>${'x'.repeat(10 * 1024 * 1024 + 10)}</html>` });
    expect(huge.ok).toBe(false);
    expect(huge.error).toContain('10MB');

    const external = await call('revise_prototype', {
      pageId,
      html: '<html><head><script src="https://cdn.example.com/a.js"></script></head><body>x</body></html>',
    });
    expect(external.ok).toBe(false);
    expect(external.error).toContain('外域脚本');

    // 三次拒绝之后，版本仍只有 1，且没有 .tmp 残留
    const versions = await app.inject({ method: 'GET', url: `/api/pages/${pageId}/versions` });
    expect((versions.json() as { versions: unknown[] }).versions).toHaveLength(1);
    const versionsDir = fs.readdirSync(path.join(tmp, 'projects', pid, 'prototypes', pageId, 'versions'));
    expect(versionsDir.filter((n) => n.startsWith('.tmp'))).toHaveLength(0);
  });

  it('localhost 脚本不算外域，外域才算', () => {
    expect(findExternalScripts('<script src="http://127.0.0.1:4321/a.js"></script>')).toHaveLength(0);
    expect(findExternalScripts('<script src="./local.js"></script>')).toHaveLength(0);
    expect(findExternalScripts('<script src="//cdn.foo.com/a.js"></script>')).toHaveLength(1);
    expect(() => guardHtml('')).toThrow(/不能为空/);
  });

  it('缺少必填参数与未知工具都返回可读错误', async () => {
    const missing = await call('create_prototype', { projectId: 'x', html: HTML('a') });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('页面名');

    const unknown = await call('delete_everything');
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain('未知工具');

    const noTarget = await call('get_prototype', {});
    expect(noTarget.ok).toBe(false);
    expect(noTarget.error).toContain('projectId 或 pageId');
  });

  it('页面不存在时错误信息可读，不抛堆栈', async () => {
    const res = await call('revise_prototype', { pageId: 'no-such-page', html: HTML('x') });
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
    expect(res.error).not.toContain('at Object');
  });
});

describe('M1 调用日志', () => {
  it('每次调用记一行，成功失败都记，且不含 HTML 正文', async () => {
    const pid = await createProject();
    await call('create_prototype', { projectId: pid, name: '日志页', html: HTML('日志') });
    await call('revise_prototype', { pageId: 'missing', html: HTML('x') });

    expect(calls).toHaveLength(2);
    expect(calls[0].ok).toBe(true);
    expect(calls[1].ok).toBe(false);
    for (const c of calls) {
      expect(c.argsDigest).not.toContain('<html');
      expect(c.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('recordCall 落 mcp.log，只写摘要', async () => {
    const { recordCall } = await import('../src/mcp/log.js');
    recordCall(tmp, {
      tool: 'revise_prototype',
      argsDigest: 'pageId=p1 html=<1200字符>',
      ok: true,
      durationMs: 12,
    });
    const log = fs.readFileSync(path.join(tmp, 'logs', 'mcp.log'), 'utf8');
    expect(log).toContain('revise_prototype');
    expect(log).toContain('<1200字符>');
    expect(log).not.toContain('<html');
  });
});

describe('M1 服务不可达', () => {
  it('端口不通时给出「工作台未启动」而不是超时挂死', async () => {
    const { createBridge } = await import('../src/mcp/bridge.js');
    const api = await createBridge({ port: 1, autoLaunch: false });
    const err = await api.request('GET', '/api/health').catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('无法连接工作台服务');
  });

  it('工具在 API 报错时返回业务错误而非抛异常', async () => {
    const res = await runTool(
      'get_project',
      { projectId: 'not-exist' },
      { dataDir: tmp, api: injectApi((o) => app.inject(o as never)) },
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('项目不存在');
  });
});

describe('M1 工具定义与 handler 一致', () => {
  it('每个工具都能被 findTool 找到并执行到参数校验阶段', async () => {
    const pid = await createProject();
    for (const tool of ALL_TOOLS) {
      expect(findTool(tool.name)).toBe(tool);
      const res = await runTool(tool.name, { projectId: pid }, ctx);
      expect(typeof res.ok).toBe('boolean');
      // 参数不全时必须报错，不能崩
      if (!res.ok) expect(res.error?.length).toBeGreaterThan(0);
    }
  });
});

describe('M1 设计元素工具', () => {
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  async function seed(pid: string) {
    await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/assets`,
      payload: { type: 'html', title: '价格卡片', html: HTML('价格卡片'), tags: ['卡片'] },
    });
    await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/assets`,
      payload: { type: 'image', title: '配色参考', imageBase64: PNG, tags: ['配色'] },
    });
    await app.inject({
      method: 'POST',
      url: `/api/projects/${pid}/assets`,
      payload: { type: 'url', title: '参考站点', source_url: 'https://example.com', tags: ['配色', '参考'] },
    });
  }

  it('list_elements 只给摘要，并按类型与标签过滤', async () => {
    const pid = await createProject();
    await seed(pid);

    const all = await call('list_elements', { projectId: pid });
    expect(all.ok).toBe(true);
    const data = all.data as { total: number; elements: Array<Record<string, unknown>> };
    expect(data.total).toBe(3);
    // 摘要里不能出现正文，否则一次列表就把上下文塞满
    for (const el of data.elements) expect(el.html).toBeUndefined();
    expect(data.elements.some((el) => el.hasHtml === true)).toBe(true);
    expect(data.elements.some((el) => typeof el.filePath === 'string')).toBe(true);

    const onlyImage = await call('list_elements', { projectId: pid, type: 'image' });
    expect((onlyImage.data as { total: number }).total).toBe(1);

    const byTag = await call('list_elements', { projectId: pid, tag: '配色' });
    expect((byTag.data as { total: number }).total).toBe(2);

    // 不传项目 ID 必须报错，不能把所有项目的素材混着返回
    const noPid = await call('list_elements', {});
    expect(noPid.ok).toBe(false);
  });

  it('get_element 取正文：HTML 给源码，图片给本地路径', async () => {
    const pid = await createProject();
    await seed(pid);
    const list = await call('list_elements', { projectId: pid });
    const elements = (list.data as { elements: Array<{ id: string; type: string }> }).elements;

    const html = elements.find((el) => el.type === 'html')!;
    const htmlRes = await call('get_element', { elementId: html.id });
    expect(htmlRes.ok).toBe(true);
    expect(String((htmlRes.data as { html?: string }).html)).toContain('价格卡片');

    const image = elements.find((el) => el.type === 'image')!;
    const imgRes = await call('get_element', { elementId: image.id });
    const imgPath = (imgRes.data as { filePath?: string }).filePath;
    expect(imgPath).toBeTruthy();
    expect(fs.existsSync(imgPath!)).toBe(true);

    const missing = await call('get_element', { elementId: 'not-exist' });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain('素材不存在');
  });
});
