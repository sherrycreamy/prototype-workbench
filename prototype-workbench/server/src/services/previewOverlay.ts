import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 预览页注入：把评论覆盖层脚本塞进返回的 HTML。
 * 原型文件本身一个字都不改，注入只发生在响应里。
 */

let cached: string | null = null;

function overlayFile(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../assets/preview-overlay.js'),
    path.resolve(here, '../../src/assets/preview-overlay.js'),
    path.resolve(process.cwd(), 'server/src/assets/preview-overlay.js'),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[0];
}

export function overlaySource(): string {
  if (cached) return cached;
  cached = fs.readFileSync(overlayFile(), 'utf8');
  return cached;
}

const TAG = '<script src="/api/preview/overlay.js" data-wb-injected="1"></script>';

/** 注入到 </body> 前；没有 body 就追加到末尾 */
export function injectOverlay(html: string): string {
  if (!html || html.includes('data-wb-injected')) return html;
  const idx = html.toLowerCase().lastIndexOf('</body>');
  if (idx >= 0) return `${html.slice(0, idx)}${TAG}${html.slice(idx)}`;
  return `${html}${TAG}`;
}
