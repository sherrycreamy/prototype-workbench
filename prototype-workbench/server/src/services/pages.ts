import fs from 'node:fs';
import path from 'node:path';
import type { PageEntry, PrototypePage, PrototypeVersion } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';
import { atomicWrite, readJson, safeResolve, writeJson } from '../lib/fs.js';
import { moveToTrash } from '../lib/trash.js';
import { validateHtml } from '../lib/html.js';
import { ingestAssets } from './assetsStore.js';
import { emitEvent } from './events.js';
import { markSelfWrite } from './selfWrites.js';
import { safeIndex, safeRemove } from './search.js';
import {
  emptyComments,
  readPagesFile,
  removePageEntry,
  upsertPageEntry,
  writeCommentsFile,
  writeManifest,
  readManifest,
} from '../protocol/files.js';

export function pageDir(dataDir: string, pageId: string): string {
  const row = getDb().prepare('SELECT project_id FROM prototype_pages WHERE id = ?').get(pageId) as
    | { project_id: string }
    | undefined;
  if (!row) throw new Error('页面不存在');
  return safeResolve(dataDir, 'projects', row.project_id, 'prototypes', pageId);
}

/** 页面所属项目目录 */
export function pageProjectDir(dataDir: string, pageId: string): string {
  const row = getDb().prepare('SELECT project_id FROM prototype_pages WHERE id = ?').get(pageId) as
    | { project_id: string }
    | undefined;
  if (!row) throw new Error('页面不存在');
  return safeResolve(dataDir, 'projects', row.project_id);
}

export function listPages(projectId: string): PrototypePage[] {
  return getDb()
    .prepare('SELECT * FROM prototype_pages WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at')
    .all(projectId) as PrototypePage[];
}

export function getPage(pageId: string): PrototypePage | undefined {
  return getDb().prepare('SELECT * FROM prototype_pages WHERE id = ? AND deleted_at IS NULL').get(pageId) as
    | PrototypePage
    | undefined;
}

function pageEntry(page: PrototypePage): PageEntry {
  return {
    id: page.id,
    name: page.name,
    path: 'index.html',
    currentVersion: page.current_version,
    platform: 'web',
    updatedAt: page.updated_at,
  };
}

/** 把页面当前状态同步进 prototypes/pages.json */
export function syncPageEntry(dataDir: string, pageId: string): void {
  const page = getPage(pageId);
  if (!page) return;
  upsertPageEntry(pageProjectDir(dataDir, pageId), pageEntry(page));
  // 页面改名、换版都从这里过，搜索索引统一在这里更新
  safeIndex('page', pageId);
}

/**
 * 保存一份 HTML 为新版本。
 * 流程：临时目录 → HTML 校验 → 资源收进页面 assets → 写 manifest → 落位 → 更新索引与 pages.json。
 * 任一步失败都清掉临时目录，不留半个版本。
 */
export function saveVersion(
  dataDir: string,
  pageId: string,
  html: string,
  source = 'manual',
  note = '',
  baseDir?: string,
): PrototypeVersion {
  const page = getPage(pageId);
  if (!page) throw new Error('页面不存在');

  const check = validateHtml(html);
  if (!check.valid) throw new Error(check.error || 'HTML 不合法');

  const db = getDb();
  const next =
    (db.prepare('SELECT COALESCE(MAX(version_no),0)+1 AS n FROM prototype_versions WHERE page_id = ?').get(pageId) as {
      n: number;
    }).n;
  const dir = pageDir(dataDir, pageId);
  const versionDir = safeResolve(dir, 'versions', `v${next}`);
  const tmpDir = safeResolve(dir, 'versions', `.tmp-v${next}`);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  let version: PrototypeVersion;
  try {
    const ingested = ingestAssets(dir, html, baseDir || dir, 'html');
    const generatedAt = now();
    atomicWrite(path.join(tmpDir, 'index.html'), ingested.html);
    writeManifest(tmpDir, { version: next, generatedAt, assets: ingested.assets });

    if (fs.existsSync(versionDir)) {
      // 版本目录已存在说明状态异常（例如手工拷贝过目录），拒绝覆盖
      throw new Error(`版本目录 v${next} 已存在，拒绝覆盖`);
    }
    fs.renameSync(tmpDir, versionDir);
    atomicWrite(path.join(dir, 'index.html'), ingested.html);
    // 告诉监听器：这份内容是我们自己写的，别再存一版
    markSelfWrite(pageId, ingested.html);

    version = {
      id: newId(),
      page_id: pageId,
      version_no: next,
      file_path: path.join(dir, 'index.html'),
      source,
      note,
      created_at: generatedAt,
      manifest_json: JSON.stringify(ingested.assets),
      asset_count: ingested.assets.length,
    };

    const tx = db.transaction(() => {
      db.prepare(
        `INSERT INTO prototype_versions (id, page_id, version_no, file_path, source, note, created_at, manifest_json, asset_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        version.id,
        pageId,
        next,
        version.file_path,
        source,
        note,
        version.created_at,
        version.manifest_json,
        version.asset_count,
      );
      db.prepare('UPDATE prototype_pages SET current_version = ?, updated_at = ? WHERE id = ?').run(
        next,
        version.created_at,
        pageId,
      );
    });
    tx();

    writeJson(path.join(dir, 'meta.json'), {
      id: pageId,
      name: page.name,
      current_version: next,
      updated_at: version.created_at,
      source,
    });
    syncPageEntry(dataDir, pageId);

    emitEvent('version.created', {
      projectId: page.project_id,
      pageId,
      message: `《${page.name}》v${next}`,
      data: { version: next, source, note },
    });
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }

  return version;
}

export function createPage(
  dataDir: string,
  projectId: string,
  input: {
    name: string;
    html?: string;
    sourcePath?: string;
    sourceDir?: string;
    platform?: string;
    source?: string;
  },
): PrototypePage {
  const id = newId();
  const ts = now();
  const dir = safeResolve(dataDir, 'projects', projectId, 'prototypes', id);
  fs.mkdirSync(path.join(dir, 'versions'), { recursive: true });
  const count = (
    getDb().prepare('SELECT COUNT(*) AS n FROM prototype_pages WHERE project_id = ? AND deleted_at IS NULL').get(projectId) as {
      n: number;
    }
  ).n;

  let html = input.html || '';
  let baseDir: string | undefined;
  if (!html && input.sourcePath) {
    const abs = path.resolve(input.sourcePath);
    html = fs.readFileSync(abs, 'utf8');
    baseDir = path.dirname(abs);
  }
  if (!html) {
    html =
      '<!doctype html><html><head><meta charset="utf-8"><title>空白页</title></head><body style="padding:24px;font-family:system-ui"><h1>空白原型</h1><p>在提示词工作台描述需求，让本机 Agent 生成页面。</p></body></html>';
  }

  const db = getDb();
  db.prepare(
    'INSERT INTO prototype_pages (id, project_id, name, sort_order, current_version, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
  ).run(id, projectId, input.name, count, ts, ts);
  writeJson(path.join(dir, 'meta.json'), {
    id,
    name: input.name,
    project_id: projectId,
    platform: input.platform || 'web',
    created_at: ts,
  });
  writeCommentsFile(dir, emptyComments().items);
  saveVersion(dataDir, id, html, input.source || (input.sourcePath ? 'import' : 'manual'), '页面创建', baseDir);
  return getPage(id)!;
}

export function listVersions(pageId: string): PrototypeVersion[] {
  return getDb()
    .prepare('SELECT * FROM prototype_versions WHERE page_id = ? ORDER BY version_no')
    .all(pageId) as PrototypeVersion[];
}

/** 设为当前版本：把历史 HTML 复制回当前 index.html，不动历史文件 */
export function activateVersion(dataDir: string, pageId: string, versionNo: number): void {
  const version = getDb()
    .prepare('SELECT * FROM prototype_versions WHERE page_id = ? AND version_no = ?')
    .get(pageId, versionNo) as PrototypeVersion | undefined;
  if (!version) throw new Error('版本不存在');
  const dir = pageDir(dataDir, pageId);
  const html = fs.readFileSync(safeResolve(dir, 'versions', `v${versionNo}`, 'index.html'), 'utf8');
  atomicWrite(path.join(dir, 'index.html'), html);
  const ts = now();
  getDb()
    .prepare('UPDATE prototype_pages SET current_version = ?, updated_at = ? WHERE id = ?')
    .run(versionNo, ts, pageId);
  writeJson(path.join(dir, 'meta.json'), {
    ...readJson(path.join(dir, 'meta.json'), {}),
    current_version: versionNo,
    updated_at: ts,
  });
  syncPageEntry(dataDir, pageId);
}

export function versionHtml(dataDir: string, pageId: string, versionNo: number): string {
  const dir = pageDir(dataDir, pageId);
  const file = safeResolve(dir, 'versions', `v${versionNo}`, 'index.html');
  if (!fs.existsSync(file)) throw new Error('版本文件不存在');
  return fs.readFileSync(file, 'utf8');
}

export function currentHtml(dataDir: string, pageId: string): string {
  const dir = pageDir(dataDir, pageId);
  const file = path.join(dir, 'index.html');
  if (!fs.existsSync(file)) throw new Error('当前版本文件不存在');
  return fs.readFileSync(file, 'utf8');
}

/** 某个版本引用的资源文件名 */
export function versionAssets(dataDir: string, pageId: string, versionNo: number): string[] {
  const dir = pageDir(dataDir, pageId);
  const manifest = readManifest(safeResolve(dir, 'versions', `v${versionNo}`));
  return manifest?.assets ?? [];
}

export function renamePage(dataDir: string, pageId: string, name: string): PrototypePage {
  getDb().prepare('UPDATE prototype_pages SET name = ?, updated_at = ? WHERE id = ?').run(name, now(), pageId);
  const dir = pageDir(dataDir, pageId);
  writeJson(path.join(dir, 'meta.json'), { ...readJson(path.join(dir, 'meta.json'), {}), name });
  syncPageEntry(dataDir, pageId);
  return getPage(pageId)!;
}

export function reorderPages(dataDir: string, ids: string[]): void {
  const db = getDb();
  const tx = db.transaction(() => {
    ids.forEach((id, i) => db.prepare('UPDATE prototype_pages SET sort_order = ? WHERE id = ?').run(i, id));
  });
  tx();
  for (const id of ids) syncPageEntry(dataDir, id);
}

/** 从文件重建某项目的 pages.json（迁移与修复用） */
export function rebuildPagesFile(dataDir: string, projectId: string): void {
  const projectDir = safeResolve(dataDir, 'projects', projectId);
  const pages = listPages(projectId);
  for (const page of pages) upsertPageEntry(projectDir, pageEntry(page));
  // 清掉已删除页面的条目
  const existing = readPagesFile(projectDir);
  const alive = new Set(pages.map((p) => p.id));
  for (const entry of existing.pages) {
    if (!alive.has(entry.id)) removePageEntry(projectDir, entry.id);
  }
}

export function deletePage(dataDir: string, pageId: string): void {
  const page = getPage(pageId);
  if (!page) throw new Error('页面不存在');
  const dir = pageDir(dataDir, pageId);
  const projectDir = pageProjectDir(dataDir, pageId);
  moveToTrash(dataDir, 'page', pageId, dir);
  getDb().prepare('UPDATE prototype_pages SET deleted_at = ? WHERE id = ?').run(now(), pageId);
  removePageEntry(projectDir, pageId);
  safeRemove('page', pageId);
}
