import fs from 'node:fs';
import path from 'node:path';
import { hashBuffer } from '../lib/hash.js';
import { atomicWrite } from '../lib/fs.js';
import { rewriteLocalRefs, stripQueryAndHash } from '../lib/html.js';
import { readManifest } from '../protocol/files.js';

/** 内容寻址资源库：同内容只存一份，文件名 = sha1 前 12 位 + 扩展名 */

export const ASSETS_DIRNAME = 'assets';

export function assetsDir(pageDir: string): string {
  return path.join(pageDir, ASSETS_DIRNAME);
}

/** HTML 中统一的资源引用前缀 */
export function assetRef(filename: string): string {
  return `./${ASSETS_DIRNAME}/${filename}`;
}

function safeExt(file: string): string {
  const ext = path.extname(file).toLowerCase();
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

export function putAssetBuffer(pageDir: string, buf: Buffer, ext: string): string {
  const filename = `${hashBuffer(buf)}${ext}`;
  const target = path.join(assetsDir(pageDir), filename);
  if (!fs.existsSync(target)) {
    fs.mkdirSync(assetsDir(pageDir), { recursive: true });
    atomicWrite(target, buf);
  }
  return filename;
}

export interface IngestResult {
  /** 重写引用后的内容 */
  html: string;
  /** 该内容引用到的资源文件名（相对 assets 目录） */
  assets: string[];
  /** 找不到源文件的引用，保持原样 */
  missing: string[];
}

/**
 * 把内容里引用的本机资源收进页面级 assets，并把引用改写为 ./assets/<hash>.<ext>。
 * CSS 内的 url() 改写为同级文件名（css 与图片同在 assets 下）。
 */
export function ingestAssets(
  pageDir: string,
  content: string,
  baseDir: string = pageDir,
  kind: 'html' | 'css' = 'html',
  depth = 0,
): IngestResult {
  const root = path.resolve(baseDir);
  const assets = new Set<string>();
  const missing: string[] = [];

  const { html } = rewriteLocalRefs(content, (url) => {
    const rel = stripQueryAndHash(url);
    let decoded = rel;
    try {
      decoded = decodeURIComponent(rel);
    } catch {
      /* 保持原字符串 */
    }
    const abs = path.resolve(root, decoded);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      missing.push(url);
      return null;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      missing.push(url);
      return null;
    }
    if (!stat.isFile()) {
      missing.push(url);
      return null;
    }
    const ext = safeExt(abs);

    // CSS 里再引用的图片：先递归处理，再把 CSS 本体作为资源存下
    if (ext === '.css' && kind === 'html' && depth < 2) {
      const css = fs.readFileSync(abs, 'utf8');
      const sub = ingestAssets(pageDir, css, path.dirname(abs), 'css', depth + 1);
      for (const a of sub.assets) assets.add(a);
      const name = putAssetBuffer(pageDir, Buffer.from(sub.html, 'utf8'), '.css');
      assets.add(name);
      return assetRef(name);
    }

    const name = putAssetBuffer(pageDir, fs.readFileSync(abs), ext);
    assets.add(name);
    return kind === 'html' ? assetRef(name) : name;
  });

  return { html, assets: [...assets], missing };
}

/** 所有版本 manifest 引用到的资源集合 */
export function referencedAssets(pageDir: string): Set<string> {
  const keep = new Set<string>();
  const versionsDir = path.join(pageDir, 'versions');
  if (!fs.existsSync(versionsDir)) return keep;
  for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^v\d+$/.test(entry.name)) continue;
    const manifest = readManifest(path.join(versionsDir, entry.name));
    if (manifest) for (const a of manifest.assets) keep.add(a);
  }
  return keep;
}

/**
 * 清理没有任何版本引用的资源。
 * 没有 manifest（v1 旧布局）时直接跳过，避免误删。
 */
export function gcAssets(pageDir: string): string[] {
  const keep = referencedAssets(pageDir);
  const dir = assetsDir(pageDir);
  if (!fs.existsSync(dir) || keep.size === 0) return [];
  const removed: string[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (keep.has(f)) continue;
    const target = path.join(dir, f);
    try {
      if (fs.statSync(target).isFile()) {
        fs.rmSync(target);
        removed.push(f);
      }
    } catch {
      /* 单个文件失败不影响其他 */
    }
  }
  return removed;
}

/** 版本目录里的资源若还是 v1 全量布局，迁移时用这个把它们并进页面级 assets */
export function ingestVersionDir(pageDir: string, versionDir: string): IngestResult {
  const file = path.join(versionDir, 'index.html');
  if (!fs.existsSync(file)) return { html: '', assets: [], missing: [] };
  return ingestAssets(pageDir, fs.readFileSync(file, 'utf8'), versionDir, 'html');
}
