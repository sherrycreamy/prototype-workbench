import fs from 'node:fs';
import path from 'node:path';
import { MAX_HTML_BYTES, validateHtml } from '../lib/html.js';
import { ToolError } from './types.js';

/**
 * 工具入参守卫：路径、体积、HTML 合法性。
 * 任何一条不过都直接抛 ToolError，调用方拿不到半成品。
 */

/** 路径必须落在数据目录内，越界拒绝（含符号链接场景下的字符串穿越） */
export function guardPath(dataDir: string, target: string, label = '路径'): string {
  if (typeof target !== 'string' || !target.trim()) throw new ToolError(`${label}不能为空`);
  const root = path.resolve(dataDir);
  const resolved = path.isAbsolute(target) ? path.resolve(target) : path.resolve(root, target);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new ToolError(`${label}越界：只允许数据目录内的路径（${root}）`);
  }
  return resolved;
}

/** 读取图片等本地文件前的检查：在目录内、存在、不超过上限 */
export function guardExistingFile(dataDir: string, target: string, label = '文件'): string {
  const file = guardPath(dataDir, target, label);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new ToolError(`${label}不存在：${file}`);
  const size = fs.statSync(file).size;
  if (size > MAX_HTML_BYTES) throw new ToolError(`${label}超过 10MB 上限（当前 ${(size / 1024 / 1024).toFixed(1)}MB）`);
  return file;
}

/** HTML 写入前校验：非空、不超 10MB、首尾标签齐全、不引外域脚本 */
export function guardHtml(html: unknown, label = 'HTML'): string {
  if (typeof html !== 'string' || !html.trim()) throw new ToolError(`${label}不能为空`);
  const check = validateHtml(html);
  if (!check.valid) throw new ToolError(check.error || `${label}不合法`);
  const external = findExternalScripts(html);
  if (external.length) {
    throw new ToolError(
      `${label}引用了外域脚本，本机工具不允许加载外部脚本：${external.slice(0, 3).join(', ')}`,
    );
  }
  return html;
}

/** 找出指向外域的 <script src>；http 到 127.0.0.1 / localhost 视为本地 */
export function findExternalScripts(html: string): string[] {
  const out: string[] = [];
  const re = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const src = m[1].trim();
    if (/^(https?:)?\/\//i.test(src) || /^file:/i.test(src)) {
      if (/^(https?:)?\/\/(127\.0\.0\.1|localhost)([:/]|$)/i.test(src)) continue;
      out.push(src);
    }
  }
  return out;
}

export function requireString(args: Record<string, unknown>, key: string, label = key): string {
  const v = args[key];
  if (typeof v !== 'string' || !v.trim()) throw new ToolError(`缺少必要参数 ${label}`);
  return v.trim();
}

export function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

export function requireOneOf(args: Record<string, unknown>, keys: string[]): string {
  const hit = keys.find((k) => typeof args[k] === 'string' && (args[k] as string).trim());
  if (!hit) throw new ToolError(`需要提供 ${keys.join(' 或 ')} 之一`);
  return (args[hit] as string).trim();
}
