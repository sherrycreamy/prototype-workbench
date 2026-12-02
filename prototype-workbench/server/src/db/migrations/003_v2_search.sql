-- 全局搜索（第二版统一实现）
-- 002 里建的 search_index 用的是 unicode61，中文只能整词命中；
-- 这里换成 trigram，中文可以按子串搜。旧表直接重建，数据由 rebuildSearchIndex 从业务表回填。

DROP TABLE IF EXISTS search_index;

CREATE TABLE IF NOT EXISTS search_docs (
  rowid INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  project_id TEXT,
  project_name TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  href TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (kind, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_search_docs_project ON search_docs(project_id);
CREATE INDEX IF NOT EXISTS idx_search_docs_title ON search_docs(title);

CREATE VIRTUAL TABLE search_index USING fts5(
  title,
  body,
  tokenize = 'trigram'
);
