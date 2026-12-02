import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { getDb, closeDb, initDb } from '../src/db/index.js';
import { migrateData, readDataVersion } from '../src/services/migrate.js';
import { rebuildIndex } from '../src/services/reindex.js';
import { listPages } from '../src/services/pages.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;

async function newProject(name = 'M0 项目') {
  const res = await app.inject({ method: 'POST', url: '/api/projects', payload: { name } });
  expect(res.statusCode).toBe(200);
  return res.json() as { id: string };
}

/** 造一个含本地图片的源目录，用于验证资源收编 */
function makeSourceDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-src-'));
  // 用最小合法 PNG（1x1 透明）
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  fs.writeFileSync(path.join(dir, 'logo.png'), png);
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>带图</title></head><body><img src="./logo.png" alt="logo"><p>v1</p></body></html>',
  );
  return dir;
}

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m0-'));
  app = await buildApp({ dataDir: tmp });
});

afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M0 协议层', () => {
  it('新建项目即生成 DESIGN.md、dom-tokens.json、pages.json', async () => {
    const project = await newProject();
    const dir = path.join(tmp, 'projects', project.id);

    expect(fs.existsSync(path.join(dir, 'DESIGN.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'dom-tokens.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'prototypes', 'pages.json'))).toBe(true);

    const md = fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8');
    expect(md).toContain('## 颜色');
    expect(md).toContain('--color-accent');

    const tokens = JSON.parse(fs.readFileSync(path.join(dir, 'dom-tokens.json'), 'utf8'));
    expect(tokens.colors.accent).toBeTruthy();
    expect(Object.keys(tokens.colors)).toEqual(
      expect.arrayContaining(['bg', 'surface', 'text', 'muted', 'border', 'primary', 'accent']),
    );

    const file = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
    expect(file.dataVersion).toBe(2);
  });

  it('新增页面会把资源收进页面级 assets，并在 pages.json 记录当前版本', async () => {
    const project = await newProject();
    const source = makeSourceDir();
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/pages`,
      payload: { name: '首页', sourcePath: path.join(source, 'index.html') },
    });
    const page = res.json() as { id: string; current_version: number };
    expect(page.current_version).toBe(1);

    const pageDir = path.join(tmp, 'projects', project.id, 'prototypes', page.id);
    const assets = fs.readdirSync(path.join(pageDir, 'assets'));
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatch(/^[0-9a-f]{12}\.png$/);

    const html = fs.readFileSync(path.join(pageDir, 'index.html'), 'utf8');
    expect(html).toContain(`./assets/${assets[0]}`);
    expect(html).not.toContain('./logo.png');

    const pagesFile = JSON.parse(fs.readFileSync(path.join(pageDir, '..', 'pages.json'), 'utf8'));
    expect(pagesFile.pages).toHaveLength(1);
    expect(pagesFile.pages[0]).toMatchObject({ id: page.id, currentVersion: 1, name: '首页' });

    expect(fs.existsSync(path.join(pageDir, 'comments.json'))).toBe(true);
    expect(fs.existsSync(path.join(pageDir, 'versions', 'v1', 'manifest.json'))).toBe(true);
  });

  it('两版引用同一张图只存一份资源，manifest 各自引用', async () => {
    const project = await newProject();
    const source = makeSourceDir();
    const created = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${project.id}/pages`,
        payload: { name: '首页', sourcePath: path.join(source, 'index.html') },
      })
    ).json() as { id: string };

    // 第二次保存用页面上已经收编过的 HTML（引用 ./assets/<hash>），模拟真实「再存一版」
    const pageDir = path.join(tmp, 'projects', project.id, 'prototypes', created.id);
    const html = fs.readFileSync(path.join(pageDir, 'index.html'), 'utf8');
    await app.inject({
      method: 'POST',
      url: `/api/pages/${created.id}/versions`,
      payload: { html, note: '第二版引用同一图片' },
    });

    const assets = fs.readdirSync(path.join(pageDir, 'assets'));
    expect(assets).toHaveLength(1);

    for (const v of ['v1', 'v2']) {
      const manifest = JSON.parse(fs.readFileSync(path.join(pageDir, 'versions', v, 'manifest.json'), 'utf8'));
      expect(manifest.assets).toEqual(assets);
    }
  });

  it('非法 HTML 被拒绝，且不留下半个版本', async () => {
    const project = await newProject();
    const created = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${project.id}/pages`,
        payload: { name: '首页', html: '<html><body>ok</body></html>' },
      })
    ).json() as { id: string };

    const bad = await app.inject({
      method: 'POST',
      url: `/api/pages/${created.id}/versions`,
      payload: { html: '<div>缺 html 闭合</div>' },
    });
    expect(bad.json().error).toContain('html');

    const versions = (await app.inject({ method: 'GET', url: `/api/pages/${created.id}/versions` })).json().versions;
    expect(versions).toHaveLength(1);

    const pageDir = path.join(tmp, 'projects', project.id, 'prototypes', created.id);
    const entries = fs.readdirSync(path.join(pageDir, 'versions'));
    expect(entries.filter((e) => e.startsWith('.tmp-v'))).toHaveLength(0);
    expect(entries).toEqual(['v1']);
  });

  it('/api/system 报告数据版本与内置风格', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/system' });
    const body = res.json();
    expect(body.dataVersion).toBe(2);
    expect(body.needsMigration).toBe(false);
    expect(body.builtinStyles.length).toBeGreaterThanOrEqual(12);
    expect(body.builtinStyles.map((s: { key: string }) => s.key)).toContain('achromatic-ledger');
  });
});

describe('M0 复制项目', () => {
  it('复制项目会带上版本、文档与风格卡，并换成新的 ID', async () => {
    const project = await newProject('原始项目');
    const page = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${project.id}/pages`,
        payload: { name: '首页', html: '<html><body>v1</body></html>' },
      })
    ).json() as { id: string };
    await app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions`,
      payload: { html: '<html><body>v2</body></html>' },
    });

    const db = getDb();
    const docId = 'doc_dup_1';
    db.prepare(
      "INSERT INTO documents (id, project_id, title, markdown, status, current_version, file_path, created_at, updated_at) VALUES (?, ?, '复制文档', '# 内容', 'draft', 1, ?, ?, ?)",
    ).run(docId, project.id, `docs/${docId}.md`, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    fs.writeFileSync(path.join(tmp, 'projects', project.id, 'docs', `${docId}.md`), '# 内容');

    const styleId = 'st_dup_1';
    db.prepare(
      `INSERT INTO style_cards (id, project_id, name, colors_json, typography_json, radius_json, spacing_json, created_at, updated_at)
       VALUES (?, ?, '复制风格', '[]', '[]', '[]', '[]', ?, ?)`,
    ).run(styleId, project.id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    fs.mkdirSync(path.join(tmp, 'projects', project.id, 'styles', styleId), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'projects', project.id, 'styles', styleId, 'DESIGN.md'), '# 复制风格');

    const dup = (await app.inject({ method: 'POST', url: `/api/projects/${project.id}/duplicate` })).json() as {
      id: string;
    };
    expect(dup.id).not.toBe(project.id);

    const dupDir = path.join(tmp, 'projects', dup.id);
    expect(fs.existsSync(path.join(dupDir, 'DESIGN.md'))).toBe(true);

    const pages = (await app.inject({ method: 'GET', url: `/api/projects/${dup.id}/pages` })).json().pages as {
      id: string;
      current_version: number;
    }[];
    expect(pages).toHaveLength(1);
    expect(pages[0].id).not.toBe(page.id);
    expect(pages[0].current_version).toBe(2);
    expect(fs.existsSync(path.join(dupDir, 'prototypes', pages[0].id, 'versions', 'v2', 'index.html'))).toBe(true);

    const pagesFile = JSON.parse(fs.readFileSync(path.join(dupDir, 'prototypes', 'pages.json'), 'utf8'));
    expect(pagesFile.pages[0].id).toBe(pages[0].id);

    const docs = JSON.parse(fs.readFileSync(path.join(dupDir, 'docs', 'docs.json'), 'utf8')).docs as {
      id: string;
      file: string;
    }[];
    expect(docs).toHaveLength(1);
    expect(docs[0].id).not.toBe(docId);
    expect(fs.existsSync(path.join(dupDir, 'docs', docs[0].file))).toBe(true);
    expect(fs.existsSync(path.join(dupDir, 'docs', `${docId}.md`))).toBe(false);

    const styles = fs.readdirSync(path.join(dupDir, 'styles'));
    expect(styles).toHaveLength(1);
    expect(styles[0]).not.toBe(styleId);
    expect(fs.existsSync(path.join(dupDir, 'styles', styles[0], 'DESIGN.md'))).toBe(true);
  });
});

describe('M0 迁移与重建', () => {
  /** 把当前 v2 目录改造成 v1 形态：资源退回版本目录、删掉协议文件、版本号回退 */
  function downgrade(projectId: string, pageId: string, docId: string, styleId: string) {
    const dir = path.join(tmp, 'projects', projectId);
    const pdir = path.join(dir, 'prototypes', pageId);
    const v1 = path.join(pdir, 'versions', 'v1');

    // 资源从页面级退回版本级
    const pageAssets = path.join(pdir, 'assets');
    const versionAssets = path.join(v1, 'assets');
    fs.mkdirSync(versionAssets, { recursive: true });
    for (const f of fs.readdirSync(pageAssets)) {
      fs.renameSync(path.join(pageAssets, f), path.join(versionAssets, 'logo.png'));
      for (const file of [path.join(v1, 'index.html'), path.join(pdir, 'index.html')]) {
        const html = fs.readFileSync(file, 'utf8').split(`./assets/${f}`).join('./assets/logo.png');
        fs.writeFileSync(file, html);
      }
    }
    fs.rmSync(pageAssets, { recursive: true, force: true });

    // 删掉 v2 才有的协议文件
    fs.rmSync(path.join(v1, 'manifest.json'), { force: true });
    fs.rmSync(path.join(pdir, 'comments.json'), { force: true });
    fs.rmSync(path.join(dir, 'prototypes', 'pages.json'), { force: true });
    fs.rmSync(path.join(dir, 'DESIGN.md'), { force: true });
    fs.rmSync(path.join(dir, 'dom-tokens.json'), { force: true });
    fs.rmSync(path.join(dir, 'docs', 'docs.json'), { force: true });
    fs.rmSync(path.join(dir, 'docs', `${docId}.md`), { force: true });
    fs.rmSync(path.join(dir, 'styles', styleId), { recursive: true, force: true });

    const projectFile = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
    delete projectFile.dataVersion;
    fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(projectFile));

    const db = getDb();
    db.prepare("UPDATE settings SET value = '1' WHERE key = 'data_version'").run();
    db.prepare('UPDATE projects SET data_version = 1 WHERE id = ?').run(projectId);
    db.prepare('UPDATE prototype_versions SET manifest_json = NULL, asset_count = 0 WHERE page_id = ?').run(pageId);
    db.prepare('UPDATE documents SET file_path = NULL WHERE id = ?').run(docId);
    db.prepare('UPDATE style_cards SET design_md = NULL, tokens_json = NULL, preview_path = NULL WHERE id = ?').run(styleId);
  }

  it('v1 数据可迁移到 v2：协议补齐、资源去重、文档与风格落盘、可重复执行', async () => {
    const project = await newProject('迁移项目');
    const source = makeSourceDir();
    const page = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${project.id}/pages`,
        payload: { name: '登录页', sourcePath: path.join(source, 'index.html') },
      })
    ).json() as { id: string };

    // 造一条 v1 风格的文档与风格卡（只有 DB 行，没有文件）
    const db = getDb();
    const docId = 'doc_legacy_1';
    db.prepare(
      "INSERT INTO documents (id, project_id, title, markdown, status, current_version, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', 1, ?, ?)",
    ).run(docId, project.id, '登录需求', '# 登录需求\n\n手机号 + 验证码。', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    const styleId = 'st_legacy_1';
    db.prepare(
      `INSERT INTO style_cards (id, project_id, name, colors_json, typography_json, radius_json, spacing_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      styleId,
      project.id,
      '旧风格',
      JSON.stringify(['#ffffff', '#e5e7eb', '#6b7280', '#141414', '#1d5fbf']),
      JSON.stringify([{ size: 14, weight: 400, sample: '正文' }, { size: 20, weight: 600, sample: '标题' }]),
      JSON.stringify([6, 8]),
      JSON.stringify([4, 8, 16, 24]),
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    );

    downgrade(project.id, page.id, docId, styleId);
    expect(readDataVersion()).toBe(1);

    const system = (await app.inject({ method: 'GET', url: '/api/system' })).json();
    expect(system.needsMigration).toBe(true);

    const report = await migrateData(tmp);
    expect(report.ok).toBe(true);
    expect(report.backup).toMatch(/^pre-migrate-.*\.zip$/);
    expect(report.projects[0].status).toBe('migrated');
    expect(report.projects[0].assets).toBeGreaterThanOrEqual(1);

    const dir = path.join(tmp, 'projects', project.id);
    const pdir = path.join(dir, 'prototypes', page.id);

    // 协议文件补齐
    expect(fs.existsSync(path.join(dir, 'DESIGN.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'dom-tokens.json'))).toBe(true);
    expect(fs.existsSync(path.join(pdir, 'comments.json'))).toBe(true);
    const pagesFile = JSON.parse(fs.readFileSync(path.join(dir, 'prototypes', 'pages.json'), 'utf8'));
    expect(pagesFile.pages.map((p: { id: string }) => p.id)).toContain(page.id);

    // 资源收编 + manifest + 版本级旧目录清理
    const manifest = JSON.parse(fs.readFileSync(path.join(pdir, 'versions', 'v1', 'manifest.json'), 'utf8'));
    expect(manifest.assets).toHaveLength(1);
    expect(fs.readdirSync(path.join(pdir, 'assets'))).toEqual(manifest.assets);
    expect(fs.existsSync(path.join(pdir, 'versions', 'v1', 'assets'))).toBe(false);
    // 当前版本文件也要跟着改成页面级资源
    expect(fs.readFileSync(path.join(pdir, 'index.html'), 'utf8')).toContain(`./assets/${manifest.assets[0]}`);

    // 文档与风格落盘
    expect(fs.readFileSync(path.join(dir, 'docs', `${docId}.md`), 'utf8')).toContain('手机号');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'docs', 'docs.json'), 'utf8')).docs).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, 'styles', styleId, 'DESIGN.md'))).toBe(true);
    const styleTokens = JSON.parse(fs.readFileSync(path.join(dir, 'styles', styleId, 'dom-tokens.json'), 'utf8'));
    expect(styleTokens.name).toBe('旧风格');
    expect(styleTokens.colors.text).toBe('#141414');

    expect(readDataVersion()).toBe(2);
    const projectRow = getDb().prepare('SELECT data_version FROM projects WHERE id = ?').get(project.id) as {
      data_version: number;
    };
    expect(projectRow.data_version).toBe(2);

    // 幂等：再跑一次全部 skipped
    const second = await migrateData(tmp);
    expect(second.ok).toBe(true);
    expect(second.projects.every((p) => p.status === 'skipped')).toBe(true);
  });

  it('迁移后可回滚到升级前状态，不残留 v2 协议文件', async () => {
    const project = await newProject('回滚项目');
    await app.inject({
      method: 'POST',
      url: `/api/projects/${project.id}/pages`,
      payload: { name: '首页', html: '<html><body>hi</body></html>' },
    });
    const db = getDb();
    const docId = 'doc_rb_1';
    db.prepare(
      "INSERT INTO documents (id, project_id, title, markdown, status, current_version, created_at, updated_at) VALUES (?, ?, '文档', '内容', 'draft', 0, ?, ?)",
    ).run(docId, project.id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    const styleId = 'st_rb_1';
    db.prepare(
      `INSERT INTO style_cards (id, project_id, name, colors_json, typography_json, radius_json, spacing_json, created_at, updated_at)
       VALUES (?, ?, '风格', '["#ffffff","#141414"]', '[]', '[]', '[]', ?, ?)`,
    ).run(styleId, project.id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

    // 仅回退版本号，文件保持 v2 形态；回滚后应回到 backup 时刻（v2 文件 + 版本号 1）
    db.prepare("UPDATE settings SET value = '1' WHERE key = 'data_version'").run();
    db.prepare('UPDATE projects SET data_version = 1 WHERE id = ?').run(project.id);

    const report = await migrateData(tmp);
    expect(report.ok).toBe(true);
    expect(readDataVersion()).toBe(2);

    const rollback = await app.inject({ method: 'POST', url: '/api/migrate/rollback' });
    expect(rollback.json().ok).toBe(true);
    expect(readDataVersion()).toBe(1);

    // 回滚到备份时刻：迁移新增的东西应消失，迁移前就有的文件应还在
    expect(fs.existsSync(path.join(tmp, 'projects', project.id, 'migrations'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'projects', project.id, 'prototypes', 'pages.json'))).toBe(true);
    // 文档 md 与 docs.json 都是迁移产物，回滚后不应残留
    expect(fs.existsSync(path.join(tmp, 'projects', project.id, 'docs', `${docId}.md`))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'projects', project.id, 'docs', 'docs.json'))).toBe(false);
  });

  it('删掉 app.db 后能从文件重建索引', async () => {
    const project = await newProject('重建项目');
    const page = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${project.id}/pages`,
        payload: { name: '列表页', html: '<html><body>list</body></html>' },
      })
    ).json() as { id: string };
    await app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/versions`,
      payload: { html: '<html><body>list v2</body></html>' },
    });

    await app.close();
    closeDb();
    for (const f of ['app.db', 'app.db-wal', 'app.db-shm']) {
      fs.rmSync(path.join(tmp, f), { force: true });
    }
    initDb(tmp);

    const result = rebuildIndex(tmp);
    expect(result.projects).toBe(1);
    expect(result.pages).toBe(1);
    expect(result.versions).toBe(2);

    const pages = listPages(project.id);
    expect(pages).toHaveLength(1);
    expect(pages[0].name).toBe('列表页');
    expect(pages[0].current_version).toBe(2);

    const versions = getDb().prepare('SELECT version_no FROM prototype_versions WHERE page_id = ?').all(page.id) as {
      version_no: number;
    }[];
    expect(versions.map((v) => v.version_no).sort((a, b) => a - b)).toEqual([1, 2]);

    // afterEach 会再次 close app，这里补一个可关闭实例避免重复关闭报错
    app = await buildApp({ dataDir: tmp });
  });
});
