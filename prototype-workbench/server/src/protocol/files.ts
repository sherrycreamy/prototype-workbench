import fs from 'node:fs';
import path from 'node:path';
import type {
  CommentsFile,
  CommentItem,
  DocEntry,
  DocsFile,
  PageEntry,
  PagesFile,
  ProjectFile,
  VersionManifest,
} from '@workbench/shared';
import { DATA_VERSION } from '@workbench/shared';
import { readJson, writeJson } from '../lib/fs.js';

/** 协议文件读写。调用方传入的目录必须已通过 safeResolve 校验。 */

export const PAGES_FILE = ['prototypes', 'pages.json'] as const;
export const DOCS_FILE = ['docs', 'docs.json'] as const;
export const COMMENTS_FILE = 'comments.json';
export const MANIFEST_FILE = 'manifest.json';
export const PROJECT_FILE = 'project.json';

function emptyPages(): PagesFile {
  return { version: DATA_VERSION, pages: [] };
}

export function readPagesFile(projectDir: string): PagesFile {
  const file = path.join(projectDir, ...PAGES_FILE);
  const data = readJson<PagesFile | null>(file, null);
  if (!data || !Array.isArray(data.pages)) return emptyPages();
  return { version: data.version ?? DATA_VERSION, pages: data.pages };
}

export function writePagesFile(projectDir: string, pages: PageEntry[]): void {
  const file = path.join(projectDir, ...PAGES_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, { version: DATA_VERSION, pages } satisfies PagesFile);
}

export function upsertPageEntry(projectDir: string, entry: PageEntry): void {
  const file = readPagesFile(projectDir);
  const i = file.pages.findIndex((p) => p.id === entry.id);
  if (i >= 0) file.pages[i] = entry;
  else file.pages.push(entry);
  writePagesFile(projectDir, file.pages);
}

export function removePageEntry(projectDir: string, pageId: string): void {
  const file = readPagesFile(projectDir);
  writePagesFile(
    projectDir,
    file.pages.filter((p) => p.id !== pageId),
  );
}

export function readDocsFile(projectDir: string): DocsFile {
  const file = path.join(projectDir, ...DOCS_FILE);
  const data = readJson<DocEntry[] | DocsFile | null>(file, null);
  if (!data) return { version: DATA_VERSION, docs: [] };
  if (Array.isArray(data)) return { version: DATA_VERSION, docs: data };
  return { version: data.version ?? DATA_VERSION, docs: Array.isArray(data.docs) ? data.docs : [] };
}

export function writeDocsFile(projectDir: string, docs: DocEntry[]): void {
  const file = path.join(projectDir, ...DOCS_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, { version: DATA_VERSION, docs } satisfies DocsFile);
}

export function upsertDocEntry(projectDir: string, entry: DocEntry): void {
  const file = readDocsFile(projectDir);
  const i = file.docs.findIndex((d) => d.id === entry.id);
  if (i >= 0) file.docs[i] = entry;
  else file.docs.push(entry);
  writeDocsFile(projectDir, file.docs);
}

export function emptyComments(): CommentsFile {
  return { version: DATA_VERSION, items: [] };
}

export function readCommentsFile(pageDir: string): CommentsFile {
  const data = readJson<CommentsFile | null>(path.join(pageDir, COMMENTS_FILE), null);
  if (!data || !Array.isArray(data.items)) return emptyComments();
  return { version: data.version ?? DATA_VERSION, items: data.items };
}

export function writeCommentsFile(pageDir: string, items: CommentItem[]): void {
  writeJson(path.join(pageDir, COMMENTS_FILE), { version: DATA_VERSION, items } satisfies CommentsFile);
}

export function emptyManifest(version: number, generatedAt: string): VersionManifest {
  return { version, generatedAt, assets: [] };
}

export function readManifest(versionDir: string): VersionManifest | null {
  return readJson<VersionManifest | null>(path.join(versionDir, MANIFEST_FILE), null);
}

export function writeManifest(versionDir: string, manifest: VersionManifest): void {
  writeJson(path.join(versionDir, MANIFEST_FILE), manifest);
}

export function readProjectFile(projectDir: string): ProjectFile | null {
  return readJson<ProjectFile | null>(path.join(projectDir, PROJECT_FILE), null);
}

export function writeProjectFile(projectDir: string, file: ProjectFile): void {
  writeJson(path.join(projectDir, PROJECT_FILE), file);
}
