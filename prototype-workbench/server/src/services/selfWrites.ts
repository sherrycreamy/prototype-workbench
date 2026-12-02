import { hashText } from '../lib/hash.js';

/**
 * 自写抑制：我们自己往页面文件写内容时，监听器不该把它当成「外部改动」再存一版。
 * 记「页面 + 内容哈希 + 时间」，窗口内同内容的变更直接忽略。
 *
 * 放在独立模块里，是为了让 services/pages.ts（写）和 services/watcher.ts（读）
 * 都只依赖这个叶子模块，避免循环引用。
 */

const WINDOW_MS = 15_000;
const recent = new Map<string, number>();

function keyOf(pageId: string, html: string): string {
  return `${pageId}:${hashText(html, 16)}`;
}

function prune(nowMs: number): void {
  for (const [k, at] of recent) {
    if (nowMs - at > WINDOW_MS) recent.delete(k);
  }
}

export function markSelfWrite(pageId: string, html: string, at = Date.now()): void {
  prune(at);
  recent.set(keyOf(pageId, html), at);
}

export function isSelfWrite(pageId: string, html: string, at = Date.now()): boolean {
  prune(at);
  const hit = recent.get(keyOf(pageId, html));
  return hit !== undefined && at - hit <= WINDOW_MS;
}

/** 测试用：清空记录 */
export function resetSelfWrites(): void {
  recent.clear();
}
