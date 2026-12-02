#!/usr/bin/env node
/**
 * 性能核对：冷启动、保存、搜索、MCP 读。
 *
 * 用法（先 `npm run build`）：
 *   node scripts/perf-check.mjs
 *
 * 会在 /tmp/sd-perf-data 造 20 个项目 × 5 个页面，然后逐项计时。
 * 数字是这台机器的实测值，不是承诺；用来发现回归。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = process.env.PERF_PORT || '4399';
const base = `http://127.0.0.1:${PORT}`;
const dataDir = '/tmp/sd-perf-data';

const PAGE_HTML = (i) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>页面${i}</title></head>
<body><h1>结算流程 ${i}</h1><button class="primary">提交订单</button>
<p>这是第 ${i} 个页面的正文，用于搜索索引与保存性能测试。</p></body></html>`;

function pct(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

async function json(url, init) {
  const res = await fetch(`${base}${url}`, init);
  if (!res.ok) throw new Error(`${url} → ${res.status}`);
  return res.json();
}

const post = (url, body) =>
  json(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function waitHealthy(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });

const t0 = Date.now();
const proc = spawn(process.execPath, ['server/dist/index.js'], {
  env: { ...process.env, SD_DATA_DIR: dataDir, SD_PORT: PORT, SD_NO_OPEN: '1', SD_SKIP_THUMBNAIL: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

try {
  if (!(await waitHealthy())) throw new Error('服务没有起来');
  const coldMs = Date.now() - t0;

  // 造数据
  const pageIds = [];
  const seedStart = Date.now();
  for (let p = 0; p < 20; p += 1) {
    const project = await post('/api/projects', { name: `性能项目 ${p}` });
    for (let i = 0; i < 5; i += 1) {
      const page = await post(`/api/projects/${project.id}/pages`, { name: `结算流程 ${p}-${i}`, html: PAGE_HTML(i) });
      pageIds.push(page.id);
    }
    await post(`/api/projects/${project.id}/docs`, {
      title: `需求 ${p}`,
      markdown: `# 需求 ${p}\n\n结算流程要支持优惠券与发票。`,
    });
  }
  const seedMs = Date.now() - seedStart;

  // 保存：连续 20 次生成新版本
  const saveTimes = [];
  for (let i = 0; i < 20; i += 1) {
    const pageId = pageIds[i % pageIds.length];
    const started = performance.now();
    await post(`/api/pages/${pageId}/versions`, { html: PAGE_HTML(100 + i) });
    saveTimes.push(performance.now() - started);
  }

  // 搜索：中文 3 字（走 FTS）与 2 字（走 LIKE）
  const searchTimes = [];
  for (let i = 0; i < 20; i += 1) {
    const started = performance.now();
    await json(`/api/search?q=${encodeURIComponent(i % 2 ? '结算流程' : '订单')}`);
    searchTimes.push(performance.now() - started);
  }

  // MCP 读：Agent 拿页面内容的路径
  const readTimes = [];
  for (let i = 0; i < 50; i += 1) {
    const started = performance.now();
    await json(`/api/pages/${pageIds[i % pageIds.length]}/meta`);
    readTimes.push(performance.now() - started);
  }

  const rows = [
    ['冷启动（进程起到 /api/health 可用）', `${coldMs} ms`, '< 2000 ms'],
    ['造数（20 项目 / 100 页面 / 20 文档）', `${seedMs} ms`, '—'],
    ['保存新版本 p50 / p95', `${pct(saveTimes, 0.5).toFixed(0)} / ${pct(saveTimes, 0.95).toFixed(0)} ms`, 'p95 < 300 ms'],
    ['搜索 p50 / p95', `${pct(searchTimes, 0.5).toFixed(0)} / ${pct(searchTimes, 0.95).toFixed(0)} ms`, 'p95 < 200 ms'],
    ['MCP 读（页面 meta）p50 / p95', `${pct(readTimes, 0.5).toFixed(0)} / ${pct(readTimes, 0.95).toFixed(0)} ms`, 'p95 < 100 ms'],
  ];

  const width = Math.max(...rows.map((r) => [...r[0]].length));
  console.log('');
  for (const [name, value, target] of rows) {
    console.log(`${name.padEnd(width)}  ${value.padStart(12)}   目标 ${target}`);
  }
  console.log('');
} finally {
  proc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
}
