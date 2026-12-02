import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let projectId: string;
let pageId: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m7-'));
  app = await buildApp({ dataDir: tmp, host: '127.0.0.1', port: 4321 });
  projectId = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '待办测试' } })).json().id;
  pageId = (await app.inject({ method: 'POST', url: `/api/projects/${projectId}/pages`, payload: { name: '登录页', html: '<html></html>' } })).json().id;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M7 今日计划', () => {
  it('新增待办可指向原型页面，标记完成、编辑、删除', async () => {
    const created = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/todos`,
      payload: { title: '改登录按钮', targetType: 'page', targetId: pageId, note: '主色填充' },
    })).json();
    expect(created).toMatchObject({ title: '改登录按钮', target_type: 'page', target_id: pageId, done: 0 });

    const done = (await app.inject({ method: 'PATCH', url: `/api/todos/${created.id}`, payload: { done: 1 } })).json();
    expect(done.done).toBe(1);

    const edited = (await app.inject({ method: 'PATCH', url: `/api/todos/${created.id}`, payload: { title: '改按钮颜色' } })).json();
    expect(edited.title).toBe('改按钮颜色');

    const list = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/todos` })).json().todos;
    expect(list).toHaveLength(1);
    expect(list[0].target_id).toBe(pageId);

    await app.inject({ method: 'DELETE', url: `/api/todos/${created.id}` });
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/todos` })).json().todos).toHaveLength(0);
  });

  it('待办按项目隔离', async () => {
    const other = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '另一个项目' } })).json();
    await app.inject({ method: 'POST', url: `/api/projects/${other.id}/todos`, payload: { title: '另一个项目的事' } });
    const list = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/todos` })).json().todos;
    expect(list).toHaveLength(0);
  });

  it('拒绝空标题', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/todos`, payload: { title: '  ' } });
    expect(res.json().error).toMatch(/标题/);
  });
});

describe('M7 设置', () => {
  it('返回数据目录与本机地址，健康检查正常', async () => {
    const settings = (await app.inject({ method: 'GET', url: '/api/settings' })).json();
    expect(settings.dataDir).toBe(tmp);
    expect(settings.address).toContain('127.0.0.1:4321');

    const health = (await app.inject({ method: 'GET', url: '/api/settings/health' })).json();
    expect(health).toMatchObject({ db: 'ok', dataDir: tmp });
  });

  it('备份列表可读取，目录为空时返回空数组', async () => {
    const backups = (await app.inject({ method: 'GET', url: '/api/backups' })).json();
    expect(backups.items).toEqual([]);
  });
});
