import { projectTools } from './tools/projects.js';
import { prototypeTools } from './tools/prototypes.js';
import { libraryTools } from './tools/library.js';
import { commentTools } from './tools/comments.js';
import { exportTools } from './tools/export.js';
import { argsDigest } from './log.js';
import { ToolError, type CallRecord, type ToolContext, type ToolDef, type ToolResult } from './types.js';

/** 21 个工具的注册表。顺序即 Agent 看到的顺序：先读后写，由粗到细。 */
export const ALL_TOOLS: ToolDef[] = [
  ...projectTools,
  ...prototypeTools,
  ...libraryTools,
  ...commentTools,
  ...exportTools,
];

export const TOOL_MAP = new Map(ALL_TOOLS.map((t) => [t.name, t]));

export function findTool(name: string): ToolDef | undefined {
  return TOOL_MAP.get(name);
}

/** 暴露给 MCP 客户端的工具清单（纯 JSON Schema，不依赖 SDK 类型） */
export function listToolDefinitions() {
  return ALL_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

/**
 * 执行一个工具：统一计时、统一记录、错误统一转成可读文本。
 * 不抛异常——MCP 侧需要拿到结构化结果，而不是断掉整条连接。
 */
export async function runTool(name: string, args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const started = Date.now();
  const tool = findTool(name);
  if (!tool) {
    const record: CallRecord = { tool: name, argsDigest: '', ok: false, error: '未知工具', durationMs: 0 };
    ctx.record?.(record);
    return { ok: false, error: `未知工具：${name}。可用工具见 tools/list。`, durationMs: 0 };
  }
  const digest = argsDigest(args || {});
  try {
    const data = await tool.handler(args || {}, ctx);
    const durationMs = Date.now() - started;
    ctx.record?.({ tool: name, argsDigest: digest, ok: true, durationMs });
    return { ok: true, data, durationMs };
  } catch (err) {
    const durationMs = Date.now() - started;
    const message = err instanceof ToolError ? err.message : `执行失败：${(err as Error).message}`;
    ctx.record?.({ tool: name, argsDigest: digest, ok: false, error: message, durationMs });
    return { ok: false, error: message, durationMs };
  }
}

/** 把工具结果转成 MCP content 块（文本 + 结构化 JSON 双份，方便各种客户端） */
export function toContent(result: ToolResult): Array<{ type: 'text'; text: string }> {
  const payload = result.ok
    ? JSON.stringify({ ok: true, durationMs: result.durationMs, result: result.data }, null, 2)
    : JSON.stringify({ ok: false, error: result.error, durationMs: result.durationMs }, null, 2);
  return [{ type: 'text', text: payload }];
}

export type { ToolContext, ToolDef, ToolResult };
