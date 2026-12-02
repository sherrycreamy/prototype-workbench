import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plug, PlugZap } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkbenchEvents } from '@/lib/events';

/** `/api/mcp/status` 的唯一类型定义，所有页面共用，避免各读各的字段 */
export interface McpStatus {
  enabled: boolean;
  state: 'disabled' | 'active' | 'idle' | 'unconnected';
  connectedCount: number;
  connectedAgents: string[];
  count24h: number;
  recent: { tool: string; ok: number; duration_ms: number; created_at: string }[];
}

const LABELS: Record<McpStatus['state'], string> = {
  disabled: 'MCP 未启用',
  active: 'Agent 在线',
  idle: '已接入，暂无调用',
  unconnected: '未接入 Agent',
};

/** 顶部 MCP 状态灯：三态 + 点开看最近 5 次调用 */
export function McpStatusLight() {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const { data } = useQuery<McpStatus>({
    queryKey: ['mcp-status'],
    queryFn: () => api('/api/mcp/status'),
    refetchInterval: 30_000,
  });

  useWorkbenchEvents((event) => {
    if (event.type === 'mcp.call') void qc.invalidateQueries({ queryKey: ['mcp-status'] });
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const state = data?.state ?? 'unconnected';
  const dotColor =
    state === 'active' ? 'var(--data)' : state === 'idle' ? 'var(--positive)' : 'var(--control)';

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className="save-state"
        aria-label="MCP 状态"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{ padding: '4px 8px', borderRadius: 'var(--radius-control)' }}
      >
        {state === 'active' ? <PlugZap size={14} strokeWidth={1.75} /> : <Plug size={14} strokeWidth={1.75} />}
        <span className="dot" style={{ background: dotColor }} />
        {LABELS[state]}
      </button>

      {open && (
        <div
          className="card"
          role="dialog"
          aria-label="MCP 调用记录"
          style={{
            position: 'absolute', right: 0, top: 32, width: 380, zIndex: 40,
            boxShadow: '0 8px 24px rgba(0,0,0,0.08)', padding: 16,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 10 }}>
            <strong style={{ fontSize: 14 }}>MCP 最近调用</strong>
            <span className="muted" style={{ fontSize: 12 }}>近 24h {data?.count24h ?? 0} 次</span>
          </div>
          {data?.connectedCount ? (
            <p className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
              已接入：{data.connectedAgents.join('、')}
            </p>
          ) : (
            <p className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
              还没有 Agent 接入。去「设置 → 接入 Agent」一键接上。
            </p>
          )}
          {(data?.recent || []).length === 0 ? (
            <p className="muted" style={{ fontSize: 12 }}>最近没有调用。</p>
          ) : (
            (data?.recent || []).map((c, i) => (
              <div
                key={`${c.tool}-${c.created_at}-${i}`}
                style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--rule)', fontSize: 12 }}
              >
                <span className="mono" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.tool}
                </span>
                <span className={c.ok ? 'pill pill-positive' : 'pill pill-negative'} style={{ height: 18 }}>
                  {c.ok ? '成功' : '失败'}
                </span>
                <span className="mono muted">{c.duration_ms}ms</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
