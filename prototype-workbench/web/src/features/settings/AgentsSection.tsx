import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plug, Unplug, Check, AlertCircle, Pencil, RefreshCw } from 'lucide-react';
import { api, apiPatch, apiPost } from '@/lib/api';

interface AgentState {
  key: string;
  name: string;
  format: 'json' | 'toml';
  configPath: string;
  configExists: boolean;
  installed: boolean;
  detectedBy: string;
  connected: boolean;
  entryPoint?: string;
  hint: string;
}

interface ConnectResult {
  ok: boolean;
  error?: string;
  backup?: string | null;
  configPath?: string;
}

/** 接入 Agent：列表 + 状态 + 一键接/移除 + 路径可改 */
export function AgentsSection() {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState('');
  const [result, setResult] = useState<{ key: string; ok: boolean; text: string } | null>(null);

  const { data, isLoading } = useQuery<{ agents: AgentState[]; mcpEnabled: boolean }>({
    queryKey: ['agents'],
    queryFn: () => api('/api/agents'),
  });

  // 接入状态被三处共用（本页 / 顶部状态灯 / 提示词工作台），变更后一起失效，
  // 否则要等各自的轮询间隔才同步，看起来就像「设置已接入、工作台未接入」。
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['agents'] });
    void qc.invalidateQueries({ queryKey: ['mcp-status'] });
  };

  const connect = useMutation<ConnectResult, Error, string>({
    mutationFn: (key) => apiPost<ConnectResult>(`/api/agents/${key}/connect`, {}),
    onSuccess: (r, key) => {
      setResult({
        key,
        ok: r.ok,
        text: r.ok
          ? `已接入。原配置已备份：${r.backup ?? '（原文件不存在，未备份）'}`
          : `接入失败：${r.error ?? '未知原因'}`,
      });
      refresh();
    },
    onError: (e, key) => setResult({ key, ok: false, text: e.message }),
  });

  const disconnect = useMutation<ConnectResult, Error, string>({
    mutationFn: (key) => apiPost<ConnectResult>(`/api/agents/${key}/disconnect`, {}),
    onSuccess: (r, key) => {
      setResult({
        key,
        ok: r.ok,
        text: r.ok ? '已移除，原来的配置内容没有动。' : `移除失败：${r.error ?? '未知原因'}`,
      });
      refresh();
    },
    onError: (e, key) => setResult({ key, ok: false, text: e.message }),
  });

  const savePath = useMutation<{ ok: boolean; error?: string }, Error, { key: string; path: string }>({
    mutationFn: ({ key, path }) => apiPatch(`/api/agents/${key}/path`, { path }),
    onSuccess: (r) => {
      if (r.ok) setEditing(null);
      else setResult({ key: editing ?? '', ok: false, text: r.error ?? '路径保存失败' });
      refresh();
    },
  });

  if (isLoading) return <p className="muted">正在检测本机 Agent…</p>;

  const agents = data?.agents || [];

  return (
    <div>
      <p className="muted" style={{ fontSize: 12, marginBottom: 14 }}>
        接入后 Agent 可以直接读写这个工作台的原型和文档。写入前会先备份对方配置，移除时只删我们自己写的那一条。
      </p>

      {!data?.mcpEnabled && (
        <div className="card" style={{ marginBottom: 12, padding: '10px 14px', fontSize: 13, background: 'var(--pill-warning-bg)', borderColor: 'var(--pill-warning-bg)' }}>
          MCP 当前是关闭状态，接入后也不会生效。可在上方状态灯处重新启用。
        </div>
      )}

      {agents.map((agent) => (
        <div
          key={agent.key}
          className="card"
          style={{ marginBottom: 10, padding: 14, display: 'flex', gap: 14, alignItems: 'flex-start' }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 14 }}>{agent.name}</strong>
              {agent.connected ? (
                <span className="pill pill-positive"><Check size={11} style={{ marginRight: 3 }} />已接入</span>
              ) : agent.installed ? (
                <span className="pill">本机已安装</span>
              ) : (
                <span className="pill">未检测到</span>
              )}
              <span className="mono muted" style={{ fontSize: 11 }}>{agent.format.toUpperCase()}</span>
            </div>

            {editing === agent.key ? (
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input
                  className="input"
                  aria-label={`${agent.name} 配置文件路径`}
                  value={pathDraft}
                  onChange={(e) => setPathDraft(e.target.value)}
                  style={{ flex: 1, fontSize: 12 }}
                />
                <button type="button" className="btn btn-secondary" style={{ height: 30 }}
                  onClick={() => savePath.mutate({ key: agent.key, path: pathDraft })}>保存</button>
                <button type="button" className="btn btn-ghost" style={{ height: 30 }}
                  onClick={() => setEditing(null)}>取消</button>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                <code className="mono muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {agent.configPath}
                </code>
                <button type="button" className="btn btn-ghost" aria-label={`修改 ${agent.name} 路径`}
                  style={{ height: 22, padding: 0 }}
                  onClick={() => { setEditing(agent.key); setPathDraft(agent.configPath); }}>
                  <Pencil size={12} />
                </button>
              </div>
            )}

            <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>{agent.detectedBy}。{agent.hint}</p>
            {agent.connected && agent.entryPoint && (
              <p className="mono muted" style={{ fontSize: 11, marginTop: 2 }}>入口：{agent.entryPoint}</p>
            )}
            {result?.key === agent.key && (
              <p
                style={{
                  fontSize: 12, marginTop: 6, display: 'flex', alignItems: 'center', gap: 4,
                  color: result.ok ? 'var(--positive)' : 'var(--negative)',
                }}
                role="status"
              >
                {result.ok ? <Check size={12} /> : <AlertCircle size={12} />}
                {result.text}
              </p>
            )}
          </div>

          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            {agent.connected ? (
              <button type="button" className="btn btn-secondary" style={{ height: 30 }}
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate(agent.key)}>
                <Unplug size={13} /> 移除
              </button>
            ) : (
              <button type="button" className="btn btn-primary" style={{ height: 30 }}
                disabled={connect.isPending}
                onClick={() => connect.mutate(agent.key)}>
                <Plug size={13} /> 接入
              </button>
            )}
          </div>
        </div>
      ))}

      <button type="button" className="btn btn-secondary" onClick={refresh} style={{ marginTop: 4 }}>
        <RefreshCw size={14} /> 重新检测
      </button>
    </div>
  );
}
