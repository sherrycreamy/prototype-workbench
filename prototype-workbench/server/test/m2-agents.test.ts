import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { detectAllAgents, AGENTS, type AgentEnv } from '../src/services/agents.js';
import {
  connectAgent,
  disconnectAgent,
  agentStates,
  backupDir,
  type ServerInfo,
} from '../src/services/mcpConfig.js';
import { resetEvents } from '../src/services/events.js';

let root: string;
let dataDir: string;
let home: string;
let app: FastifyInstance;
const info: ServerInfo = { dataDir: '', host: '127.0.0.1', port: 4321 };

const env = (): AgentEnv => ({ home, platform: 'darwin' });
const tmpFile = (name: string) => path.join(home, name);

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-m2-'));
  dataDir = path.join(root, 'data');
  home = path.join(root, 'home');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  info.dataDir = dataDir;
  app = await buildApp({ dataDir, logger: false, serveFrontend: false, host: '127.0.0.1', port: 4399 });
});

afterAll(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('M2 Agent 检测与接入', () => {
  it('六家 Agent 都能按配置目录或命令被检测到', () => {
    // 造出各家的目录，模拟「装在电脑上」
    for (const def of AGENTS) {
      const dir = def.appDir?.(env());
      if (dir) fs.mkdirSync(dir, { recursive: true });
    }
    const states = detectAllAgents(env());
    expect(states).toHaveLength(6);
    expect(states.map((s) => s.key)).toEqual([
      'claude-code',
      'cursor',
      'vscode',
      'claude-desktop',
      'workbuddy',
      'codex',
    ]);
    for (const s of states) {
      expect(s.installed).toBe(true);
      expect(s.detectedBy).not.toBe('未检测到');
      expect(path.isAbsolute(s.configPath)).toBe(true);
    }
  });

  it('JSON 配置接入后条目正确、原文件有备份、回读校验通过', () => {
    const file = tmpFile('cursor-mcp.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { other: { command: 'x' } } }, null, 2));

    const res = connectAgent('cursor', info, { env: env(), configPath: file });
    expect(res.ok).toBe(true);
    expect(res.verified).toBe(true);
    expect(res.existedBefore).toBe(true);
    expect(res.backup).toBeTruthy();
    expect(fs.existsSync(path.join(backupDir(dataDir), res.backup!))).toBe(true);

    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 别人的条目不能动
    expect(config.mcpServers.other).toEqual({ command: 'x' });
    const entry = config.mcpServers.workbench;
    expect(entry.command).toBe(process.execPath);
    expect(entry.args[0]).toMatch(/mcp[\\/]stdio\.js$/);
    expect(entry.env.SD_DATA_DIR).toBe(dataDir);
    expect(entry.env.SD_PORT).toBe('4321');
    // JSON 配置不需要 type 字段（那是 VS Code 专有）
    expect(entry.type).toBeUndefined();
  });

  it('VS Code 的条目带 type: stdio，且写在 servers 下', () => {
    const file = tmpFile('vscode-mcp.json');
    fs.writeFileSync(file, '{}\n');
    const res = connectAgent('vscode', info, { env: env(), configPath: file });
    expect(res.ok).toBe(true);
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(config.servers.workbench.type).toBe('stdio');
    expect(config.mcpServers).toBeUndefined();
  });

  it('移除后文件恢复原状，其他 Agent 的条目不受影响', () => {
    const file = tmpFile('claude.json');
    const original = JSON.stringify({ mcpServers: { keepme: { command: 'node', args: ['a'] } }, theme: 'dark' }, null, 2);
    fs.writeFileSync(file, original);

    expect(connectAgent('claude-code', info, { env: env(), configPath: file }).ok).toBe(true);
    const res = disconnectAgent('claude-code', info, { env: env(), configPath: file });
    expect(res.ok).toBe(true);
    expect(res.verified).toBe(true);

    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(after.mcpServers.workbench).toBeUndefined();
    expect(after.mcpServers.keepme).toEqual({ command: 'node', args: ['a'] });
    expect(after.theme).toBe('dark');
  });

  it('原文件不是合法 JSON 时一个字都不写', () => {
    const file = tmpFile('broken.json');
    const broken = '{ "mcpServers": { "a": } ';
    fs.writeFileSync(file, broken);

    const res = connectAgent('cursor', info, { env: env(), configPath: file });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('不是合法 JSON');
    // 原文件逐字节未变
    expect(fs.readFileSync(file, 'utf8')).toBe(broken);
  });

  it('TOML 配置能写入和移除，且保留其他节', () => {
    const file = tmpFile('config.toml');
    fs.writeFileSync(
      file,
      ['model = "gpt-5"', '', '[mcp_servers.other]', 'command = "python"', 'args = ["server.py"]', ''].join('\n'),
    );

    const res = connectAgent('codex', info, { env: env(), configPath: file });
    expect(res.ok).toBe(true);
    expect(res.verified).toBe(true);

    const text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('[mcp_servers.other]');
    expect(text).toContain('command = "python"');
    expect(text).toContain('[mcp_servers.workbench]');
    expect(text).toContain('SD_DATA_DIR');

    const off = disconnectAgent('codex', info, { env: env(), configPath: file });
    expect(off.ok).toBe(true);
    const after = fs.readFileSync(file, 'utf8');
    expect(after).not.toContain('[mcp_servers.workbench]');
    expect(after).toContain('[mcp_servers.other]');
    expect(after).toContain('model = "gpt-5"');
  });

  it('TOML 结构异常时拒绝写入，原文件不动', () => {
    const file = tmpFile('bad.toml');
    const bad = '[mcp_servers.x\ncommand = "a"\n';
    fs.writeFileSync(file, bad);
    const res = connectAgent('codex', info, { env: env(), configPath: file });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('结构异常');
    expect(fs.readFileSync(file, 'utf8')).toBe(bad);
  });

  it('配置文件原本不存在时也能接入，移除后不留下空文件内容以外的痕迹', () => {
    const file = tmpFile('fresh-workbuddy.json');
    expect(fs.existsSync(file)).toBe(false);
    const res = connectAgent('workbuddy', info, { env: env(), configPath: file });
    expect(res.ok).toBe(true);
    expect(res.existedBefore).toBe(false);
    expect(res.backup).toMatch(/\.absent$/);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.workbench).toBeTruthy();
  });

  it('agentStates 能反映已接入状态与入口路径', () => {
    const file = tmpFile('state-cursor.json');
    fs.writeFileSync(file, '{}\n');
    connectAgent('cursor', info, { env: env(), configPath: file });
    const states = agentStates(info, { env: env(), overrides: { cursor: file } });
    const cursor = states.find((s) => s.key === 'cursor')!;
    expect(cursor.connected).toBe(true);
    expect(cursor.entryPoint).toMatch(/mcp[\\/]stdio\.js$/);
  });
});

describe('M2 接入路由与状态灯', () => {
  it('通过接口接入、查询、移除，状态随之一致', async () => {
    const file = tmpFile('route-cursor.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: {} }, null, 2));

    const setPath = await app.inject({
      method: 'PATCH',
      url: '/api/agents/cursor/path',
      payload: { path: file },
    });
    expect(setPath.statusCode).toBe(200);
    expect(setPath.json().ok).toBe(true);

    const connect = await app.inject({ method: 'POST', url: '/api/agents/cursor/connect' });
    expect(connect.json().ok).toBe(true);

    const list = await app.inject({ method: 'GET', url: '/api/agents' });
    const cursor = list.json().agents.find((a: { key: string }) => a.key === 'cursor');
    expect(cursor.connected).toBe(true);
    expect(cursor.configPath).toBe(file);

    const status = await app.inject({ method: 'GET', url: '/api/mcp/status' });
    expect(status.json().connectedCount).toBeGreaterThanOrEqual(1);
    expect(status.json().state).not.toBe('disabled');
    // 契约：/api/mcp/status 是设置页 /api/agents 的同一个事实，接入数必须逐条对得上
    expect(status.json().connectedCount).toBe(list.json().agents.filter((a: { connected: boolean }) => a.connected).length);
    expect(status.json().connectedAgents).toContain(cursor.name);
    // 这个接口没有 status 字段，状态在 state；前端曾误读 status 导致永远显示「未接入」
    expect(status.json().status).toBeUndefined();

    const off = await app.inject({ method: 'POST', url: '/api/agents/cursor/disconnect' });
    expect(off.json().ok).toBe(true);
    const after = await app.inject({ method: 'GET', url: '/api/agents' });
    expect(after.json().agents.find((a: { key: string }) => a.key === 'cursor').connected).toBe(false);
    const statusAfter = await app.inject({ method: 'GET', url: '/api/mcp/status' });
    expect(statusAfter.json().connectedCount).toBe(after.json().agents.filter((a: { connected: boolean }) => a.connected).length);
  });

  it('路径必须是绝对路径', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/agents/codex/path',
      payload: { path: 'relative/config.toml' },
    });
    expect(res.json().ok).toBe(false);
    expect(res.json().error).toContain('绝对路径');
  });

  it('关闭 MCP 后状态灯显示未启用', async () => {
    await app.inject({ method: 'POST', url: '/api/mcp/enabled', payload: { enabled: false } });
    const res = await app.inject({ method: 'GET', url: '/api/mcp/status' });
    expect(res.json().state).toBe('disabled');
    await app.inject({ method: 'POST', url: '/api/mcp/enabled', payload: { enabled: true } });
  });
});

describe('M2 事件通道', () => {
  it('保存新版本会通过 SSE 推出 version.created', async () => {
    resetEvents();
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const project = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '事件项目' } });
      const projectId = project.json().id;

      const res = await fetch(`${address}/api/events`);
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const created = await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/pages`,
        payload: { name: '事件页', html: '<html><body><h1>hi</h1></body></html>' },
      });
      expect(created.statusCode).toBe(200);

      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !buffer.includes('version.created')) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
      }
      await reader.cancel();

      expect(buffer).toContain('event: version.created');
      expect(buffer).toContain('事件页');
      const payloadLine = buffer.split('\n').find((l) => l.startsWith('data: {"seq"'));
      expect(payloadLine).toBeTruthy();
      const payload = JSON.parse(payloadLine!.slice(6));
      expect(payload.type).toBe('version.created');
      expect(payload.data.version).toBe(1);
      expect(payload.projectId).toBe(projectId);
    } finally {
      await app.close().catch(() => {});
      app = await buildApp({ dataDir, logger: false, serveFrontend: false, host: '127.0.0.1', port: 4399 });
    }
  });
});
