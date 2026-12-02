/** 项目目录内的明文协议文件类型（pages.json / docs.json / comments.json / manifest.json / project.json） */

/** 数据格式版本；v1 = 仅 SQLite + 简单文件，v2 = 文件为准 */
export const DATA_VERSION = 2;

export interface ProjectFile {
  id: string;
  name: string;
  platform: 'web' | 'app' | 'miniapp';
  /** 该项目已升级到的数据版本 */
  dataVersion: number;
  /** 当前套用的风格卡 ID */
  styleId?: string | null;
  source?: 'new' | 'import';
  created_at: string;
  updated_at?: string;
}

export interface PageEntry {
  id: string;
  name: string;
  /** 相对页面目录的入口文件，固定 index.html */
  path: string;
  currentVersion: number;
  platform: string;
  updatedAt: string;
}

export interface PagesFile {
  version: number;
  pages: PageEntry[];
}

export interface DocEntry {
  id: string;
  title: string;
  /** 相对 docs 目录的 md 文件名 */
  file: string;
  currentVersion: number;
  status: string;
  updatedAt: string;
}

export interface DocsFile {
  version: number;
  docs: DocEntry[];
}

export type CommentStatus = 'open' | 'resolved' | 'stale' | 'deleted';

export interface CommentRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CommentItem {
  id: string;
  pageId: string;
  /** 评论时的版本号 */
  version: number;
  /** 元素选择器；stale 时仍保留原值 */
  selector: string;
  rect: CommentRect;
  text: string;
  status: CommentStatus;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: 'human' | 'agent' | null;
  resolvedVersion: number | null;
}

export interface CommentsFile {
  version: number;
  items: CommentItem[];
}

export interface VersionManifest {
  version: number;
  generatedAt: string;
  /** 该版本引用的资源文件名（sha1 前 12 位 + 扩展名） */
  assets: string[];
}
