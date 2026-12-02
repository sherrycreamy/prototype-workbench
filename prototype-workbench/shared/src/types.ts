/** 前后端共享的实体类型定义 */

export type Platform = 'web' | 'app' | 'miniapp';

export interface Project {
  id: string;
  name: string;
  platform: Platform;
  cover_path: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** v2：项目来源与当前套用的风格卡 */
  source?: 'new' | 'import';
  style_id?: string | null;
  data_version?: number;
}

export interface ProjectWithStats extends Project {
  page_count: number;
  doc_count: number;
  last_version: number;
  /** v2：待处理评论数，首页角标用 */
  open_comment_count?: number;
}

export interface PrototypePage {
  id: string;
  project_id: string;
  name: string;
  sort_order: number;
  current_version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface PrototypeVersion {
  id: string;
  page_id: string;
  version_no: number;
  file_path: string;
  source: string;
  note: string;
  created_at: string;
  /** v2：该版本引用的资源清单与数量 */
  manifest_json?: string | null;
  asset_count?: number;
}

export type AssetType = 'url' | 'image' | 'html';

export interface Asset {
  id: string;
  project_id: string;
  type: AssetType;
  title: string;
  source_url: string | null;
  file_path: string | null;
  raw_html: string | null;
  tags: string[];
  favorite: number;
  created_at: string;
  deleted_at: string | null;
}

export interface TypographyItem {
  size: number;
  weight: number;
  sample: string;
}

export interface StyleCard {
  id: string;
  project_id: string;
  name: string;
  source_asset_id: string | null;
  colors_json: string;
  typography_json: string;
  radius_json: string;
  spacing_json: string;
  favorite: number;
  created_at: string;
  updated_at: string;
  /** v2：双文件协议 */
  design_md?: string | null;
  tokens_json?: string | null;
  preview_path?: string | null;
  builtin_key?: string | null;
}

export interface StyleCardParsed {
  id: string;
  project_id: string;
  name: string;
  source_asset_id: string | null;
  colors: string[];
  typography: TypographyItem[];
  radius: number[];
  spacing: number[];
  favorite: number;
  created_at: string;
  updated_at: string;
  /** v2：预览图相对路径，没有则为 null */
  preview_path: string | null;
  /** v2：来自哪套内置风格；自己抓的或提取的为 null */
  builtin_key: string | null;
}

export interface PromptSession {
  id: string;
  project_id: string;
  selected_json: string;
  requirement_text: string;
  prompt_text: string;
  created_at: string;
}

export interface Document {
  id: string;
  project_id: string;
  title: string;
  template_id: string | null;
  markdown: string;
  status: string;
  current_version: number;
  created_at: string;
  updated_at: string;
  /** v2：正文文件相对路径 */
  file_path?: string | null;
}

export interface DocumentVersion {
  id: string;
  document_id: string;
  version_no: number;
  markdown: string;
  created_at: string;
}

export interface Template {
  id: string;
  name: string;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface Todo {
  id: string;
  project_id: string;
  title: string;
  target_type: 'page' | 'doc' | 'project' | 'comment' | null;
  target_id: string | null;
  done: number;
  note: string;
  due_date: string | null;
  created_at: string;
}

export interface TrashItem {
  id: string;
  entity_type: string;
  entity_id: string;
  original_path: string;
  trashed_path: string;
  created_at: string;
}

export interface SaveState {
  status: 'saving' | 'saved' | 'error';
  message?: string;
}
