import type { DesignTokens } from '@workbench/shared';

/** MCP 工具层的公共类型。刻意不依赖任何 MCP SDK，方便单测直接调 handler。 */

export interface JsonSchemaProp {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: string[];
  items?: JsonSchemaProp;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  properties?: Record<string, JsonSchemaProp>;
  required?: string[];
  default?: unknown;
}

export interface ToolInputSchema {
  type: 'object';
  properties: Record<string, JsonSchemaProp>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}

/** 工具访问本机 API 的抽象；生产实现走 HTTP，测试实现走 Fastify inject */
export interface ApiClient {
  request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: unknown): Promise<ApiResponse>;
}

export interface ToolContext {
  dataDir: string;
  api: ApiClient;
  /** 记录一次调用；不传则静默，测试可注入内存实现 */
  record?: (entry: CallRecord) => void;
}

export interface CallRecord {
  tool: string;
  argsDigest: string;
  ok: boolean;
  error?: string;
  durationMs: number;
}

export interface ToolResult {
  ok: boolean;
  /** 成功时的结构化结果，已序列化为文本块所需的形式 */
  data?: unknown;
  error?: string;
  durationMs: number;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  /** 写盘工具在日志与界面上会单独标记 */
  write: boolean;
  inputSchema: ToolInputSchema;
  handler: (args: ToolArgs, ctx: ToolContext) => Promise<unknown>;
}

export type ToolArgs = Record<string, unknown>;

/** 工具执行失败时抛出，runTool 会转成可读错误，不泄露堆栈 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}

export interface SessionInfo {
  dataDir: string;
  protocolVersion: number;
  defaultTokens: DesignTokens;
  projects: unknown[];
  writeBackPath: string;
  conventions: string[];
}
