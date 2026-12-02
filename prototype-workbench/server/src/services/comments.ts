import fs from 'node:fs';
import path from 'node:path';
import type { CommentItem, CommentRect, CommentStatus } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';
import { safeResolve } from '../lib/fs.js';
import { readCommentsFile, writeCommentsFile } from '../protocol/files.js';
import { getPage, pageDir } from './pages.js';
import { emitEvent } from './events.js';

/**
 * 元素级评论：以 comments.json 为准，DB 只做查询索引。
 * 状态机：open → resolved（人改完/Agent 标解决）、open → stale（选择器失效）。
 */

interface CommentRow {
  id: string;
  project_id: string;
  page_id: string;
  version_no: number;
  selector: string;
  rect_json: string;
  text: string;
  status: string;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
  resolved_version: number | null;
}

function rowToItem(row: CommentRow): CommentItem {
  let rect: CommentRect = { x: 0, y: 0, w: 0, h: 0 };
  try {
    rect = JSON.parse(row.rect_json || '{}') as CommentRect;
  } catch {
    /* 保持默认 */
  }
  return {
    id: row.id,
    selector: row.selector,
    rect,
    text: row.text,
    status: row.status as CommentStatus,
    version: row.version_no,
    pageId: row.page_id,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    resolvedBy: (row.resolved_by as 'human' | 'agent' | null) ?? null,
    resolvedVersion: row.resolved_version,
  };
}

function indexComment(projectId: string, pageId: string, item: CommentItem): void {
  getDb()
    .prepare(
      `INSERT INTO comments (id, project_id, page_id, version_no, selector, rect_json, text, status, created_at, resolved_at, resolved_by, resolved_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status, text=excluded.text,
         resolved_at=excluded.resolved_at, resolved_by=excluded.resolved_by, resolved_version=excluded.resolved_version`,
    )
    .run(
      item.id,
      projectId,
      pageId,
      item.version,
      item.selector,
      JSON.stringify(item.rect ?? {}),
      item.text,
      item.status,
      item.createdAt,
      item.resolvedAt ?? null,
      item.resolvedBy ?? null,
      item.resolvedVersion ?? null,
    );
}

export interface AddCommentInput {
  selector: string;
  text: string;
  rect?: CommentRect;
  version?: number;
}

export function addComment(dataDir: string, pageId: string, input: AddCommentInput): CommentItem {
  const page = getPage(pageId);
  if (!page) throw new Error('页面不存在');
  if (!input.selector?.trim()) throw new Error('选择器不能为空');
  if (!input.text?.trim()) throw new Error('评论内容不能为空');
  const dir = pageDir(dataDir, pageId);
  const file = readCommentsFile(dir);
  const item: CommentItem = {
    id: newId(),
    selector: input.selector.trim(),
    rect: input.rect ?? { x: 0, y: 0, w: 0, h: 0 },
    text: input.text.trim(),
    status: 'open',
    version: input.version ?? page.current_version,
    createdAt: now(),
    pageId,
    resolvedAt: null,
    resolvedBy: null,
    resolvedVersion: null,
  };
  writeCommentsFile(dir, [...file.items, item]);
  indexComment(page.project_id, pageId, item);
  emitEvent('comment.created', {
    projectId: page.project_id,
    pageId,
    message: item.text.slice(0, 40),
    data: { commentId: item.id, selector: item.selector },
  });
  return item;
}

export function listComments(
  dataDir: string,
  filter: { projectId?: string; pageId?: string; status?: string } = {},
): Array<CommentItem & { pageId: string; projectId: string }> {
  const status = filter.status || 'open';
  const rows = getDb()
    .prepare(
      `SELECT * FROM comments
       WHERE (? IS NULL OR project_id = ?)
         AND (? IS NULL OR page_id = ?)
         AND (? = 'all' OR status = ?)
       ORDER BY created_at DESC`,
    )
    .all(
      filter.projectId ?? null,
      filter.projectId ?? null,
      filter.pageId ?? null,
      filter.pageId ?? null,
      status,
      status,
    ) as CommentRow[];
  return rows.map((r) => ({ ...rowToItem(r), projectId: r.project_id }));
}

/** 评论以文件为准：DB 空但文件里有内容时，从文件补索引 */
export function reindexPageComments(dataDir: string, pageId: string): number {
  const page = getPage(pageId);
  if (!page) return 0;
  const dir = pageDir(dataDir, pageId);
  if (!fs.existsSync(path.join(dir, 'comments.json'))) return 0;
  const file = readCommentsFile(dir);
  for (const item of file.items) indexComment(page.project_id, pageId, item);
  return file.items.length;
}

export function updateComment(
  dataDir: string,
  commentId: string,
  patch: { status?: string; resolvedVersion?: number; resolvedBy?: string; text?: string },
): CommentItem {
  const row = getDb().prepare('SELECT * FROM comments WHERE id = ?').get(commentId) as CommentRow | undefined;
  if (!row) throw new Error('评论不存在');
  const dir = pageDir(dataDir, row.page_id);
  const file = readCommentsFile(dir);
  const i = file.items.findIndex((c) => c.id === commentId);
  if (i < 0) throw new Error('评论在页面文件里已不存在，请刷新后重试');
  const current = file.items[i];
  const next: CommentItem = {
    ...current,
    status: (patch.status as CommentStatus) ?? current.status,
    text: patch.text ?? current.text,
  };
  if (next.status === 'resolved') {
    next.resolvedAt = current.resolvedAt ?? now();
    const by = patch.resolvedBy ?? current.resolvedBy ?? 'human';
    next.resolvedBy = by === 'agent' ? 'agent' : 'human';
    next.resolvedVersion = patch.resolvedVersion ?? current.resolvedVersion;
  }
  file.items[i] = next;
  writeCommentsFile(dir, file.items);
  indexComment(row.project_id, row.page_id, next);
  // 来自评论的待办：评论处理完就自动完成，不用再手动勾
  if (next.status === 'resolved' && current.status !== 'resolved') {
    getDb()
      .prepare("UPDATE todos SET done = 1 WHERE target_type = 'comment' AND target_id = ?")
      .run(commentId);
  }
  emitEvent('comment.updated', {
    projectId: row.project_id,
    pageId: row.page_id,
    data: { commentId, status: next.status },
  });
  return next;
}

/**
 * 按「当前版本 DOM 的完整命中结果」同步状态：没命中的 open → stale，命中了的 stale → open。
 * 必须是双向的：单向标记会让一次误判（例如预览历史版本、DOM 尚未就绪）永久污染评论，
 * 而且元素回来之后也再也不会恢复成待处理。
 */
export function markStale(
  dataDir: string,
  pageId: string,
  validSelectors: Set<string>,
): { staleCount: number; restoredCount: number } {
  const page = getPage(pageId);
  if (!page) return { staleCount: 0, restoredCount: 0 };
  const dir = pageDir(dataDir, pageId);
  const file = readCommentsFile(dir);
  let staleCount = 0;
  let restoredCount = 0;
  const items = file.items.map((c) => {
    const hit = validSelectors.has(c.selector);
    if (c.status === 'open' && !hit) {
      staleCount += 1;
      const stale: CommentItem = { ...c, status: 'stale' };
      indexComment(page.project_id, pageId, stale);
      return stale;
    }
    if (c.status === 'stale' && hit) {
      restoredCount += 1;
      const reopened: CommentItem = { ...c, status: 'open' };
      indexComment(page.project_id, pageId, reopened);
      return reopened;
    }
    return c;
  });
  if (staleCount || restoredCount) writeCommentsFile(dir, items);
  return { staleCount, restoredCount };
}

export function openCommentCount(projectId: string): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM comments WHERE project_id = ? AND status = 'open'")
    .get(projectId) as { n: number };
  return row.n;
}

/** 软删除：文件里留一条 status=deleted 的记录，保留历史，界面不再展示 */
export function deleteComment(dataDir: string, commentId: string): void {
  const row = getDb().prepare('SELECT * FROM comments WHERE id = ?').get(commentId) as CommentRow | undefined;
  if (!row) return;
  const dir = pageDir(dataDir, row.page_id);
  const file = readCommentsFile(dir);
  const items = file.items.map((c) => (c.id === commentId ? { ...c, status: 'deleted' as CommentStatus } : c));
  writeCommentsFile(dir, items);
  getDb().prepare("UPDATE comments SET status = 'deleted' WHERE id = ?").run(commentId);
  emitEvent('comment.deleted', {
    projectId: row.project_id,
    pageId: row.page_id,
    data: { commentId },
  });
}

export { safeResolve };
