import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWrite } from '../lib/fs.js';
import { AGENTS, findAgent, detectAgent, defaultEnv, type AgentDef, type AgentEnv } from './agents.js';

/**
 * 往其他 Agent 的配置文件里写一条 MCP 条目。
 * 三条铁律：
 * 1. 原文件解析不了就一个字都不写（宁可失败，不能写坏别人的配置）。
 * 2. 写之前一定先备份到 dataDir/backups/mcp-config/。
 * 3. 写完回读校验，条目对不上就报失败。
 */

export interface ServerInfo {
  dataDir: string;
  host: string;
  port: number;
  /** stdio 入口绝对路径；不传则按当前构建位置推断 */
  stdioEntry?: string;
}

export interface ConfigResult {
  ok: boolean;
  agent: string;
  configPath: string;
  /** 本次写的备份文件名；原文件不存在时为 null */
  backup: string | null;
  /** 原文件本来是否存在（决定移除时是删除文件还是还原内容） */
  existedBefore: boolean;
  verified: boolean;
  error?: string;
}

/** 找到 MCP stdio 入口：dist 下直接取，源码态退回 dist */
export function resolveStdioEntry(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const built = path.resolve(here, '../mcp/stdio.js');
  if (fs.existsSync(built)) return built;
  const fallback = path.resolve(here, '../../dist/mcp/stdio.js');
  return fs.existsSync(fallback) ? fallback : built;
}

export function serverEnv(info: ServerInfo): Record<string, string> {
  return {
    SD_DATA_DIR: info.dataDir,
    SD_HOST: info.host,
    SD_PORT: String(info.port),
  };
}

/** 生成要写进配置的条目；VS Code 额外要求 type: stdio */
export function buildEntry(def: AgentDef, info: ServerInfo): Record<string, unknown> {
  const command = process.execPath;
  const args = [info.stdioEntry || resolveStdioEntry()];
  if (def.format === 'toml') {
    return { command, args, env: serverEnv(info) };
  }
  const entry: Record<string, unknown> = { command, args, env: serverEnv(info) };
  if (def.serversKey === 'servers') entry.type = 'stdio';
  return entry;
}

export function backupDir(dataDir: string): string {
  return path.join(dataDir, 'backups', 'mcp-config');
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** 备份原文件；原文件不存在时写一个 .absent 标记，移除时据此删掉我们新建的文件 */
function backupConfig(dataDir: string, key: string, file: string, existed: boolean): string | null {
  const dir = backupDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  if (!existed) {
    const name = `${key}-${stamp()}.absent`;
    atomicWrite(path.join(dir, name), '');
    return name;
  }
  const name = `${key}-${stamp()}${path.extname(file) || '.json'}`;
  fs.copyFileSync(file, path.join(dir, name));
  return name;
}

/* ------------------------------- JSON ------------------------------- */

function readJsonObject(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`配置文件不是合法 JSON（${(err as Error).message}），已停止写入，原文件未被改动`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('配置文件顶层不是对象，已停止写入，原文件未被改动');
  }
  return parsed as Record<string, unknown>;
}

function sameEntry(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

/** 比较时忽略键顺序 */
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return Object.keys(obj)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = normalize(obj[k]);
        return acc;
      }, {});
  }
  return value;
}

/* ------------------------------- TOML ------------------------------- */

const TOML_HEADER_RE = /^\s*\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\]\s*(?:#.*)?$/;

function tomlString(value: string): string {
  return JSON.stringify(value); // TOML 基本字符串与 JSON 转义兼容
}

function findTomlBlock(lines: string[], name: string): { start: number; end: number } | null {
  for (let i = 0; i < lines.length; i++) {
    const m = TOML_HEADER_RE.exec(lines[i]);
    if (!m) continue;
    if ((m[1] || m[2] || m[3]) !== name) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*\[/.test(lines[j])) {
        end = j;
        break;
      }
    }
    return { start: i, end };
  }
  return null;
}

/** 极简校验：只查明显的结构损坏（表头没闭合、行里没有 =），用于拦住被截断的文件 */
export function validateToml(text: string): string | null {
  const lines = text.split(/\r?\n/);
  let arrayDepth = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].replace(/#.*$/, '').trim();
    if (!line) continue;
    if (arrayDepth > 0) {
      arrayDepth += countBrackets(line);
      continue;
    }
    if (line.startsWith('[')) {
      if (!line.endsWith(']')) return `第 ${idx + 1} 行表头未闭合`;
      continue;
    }
    if (!line.includes('=')) return `第 ${idx + 1} 行缺少 =`;
    const after = line.slice(line.indexOf('=') + 1);
    arrayDepth = Math.max(0, countBrackets(after));
  }
  return arrayDepth > 0 ? '文件末尾有未闭合的数组' : null;
}

function countBrackets(text: string): number {
  let depth = 0;
  for (const ch of text) {
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
  }
  return depth;
}

function renderTomlBlock(name: string, entry: Record<string, unknown>): string[] {
  const env = (entry.env || {}) as Record<string, string>;
  const args = (entry.args as string[]) || [];
  const envInline = Object.entries(env)
    .map(([k, v]) => `${k} = ${tomlString(v)}`)
    .join(', ');
  return [
    `[mcp_servers.${name}]`,
    `command = ${tomlString(String(entry.command))}`,
    `args = [${args.map(tomlString).join(', ')}]`,
    `env = { ${envInline} }`,
  ];
}

function readTomlBlockValues(lines: string[], block: { start: number; end: number }): Record<string, string> {
  const values: Record<string, string> = {};
  for (let i = block.start + 1; i < block.end; i++) {
    const m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(lines[i]);
    if (m) values[m[1]] = m[2].trim();
  }
  return values;
}

/* ------------------------------ 对外操作 ------------------------------ */

export function connectAgent(
  key: string,
  info: ServerInfo,
  options: { env?: AgentEnv; configPath?: string } = {},
): ConfigResult {
  const def = findAgent(key);
  const env = options.env ?? defaultEnv();
  if (!def) {
    return { ok: false, agent: key, configPath: '', backup: null, existedBefore: false, verified: false, error: '未知的 Agent' };
  }
  const file = options.configPath || def.configPath(env);
  const entry = buildEntry(def, info);
  const existedBefore = fs.existsSync(file);

  try {
    const backup = backupConfig(info.dataDir, def.key, file, existedBefore);
    fs.mkdirSync(path.dirname(file), { recursive: true });

    if (def.format === 'json') {
      const config = readJsonObject(file);
      const bucket = (config[def.serversKey!] as Record<string, unknown> | undefined) ?? {};
      if (typeof bucket !== 'object' || Array.isArray(bucket)) {
        throw new Error(`${def.serversKey} 不是对象，已停止写入，原文件未被改动`);
      }
      config[def.serversKey!] = { ...bucket, [def.entryName]: entry };
      atomicWrite(file, `${JSON.stringify(config, null, 2)}\n`);

      // 回读校验：文件真的能被解析，且条目就是我们写的
      const verify = readJsonObject(file);
      const written = (verify[def.serversKey!] as Record<string, unknown> | undefined)?.[def.entryName];
      const verified = sameEntry(written, entry);
      return { ok: verified, agent: def.key, configPath: file, backup, existedBefore, verified, error: verified ? undefined : '写入后回读校验不一致' };
    }

    // TOML
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const broken = validateToml(original);
    if (broken) throw new Error(`配置文件结构异常（${broken}），已停止写入，原文件未被改动`);

    const lines = original.split(/\r?\n/);
    const block = findTomlBlock(lines, def.entryName);
    const rendered = renderTomlBlock(def.entryName, entry);
    let next: string[];
    if (block) {
      const before = lines.slice(0, block.start);
      const after = lines.slice(block.end);
      next = [...before, ...rendered, '', ...after];
    } else {
      const trimmed = original.replace(/\s+$/, '');
      next = [...(trimmed ? trimmed.split(/\r?\n/) : []), '', ...rendered, ''];
    }
    const text = `${next.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '')}\n`;
    atomicWrite(file, text);

    const verifyLines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    const verifyBlock = findTomlBlock(verifyLines, def.entryName);
    const values = verifyBlock ? readTomlBlockValues(verifyLines, verifyBlock) : {};
    const verified =
      !!verifyBlock &&
      values.command === tomlString(String(entry.command)) &&
      (values.args || '').includes(tomlString((entry.args as string[])[0]));
    return { ok: verified, agent: def.key, configPath: file, backup, existedBefore, verified, error: verified ? undefined : '写入后回读校验不一致' };
  } catch (err) {
    return {
      ok: false,
      agent: def.key,
      configPath: file,
      backup: null,
      existedBefore,
      verified: false,
      error: (err as Error).message,
    };
  }
}

export function disconnectAgent(
  key: string,
  info: ServerInfo,
  options: { env?: AgentEnv; configPath?: string } = {},
): ConfigResult {
  const def = findAgent(key);
  const env = options.env ?? defaultEnv();
  if (!def) {
    return { ok: false, agent: key, configPath: '', backup: null, existedBefore: false, verified: false, error: '未知的 Agent' };
  }
  const file = options.configPath || def.configPath(env);
  const existedBefore = fs.existsSync(file);
  if (!existedBefore) {
    return { ok: true, agent: def.key, configPath: file, backup: null, existedBefore: false, verified: true };
  }

  try {
    const backup = backupConfig(info.dataDir, def.key, file, true);

    if (def.format === 'json') {
      const config = readJsonObject(file);
      const bucket = config[def.serversKey!] as Record<string, unknown> | undefined;
      if (bucket && typeof bucket === 'object' && !Array.isArray(bucket)) {
        delete (bucket as Record<string, unknown>)[def.entryName];
      }
      atomicWrite(file, `${JSON.stringify(config, null, 2)}\n`);
      const verify = readJsonObject(file);
      const still =
        (verify[def.serversKey!] as Record<string, unknown> | undefined)?.[def.entryName] !== undefined;
      return {
        ok: !still,
        agent: def.key,
        configPath: file,
        backup,
        existedBefore,
        verified: !still,
        error: still ? '移除后回读仍存在该条目' : undefined,
      };
    }

    const original = fs.readFileSync(file, 'utf8');
    const broken = validateToml(original);
    if (broken) throw new Error(`配置文件结构异常（${broken}），已停止写入，原文件未被改动`);
    const lines = original.split(/\r?\n/);
    const block = findTomlBlock(lines, def.entryName);
    if (block) {
      const next = [...lines.slice(0, block.start), ...lines.slice(block.end)];
      atomicWrite(file, `${next.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '')}\n`);
    }
    const verifyLines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    const still = findTomlBlock(verifyLines, def.entryName) !== null;
    return {
      ok: !still,
      agent: def.key,
      configPath: file,
      backup,
      existedBefore,
      verified: !still,
      error: still ? '移除后回读仍存在该节' : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      agent: def.key,
      configPath: file,
      backup: null,
      existedBefore,
      verified: false,
      error: (err as Error).message,
    };
  }
}

export interface AgentState extends ReturnType<typeof detectAgent> {
  connected: boolean;
  /** 已接入时指向的 stdio 入口 */
  entryPoint?: string;
}

/** 界面用的状态：检测 + 是否已接入 + 条目指向哪里 */
export function agentStates(info: ServerInfo, options: { env?: AgentEnv; overrides?: Record<string, string> } = {}): AgentState[] {
  const env = options.env ?? defaultEnv();
  return AGENTS.map((def) => {
    const file = options.overrides?.[def.key] || def.configPath(env);
    const base = detectAgent(def, env);
    let connected = false;
    let entryPoint: string | undefined;
    try {
      if (fs.existsSync(file)) {
        if (def.format === 'json') {
          const config = readJsonObject(file);
          const entry = (config[def.serversKey!] as Record<string, unknown> | undefined)?.[def.entryName] as
            | { args?: string[] }
            | undefined;
          if (entry) {
            connected = true;
            entryPoint = entry.args?.[0];
          }
        } else {
          const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
          const block = findTomlBlock(lines, def.entryName);
          if (block) {
            connected = true;
            const values = readTomlBlockValues(lines, block);
            const m = /"([^"]+)"/.exec(values.args || '');
            entryPoint = m?.[1];
          }
        }
      }
    } catch {
      connected = false;
    }
    return { ...base, configPath: file, connected, entryPoint };
  });
}
