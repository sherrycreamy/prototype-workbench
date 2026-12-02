import fs from 'node:fs';
import path from 'node:path';
import {
  completeTokens,
  tokensFromJson,
  tokensToJson,
  tokensToMarkdown,
  type DesignTokens,
} from '@workbench/shared';
import { getDb } from '../db/index.js';
import { atomicWrite } from '../lib/fs.js';
import { styleFilePaths, writeStyleFiles } from './assets.js';

/**
 * 风格卡的文件侧操作。
 * 规矩：文件是准的，DB 是能被文件重建的索引。
 * 所以任何「读」都先看文件，任何「写」都先写文件再回填 DB。
 */

export interface StyleFileState {
  tokens: DesignTokens;
  /** 文件 mtime，用来判断是否被外部改过 */
  mtimeMs: number;
  /** 文件不存在时为 false，此时 tokens 来自 DB 列 */
  fromFile: boolean;
  warnings: string[];
}

function tokensFromCardRow(row: {
  name: string;
  colors_json: string;
  typography_json: string;
  radius_json: string;
  spacing_json: string;
}): DesignTokens {
  // 旧卡（v1）只有四组扁平数组，按语义位置粗推断，再交给 completeTokens 补齐
  let colors: string[] = [];
  try {
    colors = JSON.parse(row.colors_json || '[]');
  } catch {
    colors = [];
  }
  const sorted = colors.map((c) => c.toLowerCase()).sort();
  return completeTokens({
    name: row.name,
    colors: {
      primary: sorted[0],
      text: sorted[0],
      bg: sorted[sorted.length - 1],
      surface: '#ffffff',
    },
    typography: {
      scale: safeParse<number[]>(row.typography_json, []).map((t) =>
        typeof t === 'number' ? t : (t as { size?: number })?.size ?? 14,
      ),
    },
    radius: { card: safeParse<number[]>(row.radius_json, [8])[0] ?? 8 },
    space: safeParse<number[]>(row.spacing_json, []),
  });
}

function safeParse<T>(text: string, fallback: T): T {
  try {
    const v = JSON.parse(text);
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

/** 读风格卡的当前状态：优先文件，文件缺失才退回 DB */
export function readStyleState(dataDir: string, projectId: string, styleId: string): StyleFileState {
  const paths = styleFilePaths(dataDir, projectId, styleId);
  const row = getDb().prepare('SELECT * FROM style_cards WHERE id = ?').get(styleId) as
    | {
        name: string;
        colors_json: string;
        typography_json: string;
        radius_json: string;
        spacing_json: string;
      }
    | undefined;
  if (!row) throw new Error('风格卡不存在');

  if (fs.existsSync(paths.tokensJson)) {
    try {
      const tokens = tokensFromJson(fs.readFileSync(paths.tokensJson, 'utf8'));
      return {
        tokens: { ...tokens, name: tokens.name || row.name },
        mtimeMs: fs.statSync(paths.tokensJson).mtimeMs,
        fromFile: true,
        warnings: [],
      };
    } catch (err) {
      return {
        tokens: tokensFromCardRow(row),
        mtimeMs: fs.statSync(paths.tokensJson).mtimeMs,
        fromFile: false,
        warnings: [(err as Error).message, '已退回 DB 里的数据'],
      };
    }
  }
  return { tokens: tokensFromCardRow(row), mtimeMs: 0, fromFile: false, warnings: ['风格卡还没有 dom-tokens.json'] };
}

/** 写文件 + 回填 DB（DB 里的四组扁平数组同步更新，兼容旧读法） */
export function saveStyleState(
  dataDir: string,
  projectId: string,
  styleId: string,
  tokens: DesignTokens,
): DesignTokens {
  const normalized = completeTokens(tokens);
  writeStyleFiles(dataDir, projectId, styleId, normalized);
  const paths = styleFilePaths(dataDir, projectId, styleId);
  getDb()
    .prepare(
      `UPDATE style_cards SET name=?, design_md=?, tokens_json=?, preview_path=?, colors_json=?, typography_json=?, radius_json=?, spacing_json=?, updated_at=? WHERE id=?`,
    )
    .run(
      normalized.name,
      tokensToMarkdown(normalized),
      tokensToJson(normalized),
      fs.existsSync(paths.preview) ? `styles/${styleId}/preview.png` : null,
      JSON.stringify(Object.values(normalized.colors)),
      JSON.stringify(normalized.typography.scale),
      JSON.stringify([normalized.radius.card, normalized.radius.control]),
      JSON.stringify(normalized.space),
      new Date().toISOString(),
      styleId,
    );
  return normalized;
}

export interface ReloadResult {
  changed: boolean;
  tokens: DesignTokens;
  warnings: string[];
  /** 文件里的版本被外部改过，但和 DB 不一致 */
  conflict: boolean;
}

/** 文件被外部改过时重载：文件赢，DB 跟着改 */
export function reloadStyleFromFile(dataDir: string, projectId: string, styleId: string): ReloadResult {
  const state = readStyleState(dataDir, projectId, styleId);
  const row = getDb().prepare('SELECT tokens_json FROM style_cards WHERE id = ?').get(styleId) as
    | { tokens_json: string | null }
    | undefined;
  const dbJson = row?.tokens_json || '';
  const fileTokens = tokensToJson(state.tokens);
  if (!state.fromFile) return { changed: false, tokens: state.tokens, warnings: state.warnings, conflict: false };
  if (dbJson && dbJson.trim() === fileTokens.trim()) {
    return { changed: false, tokens: state.tokens, warnings: state.warnings, conflict: false };
  }
  saveStyleState(dataDir, projectId, styleId, state.tokens);
  return { changed: true, tokens: state.tokens, warnings: state.warnings, conflict: Boolean(dbJson) };
}

export type DiffKind = 'same' | 'changed' | 'only-a' | 'only-b';

export interface TokenDiffRow {
  path: string;
  a: string;
  b: string;
  kind: DiffKind;
}

function flatten(value: unknown, prefix = ''): Record<string, string> {
  if (value === null || value === undefined) return { [prefix]: '' };
  if (Array.isArray(value)) {
    const out: Record<string, string> = {};
    value.forEach((v, i) => Object.assign(out, flatten(v, `${prefix}[${i}]`)));
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      Object.assign(out, flatten(v, prefix ? `${prefix}.${k}` : k));
    }
    return out;
  }
  return { [prefix]: String(value) };
}

/** 两张卡的 token 差异；只把不同的列出来，便于一眼决定用哪套 */
export function diffStyles(a: DesignTokens, b: DesignTokens): TokenDiffRow[] {
  const fa = flatten(a);
  const fb = flatten(b);
  const keys = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort();
  const rows: TokenDiffRow[] = [];
  for (const key of keys) {
    const av = fa[key];
    const bv = fb[key];
    if (av === bv) continue;
    rows.push({
      path: key,
      a: av ?? '',
      b: bv ?? '',
      kind: av === undefined ? 'only-b' : bv === undefined ? 'only-a' : 'changed',
    });
  }
  return rows;
}

function getByPath(root: unknown, path: string): unknown {
  let cur = root as Record<string, unknown> | undefined;
  for (const key of path.match(/[^.[\]]+/g) ?? []) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key] as Record<string, unknown> | undefined;
  }
  return cur;
}

function setByPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.match(/[^.[\]]+/g) ?? [];
  if (parts.length === 0) return;
  let cur = root as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (cur[key] === null || cur[key] === undefined) {
      cur[key] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    }
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

/**
 * 以 a 为底，按 picks 里标了 'b' 的 token 取 b 那侧的值，合成一张新卡。
 * 只做「逐项取舍」，不做插值——设计上模棱两可的中间值不如让用户明确选一边。
 */
export function mixStyles(
  a: DesignTokens,
  b: DesignTokens,
  picks: Record<string, 'a' | 'b'>,
  name: string,
): DesignTokens {
  const out = JSON.parse(JSON.stringify(a)) as DesignTokens;
  for (const [path, side] of Object.entries(picks ?? {})) {
    if (side !== 'b') continue;
    const value = getByPath(b, path);
    if (value === undefined) continue;
    setByPath(out as unknown as Record<string, unknown>, path, JSON.parse(JSON.stringify(value)));
  }
  out.name = name;
  return completeTokens(out);
}

export interface ApplyResult {
  ok: boolean;
  designPath: string;
  tokensPath: string;
  styleName: string;
}

/** 套用到项目：写项目根目录的 DESIGN.md 与 dom-tokens.json */
export function applyStyleToProject(dataDir: string, projectId: string, styleId: string): ApplyResult {
  const card = getDb().prepare('SELECT project_id FROM style_cards WHERE id = ?').get(styleId) as
    | { project_id: string }
    | undefined;
  if (!card) throw new Error('风格卡不存在');
  if (card.project_id !== projectId) throw new Error('这张风格卡不属于当前项目');

  const state = readStyleState(dataDir, projectId, styleId);
  const root = path.join(dataDir, 'projects', projectId);
  const designPath = path.join(root, 'DESIGN.md');
  const tokensPath = path.join(root, 'dom-tokens.json');
  fs.mkdirSync(root, { recursive: true });
  atomicWrite(designPath, tokensToMarkdown(state.tokens));
  atomicWrite(tokensPath, tokensToJson(state.tokens));
  getDb().prepare('UPDATE projects SET style_id = ?, updated_at = ? WHERE id = ?').run(
    styleId,
    new Date().toISOString(),
    projectId,
  );
  return { ok: true, designPath, tokensPath, styleName: state.tokens.name };
}
