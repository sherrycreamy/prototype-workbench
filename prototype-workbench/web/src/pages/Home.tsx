import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, FolderOpen, Search, Copy, Trash2, Pencil, RotateCcw, CornerDownRight } from 'lucide-react';
import type { Platform, ProjectWithStats } from '@workbench/shared';
import { api, apiDelete, apiPatch, apiPost } from '@/lib/api';
import { PathStrip } from '@/components/PathStrip';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { TrashDialog } from '@/components/TrashDialog';
import { SaveState } from '@/components/SaveState';

const platformLabel: Record<Platform, string> = { web: '网页', app: 'APP', miniapp: '小程序' };

interface SearchHit {
  kind: 'project' | 'page' | 'doc' | 'style';
  id: string;
  title: string;
  subtitle: string;
  href: string;
}

interface SearchResult {
  query: string;
  tookMs: number;
  total: number;
  groups: { kind: SearchHit['kind']; label: string; items: SearchHit[] }[];
}

export function Home() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPlatform, setNewPlatform] = useState<Platform>('web');
  const [toDelete, setToDelete] = useState<ProjectWithStats | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [notice, setNotice] = useState('');

  const { data, isLoading } = useQuery<{ projects: ProjectWithStats[] }>({
    queryKey: ['projects', search],
    queryFn: () => api(`/api/projects?search=${encodeURIComponent(search)}`),
  });
  const { data: settings } = useQuery<{ dataDir: string }>({ queryKey: ['settings'], queryFn: () => api('/api/settings') });

  // 跨项目全局搜索：输入停下 200ms 再查，避免每敲一个字打一次接口
  const [globalQuery, setGlobalQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setGlobalQuery(search.trim()), 200);
    return () => clearTimeout(timer);
  }, [search]);
  const { data: globalHits } = useQuery<SearchResult>({
    queryKey: ['global-search', globalQuery],
    queryFn: () => api(`/api/search?q=${encodeURIComponent(globalQuery)}`),
    enabled: globalQuery.length > 0,
  });
  // 项目本身已经在下面列出来了，这里只补页面、文档、风格卡
  const crossGroups = (globalHits?.groups || []).filter((g) => g.kind !== 'project');

  const create = useMutation<{ id: string }, Error, void>({
    mutationFn: () => apiPost<{ id: string }>('/api/projects', { name: newName, platform: newPlatform }),
    onSuccess: (p: { id: string }) => {
      setCreating(false);
      setNewName('');
      void qc.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/project/${p.id}`);
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/projects/${id}`),
    onSuccess: () => {
      setToDelete(null);
      void qc.invalidateQueries({ queryKey: ['projects'] });
    },
  });

  const duplicate = useMutation({
    mutationFn: (id: string) => apiPost(`/api/projects/${id}/duplicate`, {}),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['projects'] }),
  });

  const rename = (p: ProjectWithStats) => {
    const name = window.prompt('重命名项目', p.name);
    if (name?.trim() && name.trim() !== p.name) {
      void apiPatch(`/api/projects/${p.id}`, { name: name.trim() }).then(() =>
        qc.invalidateQueries({ queryKey: ['projects'] }),
      );
    }
  };

  const doImport = async () => {
    const sourceDir = window.prompt('输入本机文件夹的完整路径（含 HTML 文件）');
    if (!sourceDir) return;
    const result = await apiPost<{ id?: string; error?: string }>('/api/projects/import', { sourceDir });
    if (result.error) {
      setNotice(`导入失败：${result.error}`);
      return;
    }
    setNotice('导入完成');
    void qc.invalidateQueries({ queryKey: ['projects'] });
  };

  const projects = data?.projects || [];

  return (
    <div style={{ maxWidth: 1200, margin: '0 auto', padding: '32px 24px 64px' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 32 }}>
        <div style={{ flex: 1 }}>
          <h1>原型工作台</h1>
          <p className="muted" style={{ marginTop: 4 }}>本机原型、风格与需求文档工作台</p>
        </div>
        <SaveState />
      </header>

      <div style={{ display: 'flex', gap: 12, marginBottom: 24 }}>
        <div style={{ position: 'relative', flex: 1, maxWidth: 320 }}>
          <Search size={16} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--muted)' }} />
          <input
            className="input"
            style={{ width: '100%', paddingLeft: 32 }}
            placeholder="搜索项目"
            aria-label="搜索项目"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => setCreating(true)}>
          <Plus size={16} /> 新建项目
        </button>
        <button type="button" className="btn btn-secondary" onClick={doImport}>
          <FolderOpen size={16} /> 从本机导入
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setTrashOpen(true)}>
          <RotateCcw size={16} /> 回收站
        </button>
      </div>

      {notice && (
        <div className="card" style={{ marginBottom: 16, padding: '10px 16px', fontSize: 14 }} role="status">
          {notice}
          <button type="button" className="btn btn-ghost" style={{ marginLeft: 12 }} onClick={() => setNotice('')}>关闭</button>
        </div>
      )}

      {creating && (
        <form
          className="card"
          style={{ marginBottom: 24, display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) create.mutate();
          }}
        >
          <div>
            <label className="label" htmlFor="new-project-name">项目名称</label>
            <input id="new-project-name" className="input" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="new-project-platform">平台</label>
            <select id="new-project-platform" className="input" value={newPlatform} onChange={(e) => setNewPlatform(e.target.value as Platform)}>
              <option value="web">网页</option>
              <option value="app">APP</option>
              <option value="miniapp">小程序</option>
            </select>
          </div>
          <button type="submit" className="btn btn-primary" disabled={!newName.trim() || create.isPending}>创建</button>
          <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>取消</button>
        </form>
      )}

      {crossGroups.length > 0 && (
        <section
          data-testid="global-search-results"
          aria-label="全局搜索结果"
          className="card"
          style={{ marginBottom: 20, padding: '14px 16px' }}
        >
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 10 }}>
            <h2 style={{ fontSize: 13, fontWeight: 600 }}>跨项目搜到</h2>
            <span className="muted mono" style={{ fontSize: 11 }}>
              {globalHits?.total ?? 0} 条 · {globalHits?.tookMs ?? 0}ms
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {crossGroups.map((g) => (
              <div key={g.kind} data-testid="search-group">
                <p className="muted" style={{ fontSize: 11, marginBottom: 2 }}>{g.label}</p>
                {g.items.map((hit) => (
                  <button
                    key={`${hit.kind}-${hit.id}`}
                    type="button"
                    data-testid="search-result"
                    onClick={() => navigate(hit.href)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      width: '100%',
                      padding: '5px 6px',
                      borderRadius: 'var(--radius-control)',
                      fontSize: 13,
                      textAlign: 'left',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--active)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
                  >
                    <CornerDownRight size={12} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                    <span style={{ fontWeight: 500 }}>{hit.title}</span>
                    {hit.subtitle && (
                      <span className="muted" style={{ fontSize: 11 }}>{hit.subtitle}</span>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {isLoading ? (
        <p className="muted">加载中…</p>
      ) : projects.length === 0 ? (
        <div className="empty-state" data-testid="empty-projects">
          <h2>{search ? '没有匹配的项目' : '从第一个项目开始'}</h2>
          <p>{search ? '换个关键词试试' : '新建项目，或从本机文件夹导入已有原型'}</p>
          {!search && (
            <div className="actions">
              <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>新建项目</button>
              <button type="button" className="btn btn-secondary" onClick={doImport}>
                从本机导入
              </button>
            </div>
          )}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
          {projects.map((p) => (
            <article
              key={p.id}
              className="card"
              data-testid="project-card"
              style={{ cursor: 'pointer' }}
              onClick={() => navigate(`/project/${p.id}`)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
                <h2 style={{ fontSize: 16, fontWeight: 600 }}>{p.name}</h2>
                <div style={{ display: 'flex', gap: 2 }} onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="btn btn-ghost" aria-label="重命名" title="重命名" onClick={() => rename(p)}>
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label={`复制项目 ${p.name}`}
                    title="复制项目"
                    onClick={() => duplicate.mutate(p.id)}
                  >
                    <Copy size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-danger"
                    aria-label={`删除项目 ${p.name}`}
                    title="移入回收站"
                    onClick={() => setToDelete(p)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
                <span className="pill">{platformLabel[p.platform] || p.platform}</span>
                {(p.open_comment_count ?? 0) > 0 && (
                  <span className="pill pill-warning" title="待处理的元素评论">
                    评论 {p.open_comment_count}
                  </span>
                )}
                <span className="version-ladder" title={`最新版本 v${p.last_version}`}>
                  {Array.from({ length: Math.min(p.last_version, 5) }, (_, i) => (
                    <span key={i} className={`step ${i === Math.min(p.last_version, 5) - 1 ? 'current' : ''}`} />
                  ))}
                  <span className="label current">v{p.last_version}</span>
                </span>
              </div>
              <div className="muted" style={{ marginTop: 16, fontSize: 12, display: 'flex', gap: 16 }}>
                <span>原型 <strong className="tnum">{p.page_count}</strong></span>
                <span>文档 <strong className="tnum">{p.doc_count}</strong></span>
                <span>{new Date(p.updated_at).toLocaleDateString('zh-CN')}</span>
              </div>
            </article>
          ))}
        </div>
      )}

      {settings?.dataDir && (
        <footer style={{ marginTop: 64, borderTop: '1px solid var(--rule)', paddingTop: 16 }}>
          <p className="muted" style={{ marginBottom: 8, fontSize: 12 }}>本机数据目录</p>
          <PathStrip path={settings.dataDir} />
        </footer>
      )}

      <TrashDialog open={trashOpen} onOpenChange={setTrashOpen} />

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(v) => !v && setToDelete(null)}
        title="移入回收站"
        description={`「${toDelete?.name || ''}」将被移入本机回收目录，不是立即删除。可以在回收站恢复。`}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
      />
    </div>
  );
}
