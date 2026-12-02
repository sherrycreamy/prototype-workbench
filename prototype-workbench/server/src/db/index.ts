import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) throw new Error('数据库尚未初始化');
  return db;
}

/** 初始化数据库：建数据目录、打开 WAL、按 user_version 顺序执行迁移 */
export function initDb(dataDir: string): Database.Database {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'app.db');
  const instance = new Database(dbPath);
  instance.pragma('journal_mode = WAL');
  instance.pragma('foreign_keys = ON');
  instance.pragma('busy_timeout = 5000');

  const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort();

  for (const file of files) {
    const version = Number(file.split('_')[0]);
    const current = (instance.pragma('user_version', { simple: true }) as number) || 0;
    if (version <= current) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    instance.exec(`BEGIN;\n${sql}\nPRAGMA user_version = ${version};\nCOMMIT;`);
  }

  db = instance;
  return instance;
}

export function closeDb(): void {
  db?.close();
  db = null;
}
