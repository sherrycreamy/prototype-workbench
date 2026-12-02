#!/usr/bin/env node
/**
 * 迁移演练：备份 → 迁移 → 正常使用 → 回滚 → 再迁移。
 *
 * 用法（先 `npm run build`）：
 *   node scripts/migration-drill.mjs
 *
 * 在 /tmp/sd-drill 造一份 v1 形态的真实数据（有库、没协议文件），
 * 然后全程走 HTTP 接口跑一遍，像真用户那样升级与回退。
 * 任何一步不符合预期都会直接抛错退出。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const PORT = process.env.DRILL_PORT || '4407';
const dataDir = '/tmp/sd-drill';
const base = `http://127.0.0.1:${PORT}`;
const root = path.resolve(import.meta.dirname, '..');

const PAGE_HTML = (name) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${name}</title></head>
<body><h1>${name}</h1><button class="primary">提交订单</button><p>结算流程说明</p></body></html>`;

let proc = null;
const steps = [];

function ok(label, detail = '') {
  steps.push(`✓ ${label}${detail ? ` ${detail}` : ''}`);
  console.log(`✓ ${label}${detail ? ` ${detail}` : ''}`);
}

function assert(cond, message) {
  if (!cond) throw new Error(`断言失败：${message}`);
}

async function json(url, init) {
  const res = await fetch(`${base}${url}`, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${url} → ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

const post = (url, body) =>
  json(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });

async function start() {
  proc = spawn(process.execPath, ['server/dist/index.js'], {
    cwd: root,
    env: { ...process.env, SD_DATA_DIR: dataDir, SD_PORT: PORT, SD_NO_OPEN: '1', SD_SKIP_THUMBNAIL: '1' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const started = Date.now();
  while (Date.now() - started < 30_000) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      /* 等它起来 */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('服务没有起来');
}

async function stop() {
  if (!proc) return;
  proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 400));
  proc = null;
}

/** 把 v2 目录改回 v1 形态：删协议文件、清 DB 里的 v2 字段、版本号回退 */
function downgradeToV1(projectIds) {
  for (const pid of projectIds) {
    const dir = path.join(dataDir, 'projects', pid);
    const pagesFile = path.join(dir, 'prototypes', 'pages.json');
    const pageIds = fs.existsSync(pagesFile)
      ? JSON.parse(fs.readFileSync(pagesFile, 'utf8')).pages.map((p) => p.id)
      : fs
          .readdirSync(path.join(dir, 'prototypes'), { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name);

    for (const pageId of pageIds) {
      const pdir = path.join(dir, 'prototypes', pageId);
      const v1 = path.join(pdir, 'versions', 'v1');
      if (fs.existsSync(v1)) fs.rmSync(path.join(v1, 'manifest.json'), { force: true });
      fs.rmSync(path.join(pdir, 'comments.json'), { force: true });
      fs.rmSync(path.join(pdir, 'assets'), { recursive: true, force: true });
    }
    fs.rmSync(pagesFile, { force: true });
    fs.rmSync(path.join(dir, 'DESIGN.md'), { force: true });
    fs.rmSync(path.join(dir, 'dom-tokens.json'), { force: true });
    fs.rmSync(path.join(dir, 'docs', 'docs.json'), { force: true });
    const stylesDir = path.join(dir, 'styles');
    if (fs.existsSync(stylesDir)) {
      for (const s of fs.readdirSync(stylesDir)) fs.rmSync(path.join(stylesDir, s), { recursive: true, force: true });
    }
    const docsDir = path.join(dir, 'docs');
    if (fs.existsSync(docsDir)) {
      for (const f of fs.readdirSync(docsDir)) fs.rmSync(path.join(docsDir, f), { recursive: true, force: true });
    }
    const projectFile = path.join(dir, 'project.json');
    if (fs.existsSync(projectFile)) {
      const data = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
      delete data.dataVersion;
      fs.writeFileSync(projectFile, JSON.stringify(data));
    }
  }

  const db = new Database(path.join(dataDir, 'app.db'));
  db.pragma('journal_mode = WAL');
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'data_version'").run();
  db.prepare('UPDATE projects SET data_version = 1').run();
  db.prepare('UPDATE prototype_versions SET manifest_json = NULL, asset_count = 0').run();
  db.prepare('UPDATE documents SET file_path = NULL').run();
  db.prepare('UPDATE style_cards SET design_md = NULL, tokens_json = NULL, preview_path = NULL').run();
  db.close();
}

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

try {
  // 1. 造一份正常数据
  await start();
  const project = await post('/api/projects', { name: '迁移演练项目' });
  const projectId = project.id;
  const pageA = await post(`/api/projects/${projectId}/pages`, { name: '结算流程', html: PAGE_HTML('结算流程') });
  await post(`/api/projects/${projectId}/pages`, { name: '优惠券列表', html: PAGE_HTML('优惠券列表') });
  const doc = await post(`/api/projects/${projectId}/docs`, {
    title: '结算需求',
    markdown: '# 结算需求\n\n支持优惠券与发票。',
  });
  const style = await post(`/api/projects/${projectId}/styles/from-builtin`, { key: 'achromatic-ledger' });
  await post(`/api/projects/${projectId}/styles/${style.id}/apply`, {});
  ok('造数', `项目 1 / 页面 2 / 文档 1 / 风格 1`);
  await stop();

  // 2. 退回 v1 形态
  downgradeToV1([projectId]);
  ok('退回 v1 形态', '删掉 pages.json / docs.json / DESIGN.md / manifest.json，版本号=1');

  // 3. 用 v1 数据启动，应当提示需要升级
  await start();
  const before = await json('/api/system');
  assert(before.needsMigration === true, '应当提示需要迁移');
  assert(before.dataVersion === 1, `dataVersion 应为 1，实际 ${before.dataVersion}`);
  ok('v1 数据启动', `dataVersion=${before.dataVersion} needsMigration=${before.needsMigration}`);

  // 4. 先备份，再迁移
  const backup = await post('/api/backup', {});
  assert(backup.ok, '备份应当成功');
  ok('迁移前备份', backup.name);

  const report = await post('/api/migrate', {});
  assert(report.ok, '迁移应当成功');
  assert(report.fromVersion === 1 && report.toVersion === 2, `版本应为 1→2，实际 ${report.fromVersion}→${report.toVersion}`);
  assert(report.backup, '迁移报告里应当有备份名');
  const migrated = report.projects.find((p) => p.projectId === projectId);
  assert(migrated && migrated.status === 'migrated', '项目应当标记为已迁移');
  ok('迁移完成', `${migrated.pages} 页 / ${migrated.versions} 版本 / ${migrated.docs} 文档 / ${migrated.styles} 风格`);

  // 5. 协议文件应当补齐
  const pdir = path.join(dataDir, 'projects', projectId);
  const files = [
    ['projects/<id>/project.json', path.join(pdir, 'project.json')],
    ['prototypes/pages.json', path.join(pdir, 'prototypes', 'pages.json')],
    ['docs/docs.json', path.join(pdir, 'docs', 'docs.json')],
    [`docs/${doc.id}.md`, path.join(pdir, 'docs', `${doc.id}.md`)],
    [`styles/${style.id}/DESIGN.md`, path.join(pdir, 'styles', style.id, 'DESIGN.md')],
    [`styles/${style.id}/dom-tokens.json`, path.join(pdir, 'styles', style.id, 'dom-tokens.json')],
    [`prototypes/${pageA.id}/versions/v1/manifest.json`, path.join(pdir, 'prototypes', pageA.id, 'versions', 'v1', 'manifest.json')],
  ];
  for (const [label, file] of files) assert(fs.existsSync(file), `${label} 应当存在`);
  ok('协议文件补齐', `${files.length} 项全部就位`);

  const pagesJson = JSON.parse(fs.readFileSync(path.join(pdir, 'prototypes', 'pages.json'), 'utf8'));
  assert(pagesJson.pages.length === 2, 'pages.json 应当有 2 个页面');
  const docsJson = JSON.parse(fs.readFileSync(path.join(pdir, 'docs', 'docs.json'), 'utf8'));
  assert(docsJson.docs.length === 1, 'docs.json 应当有 1 篇文档');
  ok('清单一致', `页面 ${pagesJson.pages.length} / 文档 ${docsJson.docs.length}`);

  // 6. 迁移后照常使用：新建文档、存新版本、搜索
  const newDoc = await post(`/api/projects/${projectId}/docs`, { title: '迁移后新增', markdown: '# 新增\n\n迁移之后写的。' });
  const docsJson2 = JSON.parse(fs.readFileSync(path.join(pdir, 'docs', 'docs.json'), 'utf8'));
  assert(docsJson2.docs.length === 2, 'docs.json 应当跟着新增变成 2 条');
  await post(`/api/pages/${pageA.id}/versions`, { html: PAGE_HTML('结算流程 v2') });
  const search = await json(`/api/search?q=${encodeURIComponent('优惠券')}`);
  assert(search.total > 0, '搜索应当有结果');
  ok('迁移后可用', `新增文档 ${newDoc.id.slice(0, 6)}…、存新版本、搜索命中 ${search.total} 条`);

  // 7. 回滚
  const rolled = await post('/api/migrate/rollback', {});
  assert(rolled.ok, '回滚应当成功');
  await stop();
  await start();
  const after = await json('/api/system');
  assert(after.dataVersion === 1, `回滚后 dataVersion 应为 1，实际 ${after.dataVersion}`);
  assert(!fs.existsSync(path.join(pdir, 'prototypes', 'pages.json')), '回滚后协议文件应当消失');
  ok('回滚完成', `dataVersion=${after.dataVersion}，协议文件已撤销`);

  // 8. 再迁移一次
  const again = await post('/api/migrate', {});
  assert(again.ok, '二次迁移应当成功');
  assert(fs.existsSync(path.join(pdir, 'prototypes', 'pages.json')), '二次迁移应当重新生成协议文件');
  ok('再次迁移', `${again.fromVersion}→${again.toVersion}，协议文件重新生成`);

  console.log('\n演练通过，共 ' + steps.length + ' 步。');
} catch (err) {
  console.error('\n演练失败：', err.message);
  process.exitCode = 1;
} finally {
  await stop();
}
