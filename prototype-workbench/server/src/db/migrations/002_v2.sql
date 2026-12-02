-- v2：文件为准、索引为辅。新增协议相关列与评论、调用日志、全文索引。

ALTER TABLE projects ADD COLUMN source TEXT NOT NULL DEFAULT 'new';
ALTER TABLE projects ADD COLUMN style_id TEXT;
ALTER TABLE projects ADD COLUMN data_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE prototype_versions ADD COLUMN manifest_json TEXT;
ALTER TABLE prototype_versions ADD COLUMN asset_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE documents ADD COLUMN file_path TEXT;

ALTER TABLE style_cards ADD COLUMN design_md TEXT;
ALTER TABLE style_cards ADD COLUMN tokens_json TEXT;
ALTER TABLE style_cards ADD COLUMN preview_path TEXT;
ALTER TABLE style_cards ADD COLUMN builtin_key TEXT;

CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  version_no INTEGER NOT NULL DEFAULT 0,
  selector TEXT NOT NULL,
  rect_json TEXT NOT NULL DEFAULT '{}',
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT,
  resolved_version INTEGER
);
CREATE INDEX idx_comments_page ON comments(page_id, status);
CREATE INDEX idx_comments_project ON comments(project_id, status);

CREATE TABLE mcp_calls (
  id TEXT PRIMARY KEY,
  tool TEXT NOT NULL,
  args_digest TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_mcp_calls_time ON mcp_calls(created_at DESC);

CREATE VIRTUAL TABLE search_index USING fts5(
  kind UNINDEXED,
  ref_id UNINDEXED,
  project_id UNINDEXED,
  title,
  body,
  tokenize = 'unicode61'
);

INSERT OR IGNORE INTO settings (key, value) VALUES ('data_version', '1');
INSERT OR IGNORE INTO settings (key, value) VALUES ('mcp_enabled', '1');
INSERT OR IGNORE INTO settings (key, value) VALUES ('watch_files', '1');
INSERT OR IGNORE INTO settings (key, value) VALUES ('watch_debounce_ms', '3000');
