import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiClient, ApiResponse } from './types.js';
import { ToolError } from './types.js';

/**
 * MCP 与工作台之间只走本机 HTTP，不直接读写 SQLite。
 * 这样两个进程不会争写锁，业务逻辑也只有一份。
 */

export interface BridgeOptions {
  host?: string;
  port?: number;
  /** 服务不可用时是否尝试拉起；测试里关掉 */
  autoLaunch?: boolean;
  /** 拉起后等待健康检查的最长时间 */
  launchTimeoutMs?: number;
}

export function resolveBaseUrl(opts: BridgeOptions = {}): string {
  const host = opts.host || process.env.SD_HOST || '127.0.0.1';
  const port = opts.port || Number(process.env.SD_PORT || 4321);
  return `http://${host}:${port}`;
}

class HttpApi implements ApiClient {
  constructor(private readonly baseUrl: string) {}

  async request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: unknown): Promise<ApiResponse> {
    const url = `${this.baseUrl}${path}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: payload === undefined ? undefined : { 'content-type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch (err) {
      throw new ToolError(`无法连接工作台服务（${this.baseUrl}）：${(err as Error).message}`);
    }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON 原样返回，交给调用方判断 */
    }
    return { status: res.status, body };
  }
}

async function isHealthy(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean };
    return body?.ok === true;
  } catch {
    return false;
  }
}

/** 尝试后台拉起服务，最多等 timeoutMs；返回是否在时限内就绪 */
export async function launchServer(baseUrl: string, timeoutMs = 5000): Promise<boolean> {
  if (await isHealthy(baseUrl)) return true;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const entry = path.resolve(here, '../index.js');
  if (!fs.existsSync(entry)) return false;
  const child = spawn(process.execPath, [entry], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, SD_NO_OPEN: '1' },
  });
  child.unref();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isHealthy(baseUrl)) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

/** 生产用：真实 HTTP 客户端；服务没起就拉一次 */
export async function createBridge(opts: BridgeOptions = {}): Promise<ApiClient> {
  const baseUrl = resolveBaseUrl(opts);
  if (opts.autoLaunch !== false && !(await isHealthy(baseUrl))) {
    const timeout = opts.launchTimeoutMs ?? 5000;
    const ok = await launchServer(baseUrl, timeout);
    if (!ok) {
      throw new ToolError(
        `工作台未启动：已在 ${timeout / 1000} 秒内尝试启动 ${baseUrl} 未成功。请先手动运行 \`npm start\`（或双击启动脚本）后重试。`,
      );
    }
  }
  return new HttpApi(baseUrl);
}

/** 测试用：把 Fastify 实例包成 ApiClient，不占端口 */
export function injectApi(inject: (opts: {
  method: string;
  url: string;
  payload?: unknown;
}) => Promise<{ statusCode: number; body: string }>): ApiClient {
  return {
    async request(method, url, payload) {
      const res = await inject({
        method,
        url,
        payload: payload === undefined ? undefined : payload,
      });
      let body: unknown = res.body;
      try {
        body = res.body ? JSON.parse(res.body) : null;
      } catch {
        /* 保持原始文本 */
      }
      return { status: res.statusCode, body };
    },
  };
}
