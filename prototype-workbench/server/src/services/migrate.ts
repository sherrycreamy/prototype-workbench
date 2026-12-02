import fs from 'node:fs';
import path from 'node:path';
import type { DesignTokens, TypographyItem } from '@workbench/shared';
import { DATA_VERSION, completeTokens, tokensToJson, tokensToMarkdown } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { now } from '../lib/id.js';
import { atomicWrite, readJson, safeResolve, writeJson } from '../lib/fs.js';
import { createBackup, extractBackup, latestBackup } from './backup.js';
import { defaultProjectTokens, ensureBuiltinStyles } from './builtinStyles.js';
import { ensurePreviewPng } from './stylePreview.js';
import { ingestVersionDir } from './assetsStore.js';
import {
  emptyComments,
  readManifest,
  readProjectFile,
  writeCommentsFile,
  writeDocsFile,
  writeManifest,
  writePagesFile,
  writeProjectFile,
} from '../protocol/files.js';
import type { DocEntry, PageEntry } from '@workbench/shared';
import { rebuildIndex } from './reindex.js';

export interface MigrationProjectResult {
  projectId: string;
  name: string;
  status: 'migrated' | 'skipped' | 'failed';
  pages: number;
  versions: number;
  assets: number;
  docs: number;
  styles: number;
  message?: string;
}

export interface MigrationReport {
  startedAt: string;
  finishedAt: string;
  fromVersion: number;
  toVersion: number;
  backup: string | null;
  ok: boolean;
  projects: MigrationProjectResult[];
  notes: string[];
}

const REPORT_PATH = ['migrations', 'v2-report.json'] as const;

export function readDataVersion(): number {
  try {
    const row = getDb().prepare("SELECT value FROM settings WHERE key = 'data_version'").get() as
      | { value: string }
      | undefined;
    return Number(row?.value ?? 1) || 1;
  } catch {
    return 1;
  }
}

export function writeDataVersion(version: number): void {
  getDb()
    .prepare("INSERT INTO settings (key, value) VALUES ('data_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(String(version));
}

export function needsMigration(): boolean {
  return readDataVersion() < DATA_VERSION;
}

export function readReport(dataDir: string): MigrationReport | null {
  return readJson<MigrationReport | null>(safeResolve(dataDir, ...REPORT_PATH), null);
}

function writeReport(dataDir: string, report: MigrationReport): void {
  const file = safeResolve(dataDir, ...REPORT_PATH);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, report);
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function saturation(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

function parseArray<T>(text: unknown): T[] {
  if (typeof text !== 'string') return [];
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/** v1 风格卡（散装数组）→ v2 token 结构；按亮度与饱和度推断语义 */
export function tokensFromLegacyCard(row: {
  name: string;
  colors_json?: string | null;
  typography_json?: string | null;
  radius_json?: string | null;
  spacing_json?: string | null;
}): DesignTokens {
  const base = defaultProjectTokens();
  const hex = (c: string) => /^#[0-9a-f]{6}$/i.test(c);

  const colors = [...new Set(parseArray<string>(row.colors_json).filter(hex).map((c) => c.toLowerCase()))].sort(
    (a, b) => luminance(a) - luminance(b),
  );
  const typo = parseArray<TypographyItem>(row.typography_json);
  const radius = [...new Set(parseArray<number>(row.radius_json).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);
  const spacing = [...new Set(parseArray<number>(row.spacing_json).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b);

  const colorsOut = { ...base.colors };
  if (colors.length >= 2) {
    // colors 已按亮度升序：最暗当文字，最亮当底色
    const darkest = colors[0];
    const lightest = colors[colors.length - 1];
    colorsOut.text = darkest;
    colorsOut.bg = lightest;
    colorsOut.primary = darkest;
    colorsOut.border = colors[Math.max(0, colors.length - 2)];
    colorsOut.muted = colors[Math.min(1, colors.length - 1)];
    const saturated = [...colors].sort((a, b) => saturation(b) - saturation(a))[0];
    colorsOut.accent = saturation(saturated) > 0.2 ? saturated : base.colors.accent;
    // 表面色：比底色更亮的取最亮，否则用白色
    colorsOut.surface = luminance(colorsOut.bg) > 200 ? '#ffffff' : base.colors.surface;
  }

  const sizes = [...new Set(typo.map((t) => t.size).filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  const weights = [...new Set(typo.map((t) => t.weight).filter((n) => Number.isFinite(n) && n >= 100 && n <= 900))].sort(
    (a, b) => a - b,
  );

  return completeTokens({
    name: row.name,
    description: '由第一版风格卡自动转换，建议手动校订适用场景与禁止项。',
    colors: colorsOut,
    typography: {
      fontFamily: base.typography.fontFamily,
      scale: sizes.length >= 3 ? sizes : base.typography.scale,
      weights: weights.length ? weights : base.typography.weights,
      lineHeight: base.typography.lineHeight,
    },
    radius: {
      card: radius[1] ?? radius[0] ?? base.radius.card,
      control: radius[0] ?? base.radius.control,
      pill: 999,
    },
    space: spacing.length ? spacing : base.space,
  });
}

interface ProjectRow {
  id: string;
  name: string;
  platform: string;
  style_id: string | null;
  source: string | null;
  data_version: number;
  created_at: string;
  updated_at: string;
}

function projectDir(dataDir: string, projectId: string): string {
  return safeResolve(dataDir, 'projects', projectId);
}

/** 为单个项目补齐协议文件；已补齐的项跳过，保证可重复执行 */
async function migrateProject(dataDir: string, project: ProjectRow, notes: string[]): Promise<MigrationProjectResult> {
  const db = getDb();
  const dir = projectDir(dataDir, project.id);
  const result: MigrationProjectResult = {
    projectId: project.id,
    name: project.name,
    status: 'migrated',
    pages: 0,
    versions: 0,
    assets: 0,
    docs: 0,
    styles: 0,
  };

  if (project.data_version >= DATA_VERSION) {
    result.status = 'skipped';
    return result;
  }

  // 1. 项目级设计协议
  const projectTokens = (() => {
    if (project.style_id) {
      const row = db.prepare('SELECT * FROM style_cards WHERE id = ?').get(project.style_id) as
        | { name: string; tokens_json: string | null; colors_json: string; typography_json: string; radius_json: string; spacing_json: string }
        | undefined;
      if (row) {
        if (row.tokens_json) {
          try {
            return completeTokens(JSON.parse(row.tokens_json) as Partial<DesignTokens>);
          } catch {
            /* 落到旧格式转换 */
          }
        }
        return tokensFromLegacyCard(row);
      }
    }
    const firstStyle = db
      .prepare('SELECT * FROM style_cards WHERE project_id = ? ORDER BY created_at LIMIT 1')
      .get(project.id) as
      | { name: string; tokens_json: string | null; colors_json: string; typography_json: string; radius_json: string; spacing_json: string }
      | undefined;
    if (firstStyle) {
      if (firstStyle.tokens_json) {
        try {
          return completeTokens(JSON.parse(firstStyle.tokens_json) as Partial<DesignTokens>);
        } catch {
          /* 继续 */
        }
      }
      return tokensFromLegacyCard(firstStyle);
    }
    return defaultProjectTokens();
  })();

  const mdPath = path.join(dir, 'DESIGN.md');
  const jsonPath = path.join(dir, 'dom-tokens.json');
  if (!fs.existsSync(mdPath)) atomicWrite(mdPath, tokensToMarkdown(projectTokens));
  if (!fs.existsSync(jsonPath)) atomicWrite(jsonPath, tokensToJson(projectTokens));

  // 2. 页面与版本
  const pages = db
    .prepare('SELECT * FROM prototype_pages WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order, created_at')
    .all(project.id) as { id: string; name: string; current_version: number; updated_at: string }[];

  const pageEntries: PageEntry[] = [];
  for (const page of pages) {
    const pdir = path.join(dir, 'prototypes', page.id);
    fs.mkdirSync(path.join(pdir, 'versions'), { recursive: true });
    fs.mkdirSync(path.join(pdir, 'assets'), { recursive: true });

    const commentsFile = path.join(pdir, 'comments.json');
    if (!fs.existsSync(commentsFile)) writeCommentsFile(pdir, emptyComments().items);

    const versionRows = db
      .prepare('SELECT version_no, source, note, created_at FROM prototype_versions WHERE page_id = ? ORDER BY version_no')
      .all(page.id) as { version_no: number; source: string; note: string; created_at: string }[];

    const versionNos = new Set<number>(versionRows.map((v) => v.version_no));
    const versionsDir = path.join(pdir, 'versions');
    for (const name of fs.readdirSync(versionsDir)) {
      const m = name.match(/^v(\d+)$/);
      if (m) versionNos.add(Number(m[1]));
    }

    for (const versionNo of [...versionNos].sort((a, b) => a - b)) {
      result.versions += 1;
      const vdir = path.join(versionsDir, `v${versionNo}`);
      if (!fs.existsSync(path.join(vdir, 'index.html'))) continue;
      if (readManifest(vdir)) continue;

      const ingested = ingestVersionDir(pdir, vdir);
      if (!ingested.html) continue;
      atomicWrite(path.join(vdir, 'index.html'), ingested.html);
      writeManifest(vdir, { version: versionNo, generatedAt: now(), assets: ingested.assets });
      result.assets += ingested.assets.length;

      // 版本目录自带的旧 assets 已被内容寻址替代，且没有缺失引用时清掉，避免重复占空间
      const legacyAssets = path.join(vdir, 'assets');
      if (ingested.missing.length === 0 && fs.existsSync(legacyAssets)) {
        fs.rmSync(legacyAssets, { recursive: true, force: true });
      }
      if (ingested.missing.length) {
        notes.push(`${project.name} / ${page.name} v${versionNo}：${ingested.missing.length} 个引用找不到源文件，已保留原路径`);
      }

      const row = versionRows.find((v) => v.version_no === versionNo);
      if (row) {
        db.prepare(
          'UPDATE prototype_versions SET manifest_json = ?, asset_count = ?, source = ? WHERE page_id = ? AND version_no = ?',
        ).run(JSON.stringify(ingested.assets), ingested.assets.length, row.source || 'migrated', page.id, versionNo);
      }
    }

    // 当前 index.html 统一以「当前版本」为准重写：
    // 版本 HTML 已把资源引用改写成页面级 assets，当前文件必须跟着改，否则图片会失效。
    const currentFile = path.join(pdir, 'index.html');
    const preferred = page.current_version > 0 ? page.current_version : [...versionNos].sort((a, b) => b - a)[0];
    if (preferred) {
      const src = path.join(versionsDir, `v${preferred}`, 'index.html');
      if (fs.existsSync(src)) atomicWrite(currentFile, fs.readFileSync(src));
    }

    pageEntries.push({
      id: page.id,
      name: page.name,
      path: 'index.html',
      currentVersion: page.current_version,
      platform: project.platform || 'web',
      updatedAt: page.updated_at,
    });
    result.pages += 1;
  }
  writePagesFile(dir, pageEntries);

  // 3. 文档落盘
  const docs = db.prepare('SELECT * FROM documents WHERE project_id = ?').all(project.id) as {
    id: string;
    title: string;
    markdown: string;
    status: string;
    current_version: number;
    updated_at: string;
    file_path: string | null;
  }[];
  const docEntries: DocEntry[] = [];
  for (const doc of docs) {
    const file = `${doc.id}.md`;
    const target = path.join(dir, 'docs', file);
    if (!fs.existsSync(target)) atomicWrite(target, doc.markdown || '');
    db.prepare('UPDATE documents SET file_path = ? WHERE id = ?').run(`docs/${file}`, doc.id);
    docEntries.push({
      id: doc.id,
      title: doc.title,
      file,
      currentVersion: doc.current_version,
      status: doc.status,
      updatedAt: doc.updated_at,
    });
    result.docs += 1;
  }
  writeDocsFile(dir, docEntries);

  // 4. 风格卡双文件
  const styles = db.prepare('SELECT * FROM style_cards WHERE project_id = ?').all(project.id) as {
    id: string;
    name: string;
    colors_json: string;
    typography_json: string;
    radius_json: string;
    spacing_json: string;
    tokens_json: string | null;
    design_md: string | null;
    preview_path: string | null;
  }[];
  for (const card of styles) {
    const sdir = path.join(dir, 'styles', card.id);
    fs.mkdirSync(sdir, { recursive: true });
    let tokens: DesignTokens;
    try {
      tokens = card.tokens_json
        ? completeTokens(JSON.parse(card.tokens_json) as Partial<DesignTokens>)
        : tokensFromLegacyCard(card);
    } catch {
      tokens = tokensFromLegacyCard(card);
    }
    const md = path.join(sdir, 'DESIGN.md');
    const json = path.join(sdir, 'dom-tokens.json');
    if (!fs.existsSync(md)) atomicWrite(md, tokensToMarkdown(tokens));
    if (!fs.existsSync(json)) atomicWrite(json, tokensToJson(tokens));
    const preview = path.join(sdir, 'preview.png');
    await ensurePreviewPng(tokens, preview);
    db.prepare('UPDATE style_cards SET design_md = ?, tokens_json = ?, preview_path = ? WHERE id = ?').run(
      fs.readFileSync(md, 'utf8'),
      tokensToJson(tokens),
      fs.existsSync(preview) ? `styles/${card.id}/preview.png` : null,
      card.id,
    );
    result.styles += 1;
  }

  // 5. 项目标记
  const file = readProjectFile(dir);
  writeProjectFile(dir, {
    id: project.id,
    name: file?.name ?? project.name,
    platform: (file?.platform ?? (project.platform as 'web' | 'app' | 'miniapp')) || 'web',
    dataVersion: DATA_VERSION,
    styleId: project.style_id ?? file?.styleId ?? null,
    source: (file?.source ?? (project.source as 'new' | 'import') ?? 'new') || 'new',
    created_at: file?.created_at ?? project.created_at,
    updated_at: now(),
  });
  db.prepare('UPDATE projects SET data_version = ? WHERE id = ?').run(DATA_VERSION, project.id);

  return result;
}

/** v1 → v2 迁移：先整目录备份，再逐项目补协议文件，最后重建索引。可重复执行。 */
export async function migrateData(dataDir: string): Promise<MigrationReport> {
  const fromVersion = readDataVersion();
  const startedAt = now();
  const notes: string[] = [];

  if (fromVersion >= DATA_VERSION) {
    return {
      startedAt,
      finishedAt: now(),
      fromVersion,
      toVersion: DATA_VERSION,
      backup: null,
      ok: true,
      projects: [],
      notes: ['数据已是第二版格式，无需迁移'],
    };
  }

  await ensureBuiltinStyles(dataDir);
  const backup = await createBackup(dataDir, 'pre-migrate');

  // 先让索引与文件对齐，避免旧的半状态导致迁移漏项
  rebuildIndex(dataDir);

  const db = getDb();
  const projects = db
    .prepare('SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY created_at')
    .all() as ProjectRow[];

  const results: MigrationProjectResult[] = [];
  for (const project of projects) {
    try {
      results.push(await migrateProject(dataDir, project, notes));
    } catch (err) {
      results.push({
        projectId: project.id,
        name: project.name,
        status: 'failed',
        pages: 0,
        versions: 0,
        assets: 0,
        docs: 0,
        styles: 0,
        message: (err as Error).message,
      });
    }
  }

  const failed = results.filter((r) => r.status === 'failed');
  if (failed.length === 0) {
    writeDataVersion(DATA_VERSION);
    rebuildIndex(dataDir); // 让索引反映新落盘的 manifest 与文档路径
  } else {
    notes.push(`有 ${failed.length} 个项目迁移失败，数据版本保持为 ${fromVersion}，可用升级前备份回滚后重试`);
  }

  const report: MigrationReport = {
    startedAt,
    finishedAt: now(),
    fromVersion,
    toVersion: failed.length === 0 ? DATA_VERSION : fromVersion,
    backup,
    ok: failed.length === 0,
    projects: results,
    notes,
  };
  writeReport(dataDir, report);
  return report;
}

/** 用升级前备份整体回滚 */
export async function rollbackMigration(dataDir: string): Promise<{ ok: true; backup: string }> {
  const name = latestBackup(dataDir, 'pre-migrate');
  if (!name) throw new Error('没有找到升级前备份，无法回滚');
  await extractBackup(dataDir, name, { autoBackup: true, clean: true });
  return { ok: true, backup: name };
}

/** 启动时准备数据目录：物化内置风格卡；空库直接标记为当前版本，避免新装用户看到「需要迁移」 */
export async function ensureDataReady(dataDir: string): Promise<void> {
  await ensureBuiltinStyles(dataDir);
  const db = getDb();
  const count = (db.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }).n;
  const projectsRoot = safeResolve(dataDir, 'projects');
  const hasDirs = fs.existsSync(projectsRoot) && fs.readdirSync(projectsRoot).length > 0;
  if (count === 0 && !hasDirs) writeDataVersion(DATA_VERSION);
}
