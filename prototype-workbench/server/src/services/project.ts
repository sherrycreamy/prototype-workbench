import fs from 'node:fs';
import path from 'node:path';
import type { Platform, ProjectWithStats } from '@workbench/shared';
import { DATA_VERSION, tokensToJson, tokensToMarkdown } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';
import { atomicWrite, safeResolve } from '../lib/fs.js';
import { moveToTrash } from '../lib/trash.js';
import { createPage, rebuildPagesFile } from './pages.js';
import { defaultProjectTokens, getBuiltinStyle } from './builtinStyles.js';
import { readProjectFile, writeDocsFile, writePagesFile, writeProjectFile } from '../protocol/files.js';
import { safeIndex, safeRemove } from './search.js';

export function ensureProjectDirs(dataDir: string, projectId: string): string {
  const dir = safeResolve(dataDir, 'projects', projectId);
  for (const sub of ['', 'prototypes', 'assets', 'styles', 'docs']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  return dir;
}

/** 把项目级设计协议写进目录；已存在则不覆盖 */
export function writeProjectProtocol(projectDir: string, styleKey?: string, force = false): void {
  const tokens = styleKey ? (getBuiltinStyle(styleKey)?.tokens ?? defaultProjectTokens()) : defaultProjectTokens();
  const md = path.join(projectDir, 'DESIGN.md');
  const json = path.join(projectDir, 'dom-tokens.json');
  if (force || !fs.existsSync(md)) atomicWrite(md, tokensToMarkdown(tokens));
  if (force || !fs.existsSync(json)) atomicWrite(json, tokensToJson(tokens));
}

export function createProject(dataDir: string, name: string, platform: Platform = 'web', styleKey?: string) {
  const id = newId();
  const ts = now();
  getDb()
    .prepare(
      "INSERT INTO projects (id, name, platform, source, data_version, created_at, updated_at) VALUES (?, ?, ?, 'new', ?, ?, ?)",
    )
    .run(id, name, platform, DATA_VERSION, ts, ts);
  const dir = ensureProjectDirs(dataDir, id);
  writeProjectFile(dir, {
    id,
    name,
    platform,
    dataVersion: DATA_VERSION,
    styleId: null,
    source: 'new',
    created_at: ts,
    updated_at: ts,
  });
  writeProjectProtocol(dir, styleKey);
  writePagesFile(dir, []);
  safeIndex('project', id);
  return getProject(id);
}

export function getProject(id: string) {
  return getDb().prepare('SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL').get(id) as
    | Record<string, unknown>
    | undefined;
}

export function listProjects(search = ''): ProjectWithStats[] {
  const rows = getDb()
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM prototype_pages pg WHERE pg.project_id = p.id AND pg.deleted_at IS NULL) AS page_count,
        (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id) AS doc_count,
        (SELECT COALESCE(MAX(v.version_no), 0) FROM prototype_versions v
           JOIN prototype_pages pg2 ON pg2.id = v.page_id WHERE pg2.project_id = p.id) AS last_version,
        (SELECT COUNT(*) FROM comments c WHERE c.project_id = p.id AND c.status = 'open') AS open_comment_count
       FROM projects p
       WHERE p.deleted_at IS NULL AND (? = '' OR p.name LIKE ? OR p.platform LIKE ?)
       ORDER BY p.updated_at DESC`,
    )
    .all(search, `%${search}%`, `%${search}%`) as ProjectWithStats[];
  return rows;
}

export function updateProject(
  dataDir: string,
  id: string,
  patch: { name?: string; platform?: Platform; styleId?: string | null },
) {
  const current = getProject(id);
  if (!current) throw new Error('项目不存在');
  const name = patch.name ?? (current.name as string);
  const platform = patch.platform ?? (current.platform as Platform);
  const styleId = patch.styleId !== undefined ? patch.styleId : ((current.style_id as string | null) ?? null);
  getDb()
    .prepare('UPDATE projects SET name = ?, platform = ?, style_id = ?, updated_at = ? WHERE id = ?')
    .run(name, platform, styleId, now(), id);
  const dir = safeResolve(dataDir, 'projects', id);
  const file = readProjectFile(dir);
  writeProjectFile(dir, {
    id,
    name,
    platform,
    dataVersion: file?.dataVersion ?? DATA_VERSION,
    styleId,
    source: file?.source ?? 'new',
    created_at: (current.created_at as string) || now(),
    updated_at: now(),
  });
  safeIndex('project', id);
  return getProject(id);
}

export function deleteProject(dataDir: string, id: string) {
  const project = getProject(id);
  if (!project) throw new Error('项目不存在');
  const dir = safeResolve(dataDir, 'projects', id);
  moveToTrash(dataDir, 'project', id, dir);
  getDb().prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(now(), id);
  safeRemove('project', id);
  return { ok: true };
}

/** 复制项目：连同版本目录、资源、文档、风格卡一起复制，不做「只有壳」的副本 */
export function duplicateProject(dataDir: string, id: string) {
  const source = getProject(id);
  if (!source) throw new Error('项目不存在');
  const db = getDb();
  const newProjectId = newId();
  const ts = now();
  const name = `${source.name} 副本`;

  db.prepare(
    'INSERT INTO projects (id, name, platform, source, style_id, data_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    newProjectId,
    name,
    source.platform as string,
    source.source ?? 'new',
    (source.style_id as string | null) ?? null,
    DATA_VERSION,
    ts,
    ts,
  );

  const srcDir = safeResolve(dataDir, 'projects', id);
  const dstDir = safeResolve(dataDir, 'projects', newProjectId);
  fs.cpSync(srcDir, dstDir, { recursive: true });

  // 页面：目录改名 + 重建索引行
  const pages = db.prepare('SELECT * FROM prototype_pages WHERE project_id = ? AND deleted_at IS NULL').all(id) as {
    id: string;
    name: string;
    sort_order: number;
    current_version: number;
    created_at: string;
    updated_at: string;
  }[];
  for (const page of pages) {
    const newPageId = newId();
    const from = path.join(dstDir, 'prototypes', page.id);
    const to = path.join(dstDir, 'prototypes', newPageId);
    if (fs.existsSync(from)) fs.renameSync(from, to);
    db.prepare(
      'INSERT INTO prototype_pages (id, project_id, name, sort_order, current_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(newPageId, newProjectId, page.name, page.sort_order, page.current_version, page.created_at, ts);

    const versions = db
      .prepare('SELECT * FROM prototype_versions WHERE page_id = ? ORDER BY version_no')
      .all(page.id) as {
      version_no: number;
      source: string;
      note: string;
      manifest_json: string | null;
      asset_count: number;
      created_at: string;
    }[];
    for (const v of versions) {
      db.prepare(
        `INSERT INTO prototype_versions (id, page_id, version_no, file_path, source, note, created_at, manifest_json, asset_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        newId(),
        newPageId,
        v.version_no,
        path.join(to, 'index.html'),
        v.source,
        v.note,
        v.created_at,
        v.manifest_json,
        v.asset_count,
      );
    }

    // 评论随页面复制，但投影到新页面 ID
    const comments = db.prepare('SELECT * FROM comments WHERE page_id = ?').all(page.id) as Record<string, unknown>[];
    for (const c of comments) {
      db.prepare(
        `INSERT INTO comments (id, project_id, page_id, version_no, selector, rect_json, text, status, created_at, resolved_at, resolved_by, resolved_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        newId(),
        newProjectId,
        newPageId,
        c.version_no as number,
        c.selector as string,
        c.rect_json as string,
        c.text as string,
        c.status as string,
        c.created_at as string,
        (c.resolved_at as string | null) ?? null,
        (c.resolved_by as string | null) ?? null,
        (c.resolved_version as number | null) ?? null,
      );
    }
  }
  rebuildPagesFile(dataDir, newProjectId);

  // 文档：正文文件改名 + 索引行
  const docs = db.prepare('SELECT * FROM documents WHERE project_id = ?').all(id) as {
    id: string;
    title: string;
    template_id: string | null;
    markdown: string;
    status: string;
    current_version: number;
    created_at: string;
  }[];
  const docEntries: { id: string; title: string; file: string; currentVersion: number; status: string; updatedAt: string }[] = [];
  for (const doc of docs) {
    const newDocId = newId();
    const file = `${newDocId}.md`;
    const srcFile = path.join(srcDir, 'docs', `${doc.id}.md`);
    if (fs.existsSync(srcFile)) atomicWrite(path.join(dstDir, 'docs', file), fs.readFileSync(srcFile));
    fs.rmSync(path.join(dstDir, 'docs', `${doc.id}.md`), { force: true }); // 副本里用新文件名，清掉拷过来的旧名
    db.prepare(
      'INSERT INTO documents (id, project_id, title, template_id, markdown, status, current_version, file_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      newDocId,
      newProjectId,
      doc.title,
      doc.template_id,
      doc.markdown,
      doc.status,
      doc.current_version,
      `docs/${file}`,
      doc.created_at,
      ts,
    );
    docEntries.push({
      id: newDocId,
      title: doc.title,
      file,
      currentVersion: doc.current_version,
      status: doc.status,
      updatedAt: ts,
    });
  }
  writeDocsFile(dstDir, docEntries);

  // 风格卡：目录改名 + 索引行
  const styles = db.prepare('SELECT * FROM style_cards WHERE project_id = ?').all(id) as Record<string, unknown>[];
  for (const s of styles) {
    const newStyleId = newId();
    const from = path.join(dstDir, 'styles', s.id as string);
    const to = path.join(dstDir, 'styles', newStyleId);
    if (fs.existsSync(from)) fs.renameSync(from, to);
    db.prepare(
      `INSERT INTO style_cards (id, project_id, name, source_asset_id, colors_json, typography_json, radius_json, spacing_json, favorite, design_md, tokens_json, preview_path, builtin_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      newStyleId,
      newProjectId,
      s.name as string,
      (s.source_asset_id as string | null) ?? null,
      s.colors_json as string,
      s.typography_json as string,
      s.radius_json as string,
      s.spacing_json as string,
      s.favorite as number,
      (s.design_md as string | null) ?? null,
      (s.tokens_json as string | null) ?? null,
      fs.existsSync(to) ? `styles/${newStyleId}/preview.png` : null,
      (s.builtin_key as string | null) ?? null,
      s.created_at as string,
      ts,
    );
  }

  return getProject(newProjectId);
}

export function listTrash() {
  return getDb().prepare('SELECT * FROM trash ORDER BY created_at DESC').all();
}

/** 从本机文件夹导入：扫描含 HTML 的目录，以排序后的首个 HTML 建项目与首个页面 */
export function importProject(dataDir: string, sourceDir: string, name?: string) {
  const abs = path.resolve(sourceDir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('目录不存在');
  const htmlFiles = (
    fs.readdirSync(abs, { recursive: true }).filter((f) => typeof f === 'string' && f.toLowerCase().endsWith('.html')) as string[]
  ).sort();
  const project = createProject(dataDir, name || path.basename(abs), 'web');
  if (!project) throw new Error('项目创建失败');
  const pid = project.id as string;
  const dir = safeResolve(dataDir, 'projects', pid);
  const file = readProjectFile(dir);
  if (file) writeProjectFile(dir, { ...file, source: 'import' });
  getDb().prepare("UPDATE projects SET source = 'import' WHERE id = ?").run(pid);

  if (htmlFiles.length) {
    const first = htmlFiles[0];
    createPage(dataDir, pid, {
      name: path.basename(first),
      sourcePath: path.join(abs, first),
    });
  }
  return getProject(pid);
}
