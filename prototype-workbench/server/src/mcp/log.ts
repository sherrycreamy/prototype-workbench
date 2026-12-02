import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';
import type { CallRecord } from './types.js';

/**
 * 调用日志：mcp_calls 存一行结构化记录，mcp.log 追加一行人类可读文本。
 * 两者都只记参数摘要，HTML 正文一律不入库不落盘。
 */

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** 参数摘要：只留标量，字符串截断，长文本折叠成长度说明 */
export function argsDigest(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args || {})) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') {
      parts.push(v.length > 40 ? `${k}=<${v.length}字符>` : `${k}=${v}`);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      parts.push(`${k}=${v}`);
    } else if (Array.isArray(v)) {
      parts.push(`${k}=[${v.length}项]`);
    } else {
      parts.push(`${k}={…}`);
    }
  }
  const text = parts.join(' ');
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** 只入库不写文本日志：MCP 进程已自行写过文本，服务端收到上报时用这个 */
export function recordCallDb(entry: CallRecord): void {
  try {
    getDb()
      .prepare(
        'INSERT INTO mcp_calls (id, tool, args_digest, ok, error, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        newId(),
        entry.tool,
        entry.argsDigest,
        entry.ok ? 1 : 0,
        entry.error ?? null,
        Math.round(entry.durationMs),
        now(),
      );
  } catch {
    /* 索引不可写时不影响工具本身 */
  }
}

/** 进程内入库 + 文本日志（服务端自己调用工具时用）；MCP 进程请用 recordCallRemote */
export function recordCall(dataDir: string, entry: CallRecord): void {
  recordCallDb(entry);
  appendTextLog(dataDir, entry);
}

function appendTextLog(dataDir: string, entry: CallRecord): void {
  const dir = path.join(dataDir, 'logs');
  const file = path.join(dir, 'mcp.log');
  const line = `${new Date().toISOString()} ${entry.ok ? 'OK  ' : 'FAIL'} ${entry.tool} ${
    entry.durationMs.toFixed(0)
  }ms ${entry.argsDigest}${entry.error ? ` → ${entry.error}` : ''}\n`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_LOG_BYTES) {
      fs.renameSync(file, `${file}.1`);
    }
    fs.appendFileSync(file, line, 'utf8');
  } catch {
    /* 日志写不了不阻断调用 */
  }
}

/** MCP 进程侧：只写文本日志，结构化记录上报给服务端入库 */
export function recordCallRemote(
  dataDir: string,
  api: { request: (m: 'POST', p: string, body?: unknown) => Promise<unknown> },
  entry: CallRecord,
): void {
  appendTextLog(dataDir, entry);
  void api.request('POST', '/api/mcp/calls', entry).catch(() => {});
}

export function listRecentCalls(limit = 50): Array<Record<string, unknown>> {
  try {
    return getDb().prepare('SELECT * FROM mcp_calls ORDER BY created_at DESC LIMIT ?').all(limit) as Array<
      Record<string, unknown>
    >;
  } catch {
    return [];
  }
}
