import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Asset, DesignTokens, StyleCard, StyleCardParsed } from '@workbench/shared';
import { completeTokens, tokensToJson, tokensToMarkdown } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';
import { atomicWrite, safeResolve } from '../lib/fs.js';
import { moveToTrash } from '../lib/trash.js';
import { extractStyleFromHtml, styleFromColors, type ExtractedStyle } from './styleExtract.js';
import { safeIndex, safeRemove } from './search.js';

type AssetRow = Omit<Asset, 'tags'> & { tags: string };

/** DB 中 tags 存 JSON 字符串，对外统一为数组 */
function parseAsset(row: AssetRow): Asset {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags);
    if (Array.isArray(parsed)) tags = parsed;
  } catch {
    tags = [];
  }
  return { ...row, tags };
}

export function listAssets(projectId: string): Asset[] {
  const rows = getDb()
    .prepare('SELECT * FROM assets WHERE project_id = ? AND deleted_at IS NULL ORDER BY created_at DESC')
    .all(projectId) as AssetRow[];
  return rows.map(parseAsset);
}

export function findAssetById(id: string): Asset | undefined {
  const row = getDb().prepare('SELECT * FROM assets WHERE id = ? AND deleted_at IS NULL').get(id) as AssetRow | undefined;
  return row ? parseAsset(row) : undefined;
}

export function createAsset(
  dataDir: string,
  projectId: string,
  input: { type: 'url' | 'image' | 'html'; title: string; source_url?: string; html?: string; imageBase64?: string; tags?: string[] },
): Asset {
  const id = newId();
  const ts = now();
  let filePath: string | null = null;
  const dir = safeResolve(dataDir, 'projects', projectId, 'assets');
  fs.mkdirSync(dir, { recursive: true });
  if (input.type === 'image' && input.imageBase64) {
    const match = input.imageBase64.match(/^data:(image\/\w+);base64,(.+)$/s);
    if (!match) throw new Error('图片格式不正确');
    const ext = match[1].split('/')[1].replace('jpeg', 'jpg');
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length > 20 * 1024 * 1024) throw new Error('图片超过 20MB 限制');
    filePath = path.join(dir, `${id}.${ext}`);
    atomicWrite(filePath, buf);
  }
  const asset: Asset = {
    id,
    project_id: projectId,
    type: input.type,
    title: input.title,
    source_url: input.source_url || null,
    file_path: filePath,
    raw_html: input.html || null,
    tags: input.tags || [],
    favorite: 0,
    created_at: ts,
    deleted_at: null,
  };
  getDb()
    .prepare(
      'INSERT INTO assets (id, project_id, type, title, source_url, file_path, raw_html, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(asset.id, asset.project_id, asset.type, asset.title, asset.source_url, asset.file_path, asset.raw_html, JSON.stringify(asset.tags), asset.created_at);
  return asset;
}

export function patchAsset(id: string, patch: { title?: string; tags?: string[]; favorite?: number }): Asset {
  const db = getDb();
  const current = findAssetById(id);
  if (!current) throw new Error('素材不存在');
  const nextTags = patch.tags || current.tags;
  db.prepare('UPDATE assets SET title = ?, tags = ?, favorite = ? WHERE id = ?').run(
    patch.title ?? current.title,
    JSON.stringify(nextTags),
    patch.favorite ?? current.favorite,
    id,
  );
  return findAssetById(id)!;
}

export function deleteAsset(dataDir: string, id: string): void {
  const asset = getDb().prepare('SELECT * FROM assets WHERE id = ?').get(id) as Asset | undefined;
  if (!asset) throw new Error('素材不存在');
  moveToTrash(dataDir, 'asset', id, asset.file_path);
  getDb().prepare('UPDATE assets SET deleted_at = ? WHERE id = ?').run(now(), id);
}

/** 截图取主色：sharp 缩到小图后统计量化后的高频色 */
export async function extractColorsFromImage(dataDir: string, assetId: string): Promise<string[]> {
  const asset = getDb().prepare('SELECT * FROM assets WHERE id = ?').get(assetId) as Asset | undefined;
  if (!asset?.file_path) throw new Error('图片素材不存在');
  const file = safeResolve(dataDir, asset.file_path);
  const { data, info } = await sharp(file).resize(64, 64, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const counts = new Map<string, number>();
  for (let i = 0; i < data.length; i += info.channels) {
    const r = Math.round(data[i] / 32) * 32;
    const g = Math.round(data[i + 1] / 32) * 32;
    const b = Math.round(data[i + 2] / 32) * 32;
    const clamped = [r, g, b].map((v) => Math.min(255, v));
    const hex = `#${clamped.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    counts.set(hex, (counts.get(hex) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c]) => c);
}

function parseStyleCard(row: StyleCard): StyleCardParsed {
  const safeParse = (s: string, fallback: unknown) => {
    try { return JSON.parse(s); } catch { return fallback; }
  };
  return {
    id: row.id,
    project_id: row.project_id,
    name: row.name,
    source_asset_id: row.source_asset_id,
    colors: safeParse(row.colors_json, []),
    typography: safeParse(row.typography_json, []),
    radius: safeParse(row.radius_json, []),
    spacing: safeParse(row.spacing_json, []),
    favorite: row.favorite,
    created_at: row.created_at,
    updated_at: row.updated_at,
    preview_path: row.preview_path ?? null,
    builtin_key: row.builtin_key ?? null,
  };
}

export function listStyles(projectId: string): StyleCardParsed[] {
  const rows = getDb()
    .prepare('SELECT * FROM style_cards WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId) as StyleCard[];
  return rows.map(parseStyleCard);
}

export function createStyleCard(
  projectId: string,
  name: string,
  style: ExtractedStyle,
  sourceAssetId: string | null = null,
): StyleCardParsed {
  const id = newId();
  const ts = now();
  getDb()
    .prepare(
      `INSERT INTO style_cards (id, project_id, name, source_asset_id, colors_json, typography_json, radius_json, spacing_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id, projectId, name, sourceAssetId,
      JSON.stringify(style.colors), JSON.stringify(style.typography),
      JSON.stringify(style.radius), JSON.stringify(style.spacing), ts, ts,
    );
  const row = getDb().prepare('SELECT * FROM style_cards WHERE id = ?').get(id) as StyleCard;
  safeIndex('style', id);
  return parseStyleCard(row);
}

export function patchStyleCard(
  id: string,
  patch: Partial<Pick<StyleCardParsed, 'name' | 'colors' | 'typography' | 'radius' | 'spacing' | 'favorite'>>,
): StyleCardParsed {
  const db = getDb();
  const current = db.prepare('SELECT * FROM style_cards WHERE id = ?').get(id) as StyleCard | undefined;
  if (!current) throw new Error('风格卡不存在');
  const parsed = parseStyleCard(current);
  const next = {
    name: patch.name ?? parsed.name,
    colors: patch.colors ?? parsed.colors,
    typography: patch.typography ?? parsed.typography,
    radius: patch.radius ?? parsed.radius,
    spacing: patch.spacing ?? parsed.spacing,
    favorite: patch.favorite ?? parsed.favorite,
  };
  db.prepare(
    `UPDATE style_cards SET name=?, colors_json=?, typography_json=?, radius_json=?, spacing_json=?, favorite=?, updated_at=? WHERE id=?`,
  ).run(
    next.name, JSON.stringify(next.colors), JSON.stringify(next.typography),
    JSON.stringify(next.radius), JSON.stringify(next.spacing), next.favorite, now(), id,
  );
  const patched = parseStyleCard(db.prepare('SELECT * FROM style_cards WHERE id = ?').get(id) as StyleCard);
  safeIndex('style', id);
  return patched;
}

export function deleteStyleCard(id: string): void {
  getDb().prepare('DELETE FROM style_cards WHERE id = ?').run(id);
  safeRemove('style', id);
}

export function extractStyleFromAsset(asset: Asset): ExtractedStyle {
  if (asset.type === 'html' && asset.raw_html) return extractStyleFromHtml(asset.raw_html);
  return styleFromColors(['#1d5fbf', '#141414', '#6b6b6b', '#e6e6e6']);
}

/** 风格卡双文件目录：projects/<pid>/styles/<id>/{DESIGN.md,dom-tokens.json,preview.png} */
export function styleCardDir(dataDir: string, projectId: string, styleId: string): string {
  return safeResolve(dataDir, 'projects', projectId, 'styles', styleId);
}

export function styleFilePaths(dataDir: string, projectId: string, styleId: string) {
  const dir = styleCardDir(dataDir, projectId, styleId);
  return {
    dir,
    designMd: path.join(dir, 'DESIGN.md'),
    tokensJson: path.join(dir, 'dom-tokens.json'),
    preview: path.join(dir, 'preview.png'),
  };
}

/** 把 token 写进风格卡目录；这是「文件为准」的落盘动作 */
export function writeStyleFiles(dataDir: string, projectId: string, styleId: string, tokens: DesignTokens): void {
  const paths = styleFilePaths(dataDir, projectId, styleId);
  fs.mkdirSync(paths.dir, { recursive: true });
  atomicWrite(paths.designMd, tokensToMarkdown(tokens));
  atomicWrite(paths.tokensJson, tokensToJson(tokens));
}

export function getStyleCard(id: string): StyleCardParsed | undefined {
  const row = getDb().prepare('SELECT * FROM style_cards WHERE id = ?').get(id) as StyleCard | undefined;
  return row ? parseStyleCard(row) : undefined;
}

/** 用显式 token 建卡：写 DB + 双文件，不需要先有素材 */
export function createStyleFromTokens(
  dataDir: string,
  projectId: string,
  name: string,
  raw: Record<string, unknown>,
): StyleCardParsed {
  const tokens = completeTokens({ ...raw, name } as Partial<DesignTokens>);
  const card = createStyleCard(projectId, name, {
    colors: Object.values(tokens.colors),
    typography: tokens.typography.scale.map((size, i) => ({
      size,
      weight: tokens.typography.weights[Math.min(i, tokens.typography.weights.length - 1)] ?? 400,
      sample: '',
    })),
    radius: [tokens.radius.card, tokens.radius.control],
    spacing: tokens.space,
  });
  writeStyleFiles(dataDir, projectId, card.id, tokens);
  getDb()
    .prepare('UPDATE style_cards SET design_md = ?, tokens_json = ?, preview_path = ? WHERE id = ?')
    .run(
      tokensToMarkdown(tokens),
      tokensToJson(tokens),
      fs.existsSync(styleFilePaths(dataDir, projectId, card.id).preview)
        ? `styles/${card.id}/preview.png`
        : null,
      card.id,
    );
  return card;
}
