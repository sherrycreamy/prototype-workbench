#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { config, resolveDataDir } from '../config.js';
import { createBridge } from './bridge.js';
import { recordCallRemote } from './log.js';
import { listToolDefinitions, runTool } from './index.js';
import type { ApiClient, ToolContext } from './types.js';

/**
 * MCP 入口：stdio 传输，只监听标准输入输出，不开网络端口。
 * 所有业务都转调本机 HTTP API，这里不含业务逻辑。
 *
 * 注意：stdout 属于协议通道，任何调试输出必须写 stderr。
 */

const dataDir = resolveDataDir();

function logErr(...parts: unknown[]): void {
  process.stderr.write(`[workbench-mcp] ${parts.map(String).join(' ')}\n`);
}

async function main(): Promise<void> {
  const server = new Server(
    { name: 'prototype-workbench', version: '0.2.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listToolDefinitions() }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: rawArgs } = req.params;
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    let api: ApiClient;
    try {
      api = await createBridge({ host: config.host, port: config.port });
    } catch (err) {
      const message = (err as Error).message;
      logErr(`服务不可用：${message}`);
      return {
        isError: true,
        content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, error: message }, null, 2) }],
      };
    }
    const ctx: ToolContext = {
      dataDir,
      api,
      record: (entry) => recordCallRemote(dataDir, api, entry),
    };
    const result = await runTool(name, args, ctx);
    if (!result.ok) logErr(`${name} 失败：${result.error}`);
    const text = result.ok
      ? JSON.stringify({ ok: true, durationMs: result.durationMs, result: result.data }, null, 2)
      : JSON.stringify({ ok: false, error: result.error, durationMs: result.durationMs }, null, 2);
    return { isError: !result.ok, content: [{ type: 'text' as const, text }] };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  logErr(`已就绪：数据目录 ${dataDir}，端口 ${config.port}，工具 ${listToolDefinitions().length} 个`);
}

main().catch((err) => {
  logErr(`启动失败：${(err as Error).message}`);
  process.exit(1);
});
