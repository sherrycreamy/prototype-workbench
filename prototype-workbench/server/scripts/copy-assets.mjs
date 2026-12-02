import fs from 'node:fs';
import path from 'node:path';

/** 把 src 下的非 TS 静态资源复制到 dist，保证 build 产物自包含 */

function copyDir(from, to, filter) {
  if (!fs.existsSync(from)) return 0;
  fs.mkdirSync(to, { recursive: true });
  let n = 0;
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      n += copyDir(src, dst, filter);
    } else if (!filter || filter(entry.name)) {
      fs.copyFileSync(src, dst);
      n += 1;
    }
  }
  return n;
}

const sqlCount = copyDir(path.resolve('src/db/migrations'), path.resolve('dist/db/migrations'), (f) =>
  /^\d+_.*\.sql$/.test(f),
);
process.stdout.write(`迁移 SQL 已复制到 dist（${sqlCount} 个）\n`);

const assetCount = copyDir(path.resolve('src/assets'), path.resolve('dist/assets'));
if (assetCount > 0) process.stdout.write(`静态资源已复制到 dist（${assetCount} 个）\n`);
