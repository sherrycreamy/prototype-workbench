import fs from 'node:fs';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { getDb } from '../db/index.js';
import { getBoolSetting, getNumberSetting, setSetting } from '../lib/settings.js';
import { getPage, pageDir, saveVersion, versionHtml } from './pages.js';
import { isSelfWrite } from './selfWrites.js';
import { emitEvent } from './events.js';

/**
 * 外部改动监听：Agent 或用编辑器直接改页面 index.html 时，自动存成一个新版本。
 *
 * 三条规矩：
 * 1. 防抖：默认 3 秒内的多次写入只产生一个版本（可配）。
 * 2. 自写抑制：我们自己的写入不算外部改动（内容哈希 + 15 秒窗口）。
 * 3. 内容没变就不存版：和当前版本内容一致时直接跳过。
 */

export const WATCH_KEY = 'watch_files';
export const DEBOUNCE_KEY = 'watch_debounce_ms';

export interface WatchStatus {
  enabled: boolean;
  debounceMs: number;
  watching: number;
  lastEvent: { pageId: string; at: string; note: string } | null;
}

interface WatchState {
  watcher: FSWatcher | null;
  dataDir: string | null;
  timers: Map<string, NodeJS.Timeout>;
  /** 防抖期间攒下的次数，用于测试断言「连续 3 次写入只存 1 版」 */
  bursts: Map<string, number>;
  lastEvent: WatchStatus['lastEvent'];
}

const state: WatchState = {
  watcher: null,
  dataDir: null,
  timers: new Map(),
  bursts: new Map(),
  lastEvent: null,
};

export function watchStatus(): WatchStatus {
  return {
    enabled: Boolean(state.watcher),
    debounceMs: getNumberSetting(DEBOUNCE_KEY, 3000),
    watching: state.timers.size + (state.watcher ? 1 : 0),
    lastEvent: state.lastEvent,
  };
}

/** 从 index.html 的绝对路径反推页面：<data>/projects/<pid>/prototypes/<pageId>/index.html */
export function pageIdFromPath(dataDir: string, file: string): string | null {
  const rel = path.relative(dataDir, file);
  if (rel.startsWith('..')) return null;
  const parts = rel.split(path.sep);
  if (parts.length !== 5) return null;
  if (parts[0] !== 'projects' || parts[2] !== 'prototypes' || parts[4] !== 'index.html') return null;
  return parts[3];
}

/** 真正处理一次外部改动：内容没变 / 自写 / 页面不存在都跳过 */
export function handleExternalChange(dataDir: string, pageId: string): { saved: boolean; reason: string } {
  const page = getPage(pageId);
  if (!page) return { saved: false, reason: '页面不存在或已删除' };

  const file = path.join(pageDir(dataDir, pageId), 'index.html');
  if (!fs.existsSync(file)) return { saved: false, reason: '文件不存在' };

  let html: string;
  try {
    html = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { saved: false, reason: `读取失败：${(err as Error).message}` };
  }
  if (!html.trim()) return { saved: false, reason: '文件为空' };

  if (isSelfWrite(pageId, html)) return { saved: false, reason: '自己写的，忽略' };

  // 和工作区文件比没意义（那就是同一个文件），要跟「最后一个版本的存档」比
  try {
    if (page.current_version > 0) {
      const latest = versionHtml(dataDir, pageId, page.current_version);
      if (latest === html) return { saved: false, reason: '内容未变化' };
    }
  } catch {
    // 存档读不到时照常存版，宁可多一版也不丢改动
  }

  try {
    const version = saveVersion(dataDir, pageId, html, 'file-watch', '检测到外部改动，自动存版');
    state.lastEvent = { pageId, at: version.created_at, note: `v${version.version_no}` };
    return { saved: true, reason: `已存为 v${version.version_no}` };
  } catch (err) {
    return { saved: false, reason: `存版失败：${(err as Error).message}` };
  }
}

function scheduleChange(dataDir: string, pageId: string, debounceMs: number): void {
  state.bursts.set(pageId, (state.bursts.get(pageId) ?? 0) + 1);
  const existing = state.timers.get(pageId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    state.timers.delete(pageId);
    const times = state.bursts.get(pageId) ?? 1;
    state.bursts.delete(pageId);
    try {
      const result = handleExternalChange(dataDir, pageId);
      if (process.env.SD_DEBUG_WATCH) console.error('[watch] handle', pageId, result);
      if (result.saved) {
        emitEvent('file.changed', {
          pageId,
          message: `检测到外部改动：${result.reason}`,
          data: { merged: times },
        });
      }
    } catch {
      // 监听器不能把服务搞挂；下一次 change 还会再来
    }
  }, debounceMs);
  timer.unref?.();
  state.timers.set(pageId, timer);
}

export async function startWatcher(dataDir: string): Promise<WatchStatus> {
  await stopWatcher();
  state.dataDir = dataDir;
  const debounceMs = getNumberSetting(DEBOUNCE_KEY, 3000);
  // chokidar 4 不再支持 glob，只能盯目录再自己筛路径。
  // 盯 projects 根目录：新建的项目/页面会自动被覆盖，不用重启监听。
  const root = path.join(dataDir, 'projects');
  fs.mkdirSync(root, { recursive: true });

  state.watcher = chokidar.watch(root, {
    // 不忽略初始扫描：启动时顺手把「服务没开的时候被改过的页面」也认出来，
    // 内容没变的情况靠后面的内容比对挡掉，不会平白多出版本。
    ignoreInitial: false,
    // 等文件写完再报，避免读到半个文件
    awaitWriteFinish: { stabilityThreshold: Math.min(600, debounceMs), pollInterval: 100 },
    depth: 6,
    // 测试进程跑在临时目录里，fsevents 对「新建目录后立刻写入」的事件合并不可靠，
    // 会随机丢事件；轮询慢一点但确定。生产环境仍走 fsevents。
    ...(process.env.VITEST ? { usePolling: true, interval: 100, binaryInterval: 300 } : {}),
  });

  const onFile = (file: string) => {
    const pageId = pageIdFromPath(dataDir, file);
    if (process.env.SD_DEBUG_WATCH) console.error('[watch] event', file, '->', pageId);
    if (pageId) scheduleChange(dataDir, pageId, debounceMs);
  };
  state.watcher.on('add', onFile);
  state.watcher.on('change', onFile);

  // 初次扫描没走完就新建目录时，chokidar 会漏掉这些新文件的 add/change。
  // 等一次 ready 再返回（监听已挂上，初始扫描的事件不会丢），
  // 代价是启动多几十毫秒；扫描异常慢时最多等 1.5s，不能把服务卡住。
  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(done, 1500);
    timer.unref?.();
    state.watcher!.once('ready', () => {
      clearTimeout(timer);
      done();
    });
  });
  state.watcher.on('error', () => {
    // 监听失败不阻断服务；状态接口会显示 enabled=false
  });

  setSetting(WATCH_KEY, '1');
  return watchStatus();
}

export async function stopWatcher(): Promise<WatchStatus> {
  for (const timer of state.timers.values()) clearTimeout(timer);
  state.timers.clear();
  state.bursts.clear();
  if (state.watcher) {
    await state.watcher.close();
    state.watcher = null;
  }
  try {
    setSetting(WATCH_KEY, '0');
  } catch {
    // 数据库可能已关（进程退出路径），忽略
  }
  return watchStatus();
}

/** 按设置决定是否启动；启动时不动 settings，避免把「关」翻成「开」 */
export async function startWatcherIfEnabled(dataDir: string): Promise<boolean> {
  let enabled = true;
  try {
    enabled = getBoolSetting(WATCH_KEY, true);
  } catch {
    enabled = true;
  }
  if (!enabled) return false;
  const status = await startWatcher(dataDir);
  return status.enabled;
}

/** 手动把某个页面当前文件存成一版（界面上「现在就存」按钮用） */
export function captureNow(dataDir: string, pageId: string): { saved: boolean; reason: string } {
  return handleExternalChange(dataDir, pageId);
}

/** 测试用：等所有排队的防抖都跑完 */
export function flushPending(): Promise<void> {
  const pending = [...state.timers.keys()];
  return new Promise((resolve) => {
    if (pending.length === 0) {
      resolve();
      return;
    }
    setTimeout(resolve, getNumberSetting(DEBOUNCE_KEY, 3000) + 200);
  });
}

/** 已删除页面的定时器清理（页面删除时调用） */
export function forgetPage(pageId: string): void {
  const timer = state.timers.get(pageId);
  if (timer) clearTimeout(timer);
  state.timers.delete(pageId);
  state.bursts.delete(pageId);
}

/** 供测试用：不依赖 chokidar，直接验证「防抖 + 自写抑制 + 不重复存版」 */
export function simulateChange(pageId: string, times = 1): void {
  if (!state.dataDir) return;
  const debounceMs = getNumberSetting(DEBOUNCE_KEY, 3000);
  for (let i = 0; i < times; i += 1) scheduleChange(state.dataDir, pageId, debounceMs);
}

/** 最近一次外部改动事件的页面数（调试用） */
export function pendingCount(): number {
  return state.timers.size;
}

/** 项目下的页面 id 清单，供索引重建后重新挂监听（chokidar 的 glob 已覆盖，仅作自检） */
export function watchedPageIds(dataDir: string): string[] {
  const rows = getDb()
    .prepare('SELECT id FROM prototype_pages WHERE deleted_at IS NULL')
    .all() as { id: string }[];
  return rows.map((r) => r.id).filter((id) => fs.existsSync(pageDir(dataDir, id)));
}
