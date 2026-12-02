import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';

let root: string;
let dataDir: string;
let app: FastifyInstance;
let projectId: string;
let pageId: string;

async function addComment(selector: string, text: string, version = 1) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/pages/${pageId}/comments`,
    payload: { selector, text, rect: { x: 10, y: 20, w: 100, h: 30 }, version },
  });
  return res.json();
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-m3-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  app = await buildApp({ dataDir, logger: false, serveFrontend: false, host: '127.0.0.1', port: 4398 });

  const project = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '评论项目' } });
  projectId = project.json().id;
  const page = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/pages`,
    payload: {
      name: '结算页',
      html: '<!doctype html><html><body><h1 id="title">确认订单</h1><button class="primary">提交</button></body></html>',
    },
  });
  pageId = page.json().id;
});

afterAll(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('M3 元素评论', () => {
  it('新增评论写进 comments.json，并出现在 open 列表里', async () => {
    const created = await addComment('#title', '标题太重了');
    expect(created.id).toBeTruthy();
    expect(created.status).toBe('open');
    expect(created.selector).toBe('#title');

    const file = path.join(dataDir, 'projects', projectId, 'prototypes', pageId, 'comments.json');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].text).toBe('标题太重了');
    expect(parsed.items[0].status).toBe('open');

    const list = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}` });
    expect(list.json().comments).toHaveLength(1);
  });

  it('选择器或内容为空时拒绝', async () => {
    const a = await app.inject({
      method: 'POST', url: `/api/pages/${pageId}/comments`, payload: { selector: '', text: 'x' },
    });
    expect(a.json().error).toContain('选择器');
    const b = await app.inject({
      method: 'POST', url: `/api/pages/${pageId}/comments`, payload: { selector: '#title', text: '   ' },
    });
    expect(b.json().error).toContain('内容');
  });

  it('标记已处理后状态变化，且能按状态过滤', async () => {
    const created = await addComment('.primary', '按钮太小');

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/comments/${created.id}`,
      payload: { status: 'resolved', resolved_by: 'human' },
    });
    expect(patched.json().status).toBe('resolved');
    expect(patched.json().resolvedAt).toBeTruthy();

    const openOnly = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}` });
    expect(openOnly.json().comments.every((c: { status: string }) => c.status === 'open')).toBe(true);
    expect(openOnly.json().comments).toHaveLength(1);

    const all = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}&status=all` });
    expect(all.json().comments).toHaveLength(2);
  });

  it('版本变化后，元素找不到的评论转为 stale', async () => {
    const current = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}&status=all` });
    const open = current.json().comments.filter((c: { status: string }) => c.status === 'open');
    expect(open).toHaveLength(1);

    // 新加一条挂在按钮上的评论，再模拟换版后按钮节点已经不存在
    await addComment('button.primary', '这个按钮要跟着换');

    const res = await app.inject({
      method: 'POST',
      url: `/api/pages/${pageId}/comments/validate`,
      payload: { selectors: ['#title'] },
    });
    expect(res.json().ok).toBe(true);
    expect(res.json().staleCount).toBe(1);

    const after = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}&status=stale` });
    expect(after.json().comments).toHaveLength(1);
    expect(after.json().comments[0].selector).toBe('button.primary');
  });

  it('删除是软删除：文件里留 status=deleted，open 列表不再出现', async () => {
    const all = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}&status=all` });
    const target = all.json().comments.find((c: { selector: string }) => c.selector === '#title');

    const del = await app.inject({ method: 'DELETE', url: `/api/comments/${target.id}` });
    expect(del.json().ok).toBe(true);

    const file = path.join(dataDir, 'projects', projectId, 'prototypes', pageId, 'comments.json');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const stored = parsed.items.find((c: { id: string }) => c.id === target.id);
    expect(stored.status).toBe('deleted');

    const open = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}` });
    expect(open.json().comments.some((c: { id: string }) => c.id === target.id)).toBe(false);
  });

  it('项目维度的待处理评论数进统计', async () => {
    await addComment('#title', '再来一条');
    const projects = await app.inject({ method: 'GET', url: '/api/projects' });
    const p = projects.json().projects.find((x: { id: string }) => x.id === projectId);
    expect(p.open_comment_count).toBe(1);
  });

  it('评论带上待处理评论时进入提示词', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/prompts/preview`,
      payload: { pageIds: [pageId], styleIds: [], requirement: '改一版', includeComments: true },
    });
    const prompt = res.json().prompt as string;
    expect(prompt).toContain('## 待处理的元素评论');
    expect(prompt).toContain('元素 `#title`');
    expect(prompt).toContain('再来一条');

    const without = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/prompts/preview`,
      payload: { pageIds: [pageId], styleIds: [], requirement: '改一版' },
    });
    expect(without.json().prompt).not.toContain('待处理的元素评论');
  });

  it('评论处理后，来自它的待办自动完成', async () => {
    const created = await addComment('#title', '按钮位置要调');
    const todo = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/todos`,
      payload: { title: '处理按钮位置', targetType: 'comment', targetId: created.id },
    });
    expect(todo.json().done).toBe(0);

    await app.inject({
      method: 'PATCH', url: `/api/comments/${created.id}`, payload: { status: 'resolved', resolved_by: 'human' },
    });

    const list = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/todos` });
    const after = list.json().todos.find((t: { id: string }) => t.id === todo.json().id);
    expect(after.done).toBe(1);
  });

  it('预览 HTML 会注入评论覆盖层，且原文件不被改动', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/pages/${pageId}/preview` });
    expect(res.json().html).toContain('data-wb-injected="1"');
    expect(res.json().html).toContain('/api/preview/overlay.js');

    const overlay = await app.inject({ method: 'GET', url: '/api/preview/overlay.js' });
    expect(overlay.statusCode).toBe(200);
    expect(overlay.headers['content-type']).toContain('javascript');
    expect(overlay.body).toContain('__workbenchOverlay');

    const onDisk = fs.readFileSync(
      path.join(dataDir, 'projects', projectId, 'prototypes', pageId, 'index.html'),
      'utf8',
    );
    expect(onDisk).not.toContain('data-wb-injected');
  });

  it('MCP 能读到评论并标记解决', async () => {
    const { runTool, ALL_TOOLS } = await import('../src/mcp/index.js');
    const { injectApi } = await import('../src/mcp/bridge.js');
    const api = injectApi((opts) => app.inject({ method: opts.method as 'GET', url: opts.url, payload: opts.payload as never }));
    const ctx = { dataDir, api };

    const created = await addComment('h1', 'MCP 要能读到这条');

    const listed = await runTool('list_comments', { pageId }, ctx);
    const data = listed.data as { comments: { id: string; text: string }[] };
    expect(data.comments.some((c) => c.id === created.id)).toBe(true);

    const resolved = await runTool('resolve_comment', { commentId: created.id, resolvedBy: 'agent' }, ctx);
    expect(resolved.ok).toBe(true);

    const after = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}&status=all` });
    const row = after.json().comments.find((c: { id: string }) => c.id === created.id);
    expect(row.status).toBe('resolved');
    // M9 新增了 2 个设计包导出工具，注册表总数随之变成 21
    expect(ALL_TOOLS).toHaveLength(21);
  });

  it('元素重新命中时 stale 可自愈恢复成 open，已处理/已删除的不会被改回', async () => {
    const created = await addComment('#title', '误判后要能恢复');

    // 模拟一次误判：拿空集合校验，把 open 批量标成 stale
    const marked = await app.inject({
      method: 'POST',
      url: `/api/pages/${pageId}/comments/validate`,
      payload: { selectors: [] },
    });
    expect(marked.json().staleCount).toBeGreaterThan(0);
    const staleNow = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}&status=stale` });
    expect(staleNow.json().comments.some((c: { id: string }) => c.id === created.id)).toBe(true);

    // 元素其实还在：下一次完整命中结果必须把它恢复成 open
    const restored = await app.inject({
      method: 'POST',
      url: `/api/pages/${pageId}/comments/validate`,
      payload: { selectors: ['#title'] },
    });
    expect(restored.json().ok).toBe(true);
    expect(restored.json().restoredCount).toBeGreaterThan(0);

    const all = await app.inject({ method: 'GET', url: `/api/comments?pageId=${pageId}&status=all` });
    const rows = all.json().comments as { id: string; status: string }[];
    expect(rows.find((c) => c.id === created.id)?.status).toBe('open');
    expect(rows.some((c) => c.status === 'resolved')).toBe(true);
    expect(rows.some((c) => c.status === 'deleted')).toBe(true);

    // 幂等：状态没变化时不再重复写文件，也不会误触发界面刷新
    const again = await app.inject({
      method: 'POST',
      url: `/api/pages/${pageId}/comments/validate`,
      payload: { selectors: ['#title'] },
    });
    expect(again.json().staleCount).toBe(0);
    expect(again.json().restoredCount).toBe(0);
  });
});
