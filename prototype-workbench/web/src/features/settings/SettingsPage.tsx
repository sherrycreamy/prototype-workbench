import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, Eye, FileArchive, FileText, RotateCcw, Plus, Pencil, Trash2, FolderOpen, Plug, HardDrive } from 'lucide-react';
import type { Template } from '@workbench/shared';
import { api, apiDelete, apiPatch, apiPost } from '@/lib/api';
import { PathStrip } from '@/components/PathStrip';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { AgentsSection } from './AgentsSection';
import { WatchSection } from './WatchSection';
import { DataSection } from './DataSection';

export function SettingsPage() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState('');
  const [newTpl, setNewTpl] = useState('');
  const [restoring, setRestoring] = useState<string | null>(null);

  const { data: settings } = useQuery<{ dataDir: string; address: string }>({
    queryKey: ['settings'], queryFn: () => api('/api/settings'),
  });
  const { data: backups } = useQuery<{ items: { name: string; size: number; created_at: string }[] }>({
    queryKey: ['backups'], queryFn: () => api('/api/backups'),
  });
  const { data: templates } = useQuery<{ templates: Template[] }>({
    queryKey: ['templates'], queryFn: () => api('/api/templates'),
  });

  const backup = useMutation({
    mutationFn: () => apiPost<{ ok: boolean; name: string }>('/api/backup', {}),
    onSuccess: (r) => {
      setNotice(r.ok ? `已创建备份：${r.name}` : '备份失败');
      void qc.invalidateQueries({ queryKey: ['backups'] });
    },
  });
  const restore = useMutation({
    mutationFn: (name: string) => apiPost<{ ok: boolean; autoBackup?: string; error?: string }>(`/api/backups/${name}/restore`, {}),
    onSuccess: (r) => {
      setRestoring(null);
      setNotice(r.ok ? `恢复完成。恢复前已自动备份当前数据：${r.autoBackup}` : `恢复失败：${r.error}`);
      void qc.invalidateQueries({ queryKey: ['backups'] });
      void qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });
  const addTemplate = useMutation({
    mutationFn: () => apiPost('/api/templates', { name: newTpl, content: '# 新模板\n\n## 背景\n\n## 需求' }),
    onSuccess: () => { setNewTpl(''); void qc.invalidateQueries({ queryKey: ['templates'] }); },
  });
  const removeTemplate = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/templates/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['templates'] }),
  });
  // 模板正文：点「编辑」就地改，也可从本机 .md / .doc / .docx 导入成新模板（Word 会转 Markdown）
  const [editingTpl, setEditingTpl] = useState<Template | null>(null);
  const [tplDraft, setTplDraft] = useState({ name: '', content: '' });
  const saveTemplate = useMutation({
    mutationFn: () => apiPatch(`/api/templates/${editingTpl?.id}`, tplDraft),
    onSuccess: () => {
      setEditingTpl(null);
      setNotice('模板已保存');
      void qc.invalidateQueries({ queryKey: ['templates'] });
    },
    onError: (e: Error) => setNotice(`模板保存失败：${e.message}`),
  });
  const importTemplate = async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    try {
      let warnings: string[] = [];
      if (ext === 'doc' || ext === 'docx') {
        // Word 是二进制，交给服务端转 Markdown；模板表里存的仍是纯文本
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = () => reject(new Error('读取文件失败'));
          reader.readAsDataURL(file);
        });
        const res = await apiPost<{ ok: boolean; error?: string; warnings?: string[] }>(
          '/api/templates/import', { name: file.name, ext, base64 },
        );
        if (!res.ok) throw new Error(res.error || '转换失败');
        warnings = res.warnings || [];
      } else {
        const content = await file.text();
        await apiPost('/api/templates', { name: file.name.replace(/\.(md|markdown|txt)$/i, ''), content });
      }
      setNotice(`已导入模板：${file.name}${warnings.length ? `（${warnings.join('；')}）` : ''}`);
      void qc.invalidateQueries({ queryKey: ['templates'] });
    } catch (e) {
      setNotice(`模板导入失败：${(e as Error).message}`);
    }
  };

  return (
    <div style={{ maxWidth: 900 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 24 }}>设置</h2>
      {notice && <div className="card" style={{ marginBottom: 20, padding: '10px 16px', fontSize: 14 }} role="status">{notice}</div>}

      <section style={{ paddingBottom: 24, borderBottom: '1px solid var(--rule)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 24 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}><Database size={16} /> 数据目录</h3>
            <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>所有数据都在这个本机目录，不上传、不同步。</p>
          </div>
          <div>
            {settings?.dataDir && <PathStrip path={settings.dataDir} />}
            <button type="button" className="btn btn-secondary" style={{ marginTop: 12 }}
              onClick={async () => { await fetch('/api/settings/open-folder'); }}>
              <FolderOpen size={15} /> 打开数据文件夹
            </button>
            <p className="muted" style={{ marginTop: 8, fontSize: 12 }}>访问地址：{settings?.address}</p>
          </div>
        </div>
      </section>

      <section style={{ padding: '24px 0', borderBottom: '1px solid var(--rule)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 24 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}><HardDrive size={16} /> 数据与迁移</h3>
            <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>
              升级到文件结构、回滚、重建索引。升级前会自动整包备份。
            </p>
          </div>
          <div>
            <DataSection />
          </div>
        </div>
      </section>

      <section style={{ padding: '24px 0', borderBottom: '1px solid var(--rule)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 24 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}><FileText size={16} /> PRD 模板</h3>
            <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>写需求文档时可从模板新建。</p>
          </div>
          <div>
            {(templates?.templates || []).map((t) => (
              <div key={t.id} data-testid="template-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--rule)' }}>
                  <span style={{ flex: 1, fontSize: 14 }}>{t.name}</span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label={`编辑模板 ${t.name}`}
                    onClick={() => {
                      setEditingTpl(editingTpl?.id === t.id ? null : t);
                      setTplDraft({ name: t.name, content: t.content });
                    }}
                  >
                    <Pencil size={14} /> 编辑
                  </button>
                  <button type="button" className="btn btn-ghost btn-danger" aria-label={`删除模板 ${t.name}`} onClick={() => removeTemplate.mutate(t.id)}><Trash2 size={14} /></button>
                </div>
                {editingTpl?.id === t.id && (
                  <div className="card" style={{ margin: '8px 0', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <label className="label" htmlFor="tpl-name">模板名称</label>
                    <input id="tpl-name" className="input" value={tplDraft.name} onChange={(e) => setTplDraft({ ...tplDraft, name: e.target.value })} />
                    <label className="label" htmlFor="tpl-content">模板正文（Markdown，Word 导入后也会转成此格式）</label>
                    <textarea
                      id="tpl-content"
                      className="input mono"
                      style={{ height: 200, padding: 10, fontSize: 12 }}
                      value={tplDraft.content}
                      onChange={(e) => setTplDraft({ ...tplDraft, content: e.target.value })}
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button type="button" className="btn btn-primary" disabled={!tplDraft.name.trim() || saveTemplate.isPending} onClick={() => saveTemplate.mutate()}>保存模板</button>
                      <button type="button" className="btn btn-ghost" onClick={() => setEditingTpl(null)}>取消</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            <div style={{ display: 'flex', gap: 12, marginTop: 12 }}>
              <input className="input" aria-label="新模板名称" placeholder="新模板名称" value={newTpl} onChange={(e) => setNewTpl(e.target.value)} />
              <button type="button" className="btn btn-secondary" disabled={!newTpl.trim()} onClick={() => addTemplate.mutate()}><Plus size={15} /> 新建</button>
            </div>
            <div style={{ marginTop: 12 }}>
              <label className="label" htmlFor="tpl-import">或从本机导入 .md / .doc / .docx 作为模板</label>
              <input
                id="tpl-import"
                type="file"
                accept=".md,.markdown,.txt,.doc,.docx"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void importTemplate(f);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
        </div>
      </section>

      <section style={{ padding: '24px 0', borderBottom: '1px solid var(--rule)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 24 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}><Plug size={16} /> 接入 Agent</h3>
            <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>让 Claude Code、Cursor 等直接读写工作台的数据。</p>
          </div>
          <div>
            <AgentsSection />
          </div>
        </div>
      </section>

      <section style={{ padding: '24px 0', borderBottom: '1px solid var(--rule)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 24 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Eye size={16} /> 文件监听
            </h3>
            <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>
              Agent 或编辑器直接改页面文件时，自动存成一个新版本。
            </p>
          </div>
          <div>
            <WatchSection />
          </div>
        </div>
      </section>

      <section style={{ padding: '24px 0' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '200px 1fr', gap: 24 }}>
          <div>
            <h3 style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}><FileArchive size={16} /> 备份与恢复</h3>
            <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>备份整个数据目录为 zip；恢复前会先自动备份当前数据。</p>
          </div>
          <div>
            <button type="button" className="btn btn-primary" onClick={() => backup.mutate()} disabled={backup.isPending}>
              立即备份
            </button>
            <div style={{ marginTop: 16 }}>
              {(backups?.items || []).length === 0 ? (
                <p className="muted" style={{ fontSize: 12 }}>还没有备份。</p>
              ) : backups!.items.map((b) => (
                <div key={b.name} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0', borderBottom: '1px solid var(--rule)' }}>
                  <code className="mono" style={{ flex: 1 }}>{b.name}</code>
                  <span className="muted" style={{ fontSize: 12 }}>{(b.size / 1024).toFixed(1)} KB</span>
                  <button type="button" className="btn btn-secondary" style={{ height: 30 }} onClick={() => setRestoring(b.name)}>
                    <RotateCcw size={14} /> 恢复
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <ConfirmDialog
        open={!!restoring}
        onOpenChange={(v) => !v && setRestoring(null)}
        title="从备份恢复"
        description={`将从「${restoring || ''}」恢复数据。当前数据会先自动备份；恢复会覆盖现有项目与文件，此操作不可撤销。`}
        confirmLabel="确认恢复"
        onConfirm={() => restoring && restore.mutate(restoring)}
      />
    </div>
  );
}
