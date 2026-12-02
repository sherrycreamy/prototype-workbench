import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 六家 Agent 的检测与配置位置。
 * 路径按各家当期约定硬编码一份默认值，界面允许手填覆盖（存 settings）。
 * 这里只做只读探测，不写任何文件。
 */

export type AgentKey = 'claude-code' | 'cursor' | 'vscode' | 'claude-desktop' | 'workbuddy' | 'codex';

export interface AgentDef {
  key: AgentKey;
  name: string;
  /** json：mcpServers/servers 对象；toml：[mcp_servers.<name>] 表 */
  format: 'json' | 'toml';
  /** json 时的顶层键名 */
  serversKey?: 'mcpServers' | 'servers';
  /** 写进配置里的服务名 */
  entryName: string;
  /** 判定「装了没」的可执行文件名 */
  bin?: string;
  /** 判定「装了没」的目录（绝对路径） */
  appDir?: (env: AgentEnv) => string;
  configPath: (env: AgentEnv) => string;
  /** 写入后的生效说明 */
  hint: string;
}

export interface AgentEnv {
  home: string;
  platform: NodeJS.Platform;
  appData?: string;
}

export function defaultEnv(): AgentEnv {
  return {
    home: os.homedir(),
    platform: process.platform,
    appData: process.env.APPDATA,
  };
}

const libraryAppSupport = (env: AgentEnv) => path.join(env.home, 'Library', 'Application Support');

export const AGENTS: AgentDef[] = [
  {
    key: 'claude-code',
    name: 'Claude Code',
    format: 'json',
    serversKey: 'mcpServers',
    entryName: 'workbench',
    bin: 'claude',
    appDir: (env) => path.join(env.home, '.claude'),
    configPath: (env) => path.join(env.home, '.claude.json'),
    hint: '重启 claude 会话后生效，输入 /mcp 可看到 workbench。',
  },
  {
    key: 'cursor',
    name: 'Cursor',
    format: 'json',
    serversKey: 'mcpServers',
    entryName: 'workbench',
    bin: 'cursor',
    appDir: (env) => path.join(env.home, '.cursor'),
    configPath: (env) => path.join(env.home, '.cursor', 'mcp.json'),
    hint: '在 Cursor 设置 → MCP 里能看到 workbench，重启 Cursor 后可用。',
  },
  {
    key: 'vscode',
    name: 'VS Code',
    format: 'json',
    // VS Code 的 MCP 配置用 servers 作为顶层键，并要求 type: stdio
    serversKey: 'servers',
    entryName: 'workbench',
    bin: 'code',
    appDir: (env) => {
      if (env.platform === 'darwin') return path.join(libraryAppSupport(env), 'Code');
      if (env.platform === 'win32') return path.join(env.appData || path.join(env.home, 'AppData', 'Roaming'), 'Code');
      return path.join(env.home, '.config', 'Code');
    },
    configPath: (env) => {
      if (env.platform === 'darwin') return path.join(libraryAppSupport(env), 'Code', 'User', 'mcp.json');
      if (env.platform === 'win32') {
        return path.join(env.appData || path.join(env.home, 'AppData', 'Roaming'), 'Code', 'User', 'mcp.json');
      }
      return path.join(env.home, '.config', 'Code', 'User', 'mcp.json');
    },
    hint: '在 Copilot Chat 的 Agent 模式里选择 workbench 工具后可用。',
  },
  {
    key: 'claude-desktop',
    name: 'Claude Desktop',
    format: 'json',
    serversKey: 'mcpServers',
    entryName: 'workbench',
    appDir: (env) => {
      if (env.platform === 'darwin') return path.join(libraryAppSupport(env), 'Claude');
      if (env.platform === 'win32') return path.join(env.appData || path.join(env.home, 'AppData', 'Roaming'), 'Claude');
      return path.join(env.home, '.config', 'Claude');
    },
    configPath: (env) => {
      if (env.platform === 'darwin') {
        return path.join(libraryAppSupport(env), 'Claude', 'claude_desktop_config.json');
      }
      if (env.platform === 'win32') {
        return path.join(env.appData || path.join(env.home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
      }
      return path.join(env.home, '.config', 'Claude', 'claude_desktop_config.json');
    },
    hint: '完全退出并重开 Claude Desktop 后生效。',
  },
  {
    key: 'workbuddy',
    name: 'WorkBuddy',
    format: 'json',
    serversKey: 'mcpServers',
    entryName: 'workbench',
    appDir: (env) => path.join(env.home, '.workbuddy'),
    configPath: (env) => path.join(env.home, '.workbuddy', 'mcp.json'),
    hint: '在连接器管理的自定义入口点「信任」后生效。',
  },
  {
    key: 'codex',
    name: 'Codex',
    format: 'toml',
    entryName: 'workbench',
    bin: 'codex',
    appDir: (env) => path.join(env.home, '.codex'),
    configPath: (env) => path.join(env.home, '.codex', 'config.toml'),
    hint: '重开 codex 会话后生效，`codex mcp list` 可看到 workbench。',
  },
];

export function findAgent(key: string): AgentDef | undefined {
  return AGENTS.find((a) => a.key === key);
}

/** 在 PATH 里找可执行文件；不执行它，只看存在性 */
function hasBin(bin: string, env: AgentEnv): boolean {
  const paths = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = env.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of paths) {
    for (const ext of exts) {
      try {
        if (fs.existsSync(path.join(dir, bin + ext))) return true;
      } catch {
        /* 单个目录不可读就跳过 */
      }
    }
  }
  return false;
}

export interface AgentStatus {
  key: AgentKey;
  name: string;
  format: 'json' | 'toml';
  configPath: string;
  /** 配置文件是否已存在 */
  configExists: boolean;
  /** 是否检测到该 Agent 装在本机 */
  installed: boolean;
  /** 检测依据，给用户看的 */
  detectedBy: string;
  hint: string;
}

/** 探测单家 Agent 是否装在本机；只读，不写盘 */
export function detectAgent(def: AgentDef, env: AgentEnv = defaultEnv()): AgentStatus {
  const configPath = def.configPath(env);
  const configExists = fs.existsSync(configPath);
  const reasons: string[] = [];

  if (def.bin && hasBin(def.bin, env)) reasons.push(`找到命令 ${def.bin}`);
  if (def.appDir && fs.existsSync(def.appDir(env))) reasons.push('找到应用目录');
  if (configExists) reasons.push('找到配置文件');

  return {
    key: def.key,
    name: def.name,
    format: def.format,
    configPath,
    configExists,
    installed: reasons.length > 0,
    detectedBy: reasons.join('；') || '未检测到',
    hint: def.hint,
  };
}

export function detectAllAgents(env: AgentEnv = defaultEnv()): AgentStatus[] {
  return AGENTS.map((def) => detectAgent(def, env));
}
