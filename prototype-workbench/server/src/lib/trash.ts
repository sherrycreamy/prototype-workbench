import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/index.js';
import { newId, now } from './id.js';
import { safeResolve } from './fs.js';

/** 软删除 + 文件移入回收目录，不物理抹掉 */
export function moveToTrash(dataDir: string, entityType: string, entityId: string, sourcePath: string | null): string {
  const id = newId();
  const trashDir = safeResolve(dataDir, 'trash', `${Date.now()}-${entityType}-${entityId}`);
  let trashedPath = '';
  if (sourcePath && fs.existsSync(sourcePath)) {
    fs.mkdirSync(path.dirname(trashDir), { recursive: true });
    fs.renameSync(sourcePath, trashDir);
    trashedPath = trashDir;
  }
  getDb()
    .prepare(
      'INSERT INTO trash (id, entity_type, entity_id, original_path, trashed_path, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, entityType, entityId, sourcePath || '', trashedPath, now());
  return id;
}

export function restoreFromTrash(trashId: string): void {
  const db = getDb();
  const row = db.prepare('SELECT * FROM trash WHERE id = ?').get(trashId) as
    | { id: string; entity_type: string; entity_id: string; original_path: string; trashed_path: string }
    | undefined;
  if (!row) throw new Error('回收站记录不存在');
  if (row.trashed_path && fs.existsSync(row.trashed_path)) {
    fs.mkdirSync(path.dirname(row.original_path), { recursive: true });
    fs.renameSync(row.trashed_path, row.original_path);
  }
  db.prepare('DELETE FROM trash WHERE id = ?').run(trashId);
  const tableMap: Record<string, string> = {
    project: 'projects',
    page: 'prototype_pages',
    asset: 'assets',
    doc: 'documents',
  };
  const table = tableMap[row.entity_type];
  if (table) {
    const col = table === 'projects' ? 'deleted_at' : table === 'prototype_pages' || table === 'assets' ? 'deleted_at' : null;
    if (col) db.prepare(`UPDATE ${table} SET ${col} = NULL WHERE id = ?`).run(row.entity_id);
  }
}
