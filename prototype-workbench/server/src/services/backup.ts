import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeResolve } from '../lib/fs.js';
import { getDb, closeDb, initDb } from '../db/index.js';

/** archiver / unzipper 只在备份与恢复时用，惰性加载避免拖慢启动 */
async function loadArchiver() {
  return (await import('archiver')).default;
}
async function loadUnzipper() {
  return (await import('unzipper')).default;
}

export type BackupPrefix = 'backup' | 'pre-migrate';

const NAME_RE = /^(backup|pre-migrate)-\d{8}-\d{9}\.zip$/;

function stamp(): string {
  const d = new Date();
  const p = (n: number, len = 2) => String(n).padStart(len, '0');
  // 精确到毫秒，避免同一秒内连续备份互相覆盖
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`;
}

export async function createBackup(dataDir: string, prefix: BackupPrefix = 'backup'): Promise<string> {
  // WAL 模式下最新数据可能还在 app.db-wal 中，先 checkpoint 合并进主文件。
  // 不能 closeDb 后再打包——关闭瞬间 app.db 会被 checkpoint 重写，archiver 扫描目录时可能漏掉该文件。
  try {
    getDb().pragma('wal_checkpoint(FULL)');
  } catch {
    // 数据库未初始化时忽略
  }
  const backupsDir = safeResolve(dataDir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const name = `${prefix}-${stamp()}.zip`;
  const zipPath = path.join(backupsDir, name);
  const archiver = await loadArchiver();
  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 6 } });
    output.on('close', () => resolve());
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    // 打包整个目录，必须带上 app.db-wal：checkpoint 可能因并发读锁未完全合并，
    // WAL 里仍有最新数据；SQLite 打开时会自动重放 WAL，恢复才完整。
    archive.directory(dataDir, false, (entry) => {
      if (entry.name === 'backups' || entry.name.startsWith('backups/')) return false;
      return entry;
    });
    void archive.finalize();
  });
  return name;
}

export function listBackups(dataDir: string): { name: string; size: number; created_at: string }[] {
  const dir = safeResolve(dataDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.zip'))
    .map((name) => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, created_at: st.mtime.toISOString() };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/** 找一个最新的指定前缀备份 */
export function latestBackup(dataDir: string, prefix: BackupPrefix = 'pre-migrate'): string | null {
  const items = listBackups(dataDir).filter((b) => b.name.startsWith(`${prefix}-`));
  return items.length ? items[0].name : null;
}

/**
 * 解压覆盖当前数据目录。
 * SQLite 连接持有旧文件句柄和 WAL，必须先关闭再解压，否则恢复后读到的还是旧数据。
 */
/** 跨设备时 rename 会失败，退化为复制后删除 */
function moveEntry(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch {
    fs.cpSync(from, to, { recursive: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

/** 逐条解压并等待每条写完，避免 Extract 的 close 早于实际落盘 */
async function extractZipTo(zipPath: string, targetDir: string): Promise<void> {
  const unzipper = await loadUnzipper();
  const directory = await unzipper.Open.file(zipPath);
  const root = path.resolve(targetDir);
  for (const entry of directory.files) {
    const rel = entry.path.replace(/\\/g, '/');
    const dest = path.resolve(root, rel);
    if (dest !== root && !dest.startsWith(root + path.sep)) throw new Error('备份内容包含越界路径');
    if (entry.type === 'Directory') {
      fs.mkdirSync(dest, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(dest);
      entry
        .stream()
        .on('error', reject)
        .pipe(out)
        .on('close', resolve)
        .on('error', reject);
    });
  }
}

export async function extractBackup(
  dataDir: string,
  name: string,
  options: { autoBackup?: boolean; clean?: boolean } = {},
): Promise<{ autoBackup: string | null }> {
  if (!NAME_RE.test(name)) throw new Error('备份文件名不合法');
  const zipPath = safeResolve(dataDir, 'backups', name);
  if (!fs.existsSync(zipPath)) throw new Error('备份文件不存在');

  const autoBackup = options.autoBackup === false ? null : await createBackup(dataDir);

  // 先解压到暂存目录并校验完整性，确认可用后再替换，避免「删了旧的、新的没解开」
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-unzip-'));
  let stash: string | null = null;

  try {
    await extractZipTo(zipPath, stage);

    if (!fs.existsSync(path.join(stage, 'app.db'))) {
      throw new Error('备份内容不完整：缺少 app.db，已保留当前数据');
    }

    closeDb();
    for (const suffix of ['-wal', '-shm']) {
      const sideFile = path.join(dataDir, `app.db${suffix}`);
      if (fs.existsSync(sideFile)) fs.rmSync(sideFile);
    }

    // clean 模式把现有内容整体挪走，恢复到备份时刻的精确状态
    if (options.clean) {
      stash = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-restore-'));
      for (const entry of fs.readdirSync(dataDir)) {
        if (entry === 'backups') continue;
        moveEntry(path.join(dataDir, entry), path.join(stash, entry));
      }
    }

    for (const entry of fs.readdirSync(stage)) {
      const target = path.join(dataDir, entry);
      if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
      moveEntry(path.join(stage, entry), target);
    }

    if (stash) {
      fs.rmSync(stash, { recursive: true, force: true });
      stash = null;
    }
  } finally {
    if (stash) fs.rmSync(stash, { recursive: true, force: true });
    fs.rmSync(stage, { recursive: true, force: true });
    initDb(dataDir); // 无论成败都要恢复数据库连接，避免服务进入不可用状态
  }

  return { autoBackup };
}

/** 恢复前先自动备份当前数据，再解压覆盖 */
export async function restoreBackup(dataDir: string, name: string): Promise<{ autoBackup: string }> {
  const result = await extractBackup(dataDir, name, { autoBackup: true });
  return { autoBackup: result.autoBackup! };
}
