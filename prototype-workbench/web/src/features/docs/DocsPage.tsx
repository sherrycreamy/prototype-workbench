import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Download, Trash2, FileText, Camera, WandSparkles, Copy } from 'lucide-react';
import type { Document, Template, PrototypePage } from '@workbench/shared';
import { api, apiDelete, apiPatch, apiPost } from '@/lib/api';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import type { MarkdownInsert } from './MarkdownEditor';
// CodeMirror 只在打开文档时才需要，单独拉一个 chunk（约 500kB），别压在文档列表首屏上
const MarkdownEditor = lazy(() =>
  import('./MarkdownEditor').then((m) => ({ default: m.MarkdownEditor })),
);

/** 预览 iframe 内 overlay 上报的取景状态，宿主读不到 iframe DOM，只能靠 postMessage */
interface PreviewScrollState {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  scrollTarget: string | null;
  docHeight: number;
}

type ExportFormat = 'md' | 'docx';
const EXPORT_FORMAT_KEY = 'sd-doc-export-format';

export function DocsPage() {
  const { projectId } = useParams();
  const [searchParams] = useSearchParams();
  const deepLinkDoc = searchParams.get('doc');
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Document | null>(null);
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const [toDelete, setToDelete] = useState<Document | null>(null);
  const [screenshots, setScreenshots] = useState<{ url: string; relativePath: string }[]>([]);
  const [splitRatio, setSplitRatio] = useState(50);
  const [docPrompt, setDocPrompt] = useState('');
  const [scrollLabel, setScrollLabel] = useState('');
  // 导出格式是本机偏好，正文真源始终是 .md；刷新/重启都记住上次选的
  const [exportFormat, setExportFormat] = useState<ExportFormat>(() =>
    window.localStorage.getItem(EXPORT_FORMAT_KEY) === 'docx' ? 'docx' : 'md',
  );
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const scrollStateRef = useRef<PreviewScrollState | null>(null);
  const dragging = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorHost = useRef<HTMLDivElement>(null);
  const insertRef = useRef<MarkdownInsert | null>(null);
  const handledDocRef = useRef('');

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['docs', projectId] });
    void qc.invalidateQueries({ queryKey: ['project', projectId] });
  };

  /**
   * 打开文档：列表里的正文来自索引，磁盘上的文件才是真源。
   * 先按列表里的内容渲染（不卡顿），再拉一次详情；详情接口会顺手把外部改动吃进索引，
   * 有变化就换成文件里的正文并提示一句，避免用户以为自己的编辑丢了。
   */
  const openDoc = useCallback(async (d: Document) => {
    setSelected(d);
    setDraft(d.markdown);
    try {
      const fresh = await api<Document & { pulledFromFile?: boolean }>(`/api/docs/${d.id}`);
      if (fresh.pulledFromFile) {
        setSelected(fresh);
        setDraft(fresh.markdown);
        setNotice('这篇文档的正文在磁盘上被改过，已按文件内容更新并记了一个新版本。');
        void qc.invalidateQueries({ queryKey: ['docs', projectId] });
      }
    } catch {
      /* 读不到详情就先用列表里的内容 */
    }
  }, [qc, projectId]);

  const { data: docsData } = useQuery<{ docs: Document[] }>({
    queryKey: ['docs', projectId], queryFn: () => api(`/api/projects/${projectId}/docs`), enabled: !!projectId,
  });
  /** ?doc=<文档ID> 深链：从待办点进来直接打开正文，而不是停在文档列表 */
  useEffect(() => {
    if (!deepLinkDoc || !docsData?.docs) return;
    const key = `${projectId}:${deepLinkDoc}`;
    if (handledDocRef.current === key) return;
    const target = docsData.docs.find((d) => d.id === deepLinkDoc);
    if (!target) return;
    handledDocRef.current = key;
    void openDoc(target);
  }, [deepLinkDoc, docsData, projectId, openDoc]);
  const { data: templatesData } = useQuery<{ templates: Template[] }>({
    queryKey: ['templates'], queryFn: () => api('/api/templates'),
  });
  const { data: pagesData } = useQuery<{ pages: PrototypePage[] }>({
    queryKey: ['pages', projectId], queryFn: () => api(`/api/projects/${projectId}/pages`), enabled: !!projectId,
  });
  const { data: preview } = useQuery<{ html: string }>({
    queryKey: ['doc-preview', projectId],
    queryFn: async () => {
      const pages = pagesData?.pages || [];
      if (!pages.length) return { html: '<p style="padding:24px;color:#6b6b6b;font-family:system-ui">先在原型管理添加页面。</p>' };
      return api(`/api/pages/${pages[0].id}/preview`);
    },
    enabled: !!selected,
  });

  const create = useMutation<Document, Error, void>({
    mutationFn: () => apiPost(`/api/projects/${projectId}/docs`, { title: newTitle, templateId: templateId || null }),
    onSuccess: (doc) => {
      setCreating(false); setNewTitle(''); setSelected(doc); setDraft(doc.markdown); invalidate();
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/docs/${id}`),
    onSuccess: () => { setToDelete(null); setSelected(null); invalidate(); },
  });

  const save = useCallback(async (markdown: string) => {
    if (!selected) return;
    await apiPatch(`/api/docs/${selected.id}`, { markdown });
    invalidate();
  }, [selected, invalidate]);

  const onChangeDraft = (value: string) => {
    setDraft(value);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setNotice('正在保存…');
    saveTimer.current = setTimeout(() => {
      void save(value).then(() => setNotice('已保存到本机'));
    }, 1000);
  };

  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  /** 预览 iframe 是 sandbox 无 same-origin，滚动状态由注入脚本通过 postMessage 送来 */
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!iframeRef.current || e.source !== iframeRef.current.contentWindow) return;
      const data = e.data as Record<string, unknown> | null;
      if (!data || data.source !== 'workbench-overlay' || data.type !== 'scroll-state') return;
      const width = Number(data.width);
      const height = Number(data.height);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
      const state: PreviewScrollState = {
        width,
        height,
        scrollX: Math.max(0, Number(data.scrollX) || 0),
        scrollY: Math.max(0, Number(data.scrollY) || 0),
        scrollTarget: typeof data.scrollTarget === 'string' ? data.scrollTarget : null,
        docHeight: Math.max(0, Number(data.docHeight) || 0),
      };
      scrollStateRef.current = state;
      setScrollLabel(
        `预览 ${Math.round(width)}×${Math.round(height)} · 滚动 y=${Math.round(state.scrollY)}` +
          (state.scrollTarget ? '（内部滚动容器）' : ''),
      );
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  /** 统一走编辑器事务：有 pos 用拖放落点，否则用当前光标/选区 */
  const insertImage = (relativePath: string, pos?: number) => {
    if (!insertRef.current) { setNotice('编辑器还没加载好，请稍后重试'); return; }
    insertRef.current(`![截图](${relativePath})\n`, pos);
  };

  const handleScreenshot = async (base64: string, pos?: number) => {
    if (!selected) return;
    const res = await apiPost<{ ok: boolean; path: string; error?: string }>(
      `/api/projects/${projectId}/docs/${selected.id}/screenshot`, { imageBase64: base64 },
    );
    if (res.ok) {
      insertImage(res.path, pos);
      setScreenshots((prev) => [...prev, { url: base64, relativePath: res.path }]);
      setNotice('截图已插入文档');
    } else setNotice(`截图失败：${res.error}`);
  };

  /**
   * 点击时主动问一次预览里的滚动位置，再让服务端按同一视口尺寸 + 滚动量截图。
   * 旧版 overlay 或 iframe 还没就绪时不阻塞：退回宿主能量到的 iframe 尺寸、滚动按 0 处理。
   */
  const readScrollState = async (): Promise<PreviewScrollState> => {
    const frame = iframeRef.current;
    try {
      frame?.contentWindow?.postMessage({ source: 'workbench', type: 'request-scroll-state' }, '*');
    } catch {
      /* 跨域或 iframe 未加载完，用下面兜底 */
    }
    await new Promise<void>((resolve) => setTimeout(() => resolve(), 120));
    const rect = frame?.getBoundingClientRect();
    return scrollStateRef.current ?? {
      width: Math.round(rect?.width || 1200),
      height: Math.round(rect?.height || 800),
      scrollX: 0,
      scrollY: 0,
      scrollTarget: null,
      docHeight: 0,
    };
  };

  /**
   * 截取画面：iframe 是 sandbox 无 same-origin 的，宿主读不到里面的 DOM，
   * 所以交给服务端用 Playwright 截（同一个页面 HTML），再作为图片插进正文。
   * view = 当前滚轮位置那一屏；fullPage = 整页长图。
   */
  const capturePreview = async (mode: 'view' | 'fullPage') => {
    const pages = pagesData?.pages || [];
    if (!pages.length) { setNotice('没有可截取的页面'); return; }
    try {
      // 先锁取景状态再给提示：提示行和插入的缩略图条会让 iframe 变矮，
      // 否则截到的是布局变化后的视口尺寸
      const state = await readScrollState();
      setNotice(mode === 'fullPage' ? '正在截取整页…' : '正在截取当前视野…');
      const res = await apiPost<{
        ok: boolean;
        imageBase64?: string;
        error?: string;
        viewport?: { width: number; height: number };
        scroll?: { scrollX: number; scrollY: number } | null;
      }>(
        `/api/pages/${pages[0].id}/screenshot`,
        {
          viewport: {
            width: state.width,
            height: state.height,
            scrollX: state.scrollX,
            scrollY: state.scrollY,
            scrollTarget: state.scrollTarget,
          },
          fullPage: mode === 'fullPage',
        },
      );
      if (!res.ok || !res.imageBase64) { setNotice(`截图失败：${res.error || '浏览器截图不可用'}`); return; }
      await handleScreenshot(res.imageBase64);
      setNotice(mode === 'fullPage'
        ? `已截取整页（${res.viewport?.width ?? state.width}×${res.viewport?.height ?? state.height}）并插入文档`
        : `已截取当前滚轮位置 y=${res.scroll?.scrollY ?? state.scrollY} 的画面并插入文档`);
    } catch (e) {
      setNotice(`截图失败：${(e as Error).message}`);
    }
  };

  const exportDoc = async () => {
    if (!selected) return;
    const res = await fetch(`/api/docs/${selected.id}/export?format=${exportFormat}`);
    if (!res.ok) { setNotice('导出失败'); return; }
    const blob = await res.blob();
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''(.+)$/);
    const name = match ? decodeURIComponent(match[1]) : `${selected.title}.${exportFormat}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    URL.revokeObjectURL(url);
    const rawWarnings = res.headers.get('X-Export-Warnings');
    const warnings = rawWarnings ? decodeURIComponent(rawWarnings) : '';
    setNotice(`已导出 ${exportFormat === 'docx' ? 'Word (.docx)' : 'Markdown (.md)'} 到本地下载目录${warnings ? `；提示：${warnings}` : ''}`);
  };

  const generateDocPrompt = async () => {
    if (!selected) return;
    const res = await apiPost<{ prompt: string }>(
      `/api/projects/${projectId}/docs/${selected.id}/doc-prompt`,
      { pageIds: pagesData?.pages.map((p) => p.id) || [], requirement: '写需求文档' },
    );
    setDocPrompt(res.prompt);
  };

  const onDividerMove = (clientX: number) => {
    if (!editorHost.current) return;
    const rect = editorHost.current.getBoundingClientRect();
    const ratio = ((clientX - rect.left) / rect.width) * 100;
    setSplitRatio(Math.min(80, Math.max(20, ratio)));
  };

  useEffect(() => {
    const move = (e: PointerEvent) => { if (dragging.current) onDividerMove(e.clientX); };
    const up = () => { dragging.current = false; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, []);

  const docs = docsData?.docs || [];

  if (!selected) {
    return (
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <div>
            <h2 style={{ fontSize: 16, fontWeight: 600 }}>需求文档</h2>
            <p className="muted" style={{ marginTop: 4, fontSize: 12 }}>按 PRD 模板写文档，和原型左右对照，截图拖入正文。</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> 新建文档</button>
        </div>
        {creating && (
          <form className="card" style={{ marginBottom: 20, display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}
            onSubmit={(e) => { e.preventDefault(); if (newTitle.trim()) create.mutate(); }}>
            <div><label className="label" htmlFor="doc-title">文档标题</label><input id="doc-title" className="input" autoFocus value={newTitle} onChange={(e) => setNewTitle(e.target.value)} /></div>
            <div>
              <label className="label" htmlFor="doc-tpl">模板</label>
              <select id="doc-tpl" className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                <option value="">不使用模板</option>
                {(templatesData?.templates || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
            <button type="submit" className="btn btn-primary" disabled={!newTitle.trim() || create.isPending}>创建</button>
            <button type="button" className="btn btn-ghost" onClick={() => setCreating(false)}>取消</button>
          </form>
        )}
        {docs.length === 0 ? (
          <div className="empty-state" data-testid="empty-docs">
            <h2>还没有需求文档</h2>
            <p>从 PRD 模板新建一份文档，左边看原型、右边写需求。</p>
          </div>
        ) : (
          <div className="card" style={{ padding: 0 }}>
            {docs.map((d) => (
              <div key={d.id} data-testid="doc-row" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', borderBottom: '1px solid var(--rule)' }}>
                <button type="button" className="btn btn-ghost" style={{ flex: 1, textAlign: 'left', justifyContent: 'start' }}
                  onClick={() => void openDoc(d)}>
                  <FileText size={16} /> {d.title}
                </button>
                <span className="mono muted">v{d.current_version}</span>
                <button type="button" className="btn btn-ghost btn-danger" aria-label={`删除 ${d.title}`} onClick={() => setToDelete(d)}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        )}
        <ConfirmDialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)} title="删除文档"
          description={`「${toDelete?.title || ''}」将被移入本机回收站。`}
          onConfirm={() => toDelete && remove.mutate(toDelete.id)} />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 140px)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button type="button" className="btn btn-secondary" onClick={() => { setSelected(null); setDocPrompt(''); }}>← 文档列表</button>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>{selected.title}</h2>
          <span className="mono muted">v{selected.current_version}</span>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-secondary" data-testid="capture-view" onClick={() => void capturePreview('view')}><Camera size={15} /> 截取画面</button>
          <button type="button" className="btn btn-ghost" data-testid="capture-full-page" onClick={() => void capturePreview('fullPage')} title="把整页原型的长图一次截下来"><Camera size={15} /> 截取整页</button>
          <button type="button" className="btn btn-secondary" onClick={generateDocPrompt}><WandSparkles size={15} /> 写文档提示词</button>
          <select
            className="input"
            aria-label="导出格式"
            data-testid="export-format"
            style={{ height: 30, width: 132 }}
            value={exportFormat}
            onChange={(e) => {
              const next = e.target.value as ExportFormat;
              setExportFormat(next);
              window.localStorage.setItem(EXPORT_FORMAT_KEY, next);
            }}
          >
            <option value="md">Markdown .md</option>
            <option value="docx">Word .docx</option>
          </select>
          <button type="button" className="btn btn-secondary" onClick={exportDoc}><Download size={15} /> 导出</button>
        </div>
      </div>

      {notice && <p className="muted" style={{ marginBottom: 8, fontSize: 12 }} role="status" data-testid="docs-notice">{notice}</p>}

      {docPrompt && (
        <div className="card" style={{ marginBottom: 12, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ fontSize: 14 }}>写文档提示词</strong>
            <button type="button" className="btn btn-ghost" onClick={async () => { await navigator.clipboard.writeText(docPrompt); setNotice('已复制提示词'); }}>
              <Copy size={14} /> 复制
            </button>
          </div>
          <pre style={{ margin: 0, maxHeight: 140, overflow: 'auto', background: 'var(--raised)', padding: 12, borderRadius: 6, fontSize: 12, whiteSpace: 'pre-wrap' }}>{docPrompt}</pre>
        </div>
      )}

      <div ref={editorHost} style={{ display: 'flex', flex: 1, minHeight: 0, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', background: '#fff' }}>
        <div style={{ width: `${splitRatio}%`, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--rule)', fontSize: 12, color: 'var(--muted)' }} data-testid="preview-scroll-label">
            原型预览 · {scrollLabel || '滚动到要截的位置再点「截取画面」'}（下方截图点一下插到光标处，也可把本机图片拖进正文）
          </div>
          <iframe
            ref={iframeRef}
            title="原型预览"
            sandbox="allow-scripts allow-forms"
            srcDoc={preview?.html || ''}
            style={{ flex: 1, border: 'none', width: '100%', background: '#fff' }}
          />
          {screenshots.length > 0 && (
            <div style={{ display: 'flex', gap: 8, padding: 8, borderTop: '1px solid var(--rule)', overflowX: 'auto' }}>
              {screenshots.map((s, i) => (
                <img key={i} src={s.url} alt={`截图 ${i + 1}`} style={{ width: 80, height: 50, objectFit: 'cover', border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer' }}
                  title="在光标处插入正文" onClick={() => insertImage(s.relativePath)} />
              ))}
            </div>
          )}
        </div>
        <div
          role="separator"
          aria-label="调整双栏宽度"
          aria-orientation="vertical"
          tabIndex={0}
          onPointerDown={(e) => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') setSplitRatio((r) => Math.max(20, r - 2));
            if (e.key === 'ArrowRight') setSplitRatio((r) => Math.min(80, r + 2));
          }}
          style={{ width: 4, background: 'var(--rule)', cursor: 'col-resize', flexShrink: 0 }}
        />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--rule)', fontSize: 12, color: 'var(--muted)' }}>Markdown 正文（自动保存）</div>
          <div style={{ flex: 1, minHeight: 0 }}>
            <Suspense fallback={<div style={{ padding: 12, fontSize: 13 }} className="muted">正在加载编辑器…</div>}>
              <MarkdownEditor value={draft} onChange={onChangeDraft} onDropImage={handleScreenshot} insertRef={insertRef} />
            </Suspense>
          </div>
        </div>
      </div>
      <ConfirmDialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)} title="删除文档"
        description={`「${toDelete?.title || ''}」将被移入本机回收站。`}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)} />
    </div>
  );
}
