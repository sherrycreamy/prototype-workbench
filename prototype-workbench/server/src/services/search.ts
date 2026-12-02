import { getDb } from '../db/index.js';
import { now } from '../lib/id.js';

/**
 * 全局搜索：跨项目找页面、文档、风格卡。
 *
 * 事实来源是普通表 search_docs（好排序、好统计、好加字段）；
 * 检索走 FTS5 的 trigram 分词器，中文可以按子串命中。
 * trigram 的硬限制是最少 3 个字，1–2 个字的查询退回 LIKE。
 */

export type SearchKind = 'project' | 'page' | 'doc' | 'style';

export const KIND_LABEL: Record<SearchKind, string> = {
  project: '项目',
  page: '原型页面',
  doc: '需求文档',
  style: '风格卡',
};

export interface SearchHit {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle: string;
  projectId: string | null;
  projectName: string | null;
  href: string;
  updatedAt: string;
}

export interface SearchGroup {
  kind: SearchKind;
  label: string;
  items: SearchHit[];
}

export interface SearchResult {
  query: string;
  tookMs: number;
  strategy: 'fts' | 'like';
  total: number;
  groups: SearchGroup[];
}

const BODY_LIMIT = 4000;

function clip(text: string, limit = BODY_LIMIT): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit) : flat;
}

function pageHref(projectId: string, pageId: string): string {
  return `/project/${projectId}/prototypes?page=${pageId}`;
}

/* ------------------------------- 索引写入 ------------------------------- */

interface EntityRow {
  kind: SearchKind;
  entity_id: string;
  project_id: string | null;
  project_name: string | null;
  title: string;
  body: string;
  href: string;
}

/** 读一个实体当前该进索引的内容；实体不存在或已删除则返回 null */
function loadEntity(kind: SearchKind, id: string): EntityRow | null {
  const db = getDb();
  if (kind === 'project') {
    const row = db.prepare('SELECT id, name, platform FROM projects WHERE id = ?').get(id) as
      | { id: string; name: string; platform: string | null }
      | undefined;
    if (!row) return null;
    return {
      kind,
      entity_id: row.id,
      project_id: row.id,
      project_name: row.name,
      title: row.name,
      body: clip(row.platform ?? ''),
      href: `/project/${row.id}`,
    };
  }
  if (kind === 'page') {
    const row = db
      .prepare(
        `SELECT p.id, p.name, p.project_id, p.current_version, pr.name AS project_name
         FROM prototype_pages p JOIN projects pr ON pr.id = p.project_id
         WHERE p.id = ? AND p.deleted_at IS NULL`,
      )
      .get(id) as
      | { id: string; name: string; project_id: string; current_version: number; project_name: string }
      | undefined;
    if (!row) return null;
    return {
      kind,
      entity_id: row.id,
      project_id: row.project_id,
      project_name: row.project_name,
      title: row.name,
      body: clip(`${row.project_name} 原型页面 v${row.current_version}`),
      href: pageHref(row.project_id, row.id),
    };
  }
  if (kind === 'doc') {
    const row = db
      .prepare(
        `SELECT d.id, d.title, d.markdown, d.project_id, pr.name AS project_name
         FROM documents d JOIN projects pr ON pr.id = d.project_id
         WHERE d.id = ?`,
      )
      .get(id) as
      | { id: string; title: string; markdown: string; project_id: string; project_name: string }
      | undefined;
    if (!row) return null;
    return {
      kind,
      entity_id: row.id,
      project_id: row.project_id,
      project_name: row.project_name,
      title: row.title,
      body: clip(`${row.project_name} ${row.markdown ?? ''}`),
      href: `/project/${row.project_id}/docs`,
    };
  }
  const row = db
    .prepare(
      `SELECT s.id, s.name, s.colors_json, s.project_id, pr.name AS project_name
       FROM style_cards s JOIN projects pr ON pr.id = s.project_id
       WHERE s.id = ?`,
    )
    .get(id) as
    | { id: string; name: string; colors_json: string; project_id: string; project_name: string }
    | undefined;
  if (!row) return null;
  let colors: string[] = [];
  try {
    colors = JSON.parse(row.colors_json || '[]');
  } catch {
    colors = [];
  }
  return {
    kind,
    entity_id: row.id,
    project_id: row.project_id,
    project_name: row.project_name,
    title: row.name,
    body: clip(`${row.project_name} 风格卡 ${colors.join(' ')}`),
    href: `/project/${row.project_id}/styles`,
  };
}

/** 单个实体入索引；参数只有 kind + id，调用方不用搬数据 */
export function indexEntity(kind: SearchKind, id: string): void {
  const db = getDb();
  const entity = loadEntity(kind, id);
  if (!entity) {
    removeEntity(kind, id);
    return;
  }
  const ts = now();
  const existing = db
    .prepare('SELECT rowid AS rid FROM search_docs WHERE kind = ? AND entity_id = ?')
    .get(kind, id) as { rid: number } | undefined;

  const rowid = db.transaction(() => {
    let rid: number;
    if (existing) {
      db.prepare(
        `UPDATE search_docs SET project_id=?, project_name=?, title=?, body=?, href=?, updated_at=?
         WHERE rowid=?`,
      ).run(
        entity.project_id,
        entity.project_name,
        entity.title,
        entity.body,
        entity.href,
        ts,
        existing.rid,
      );
      rid = existing.rid;
    } else {
      const info = db
        .prepare(
          `INSERT INTO search_docs (kind, entity_id, project_id, project_name, title, body, href, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(kind, id, entity.project_id, entity.project_name, entity.title, entity.body, entity.href, ts);
      rid = Number(info.lastInsertRowid);
    }
    db.prepare('DELETE FROM search_index WHERE rowid = ?').run(rid);
    db.prepare('INSERT INTO search_index (rowid, title, body) VALUES (?, ?, ?)').run(
      rid,
      entity.title,
      entity.body,
    );
    return rid;
  })();

  if (!rowid) removeEntity(kind, id);
}

export function removeEntity(kind: SearchKind, id: string): void {  const db = getDb();
  const existing = db
    .prepare('SELECT rowid AS rid FROM search_docs WHERE kind = ? AND entity_id = ?')
    .get(kind, id) as { rid: number } | undefined;
  if (!existing) return;
  db.transaction(() => {
    db.prepare('DELETE FROM search_index WHERE rowid = ?').run(existing.rid);
    db.prepare('DELETE FROM search_docs WHERE rowid = ?').run(existing.rid);
  })();
}

/** 全量重建：删索引 → 扫三张业务表 → 重建。索引删了也不会丢数据。 */
export function rebuildSearchIndex(): { projects: number; pages: number; docs: number; styles: number } {
  const db = getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM search_index').run();
    db.prepare('DELETE FROM search_docs').run();
  })();

  const projects = db.prepare('SELECT id FROM projects').all() as { id: string }[];
  const pages = db
    .prepare('SELECT id FROM prototype_pages WHERE deleted_at IS NULL')
    .all() as { id: string }[];
  const docs = db.prepare('SELECT id FROM documents').all() as { id: string }[];
  const styles = db.prepare('SELECT id FROM style_cards').all() as { id: string }[];

  for (const p of projects) indexEntity('project', p.id);
  for (const p of pages) indexEntity('page', p.id);
  for (const d of docs) indexEntity('doc', d.id);
  for (const s of styles) indexEntity('style', s.id);

  return { projects: projects.length, pages: pages.length, docs: docs.length, styles: styles.length };
}

/* -------------------------------- 查询 -------------------------------- */

/** 业务写入后调这个：索引失败绝不能影响业务本身 */
export function safeIndex(kind: SearchKind, id: string): void {
  try {
    indexEntity(kind, id);
  } catch {
    // 索引是附属品，坏了下次重建即可
  }
}

export function safeRemove(kind: SearchKind, id: string): void {
  try {
    removeEntity(kind, id);
  } catch {
    // 同上
  }
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function toHit(row: {
  kind: string;
  entity_id: string;
  title: string;
  project_name: string | null;
  href: string;
  updated_at: string;
  project_id: string | null;
}): SearchHit {
  return {
    kind: row.kind as SearchKind,
    id: row.entity_id,
    title: row.title,
    subtitle: row.project_name || '',
    projectId: row.project_id,
    projectName: row.project_name,
    href: row.href,
    updatedAt: row.updated_at,
  };
}

/**
 * 搜索入口。
 * - ≥3 个字：FTS5 trigram（`"关键词"` 短语匹配，避免被拆成单独的字）
 * - 1–2 个字：LIKE 子串扫描（trigram 覆盖不到，数据量小，够快）
 */
export function searchAll(rawQuery: string, limit = 8): SearchResult {
  const started = performance.now();
  const query = rawQuery.trim();
  const empty: SearchResult = {
    query,
    tookMs: 0,
    strategy: 'like',
    total: 0,
    groups: [],
  };
  if (!query) return empty;

  const db = getDb();
  const chars = [...query].length;
  const strategy: 'fts' | 'like' = chars >= 3 ? 'fts' : 'like';

  const perKind = Math.max(1, limit);
  const hits: SearchHit[] = [];

  const kinds: SearchKind[] = ['project', 'page', 'doc', 'style'];
  for (const kind of kinds) {
    let rows: {
      kind: string;
      entity_id: string;
      title: string;
      project_name: string | null;
      href: string;
      updated_at: string;
      project_id: string | null;
    }[];
    try {
      if (strategy === 'fts') {
        // FTS5 的 MATCH 里双引号是短语，正好用来搜「结算页」这种连续串
        const phrase = `"${query.replace(/"/g, '""')}"`;
        rows = db
          .prepare(
            `SELECT d.kind, d.entity_id, d.title, d.project_name, d.href, d.updated_at, d.project_id
             FROM search_index f JOIN search_docs d ON d.rowid = f.rowid
             WHERE f MATCH ? AND d.kind = ?
             ORDER BY rank LIMIT ?`,
          )
          .all(phrase, kind, perKind) as typeof rows;
      } else {
        const like = `%${escapeLike(query)}%`;
        rows = db
          .prepare(
            `SELECT kind, entity_id, title, project_name, href, updated_at, project_id
             FROM search_docs
             WHERE kind = ? AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')
             ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(kind, like, like, perKind) as typeof rows;
      }
    } catch {
      // 索引还没建好或 MATCH 语法异常时退回 LIKE，不让搜索整体失败
      const like = `%${escapeLike(query)}%`;
      rows = db
        .prepare(
          `SELECT kind, entity_id, title, project_name, href, updated_at, project_id
           FROM search_docs
           WHERE kind = ? AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(kind, like, like, perKind) as typeof rows;
    }
    // 标题命中的排前面，其次按更新时间
    rows.sort((a, b) => {
      const at = a.title.includes(query) ? 0 : 1;
      const bt = b.title.includes(query) ? 0 : 1;
      if (at !== bt) return at - bt;
      return a.updated_at < b.updated_at ? 1 : -1;
    });
    for (const row of rows) hits.push(toHit(row));
  }

  const groups: SearchGroup[] = kinds
    .map((kind) => ({
      kind,
      label: KIND_LABEL[kind],
      items: hits.filter((h) => h.kind === kind),
    }))
    .filter((g) => g.items.length > 0);

  return {
    query,
    strategy,
    tookMs: Math.round((performance.now() - started) * 100) / 100,
    total: hits.length,
    groups,
  };
}
