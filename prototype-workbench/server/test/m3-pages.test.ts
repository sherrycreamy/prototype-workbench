import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let projectId: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m3-'));
  app = await buildApp({ dataDir: tmp });
  const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '原型测试' } });
  projectId = res.json().id;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function addPage(name: string, html: string) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/projects/${projectId}/pages`,
    payload: { name, html },
  });
  return res.json() as { id: string; current_version: number };
}

describe('M3 原型管理', () => {
  it('新增页面、预览 HTML、列出页面', async () => {
    const page = await addPage('登录页', '<html><body><h1>v1 登录</h1></body></html>');
    expect(page.current_version).toBe(1);

    const pages = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/pages` })).json();
    expect(pages.pages).toHaveLength(1);
    expect(pages.pages[0].name).toBe('登录页');

    const preview = (await app.inject({ method: 'GET', url: `/api/pages/${page.id}/preview` })).json();
    expect(preview.html).toContain('v1 登录');
    expect(preview.version).toBe(1);
  });

  it('保存新版本递增，旧版本文件不被覆盖，可设为当前并对比', async () => {
    const page = await addPage('首页', '<html><body>v1</body></html>');
    const v2 = await app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions`,
      payload: { html: '<html><body>v2</body></html>', note: '改按钮' },
    });
    expect(v2.json().version_no).toBe(2);

    const versions = (await app.inject({ method: 'GET', url: `/api/pages/${page.id}/versions` })).json().versions;
    expect(versions.map((v: { version_no: number }) => v.version_no)).toEqual([1, 2]);

    // 旧版本文件仍在且内容不变
    const pageDir = path.join(tmp, 'projects', projectId, 'prototypes', page.id);
    expect(fs.readFileSync(path.join(pageDir, 'versions', 'v1', 'index.html'), 'utf8')).toContain('v1');
    expect(fs.readFileSync(path.join(pageDir, 'index.html'), 'utf8')).toContain('v2');

    // 切回 v1
    const activate = await app.inject({ method: 'POST', url: `/api/pages/${page.id}/versions/1/activate` });
    expect(activate.json()).toMatchObject({ ok: true, current_version: 1 });
    expect((await app.inject({ method: 'GET', url: `/api/pages/${page.id}/preview` })).json().html).toContain('v1');
    // 切回后 v2 文件不受影响
    expect(fs.readFileSync(path.join(pageDir, 'versions', 'v2', 'index.html'), 'utf8')).toContain('v2');

    const compare = (await app.inject({ method: 'GET', url: `/api/pages/${page.id}/compare?v1=1&v2=2` })).json();
    expect(compare.html1).toContain('v1');
    expect(compare.html2).toContain('v2');
  });

  it('删除页面进回收站，软删除后不再出现在列表', async () => {
    const page = await addPage('要删的页', '<html><body>x</body></html>');
    const del = await app.inject({ method: 'DELETE', url: `/api/pages/${page.id}` });
    expect(del.json()).toMatchObject({ ok: true });
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/pages` })).json().pages).toHaveLength(0);
    const trash = (await app.inject({ method: 'GET', url: '/api/trash' })).json().items;
    expect(trash.some((t: { entity_type: string }) => t.entity_type === 'page')).toBe(true);
  });

  it('截图接口在浏览器不可用时明确失败，不返回假图片', async () => {
    const page = await addPage('要截图的页', '<html><body><h1>标题</h1></body></html>');
    // 测试环境（NODE_ENV=test）不拉 Playwright，走 null 分支
    const res = (
      await app.inject({ method: 'POST', url: `/api/pages/${page.id}/screenshot`, payload: {} })
    ).json();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('截图');
    expect(res.imageBase64).toBeUndefined();
  });

  it('并发保存版本不产生重复版本号', async () => {
    const page = await addPage('并发', '<html><body>base</body></html>');
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        app.inject({
          method: 'POST',
          url: `/api/pages/${page.id}/versions`,
          payload: { html: `<html><body>v${i}</body></html>` },
        }),
      ),
    );
    const nums = results.map((r) => r.json().version_no).sort((a, b) => a - b);
    expect(nums).toEqual([2, 3, 4, 5, 6]);
  });
});
