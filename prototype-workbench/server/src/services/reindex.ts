import fs from 'node:fs';
import path from 'node:path';
import type { DocsFile, PageEntry, PagesFile, ProjectFile } from '@workbench/shared';
import { DATA_VERSION } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { rebuildSearchIndex } from './search.js';
import { now } from '../lib/id.js';
import { readJson, safeResolve } from '../lib/fs.js';
import { readDocsFile, readManifest, readPagesFile, readProjectFile } from '../protocol/files.js';

export interface ReindexResult {
  projects: number;
  pages: number;
  versions: number;
  docs: number;
  styles: number;
  comments: number;
  searchRows: number;
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

/**
 * 从文件目录重建全部索引。
 * 前提：文件是唯一事实来源，SQLite 只是索引；删掉 app.db 后调用它应当能还原清单。
 */
export function rebuildIndex(dataDir: string): ReindexResult {
  const db = getDb();
  const result: ReindexResult = { projects: 0, pages: 0, versions: 0, docs: 0, styles: 0, comments: 0, searchRows: 0 };

  const projectsRoot = safeResolve(dataDir, 'projects');
  if (!fs.existsSync(projectsRoot)) return result;

  const upsertProject = db.prepare(
    `INSERT INTO projects (id, name, platform, source, style_id, data_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name, platform = excluded.platform, source = excluded.source,
       style_id = excluded.style_id, data_version = excluded.data_version, updated_at = excluded.updated_at`,
  );
  const upsertPage = db.prepare(
    `INSERT INTO prototype_pages (id, project_id, name, sort_order, current_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name, sort_order = excluded.sort_order,
       current_version = excluded.current_version, updated_at = excluded.updated_at, deleted_at = NULL`,
  );
  const upsertVersion = db.prepare(
    `INSERT INTO prototype_versions (id, page_id, version_no, file_path, source, note, created_at, manifest_json, asset_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(page_id, version_no) DO UPDATE SET
       file_path = excluded.file_path, manifest_json = excluded.manifest_json, asset_count = excluded.asset_count`,
  );
  const upsertDoc = db.prepare(
    `INSERT INTO documents (id, project_id, title, template_id, markdown, status, current_version, file_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title, markdown = excluded.markdown, status = excluded.status,
       current_version = excluded.current_version, file_path = excluded.file_path, updated_at = excluded.updated_at`,
  );
  const upsertStyle = db.prepare(
    `INSERT INTO style_cards (id, project_id, name, source_asset_id, colors_json, typography_json, radius_json, spacing_json, favorite, design_md, tokens_json, preview_path, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name, design_md = excluded.design_md, tokens_json = excluded.tokens_json, updated_at = excluded.updated_at`,
  );
  const upsertComment = db.prepare(
    `INSERT INTO comments (id, project_id, page_id, version_no, selector, rect_json, text, status, created_at, resolved_at, resolved_by, resolved_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, resolved_at = excluded.resolved_at, resolved_by = excluded.resolved_by, resolved_version = excluded.resolved_version`,
  );

  const dirs = fs
    .readdirSync(projectsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  const tx = db.transaction(() => {

    for (const projectId of dirs) {
      const projectDir = path.join(projectsRoot, projectId);
      const file = readProjectFile(projectDir);
      const ts = now();
      const project: ProjectFile = file ?? {
        id: projectId,
        name: projectId,
        platform: 'web',
        dataVersion: 1,
        created_at: ts,
      };
      upsertProject.run(
        projectId,
        project.name || projectId,
        project.platform || 'web',
        project.source || 'new',
        project.styleId ?? null,
        num(project.dataVersion, 1),
        project.created_at || ts,
        project.updated_at || project.created_at || ts,
      );
      result.projects += 1;

      // 页面
      const pagesFile: PagesFile = readPagesFile(projectDir);
      const pageEntries: PageEntry[] = pagesFile.pages.length
        ? pagesFile.pages
        : scanPageDirs(projectDir);
      pageEntries.forEach((entry, i) => {
        upsertPage.run(
          entry.id,
          projectId,
          entry.name,
          i,
          num(entry.currentVersion),
          entry.updatedAt || ts,
          entry.updatedAt || ts,
        );
        result.pages += 1;

        const pageDir = path.join(projectDir, 'prototypes', entry.id);
        for (const v of scanVersions(pageDir)) {
          const manifest = readManifest(path.join(pageDir, 'versions', `v${v}`));
          upsertVersion.run(
            `${entry.id}-v${v}`,
            entry.id,
            v,
            path.join(pageDir, 'index.html'),
            'migrated',
            '',
            entry.updatedAt || ts,
            manifest ? JSON.stringify(manifest.assets) : null,
            manifest ? manifest.assets.length : 0,
          );
          result.versions += 1;
        }

        // 评论
        const comments = readJson<{ items?: Record<string, unknown>[] } | null>(path.join(pageDir, 'comments.json'), null);
        for (const c of comments?.items ?? []) {
          const id = str(c.id);
          if (!id) continue;
          upsertComment.run(
            id,
            projectId,
            entry.id,
            num(c.version),
            str(c.selector),
            JSON.stringify(c.rect ?? {}),
            str(c.text),
            str(c.status, 'open'),
            str(c.createdAt, ts),
            (c.resolvedAt as string | null) ?? null,
            (c.resolvedBy as string | null) ?? null,
            (c.resolvedVersion as number | null) ?? null,
          );
          result.comments += 1;
        }
      });

      // 文档
      const docsFile: DocsFile = readDocsFile(projectDir);
      for (const doc of docsFile.docs) {
        const mdFile = path.join(projectDir, 'docs', doc.file);
        const markdown = fs.existsSync(mdFile) ? fs.readFileSync(mdFile, 'utf8') : '';
        upsertDoc.run(
          doc.id,
          projectId,
          doc.title,
          null,
          markdown,
          doc.status,
          num(doc.currentVersion),
          `docs/${doc.file}`,
          doc.updatedAt || ts,
          doc.updatedAt || ts,
        );
        result.docs += 1;
      }

      // 风格卡
      const stylesDir = path.join(projectDir, 'styles');
      if (fs.existsSync(stylesDir)) {
        for (const entry of fs.readdirSync(stylesDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const styleDir = path.join(stylesDir, entry.name);
          const tokensText = readText(path.join(styleDir, 'dom-tokens.json'));
          const md = readText(path.join(styleDir, 'DESIGN.md'));
          let name = entry.name;
          if (tokensText) {
            try {
              name = (JSON.parse(tokensText) as { name?: string }).name || name;
            } catch {
              /* 用目录名兜底 */
            }
          }
          const preview = path.join(styleDir, 'preview.png');
          upsertStyle.run(
            entry.name,
            projectId,
            name,
            null,
            '[]',
            '[]',
            '[]',
            '[]',
            0,
            md || null,
            tokensText || null,
            fs.existsSync(preview) ? `styles/${entry.name}/preview.png` : null,
            ts,
            ts,
          );
          result.styles += 1;
        }
      }
    }

  });
  tx();

  // 搜索索引跟业务表一起重建，保证「删掉 app.db 后搜索结果一致」
  rebuildSearchIndex();
  result.searchRows = (db.prepare('SELECT COUNT(*) AS n FROM search_docs').get() as { n: number }).n;

  return result;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function scanPageDirs(projectDir: string): PageEntry[] {
  const dir = path.join(projectDir, 'prototypes');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const meta = readJson<{ name?: string; current_version?: number } | null>(path.join(dir, d.name, 'meta.json'), null);
      return {
        id: d.name,
        name: meta?.name || d.name,
        path: 'index.html',
        currentVersion: meta?.current_version ?? 0,
        platform: 'web',
        updatedAt: now(),
      };
    });
}

function scanVersions(pageDir: string): number[] {
  const dir = path.join(pageDir, 'versions');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((f) => f.match(/^v(\d+)$/))
    .filter((m): m is RegExpMatchArray => Boolean(m))
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
}

export function indexStatus(_dataDir: string): { dataVersion: number } {
  const db = getDb();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'data_version'").get() as { value: string } | undefined;
  return { dataVersion: Number(row?.value ?? 1) || 1 };
}

export { DATA_VERSION };
