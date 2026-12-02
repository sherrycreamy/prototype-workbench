import fs from 'node:fs';
import path from 'node:path';
import type { DocEntry, Document, DocumentVersion, Template } from '@workbench/shared';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';
import { atomicWrite, safeResolve } from '../lib/fs.js';
import { moveToTrash } from '../lib/trash.js';
import { writeDocsFile } from '../protocol/files.js';
import { safeIndex, safeRemove } from './search.js';
import { markdownToDocx } from './docFormats.js';

export const DEFAULT_TEMPLATE = `# 需求文档：[功能名称]

## 1. 背景与目标
说明为什么要做这个功能，解决什么问题。

## 2. 用户与场景
- 目标用户：
- 使用场景：

## 3. 功能需求
### 3.1 主要流程
1. 
2. 

### 3.2 异常与边界
- 

## 4. 视觉与交互
参考原型页面，说明关键交互和状态。

## 5. 验收标准
- [ ] 
`;

export function ensureDefaultTemplate(): void {
  const db = getDb();
  const count = (db.prepare('SELECT COUNT(*) AS n FROM templates').get() as { n: number }).n;
  if (count === 0) {
    const ts = now();
    db.prepare('INSERT INTO templates (id, name, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
      newId(), '标准 PRD', DEFAULT_TEMPLATE, ts, ts,
    );
  }
}

export function listTemplates(): Template[] {
  return getDb().prepare('SELECT * FROM templates ORDER BY created_at').all() as Template[];
}

export function createTemplate(name: string, content: string): Template {
  const id = newId();
  const ts = now();
  getDb().prepare('INSERT INTO templates (id, name, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, name, content, ts, ts);
  return getDb().prepare('SELECT * FROM templates WHERE id = ?').get(id) as Template;
}

export function patchTemplate(id: string, patch: { name?: string; content?: string }): Template {
  const current = getDb().prepare('SELECT * FROM templates WHERE id = ?').get(id) as Template | undefined;
  if (!current) throw new Error('模板不存在');
  getDb().prepare('UPDATE templates SET name = ?, content = ?, updated_at = ? WHERE id = ?').run(
    patch.name ?? current.name, patch.content ?? current.content, now(), id,
  );
  return getDb().prepare('SELECT * FROM templates WHERE id = ?').get(id) as Template;
}

export function deleteTemplate(id: string): void {
  getDb().prepare('DELETE FROM templates WHERE id = ?').run(id);
}

export function listDocs(projectId: string): Document[] {
  return getDb().prepare('SELECT * FROM documents WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as Document[];
}

export function getDoc(id: string): Document | undefined {
  return getDb().prepare('SELECT * FROM documents WHERE id = ?').get(id) as Document | undefined;
}

/** 文档正文的落盘路径 */
export function docFilePath(dataDir: string, doc: Document): string {
  return safeResolve(dataDir, 'projects', doc.project_id as string, 'docs', `${doc.id}.md`);
}

function docEntry(doc: Document): DocEntry {
  return {
    id: doc.id,
    title: doc.title,
    file: `${doc.id}.md`,
    currentVersion: doc.current_version,
    status: doc.status,
    updatedAt: doc.updated_at,
  };
}

/** 把某个项目的文档清单整体写回 docs/ docs.json（索引是投影，每次全量重写，避免漂移） */
export function syncDocsFile(dataDir: string, projectId: string): void {
  const dir = safeResolve(dataDir, 'projects', projectId);
  writeDocsFile(
    dir,
    listDocs(projectId).map((doc) => docEntry(doc)),
  );
}

/**
 * 文件是唯一真源：磁盘上的 .md 与索引不一致时，以文件为准回填索引并记一版。
 * 文件被删掉时，用索引正文补回来，避免用户手抖丢内容。
 */
export function syncDocFromFile(dataDir: string, id: string): { doc: Document; pulledFromFile: boolean } | null {
  const doc = getDoc(id);
  if (!doc) return null;
  const file = docFilePath(dataDir, doc);
  let onDisk: string | null = null;
  try {
    if (fs.existsSync(file)) onDisk = fs.readFileSync(file, 'utf8');
  } catch {
    onDisk = null;
  }
  if (onDisk === null) {
    atomicWrite(file, doc.markdown as string);
    return { doc, pulledFromFile: false };
  }
  if (onDisk === doc.markdown) return { doc, pulledFromFile: false };
  const ts = now();
  getDb().prepare('UPDATE documents SET markdown = ?, updated_at = ? WHERE id = ?').run(onDisk, ts, id);
  saveDocVersion(id, onDisk);
  syncDocsFile(dataDir, doc.project_id as string);
  safeIndex('doc', id);
  return { doc: getDoc(id)!, pulledFromFile: true };
}

export function createDoc(dataDir: string, projectId: string, input: { title: string; templateId?: string | null; markdown?: string }): Document {
  const id = newId();
  const ts = now();
  let markdown = input.markdown || '';
  if (!markdown && input.templateId) {
    const tpl = getDb().prepare('SELECT content FROM templates WHERE id = ?').get(input.templateId) as { content: string } | undefined;
    if (tpl) markdown = tpl.content;
  }
  getDb()
    .prepare('INSERT INTO documents (id, project_id, title, template_id, markdown, status, current_version, created_at, updated_at, file_path) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)')
    .run(id, projectId, input.title, input.templateId || null, markdown, 'draft', ts, ts, `docs/${id}.md`);
  const docDir = safeResolve(dataDir, 'projects', projectId, 'docs');
  fs.mkdirSync(docDir, { recursive: true });
  atomicWrite(path.join(docDir, `${id}.md`), markdown);
  saveDocVersion(id, markdown);
  syncDocsFile(dataDir, projectId);
  safeIndex('doc', id);
  return getDoc(id)!;
}

export function saveDocVersion(docId: string, markdown: string): DocumentVersion {
  const db = getDb();
  const next = (db.prepare('SELECT COALESCE(MAX(version_no),0)+1 AS n FROM document_versions WHERE document_id = ?').get(docId) as { n: number }).n;
  const version: DocumentVersion = {
    id: newId(), document_id: docId, version_no: next, markdown, created_at: now(),
  };
  const tx = db.transaction(() => {
    db.prepare('INSERT INTO document_versions (id, document_id, version_no, markdown, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(version.id, docId, next, markdown, version.created_at);
    db.prepare('UPDATE documents SET current_version = ?, updated_at = ? WHERE id = ?').run(next, version.created_at, docId);
  });
  tx();
  return version;
}

export function updateDoc(dataDir: string, id: string, patch: { title?: string; markdown?: string; status?: string }, createVersion = true): Document {
  // 先吃掉磁盘上的外部改动，避免用户这次保存把别人的编辑直接覆盖掉
  syncDocFromFile(dataDir, id);
  const current = getDoc(id);
  if (!current) throw new Error('文档不存在');
  const markdown = patch.markdown ?? current.markdown;
  getDb().prepare('UPDATE documents SET title = ?, markdown = ?, status = ?, updated_at = ?, file_path = ? WHERE id = ?').run(
    patch.title ?? current.title, markdown, patch.status ?? current.status, now(), `docs/${id}.md`, id,
  );
  const projectId = current.project_id as string;
  atomicWrite(docFilePath(dataDir, current), markdown);
  if (createVersion && patch.markdown !== undefined && patch.markdown !== current.markdown) saveDocVersion(id, markdown);
  syncDocsFile(dataDir, projectId);
  safeIndex('doc', id);
  return getDoc(id)!;
}

export function listDocVersions(docId: string): DocumentVersion[] {
  return getDb().prepare('SELECT * FROM document_versions WHERE document_id = ? ORDER BY version_no').all(docId) as DocumentVersion[];
}

export function deleteDoc(dataDir: string, id: string): void {
  const doc = getDoc(id);
  if (!doc) throw new Error('文档不存在');
  const projectId = doc.project_id as string;
  const file = safeResolve(dataDir, 'projects', projectId, 'docs', `${id}.md`);
  moveToTrash(dataDir, 'doc', id, file);
  getDb().prepare('DELETE FROM document_versions WHERE document_id = ?').run(id);
  getDb().prepare('DELETE FROM documents WHERE id = ?').run(id);
  syncDocsFile(dataDir, projectId);
  safeRemove('doc', id);
}

/** 把截图保存到文档资源目录，返回可在 Markdown 里引用的相对路径 */
export function saveScreenshot(dataDir: string, projectId: string, docId: string, base64: string): string {
  const match = base64.match(/^data:(image\/\w+);base64,(.+)$/s);
  if (!match) throw new Error('截图格式不正确');
  const ext = match[1].split('/')[1].replace('jpeg', 'jpg');
  const name = `screenshot-${Date.now()}-${newId()}.${ext}`;
  const assetsDir = safeResolve(dataDir, 'projects', projectId, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  atomicWrite(path.join(assetsDir, name), Buffer.from(match[2], 'base64'));
  return `../assets/${name}`;
}

export type DocExportFormat = 'md' | 'docx';

interface ExportResult {
  type: 'md' | 'zip' | 'docx';
  name: string;
  buffer: Buffer;
  warnings: string[];
}

/**
 * 导出成品。md 是原来的行为（纯 md，含本地图时打包 zip）；docx 会真正把图片嵌进
 * word/media，仍是纯本机生成。真源始终是 .md，导出不写回文件、不产生新版本。
 */
export async function exportDoc(dataDir: string, docId: string, format: DocExportFormat = 'md'): Promise<ExportResult> {
  const doc = getDoc(docId);
  if (!doc) throw new Error('文档不存在');
  const projectId = doc.project_id as string;
  const md = doc.markdown as string;

  if (format === 'docx') {
    const { buffer, warnings } = await markdownToDocx(md, {
      resolveImage: (src) => {
        // 只兑现文档自己引用的 ../assets/<file>；外链/越界路径一律不读、不联网
        const cleaned = src.split(/[?#]/)[0].replace(/\\/g, '/');
        if (!/^(?:\.\.\/)?assets\/[A-Za-z0-9._-]+$/.test(cleaned)) return null;
        const name = path.basename(cleaned);
        if (!/\.(png|jpe?g|gif|webp|bmp)$/i.test(name)) return null;
        let file: string;
        try { file = safeResolve(dataDir, 'projects', projectId, 'assets', name); }
        catch { return null; }
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
        return { buffer: fs.readFileSync(file), ext: path.extname(file).slice(1).toLowerCase() };
      },
    });
    return { type: 'docx', name: `${doc.title}.docx`, buffer, warnings };
  }

  const hasImages = /!\[[^\]]*\]\([^)]*assets\//.test(md);
  if (!hasImages) {
    return { type: 'md', name: `${doc.title}.md`, buffer: Buffer.from(md, 'utf8'), warnings: [] };
  }
  const chunks: Buffer[] = [];
  const archiver = (await import('archiver')).default;
  await new Promise<void>((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolve());
    archive.on('error', reject);
    archive.append(md, { name: `${doc.title}.md` });
    const assetsDir = safeResolve(dataDir, 'projects', projectId, 'assets');
    if (fs.existsSync(assetsDir)) archive.directory(assetsDir, 'assets');
    void archive.finalize();
  });
  return { type: 'zip', name: `${doc.title}-含图片.zip`, buffer: Buffer.concat(chunks), warnings: [] };
}
