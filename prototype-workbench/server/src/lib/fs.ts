import fs from 'node:fs';
import path from 'node:path';

/** 所有文件访问的第一道门：解析后必须仍在 root 内 */
export function safeResolve(root: string, ...segments: string[]): string {
  const rootAbs = path.resolve(root);
  const target = path.resolve(rootAbs, ...segments);
  if (target !== rootAbs && !target.startsWith(rootAbs + path.sep)) {
    throw new Error('路径越界：拒绝访问数据目录之外的位置');
  }
  return target;
}

/** 原子写入：同目录临时文件 → fsync → rename，避免半写入 */
export function atomicWrite(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(file: string, value: unknown): void {
  atomicWrite(file, JSON.stringify(value, null, 2));
}

export function fileExists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}
