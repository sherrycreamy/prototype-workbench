import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { safeResolve, atomicWrite } from '../src/lib/fs.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m1-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M1 本地数据底座', () => {
  it('项目 CRUD 落盘，重建实例（模拟重启）后数据仍在', async () => {
    const app1 = await buildApp({ dataDir: tmp });
    const created = await app1.inject({ method: 'POST', url: '/api/projects', payload: { name: '测试项目', platform: 'miniapp' } });
    expect(created.statusCode).toBe(200);
    const id = created.json().id;
    expect(id).toBeTruthy();
    expect(fs.existsSync(path.join(tmp, 'projects', id, 'project.json'))).toBe(true);
    await app1.close();

    const app2 = await buildApp({ dataDir: tmp });
    const list = await app2.inject({ method: 'GET', url: '/api/projects' });
    expect(list.json().projects).toHaveLength(1);
    expect(list.json().projects[0]).toMatchObject({ id, name: '测试项目', platform: 'miniapp', page_count: 0, doc_count: 0 });
    await app2.close();
  });

  it('搜索、重命名、复制、删除与回收站恢复都可用', async () => {
    const app = await buildApp({ dataDir: tmp });
    const p = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '登录页设计' } })).json();
    const q = (await app.inject({ method: 'GET', url: '/api/projects?search=登录' })).json();
    expect(q.projects).toHaveLength(1);

    await app.inject({ method: 'PATCH', url: `/api/projects/${p.id}`, payload: { name: '登录改版' } });
    const renamed = (await app.inject({ method: 'GET', url: `/api/projects/${p.id}` })).json();
    expect(renamed.name).toBe('登录改版');

    const dup = (await app.inject({ method: 'POST', url: `/api/projects/${p.id}/duplicate` })).json();
    expect(dup.name).toBe('登录改版 副本');

    const del = await app.inject({ method: 'DELETE', url: `/api/projects/${p.id}` });
    expect(del.json()).toMatchObject({ ok: true });
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().projects).toHaveLength(1);

    const trash = (await app.inject({ method: 'GET', url: '/api/trash' })).json().items;
    expect(trash).toHaveLength(1);
    expect(trash[0].entity_type).toBe('project');
    const restore = await app.inject({ method: 'POST', url: `/api/trash/${trash[0].id}/restore` });
    expect(restore.json()).toMatchObject({ ok: true });
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().projects).toHaveLength(2);
    await app.close();
  });

  it('备份生成 zip；清空后恢复，且恢复前自动备份', async () => {
    const app = await buildApp({ dataDir: tmp });
    await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '要备份的项目' } });
    const backup = (await app.inject({ method: 'POST', url: '/api/backup' })).json();
    expect(backup.ok).toBe(true);
    expect(backup.name).toMatch(/^backup-\d{8}-\d{9}\.zip$/);
    expect(fs.existsSync(path.join(tmp, 'backups', backup.name))).toBe(true);

    fs.rmSync(path.join(tmp, 'projects'), { recursive: true, force: true });
    const before = (await app.inject({ method: 'GET', url: '/api/backups' })).json().items.length;
    const restored = (await app.inject({ method: 'POST', url: `/api/backups/${backup.name}/restore` })).json();
    expect(restored.ok).toBe(true);
    expect(restored.autoBackup).toBeTruthy();
    expect((await app.inject({ method: 'GET', url: '/api/backups' })).json().items.length).toBe(before + 1);
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().projects).toHaveLength(1);
    await app.close();
  });

  it('备份恢复拒绝非法文件名与路径穿越', async () => {
    const app = await buildApp({ dataDir: tmp });
    const bad = await app.inject({ method: 'POST', url: '/api/backups/..%2F..%2Fetc%2Fpasswd/restore' });
    expect(bad.json().ok).toBe(false);
    await app.close();
  });
});

describe('M1 文件安全工具', () => {
  it('safeResolve 拒绝 ../ 越界与绝对路径', () => {
    const root = path.join(os.tmpdir(), 'pw-root');
    expect(() => safeResolve(root, 'a', 'b')).not.toThrow();
    expect(() => safeResolve(root, '../outside')).toThrow(/越界/);
    expect(() => safeResolve(root, '/etc/passwd')).toThrow(/越界/);
  });

  it('atomicWrite 写入完整内容且不留临时文件', () => {
    const file = path.join(tmp, 'nested', 'a.txt');
    atomicWrite(file, 'hello');
    expect(fs.readFileSync(file, 'utf8')).toBe('hello');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['a.txt']);
  });
});
