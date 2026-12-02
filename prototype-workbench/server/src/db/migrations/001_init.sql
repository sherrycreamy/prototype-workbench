CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'web',
  cover_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_projects_deleted ON projects(deleted_at);

CREATE TABLE prototype_pages (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  current_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_pages_project ON prototype_pages(project_id, sort_order);

CREATE TABLE prototype_versions (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES prototype_pages(id),
  version_no INTEGER NOT NULL,
  file_path TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(page_id, version_no)
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  source_url TEXT,
  file_path TEXT,
  raw_html TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_assets_project ON assets(project_id, deleted_at);

CREATE TABLE style_cards (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  name TEXT NOT NULL,
  source_asset_id TEXT,
  colors_json TEXT NOT NULL DEFAULT '[]',
  typography_json TEXT NOT NULL DEFAULT '[]',
  radius_json TEXT NOT NULL DEFAULT '[]',
  spacing_json TEXT NOT NULL DEFAULT '[]',
  favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_styles_project ON style_cards(project_id);

CREATE TABLE prompt_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  selected_json TEXT NOT NULL DEFAULT '{}',
  requirement_text TEXT NOT NULL DEFAULT '',
  prompt_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_prompt_project ON prompt_sessions(project_id, created_at DESC);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL,
  template_id TEXT,
  markdown TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  current_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_docs_project ON documents(project_id);

CREATE TABLE document_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  version_no INTEGER NOT NULL,
  markdown TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(document_id, version_no)
);

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE todos (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  title TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_todos_project ON todos(project_id, done);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE trash (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  original_path TEXT NOT NULL,
  trashed_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
