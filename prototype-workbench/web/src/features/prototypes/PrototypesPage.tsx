import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, GitCompare, Pencil, User, Bot, Upload, MessageSquare, Package, Maximize2, Minimize2 } from 'lucide-react';
import type { CommentItem, PrototypePage, PrototypeVersion } from '@workbench/shared';
import { api, apiDelete, apiPatch, apiPost } from '@/lib/api';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { VersionLadder } from '@/components/VersionLadder';
import { CommentDrawer, COMMENT_DRAWER_WIDTH } from './CommentDrawer';
import { CommentComposer } from './CommentComposer';

/** 全屏面板的层；浮层（评论抽屉）必须比它高，否则会被不透明面板整块盖住 */
const FULLSCREEN_Z = 2000;
/** 全屏条固定高度，抽屉从它下方开始，右上角「退出全屏」始终露在外面 */
const FULLSCREEN_BAR_H = 52;

const SOURCE_META = {
  manual: { label: '手动', Icon: User },
  agent: { label: 'Agent', Icon: Bot },
  import: { label: '导入', Icon: Upload },
} as const;

/** v1 留下的 source 值可能是别的字符串，统一归到三档 */
function sourceMeta(source?: string) {
  if (source === 'agent') return SOURCE_META.agent;
  if (source === 'import') return SOURCE_META.import;
  return SOURCE_META.manual;
}

interface ExportInfo {
  ok: boolean;
  dir: string;
  version: number;
  mode: 'browser' | 'static';
  counts: { nodes: number; images: number; assets: number; externalResources: number };
  files: Array<{ path: string; bytes: number; kind: string }>;
  warnings: string[];
}

export function PrototypesPage() {
  const { projectId } = useParams();
  const [searchParams] = useSearchParams();
  const deepLinkPage = searchParams.get('page');
  const commentsOpenParam = searchParams.get('comments') === 'open';
  const deepLinkComment = searchParams.get('comment');
  const qc = useQueryClient();
  const [selected, setSelected] = useState<PrototypePage | null>(null);
  const [previewVersion, setPreviewVersion] = useState<number | undefined>(undefined);
  const [compare, setCompare] = useState<{ v1: number; v2: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newHtml, setNewHtml] = useState('');
  const [toDelete, setToDelete] = useState<PrototypePage | null>(null);
  const [error, setError] = useState('');
  const [exportInfo, setExportInfo] = useState<ExportInfo | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  // 评论：模式开关、点中的元素、抽屉状态
  const frameRef = useRef<HTMLIFrameElement>(null);
  const handledCommentsRef = useRef('');
  const pendingFocusRef = useRef<string | null>(null);
  const [commentMode, setCommentMode] = useState(false);
  // 画布改字：改完点「保存修改」才生成一个版本
  const [editMode, setEditMode] = useState(false);
  const [editDirty, setEditDirty] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const lastEditRef = useRef('');
  const [picked, setPicked] = useState<{ selector: string; tag: string } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['pages', projectId] });

  const { data, isLoading } = useQuery<{ pages: PrototypePage[] }>({
    queryKey: ['pages', projectId],
    queryFn: () => api(`/api/projects/${projectId}/pages`),
    enabled: !!projectId,
  });
  // 支持 ?page=<页面ID> 深链（Agent 写回提示点进来时用）
  useEffect(() => {
    if (!deepLinkPage || !data?.pages) return;
    const target = data.pages.find((p) => p.id === deepLinkPage);
    if (target) setSelected(target);
  }, [deepLinkPage, data]);
  // 换页后不展示上一个页面的导出结果
  useEffect(() => setExportInfo(null), [selected?.id]);
  // 全屏预览：同一个 iframe 只改外层容器定位，不重挂、不丢滚动位置和评论标记
  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [fullscreen]);

  const {
    data: preview,
    isError: previewFailed,
    refetch: refetchPreview,
  } = useQuery<{ html: string; version: number; error?: string }>({
    queryKey: ['preview', selected?.id, previewVersion],
    queryFn: () => api(`/api/pages/${selected?.id}/preview${previewVersion ? `?v=${previewVersion}` : ''}`),
    enabled: !!selected && !compare,
  });
  const { data: versions } = useQuery<{ versions: PrototypeVersion[] }>({
    queryKey: ['versions', selected?.id],
    queryFn: () => api(`/api/pages/${selected?.id}/versions`),
    enabled: !!selected,
  });
  const { data: compareData } = useQuery<{ html1: string; html2: string; v1: number; v2: number }>({
    queryKey: ['compare', selected?.id, compare?.v1, compare?.v2],
    queryFn: () => api(`/api/pages/${selected?.id}/compare?v1=${compare?.v1}&v2=${compare?.v2}`),
    enabled: !!selected && !!compare,
  });

  /** 画布改字：存成新版本；不重拉预览，否则 iframe 重载会打断光标 */
  const saveEdit = useMutation<PrototypeVersion, Error, string>({
    mutationFn: (html) =>
      apiPost<PrototypeVersion>(`/api/pages/${selected?.id}/versions`, {
        html,
        source: 'canvas',
        note: '画布编辑',
      }),
    onSuccess: (v) => {
      setSelected((s) => (s ? { ...s, current_version: v.version_no } : s));
      setEditMode(false);
      setEditDirty(false);
      lastEditRef.current = '';
      void qc.invalidateQueries({ queryKey: ['preview', selected?.id], refetchType: 'none' });
      void qc.invalidateQueries({ queryKey: ['versions', selected?.id] });
      invalidate();
    },
    // 失败时清掉去重标记，否则再点保存会被当成重复提交跳过
    onError: (e: Error) => { lastEditRef.current = ''; setError(`画布保存失败：${e.message}`); },
  });

  // ---------------- 评论 ----------------
  const { data: commentData } = useQuery<{ comments: CommentItem[] }>({
    queryKey: ['comments', selected?.id],
    queryFn: () => api(`/api/comments?status=all&pageId=${selected?.id}`),
    enabled: !!selected,
  });
  const comments = (commentData?.comments || []).filter((c) => c.status !== 'deleted');
  const openCount = comments.filter((c) => c.status === 'open').length;

  const refreshComments = () => void qc.invalidateQueries({ queryKey: ['comments', selected?.id] });

  // 总览「待处理评论」点进来：默认展开右侧评论列表，并高亮/定位那一条。
  // 用 ref 记住处理过的深链，避免用户手动关掉抽屉后又被缓存刷新重新弹开。
  useEffect(() => {
    if (!commentsOpenParam || !selected) return;
    const key = `${projectId}:${deepLinkComment ?? ''}`;
    if (handledCommentsRef.current === key) return;
    const target = deepLinkComment ? comments.find((c) => c.id === deepLinkComment) : null;
    // 评论还在加载时等下一次渲染；加载完但这条已不存在，也照样把列表打开
    if (deepLinkComment && !target && !commentData) return;
    handledCommentsRef.current = key;
    setDrawerOpen(true);
    setFocusId(target?.id ?? null);
    if (target) pendingFocusRef.current = target.selector;
  }, [commentsOpenParam, deepLinkComment, projectId, selected, comments, commentData]);

  /** 宿主 → iframe；iframe 只有加载完（ready 或 onLoad）才收得到 */
  const sendToFrame = useCallback(
    (type: string, payload: Record<string, unknown> = {}) => {
      const win = frameRef.current?.contentWindow;
      if (!win) return;
      win.postMessage({ source: 'workbench', type, ...payload }, '*');
    },
    [],
  );

  /** 放弃未保存的改动：重挂 iframe，回到当前预览内容 */
  const discardEdit = useCallback(() => {
    if (editMode || editDirty) setFrameKey((k) => k + 1);
    setEditMode(false);
    setEditDirty(false);
    lastEditRef.current = '';
  }, [editMode, editDirty]);

  // 评论锚定的是「当前版本」的 DOM。预览历史版本时不画标记、也不校验，
  // 否则历史版本里没有这个元素，会把当前版本的好评论永久误判成失效。
  const onCurrentVersion = !previewVersion || previewVersion === selected?.current_version;

  const pushComments = useCallback(() => {
    // 画布上只标还没处理的：已处理的留在抽屉里，不占预览
    sendToFrame('set-comments', {
      comments: onCurrentVersion
        ? comments
          .filter((c) => c.status === 'open' || c.status === 'stale')
          .map((c) => ({ id: c.id, selector: c.selector, status: c.status, text: c.text }))
        : [],
    });
  }, [comments, sendToFrame, onCurrentVersion]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const data = ev.data as { source?: string; type?: string } & Record<string, unknown>;
      if (!data || data.source !== 'workbench-overlay') return;
      // 只认自己 iframe 的消息，别处的 postMessage 一律忽略
      if (frameRef.current && ev.source !== frameRef.current.contentWindow) return;

      if (data.type === 'ready') {
        sendToFrame('set-mode', { enabled: commentMode });
        sendToFrame('set-edit', { enabled: editMode });
        pushComments();
        // 从总览带 comment= 进来时，等 iframe 真正就绪再滚到那条评论的元素
        if (pendingFocusRef.current) {
          sendToFrame('focus', { selector: pendingFocusRef.current });
          pendingFocusRef.current = null;
        }
      } else if (data.type === 'edit-dirty') {
        setEditDirty(true);
      } else if (data.type === 'edited') {
        const html = String(data.html || '');
        if (html && html !== lastEditRef.current) {
          lastEditRef.current = html;
          saveEdit.mutate(html);
        }
      } else if (data.type === 'picked') {
        setPicked({ selector: String(data.selector || ''), tag: String(data.tag || '') });
        // 选中即退出拾取，免得输入时还在抢点击；抽屉不自动开，避免挡住输入框
        setCommentMode(false);
      } else if (data.type === 'marker-click') {
        setDrawerOpen(true);
        setFocusId(String(data.id || ''));
      } else if (data.type === 'comments-checked') {
        // 只有「正在预览当前版本」且收到一次完整渲染结果，才允许改评论状态
        if (!selected || !onCurrentVersion) return;
        const aliveIds = Array.isArray(data.alive) ? (data.alive as unknown[]).map(String) : [];
        const staleIds = Array.isArray(data.stale) ? (data.stale as unknown[]).map(String) : [];
        const checked = comments.filter((c) => c.status === 'open' || c.status === 'stale');
        if (!checked.length || aliveIds.length + staleIds.length !== checked.length) return;
        if (Number(data.checked ?? 0) !== checked.length) return;
        const selectors = checked.filter((c) => aliveIds.includes(c.id)).map((c) => c.selector);
        void apiPost<{ ok: boolean; staleCount?: number; restoredCount?: number }>(
          `/api/pages/${selected.id}/comments/validate`, { selectors },
        ).then((res) => {
          // 状态真的变了才刷新，否则 invalidate → push → checked → validate 会成环
          if ((res.staleCount ?? 0) > 0 || (res.restoredCount ?? 0) > 0) refreshComments();
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [commentMode, editMode, comments, selected, onCurrentVersion, sendToFrame, pushComments, saveEdit]);

  // 模式或评论变化时同步给 iframe
  useEffect(() => {
    sendToFrame('set-mode', { enabled: commentMode });
  }, [commentMode, sendToFrame]);
  useEffect(() => {
    sendToFrame('set-edit', { enabled: editMode });
  }, [editMode, sendToFrame]);
  useEffect(() => {
    pushComments();
  }, [pushComments]);

  const addComment = useMutation({
    mutationFn: (input: { selector: string; text: string }) =>
      apiPost(`/api/pages/${selected?.id}/comments`, {
        selector: input.selector,
        text: input.text,
        rect: { x: 0, y: 0, w: 0, h: 0 },
        version: previewVersion ?? selected?.current_version,
      }),
    onSuccess: () => {
      setPicked(null);
      refreshComments();
    },
    onError: (e: Error) => setError(e.message),
  });

  const resolveComment = useMutation({
    mutationFn: (c: CommentItem) => apiPatch(`/api/comments/${c.id}`, { status: 'resolved', resolved_by: 'human' }),
    onSuccess: refreshComments,
  });

  const removeComment = useMutation({
    mutationFn: (c: CommentItem) => apiDelete(`/api/comments/${c.id}`),
    onSuccess: refreshComments,
  });

  const create = useMutation<PrototypePage, Error, void>({
    mutationFn: () => apiPost<PrototypePage>(`/api/projects/${projectId}/pages`, { name: newName, html: newHtml || undefined }),
    onSuccess: (page: PrototypePage) => {
      setCreating(false);
      setNewName('');
      setNewHtml('');
      setSelected(page);
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/pages/${id}`),
    onSuccess: () => {
      setToDelete(null);
      setSelected(null);
      invalidate();
    },
  });
  /** 设计包导出：纯派生产物，不产生新版本，可指定正在预览的历史版本 */
  const exportBundle = useMutation<ExportInfo, Error, void>({
    mutationFn: () =>
      apiPost<ExportInfo>(`/api/pages/${selected?.id}/export`, {
        version: previewVersion ?? selected?.current_version,
      }),
    onSuccess: (info) => { setExportInfo(info); setError(''); },
    onError: (e: Error) => setError(`导出设计包失败：${e.message}`),
  });

  const activate = useMutation({
    mutationFn: (v: number) => apiPost(`/api/pages/${selected?.id}/versions/${v}/activate`, {}),
    onSuccess: (_d, v) => {
      setPreviewVersion(undefined);
      setCompare(null);
      invalidate();
      void qc.invalidateQueries({ queryKey: ['versions', selected?.id] });
      void qc.invalidateQueries({ queryKey: ['preview', selected?.id] });
      setError(`已切换到 v${v}`);
    },
  });

  const pages = data?.pages || [];
  const totalVersions = versions?.versions.length || selected?.current_version || 0;
  // 「上一版」跟着正在看的版本走：预览 v2 时就是 v1 ↔ v2，而不是永远拿当前版比
  const viewVersion = previewVersion ?? selected?.current_version ?? 1;

  // 预览数据没到就别挂空 iframe（srcdoc="" 在部分时序下不会因属性更新而重新导航），
  // 也别让请求失败时只剩一片白。key 里带内容指纹，保证版本切换一定重挂 iframe。
  const previewHtml = preview?.error ? '' : preview?.html || '';
  const previewError = preview?.error || (previewFailed && !previewHtml ? '预览请求失败，本机服务可能正在重启' : '');
  let htmlHash = 0;
  for (let i = 0; i < previewHtml.length; i += 7) htmlHash = (htmlHash * 31 + previewHtml.charCodeAt(i)) | 0;
  const previewFrameKey = `${frameKey}-${preview?.version ?? 0}-${htmlHash}`;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>原型管理</h2>
          <p className="muted" style={{ marginTop: 4, fontSize: 12 }}>一个项目下多个页面，每次保存都留一个版本，旧版本不会丢失。</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
          <Plus size={16} /> 新增页面
        </button>
      </div>

      {error && (
        <div className="card" style={{ marginBottom: 16, padding: '10px 16px', fontSize: 14 }} role="status">
          {error}
          <button type="button" className="btn btn-ghost" style={{ marginLeft: 12 }} onClick={() => setError('')}>关闭</button>
        </div>
      )}

      {creating && (
        <form
          className="card"
          style={{ marginBottom: 20, display: 'flex', flexDirection: 'column', gap: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (newName.trim()) create.mutate();
          }}
        >
          <label className="label" htmlFor="page-name">页面名称</label>
          <input id="page-name" className="input" autoFocus placeholder="例如：登录页" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <label className="label" htmlFor="page-html">HTML 内容（留空则创建空白页）</label>
          <textarea
            id="page-html"
            className="input"
            style={{ height: 100, padding: 10, resize: 'vertical' }}
            placeholder="粘贴完整 HTML，或留空后用提示词工作台生成"
            value={newHtml}
            onChange={(e) => setNewHtml(e.target.value)}
          />
          <div style={{ display: 'flex', gap: 12 }}>
            <button type="submit" className="btn btn-primary" disabled={!newName.trim() || create.isPending}>创建页面</button>
            <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>取消</button>
          </div>
        </form>
      )}

      {isLoading ? (
        <p className="muted">加载中…</p>
      ) : pages.length === 0 ? (
        <div className="empty-state" data-testid="empty-pages">
          <h2>还没有原型页面</h2>
          <p>新增一个页面，粘贴 HTML 或从本机文件导入；留空会创建空白页，之后用提示词工作台生成。</p>
          <div className="actions">
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>新增页面</button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 320px) 1fr', gap: 16, alignItems: 'start' }}>
          <section aria-label="页面列表" className="card" style={{ padding: 0, overflow: 'hidden' }}>
            {pages.map((p) => (
              <div
                key={p.id}
                data-testid="page-row"
                onClick={() => { discardEdit(); setSelected(p); setPreviewVersion(undefined); setCompare(null); }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px',
                  borderBottom: '1px solid var(--rule)', cursor: 'pointer',
                  background: selected?.id === p.id ? 'var(--active)' : 'transparent',
                }}
              >
                <img
                  src={`/api/pages/${p.id}/thumbnail`}
                  alt=""
                  style={{ width: 44, height: 32, objectFit: 'cover', border: '1px solid var(--border)', borderRadius: 4, background: '#fff' }}
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = 'hidden'; }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</p>
                  <div style={{ marginTop: 2 }}><VersionLadder current={p.current_version} /></div>
                </div>
                <button
                  type="button" className="btn btn-ghost" aria-label={`重命名 ${p.name}`} title="重命名"
                  onClick={async (e) => {
                    e.stopPropagation();
                    const name = window.prompt('重命名页面', p.name);
                    if (name?.trim()) {
                      await apiPatch(`/api/pages/${p.id}`, { name: name.trim() });
                      invalidate();
                    }
                  }}
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button" className="btn btn-ghost btn-danger" aria-label={`删除 ${p.name}`} title="移入回收站"
                  onClick={(e) => { e.stopPropagation(); setToDelete(p); }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </section>

          <section aria-label="预览区">
            {!selected ? (
              <div className="empty-state">
                <h2>选择左侧页面查看预览</h2>
                <p>点击页面即可预览当前版本，切换版本或进入对比视图。</p>
              </div>
            ) : (
              <div
                className="card"
                data-testid="preview-panel"
                style={{
                  padding: 0,
                  // 全屏面板必须是不透明的最高层。--bg 这个变量并不存在，
                  // 用了它会退化成 transparent，底层的侧边栏/标题/页面列表会全透上来叠在一起。
                  ...(fullscreen ? {
                    position: 'fixed', inset: 0, zIndex: FULLSCREEN_Z, borderRadius: 0,
                    background: 'var(--surface)', display: 'flex', flexDirection: 'column',
                    overflow: 'hidden', isolation: 'isolate',
                  } : {}),
                }}
              >
                {fullscreen && (
                  <div data-testid="fullscreen-bar" style={{
                    display: 'flex', alignItems: 'center', gap: 12, padding: '10px 16px',
                    height: FULLSCREEN_BAR_H, boxSizing: 'border-box',
                    borderBottom: '1px solid var(--rule)', flexShrink: 0,
                    background: 'var(--surface)', position: 'relative', zIndex: 1,
                  }}>
                    <Maximize2 size={14} />
                    <strong style={{ fontSize: 14 }}>全屏预览 · {selected.name} · v{viewVersion}</strong>
                    <span className="muted" style={{ fontSize: 12 }}>按 Esc 或点右侧按钮退出</span>
                    <button type="button" className="btn btn-secondary" style={{ height: 30, marginLeft: 'auto' }}
                      data-testid="exit-fullscreen" onClick={() => setFullscreen(false)}>
                      <Minimize2 size={14} /> 退出全屏
                    </button>
                  </div>
                )}
                <div aria-label="版本来源" style={{
                  display: 'flex', gap: 6, flexWrap: 'wrap', padding: '10px 16px 0',
                  ...(fullscreen ? { flexShrink: 0, background: 'var(--surface)' } : {}),
                }}>
                  {(versions?.versions || []).map((v) => {
                    const meta = sourceMeta(v.source);
                    const active = (previewVersion ?? selected.current_version) === v.version_no;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        aria-label={`版本 v${v.version_no} ${meta.label}`}
                        onClick={() => { discardEdit(); setCompare(null); setPreviewVersion(v.version_no); }}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: 4,
                          height: 24, padding: '0 8px', borderRadius: 'var(--radius-chip)',
                          fontSize: 11, background: active ? 'var(--active)' : 'transparent',
                          border: `1px solid ${active ? 'var(--control)' : 'var(--rule)'}`,
                          color: active ? 'var(--text)' : 'var(--muted)',
                        }}
                      >
                        <meta.Icon size={11} strokeWidth={1.75} />
                        v{v.version_no} {meta.label}
                      </button>
                    );
                  })}
                </div>
                <div style={{
                  display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px',
                  borderBottom: '1px solid var(--rule)', flexWrap: 'wrap',
                  ...(fullscreen ? { flexShrink: 0, background: 'var(--surface)' } : {}),
                }}>
                  <strong style={{ fontSize: 14 }}>{selected.name}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>版本</span>
                  <select
                    className="input"
                    aria-label="预览版本"
                    style={{ height: 30, width: 100 }}
                    value={previewVersion ?? selected.current_version}
                    onChange={(e) => { discardEdit(); setCompare(null); setPreviewVersion(Number(e.target.value)); }}
                  >
                    {Array.from({ length: Math.max(totalVersions, 1) }, (_, i) => (
                      <option key={i + 1} value={i + 1}>v{i + 1}</option>
                    ))}
                  </select>
                  <button
                    type="button" className="btn btn-secondary" style={{ height: 30 }}
                    disabled={viewVersion <= 1}
                    title={viewVersion <= 1 ? '这个版本没有上一版可对比' : `v${viewVersion - 1} ↔ v${viewVersion}`}
                    aria-label={`与上一版对比 v${Math.max(1, viewVersion - 1)} 和 v${viewVersion}`}
                    onClick={() => { discardEdit(); setFullscreen(false); setCompare({ v1: Math.max(1, viewVersion - 1), v2: viewVersion }); }}
                  >
                    <GitCompare size={14} /> 与上一版对比
                  </button>
                  <button
                    type="button" className="btn btn-secondary" style={{ height: 30 }}
                    data-testid="export-design-bundle"
                    disabled={exportBundle.isPending}
                    title="导出 tree.json / tokens.json / page.svg / page.png / assets 等中间格式，供本地 Figma/Axure 插件消费；不生成 .fig 或 .rp"
                    onClick={() => exportBundle.mutate()}
                  >
                    <Package size={14} /> {exportBundle.isPending ? '导出中…' : '导出设计包'}
                  </button>
                  <button
                    type="button" className="btn btn-secondary" style={{ height: 30 }}
                    data-testid="enter-fullscreen"
                    disabled={!!compare}
                    title={compare ? '先退出对比再全屏' : '把当前预览铺满屏幕，按 Esc 退出'}
                    onClick={() => setFullscreen(true)}
                  >
                    <Maximize2 size={14} /> 全屏
                  </button>
                  <button
                    type="button"
                    className={commentMode ? 'btn btn-primary' : 'btn btn-secondary'}
                    style={{ height: 30 }}
                    aria-pressed={commentMode}
                    onClick={() => { discardEdit(); setCommentMode((v) => !v); setCompare(null); }}
                  >
                    <MessageSquare size={14} /> {commentMode ? '点元素留评论…' : '评论模式'}
                  </button>
                  {editMode ? (
                    <>
                      <span className="muted" style={{ fontSize: 12 }} data-testid="edit-state">
                        {editDirty ? '有未保存改动' : '改文字中…'}
                      </span>
                      <button
                        type="button" className="btn btn-primary" style={{ height: 30 }}
                        data-testid="edit-save"
                        disabled={saveEdit.isPending}
                        title="一次编辑只生成一个新版本"
                        onClick={() => sendToFrame('commit-edit')}
                      >
                        <Pencil size={14} /> {saveEdit.isPending ? '保存中…' : '保存修改'}
                      </button>
                      <button
                        type="button" className="btn btn-ghost" style={{ height: 30 }}
                        data-testid="edit-cancel"
                        onClick={discardEdit}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button" className="btn btn-secondary" style={{ height: 30 }}
                      data-testid="edit-text-toggle"
                      disabled={!!(previewVersion && previewVersion !== selected.current_version)}
                      title={previewVersion && previewVersion !== selected.current_version
                        ? '先切回当前版本再改文字'
                        : '点页面里的文字直接改，改完点「保存修改」生成一个新版本'}
                      onClick={() => { lastEditRef.current = ''; setEditDirty(false); setEditMode(true); setCommentMode(false); setCompare(null); }}
                    >
                      <Pencil size={14} /> 编辑文字
                    </button>
                  )}
                  <button
                    type="button" className="btn btn-ghost" style={{ height: 30 }}
                    aria-label="打开评论列表"
                    onClick={() => setDrawerOpen((v) => !v)}
                  >
                    <MessageSquare size={14} /> 评论 {openCount}
                  </button>
                  {previewVersion && previewVersion !== selected.current_version && (
                    <button type="button" className="btn btn-primary" style={{ height: 30 }} onClick={() => activate.mutate(previewVersion)}>
                      设为当前版本
                    </button>
                  )}
                  {compare && <button type="button" className="btn btn-ghost" style={{ height: 30 }} onClick={() => setCompare(null)}>退出对比</button>}
                </div>
                {exportInfo && selected && (
                  <div className="card" data-testid="export-result" style={{ margin: '12px 16px', padding: '10px 14px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <span>
                      已导出 v{exportInfo.version} · {exportInfo.mode === 'browser' ? '浏览器实测' : '静态结构'} · {exportInfo.counts.nodes} 个节点 · {exportInfo.counts.assets} 个资源 · {exportInfo.files.length} 个文件
                    </span>
                    <a className="btn btn-primary" style={{ height: 28 }} data-testid="export-download" href={`/api/pages/${selected.id}/export/bundle`} download>
                      下载 zip
                    </a>
                    <span className="muted" style={{ fontSize: 11, wordBreak: 'break-all' }}>{exportInfo.dir}</span>
                    {exportInfo.warnings.length > 0 && (
                      <span className="muted" style={{ fontSize: 11, width: '100%' }}>提示：{exportInfo.warnings.join('；')}</span>
                    )}
                    <button type="button" className="btn btn-ghost" style={{ height: 28 }} onClick={() => setExportInfo(null)}>关闭</button>
                    <span className="muted" style={{ fontSize: 11, width: '100%' }}>
                      这是中间格式，不是 .fig / .rp；Figma 需本地插件导入，Axure 只能消费 page.svg / page.png。
                    </span>
                  </div>
                )}
                {compare ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
                    {[
                      { html: compareData?.html1, v: compare.v1 },
                      { html: compareData?.html2, v: compare.v2 },
                    ].map((side, idx) => {
                      // 只有真正等于 current_version 的那一栏才标「当前版」
                      const isCurrent = side.v === selected.current_version;
                      return (
                      <div key={`${idx}-${side.v}`} style={{ borderRight: '1px solid var(--rule)' }}>
                        <div style={{ padding: 8, textAlign: 'center', fontSize: 12, color: isCurrent ? 'var(--data)' : 'var(--muted)', fontWeight: isCurrent ? 700 : 400 }}>
                          v{side.v}{isCurrent ? ' · 当前版' : ''}
                        </div>
                        <iframe
                          title={`版本 v${side.v}`}
                          sandbox="allow-scripts allow-forms"
                          srcDoc={side.html || ''}
                          style={{ width: '100%', height: 520, border: '1px solid var(--rule)', background: '#fff' }}
                        />
                      </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{
                    position: 'relative',
                    ...(fullscreen ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: '#fff' } : {}),
                  }}>
                    {previewError ? (
                      <div className="empty-state" data-testid="preview-error" style={{ minHeight: 320 }}>
                        <h2>预览没能加载</h2>
                        <p>{previewError}。服务恢复后点「重试」，或切一下版本。</p>
                        <button type="button" className="btn btn-primary" onClick={() => void refetchPreview()}>重试</button>
                      </div>
                    ) : !previewHtml ? (
                      <div className="empty-state" data-testid="preview-loading" style={{ minHeight: 320 }}>
                        <h2>正在加载预览…</h2>
                        <p>首次加载需要读取本机原型文件。</p>
                      </div>
                    ) : (
                      <iframe
                        key={previewFrameKey}
                        ref={frameRef}
                        title={`${selected.name} 预览`}
                        data-testid="preview-frame"
                        sandbox="allow-scripts allow-forms"
                        srcDoc={previewHtml}
                        onLoad={() => {
                          sendToFrame('set-mode', { enabled: commentMode });
                          sendToFrame('set-edit', { enabled: editMode });
                          pushComments();
                          // onLoad 可能早于 overlay 的 ready，这里先发一次；ready 会再兜底并清标记
                          if (pendingFocusRef.current) sendToFrame('focus', { selector: pendingFocusRef.current });
                        }}
                        style={{
                          width: '100%',
                          height: fullscreen ? 'auto' : 560,
                          ...(fullscreen ? { flex: 1, minHeight: 0 } : {}),
                          border: 'none', background: '#fff', display: 'block',
                        }}
                      />
                    )}
                    {picked && (
                      <div style={{
                        position: 'absolute', left: 16, bottom: 16,
                        // 全屏时抽屉浮在预览右侧，输入框要避开它，否则右半边点不到
                        right: fullscreen && drawerOpen ? 16 + COMMENT_DRAWER_WIDTH + 8 : 16,
                      }}>
                        <CommentComposer
                          selector={picked.selector}
                          tag={picked.tag}
                          busy={addComment.isPending}
                          onCancel={() => setPicked(null)}
                          onSubmit={(text) => addComment.mutate({ selector: picked.selector, text })}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {drawerOpen && selected && (
        <CommentDrawer
          comments={comments}
          focusId={focusId}
          zIndex={fullscreen ? FULLSCREEN_Z + 1 : 50}
          topOffset={fullscreen ? FULLSCREEN_BAR_H : 0}
          busy={resolveComment.isPending || removeComment.isPending}
          onClose={() => setDrawerOpen(false)}
          onFocus={(c) => { setFocusId(c.id); sendToFrame('focus', { selector: c.selector }); }}
          onResolve={(c) => resolveComment.mutate(c)}
          onDelete={(c) => removeComment.mutate(c)}
        />
      )}

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(v) => !v && setToDelete(null)}
        title="移入回收站"
        description={`「${toDelete?.name || ''}」将被移入本机回收目录，可在回收站恢复。`}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
      />
    </div>
  );
}
