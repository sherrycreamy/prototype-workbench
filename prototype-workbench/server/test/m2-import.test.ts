import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';

let tmp: string;
let source: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m2-'));
  source = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-src-'));
  fs.writeFileSync(path.join(source, 'login.html'), '<html><body>登录页</body></html>');
  fs.writeFileSync(path.join(source, 'detail.html'), '<html><body>详情页</body></html>');
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(source, { recursive: true, force: true });
});

describe('M2 本机文件夹导入', () => {
  it('导入含 HTML 的目录，生成项目、首个页面与 v1', async () => {
    const app = await buildApp({ dataDir: tmp });
    const res = await app.inject({
      method: 'POST',
      url: '/api/projects/import',
      payload: { sourceDir: source, name: '导入项目' },
    });
    expect(res.statusCode).toBe(200);
    const project = res.json();
    expect(project.name).toBe('导入项目');
    expect(project.id).toBeTruthy();

    const projectDir = path.join(tmp, 'projects', project.id);
    // v2 起 prototypes 目录下还有 pages.json 清单，这里只统计页面目录
    const pageDirs = fs
      .readdirSync(path.join(projectDir, 'prototypes'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    expect(pageDirs).toHaveLength(1);
    expect(fs.existsSync(path.join(projectDir, 'prototypes', 'pages.json'))).toBe(true);
    const expectedHtml = fs.readFileSync(path.join(source, 'detail.html'), 'utf8'); // 字母序首个
    expect(fs.readFileSync(path.join(projectDir, 'prototypes', pageDirs[0], 'index.html'), 'utf8')).toBe(expectedHtml);
    expect(fs.existsSync(path.join(projectDir, 'prototypes', pageDirs[0], 'versions', 'v1', 'index.html'))).toBe(true);
    await app.close();
  });

  it('导入不存在的目录时返回错误而非崩溃', async () => {
    const app = await buildApp({ dataDir: tmp });
    const res = await app.inject({
      method: 'POST',
      url: '/api/projects/import',
      payload: { sourceDir: path.join(source, '不存在') },
    });
    expect(res.json().error).toMatch(/目录不存在/);
    await app.close();
  });

  it('首页统计的原型数来自实际数据汇总', async () => {
    const app = await buildApp({ dataDir: tmp });
    const project = (await app.inject({ method: 'POST', url: '/api/projects/import', payload: { sourceDir: source } })).json();
    const list = (await app.inject({ method: 'GET', url: '/api/projects' })).json();
    expect(list.projects[0]).toMatchObject({ id: project.id, page_count: 1, last_version: 1 });
    await app.close();
  });
});
