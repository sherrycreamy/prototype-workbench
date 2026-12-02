import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, History, RefreshCw, RotateCcw, Terminal, ArrowUpCircle } from 'lucide-react';
import { api, apiPost } from '@/lib/api';
import { ConfirmDialog } from '@/components/ConfirmDialog';

interface SystemInfo {
  appVersion: string;
  dataVersion: number;
  targetDataVersion: number;
  needsMigration: boolean;
  counts: { projects: number; pages: number; docs: number; styles: number; openComments: number };
}

interface ProjectMigration {
  projectId: string;
  name: string;
  status: 'migrated' | 'skipped' | 'failed';
  pages: number;
  versions: number;
  assets: number;
  docs: number;
  styles: number;
  message?: string;
}

interface MigrationReport {
  startedAt: string;
  finishedAt: string;
  fromVersion: number;
  toVersion: number;
  backup: string | null;
  ok: boolean;
  projects: ProjectMigration[];
  notes: string[];
}

interface McpCall {
  id: string;
  tool: string;
  args_digest: string;
  ok: number;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

function shortTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 数据版本、迁移与回滚、索引重建 —— 都是本机数据的安全阀 */
export function DataSection() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState('');
  const [confirming, setConfirming] = useState<'migrate' | 'rollback' | null>(null);

  const { data: system } = useQuery<SystemInfo>({ queryKey: ['system'], queryFn: () => api('/api/system') });
  const { data: reportData } = useQuery<{ report: MigrationReport | null }>({
    queryKey: ['migrate-report'],
    queryFn: () => api('/api/migrate/report'),
  });
  const { data: calls } = useQuery<{ calls: McpCall[] }>({
    queryKey: ['mcp-calls'],
    queryFn: () => api('/api/mcp/calls?limit=20'),
  });

  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: ['system'] });
    void qc.invalidateQueries({ queryKey: ['migrate-report'] });
    void qc.invalidateQueries({ queryKey: ['projects'] });
    void qc.invalidateQueries({ queryKey: ['backups'] });
  };

  const migrate = useMutation({
    mutationFn: () => apiPost<MigrationReport & { ok: boolean; error?: string }>('/api/migrate', {}),
    onSuccess: (r) => {
      setConfirming(null);
      if (!r.ok) setNotice(`升级失败：${r.error || '未知错误'}`);
      else if (r.projects.length === 0) setNotice(`数据已是最新（v${r.toVersion}），无需升级。`);
      else setNotice(`升级完成：${r.projects.length} 个项目，v${r.fromVersion} → v${r.toVersion}${r.backup ? `；升级前已备份 ${r.backup}` : ''}`);
      refreshAll();
    },
    onError: (err) => { setConfirming(null); setNotice(`升级失败：${(err as Error).message}`); },
  });

  const rollback = useMutation({
    mutationFn: () => apiPost<{ ok: boolean; backup?: string; error?: string }>('/api/migrate/rollback', {}),
    onSuccess: (r) => {
      setConfirming(null);
      setNotice(r.ok ? `已回滚到升级前的数据（备份 ${r.backup}）。回滚前的数据也已自动备份。` : `回滚失败：${r.error}`);
      refreshAll();
    },
    onError: (err) => { setConfirming(null); setNotice(`回滚失败：${(err as Error).message}`); },
  });

  const rebuild = useMutation({
    mutationFn: () => apiPost<{ ok: boolean; projects?: number; pages?: number; versions?: number; searchRows?: number; error?: string }>('/api/index/rebuild', {}),
    onSuccess: (r) => {
      setNotice(r.ok
        ? `索引已重建：${r.projects} 个项目 / ${r.pages} 个页面 / ${r.versions} 个版本 / ${r.searchRows} 条搜索记录`
        : `重建失败：${r.error}`);
      void qc.invalidateQueries({ queryKey: ['system'] });
    },
  });

  const report = reportData?.report ?? null;
  const upToDate = system ? system.dataVersion >= system.targetDataVersion && !system.needsMigration : true;

  return (
    <div>
      {notice && (
        <div className="card" data-testid="data-notice" style={{ marginBottom: 16, padding: '10px 14px', fontSize: 13 }} role="status">
          {notice}
        </div>
      )}

      <div
        data-testid="data-version"
        style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, flexWrap: 'wrap' }}
      >
        <span className="muted">数据版本</span>
        <code className="mono" style={{ fontSize: 13 }}>v{system?.dataVersion ?? '—'}</code>
        <span className="muted">/ 当前程序支持</span>
        <code className="mono" style={{ fontSize: 13 }}>v{system?.targetDataVersion ?? '—'}</code>
        <span
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 4, fontSize: 12,
            color: upToDate ? 'var(--positive)' : 'var(--warning)',
          }}
        >
          {upToDate ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
          {upToDate ? '已是最新' : '需要升级'}
        </span>
      </div>

      <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
        <button
          type="button"
          data-testid="migrate-run"
          className="btn btn-secondary"
          onClick={() => setConfirming('migrate')}
          disabled={migrate.isPending}
        >
          <ArrowUpCircle size={15} /> {migrate.isPending ? '升级中…' : '检查并升级数据'}
        </button>
        <button
          type="button"
          data-testid="migrate-rollback"
          className="btn btn-secondary"
          onClick={() => setConfirming('rollback')}
          disabled={rollback.isPending || !report?.backup}
          title={report?.backup ? `可回滚到 ${report.backup}` : '还没有升级前的备份'}
        >
          <RotateCcw size={15} /> 回滚到升级前
        </button>
        <button
          type="button"
          data-testid="index-rebuild"
          className="btn btn-secondary"
          onClick={() => rebuild.mutate()}
          disabled={rebuild.isPending}
        >
          <RefreshCw size={15} className={rebuild.isPending ? 'spin' : undefined} /> 重建索引
        </button>
      </div>

      {report && (
        <div data-testid="migrate-report" style={{ marginTop: 18 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 8 }}>
            <History size={14} className="muted" />
            <span className="muted">最近一次升级</span>
            <span className="mono" style={{ fontSize: 12 }}>
              {shortTime(report.startedAt)} · v{report.fromVersion} → v{report.toVersion}
            </span>
            {report.backup && <span className="muted" style={{ fontSize: 12 }}>备份 {report.backup}</span>}
          </div>
          {report.projects.length > 0 && (
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                <thead>
                  <tr className="muted" style={{ textAlign: 'left' }}>
                    <th style={{ padding: '8px 12px', fontWeight: 500 }}>项目</th>
                    <th style={{ padding: '8px 12px', fontWeight: 500 }}>页面</th>
                    <th style={{ padding: '8px 12px', fontWeight: 500 }}>版本</th>
                    <th style={{ padding: '8px 12px', fontWeight: 500 }}>文档</th>
                    <th style={{ padding: '8px 12px', fontWeight: 500 }}>风格</th>
                    <th style={{ padding: '8px 12px', fontWeight: 500 }}>结果</th>
                  </tr>
                </thead>
                <tbody>
                  {report.projects.map((p) => (
                    <tr key={p.projectId} style={{ borderTop: '1px solid var(--rule)' }}>
                      <td style={{ padding: '8px 12px' }}>{p.name}</td>
                      <td style={{ padding: '8px 12px' }} className="mono">{p.pages}</td>
                      <td style={{ padding: '8px 12px' }} className="mono">{p.versions}</td>
                      <td style={{ padding: '8px 12px' }} className="mono">{p.docs}</td>
                      <td style={{ padding: '8px 12px' }} className="mono">{p.styles}</td>
                      <td style={{ padding: '8px 12px', color: p.status === 'failed' ? 'var(--negative)' : undefined }}>
                        {p.status === 'migrated' ? '已升级' : p.status === 'skipped' ? '跳过' : `失败：${p.message ?? ''}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {report.notes.length > 0 && (
            <ul className="muted" style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 12 }}>
              {report.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          )}
        </div>
      )}

      <div data-testid="mcp-calls" style={{ marginTop: 20 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginBottom: 8 }}>
          <Terminal size={14} className="muted" />
          <span className="muted">Agent 调用日志</span>
          <span className="muted" style={{ fontSize: 12 }}>只记工具名与参数摘要，不记正文</span>
        </div>
        {(calls?.calls || []).length === 0 ? (
          <p className="muted" style={{ fontSize: 12 }}>还没有 Agent 调用记录。</p>
        ) : (
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            {calls!.calls.map((c) => (
              <div
                key={c.id}
                data-testid="mcp-call-row"
                style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', borderBottom: '1px solid var(--rule)', fontSize: 12 }}
              >
                <span style={{ width: 6, height: 6, borderRadius: 3, background: c.ok ? 'var(--positive)' : 'var(--negative)', flexShrink: 0 }} />
                <code className="mono" style={{ minWidth: 150 }}>{c.tool}</code>
                <span className="muted" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.error || c.args_digest || '—'}
                </span>
                <span className="mono muted" style={{ flexShrink: 0 }}>{c.duration_ms} ms</span>
                <span className="muted" style={{ flexShrink: 0 }}>{shortTime(c.created_at)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirming === 'migrate'}
        onOpenChange={(v) => !v && setConfirming(null)}
        title="升级数据到 v2"
        description="会先把当前数据整体备份成 zip，再把页面、文档、风格整理成文件结构。升级失败可以用「回滚到升级前」还原。"
        confirmLabel="开始升级"
        onConfirm={() => migrate.mutate()}
      />
      <ConfirmDialog
        open={confirming === 'rollback'}
        onOpenChange={(v) => !v && setConfirming(null)}
        title="回滚到升级前"
        description={`将用「${report?.backup ?? ''}」覆盖当前数据。回滚前会先自动备份当前数据，但页面上已有的新改动会被换回旧版本。`}
        confirmLabel="确认回滚"
        onConfirm={() => rollback.mutate()}
      />
    </div>
  );
}
