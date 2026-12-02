import type { FastifyInstance } from 'fastify';
import { getDb } from '../db/index.js';
import { agentStates, connectAgent, disconnectAgent, type ServerInfo } from '../services/mcpConfig.js';
import { detectAllAgents, findAgent } from '../services/agents.js';
import { emitEvent } from '../services/events.js';

/** 每家 Agent 的自定义配置路径存在 settings 里，键为 agent_path:<key> */
function pathOverrides(): Record<string, string> {
  const rows = getDb()
    .prepare("SELECT key, value FROM settings WHERE key LIKE 'agent_path:%'")
    .all() as Array<{ key: string; value: string }>;
  return rows.reduce<Record<string, string>>((acc, r) => {
    acc[r.key.replace('agent_path:', '')] = r.value;
    return acc;
  }, {});
}

function readSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function writeSetting(key: string, value: string): void {
  getDb()
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

export async function agentRoutes(app: FastifyInstance, dataDir: string, host: string, port: number) {
  const info: ServerInfo = { dataDir, host, port };

  app.get('/api/agents', async () => ({
    agents: agentStates(info, { overrides: pathOverrides() }),
    mcpEnabled: readSetting('mcp_enabled') !== '0',
  }));

  app.post<{ Params: { key: string } }>('/api/agents/:key/connect', async (req) => {
    const key = req.params.key;
    if (!findAgent(key)) return { ok: false, error: '未知的 Agent' };
    const result = connectAgent(key, info, { configPath: pathOverrides()[key] });
    if (result.ok) emitEvent('mcp.call', { message: `已接入 ${key}` });
    return result;
  });

  app.post<{ Params: { key: string } }>('/api/agents/:key/disconnect', async (req) => {
    const key = req.params.key;
    if (!findAgent(key)) return { ok: false, error: '未知的 Agent' };
    return disconnectAgent(key, info, { configPath: pathOverrides()[key] });
  });

  // 路径允许手填覆盖：写进 settings，下次检测与写入都用它
  app.patch<{ Params: { key: string } }>('/api/agents/:key/path', async (req) => {
    const key = req.params.key;
    if (!findAgent(key)) return { ok: false, error: '未知的 Agent' };
    const body = req.body as { path?: string } | undefined;
    const value = (body?.path || '').trim();
    if (!value) {
      getDb().prepare('DELETE FROM settings WHERE key = ?').run(`agent_path:${key}`);
      return { ok: true, path: null };
    }
    if (!value.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(value)) {
      return { ok: false, error: '请填绝对路径' };
    }
    writeSetting(`agent_path:${key}`, value);
    return { ok: true, path: value };
  });

  // 顶部状态灯：是否启用、已接入几家、近 24h 调用
  app.get('/api/mcp/status', async () => {
    const states = agentStates(info, { overrides: pathOverrides() });
    const connected = states.filter((s) => s.connected);
    const enabled = readSetting('mcp_enabled') !== '0';
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const recent = getDb()
      .prepare('SELECT tool, ok, duration_ms, created_at FROM mcp_calls WHERE created_at >= ? ORDER BY created_at DESC LIMIT 5')
      .all(since) as Array<{ tool: string; ok: number; duration_ms: number; created_at: string }>;
    const count24h = (
      getDb().prepare('SELECT COUNT(*) AS n FROM mcp_calls WHERE created_at >= ?').get(since) as { n: number }
    ).n;

    // 三态：未启用 / 已启用未连接 / 最近 24h 有调用
    const state = !enabled ? 'disabled' : count24h > 0 ? 'active' : connected.length > 0 ? 'idle' : 'unconnected';
    return {
      enabled,
      state,
      connectedCount: connected.length,
      connectedAgents: connected.map((s) => s.name),
      count24h,
      recent,
    };
  });

  app.post('/api/mcp/enabled', async (req) => {
    const body = req.body as { enabled?: boolean } | undefined;
    writeSetting('mcp_enabled', body?.enabled === false ? '0' : '1');
    return { ok: true, enabled: body?.enabled !== false };
  });

  // 已检测到的 Agent 清单（不含状态写入），给界面「环境检查」用
  app.get('/api/agents/detected', async () => ({ agents: detectAllAgents() }));
}
