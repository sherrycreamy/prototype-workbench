import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Code2,
  Columns2,
  Image as ImageIcon,
  Layers,
  Link2,
  Plus,
  Search,
  Star,
  Trash2,
  WandSparkles,
} from 'lucide-react';
import type { Asset, StyleCardParsed } from '@workbench/shared';
import { api, apiDelete, apiPatch, apiPost } from '@/lib/api';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StyleBuiltinGallery, StyleUrlCapture } from './StyleLibrary';
import { StyleEditor } from './StyleEditor';
import { StyleDiff } from './StyleDiff';

type AddTab = 'url' | 'image' | 'html';
type StylePanel = 'builtin' | 'url' | null;

export function StylesPage() {
  const { projectId = '' } = useParams();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'assets' | 'styles'>('assets');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [addTab, setAddTab] = useState<AddTab>('url');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [html, setHtml] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [toDelete, setToDelete] = useState<{ type: 'asset' | 'style'; id: string; name: string } | null>(null);
  const [error, setError] = useState('');
  const [stylePanel, setStylePanel] = useState<StylePanel>(null);
  const [editingStyleId, setEditingStyleId] = useState<string | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffA, setDiffA] = useState<string | undefined>(undefined);
  const [applyNotice, setApplyNotice] = useState('');

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['assets', projectId] });
    void qc.invalidateQueries({ queryKey: ['styles', projectId] });
    void qc.invalidateQueries({ queryKey: ['style-summary', projectId] });
  };

  const { data: assetsData } = useQuery<{ assets: Asset[] }>({
    queryKey: ['assets', projectId],
    queryFn: () => api(`/api/projects/${projectId}/assets`),
    enabled: !!projectId,
  });
  const { data: stylesData } = useQuery<{ styles: StyleCardParsed[] }>({
    queryKey: ['styles', projectId],
    queryFn: () => api(`/api/projects/${projectId}/styles`),
    enabled: !!projectId,
  });
  const { data: summary } = useQuery<{ appliedStyleId: string | null }>({
    queryKey: ['style-summary', projectId],
    queryFn: () => api(`/api/projects/${projectId}/styles/summary`),
    enabled: !!projectId,
  });

  const add = useMutation({
    mutationFn: async () => {
      if (addTab === 'image' && imageFile) {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(imageFile);
        });
        return apiPost(`/api/projects/${projectId}/assets`, { type: 'image', title, imageBase64: base64 });
      }
      return apiPost(`/api/projects/${projectId}/assets`, {
        type: addTab,
        title,
        source_url: addTab === 'url' ? url : undefined,
        html: addTab === 'html' ? html : undefined,
      });
    },
    onSuccess: () => {
      setAdding(false);
      setTitle('');
      setUrl('');
      setHtml('');
      setImageFile(null);
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const extract = useMutation({
    mutationFn: (id: string) => apiPost(`/api/assets/${id}/extract-style`, {}),
    onSuccess: () => {
      setTab('styles');
      invalidate();
    },
    onError: (e: Error) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: () => apiDelete(`/api/${toDelete?.type === 'asset' ? 'assets' : 'styles'}/${toDelete?.id}`),
    onSuccess: () => {
      setToDelete(null);
      invalidate();
    },
  });

  /** 新建空白风格卡，建完直接打开编辑器填 token */
  const createStyleCard = useMutation<StyleCardParsed, Error, void>({
    // tokens: {} 走「落双文件」那条分支，编辑器打开就有完整的 DESIGN.md / dom-tokens.json
    mutationFn: () =>
      apiPost<StyleCardParsed>(`/api/projects/${projectId}/styles`, { name: '未命名风格', tokens: {} }),
    onSuccess: (card) => {
      setTab('styles');
      invalidate();
      setEditingStyleId(card.id);
    },
    onError: (e: Error) => setError(e.message),
  });

  const applyStyle = useMutation<{ ok?: boolean; styleName?: string; error?: string }, Error, string>({
    mutationFn: (styleId) => apiPost(`/api/projects/${projectId}/styles/${styleId}/apply`, {}),
    onSuccess: (r) => {
      if (r?.error) {
        setApplyNotice(`套用失败：${r.error}`);
        return;
      }
      setApplyNotice(`已套用「${r.styleName}」，项目根的 DESIGN.md 已更新`);
      invalidate();
    },
    onError: (e) => setApplyNotice(`套用失败：${e.message}`),
  });

  const assets = (assetsData?.assets || []).filter((a) =>
    a.title.toLowerCase().includes(search.toLowerCase()),
  );
  const styles = useMemo(
    () => (stylesData?.styles || []).filter((s) => s.name.toLowerCase().includes(search.toLowerCase())),
    [stylesData, search],
  );
  const appliedStyleId = summary?.appliedStyleId ?? null;

  const toggleFav = (item: Asset | StyleCardParsed, type: 'asset' | 'style') => {
    const next = item.favorite ? 0 : 1;
    void apiPatch(`/api/${type === 'asset' ? 'assets' : 'styles'}/${item.id}`, { favorite: next }).then(
      invalidate,
    );
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>风格与素材库</h2>
          <p className="muted" style={{ marginTop: 4, fontSize: 12 }}>
            收藏网址、截图、HTML，提取风格卡供提示词工作台使用。
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-secondary" onClick={() => setAdding(true)}>
            <Plus size={16} /> 添加素材
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="style-create"
            disabled={createStyleCard.isPending}
            onClick={() => createStyleCard.mutate()}
          >
            <Layers size={16} /> 新建风格卡
          </button>
        </div>
      </div>

      {error && (
        <div className="card" style={{ marginBottom: 16, padding: '10px 16px', fontSize: 14 }} role="status">
          {error}
          <button type="button" className="btn btn-ghost" style={{ marginLeft: 12 }} onClick={() => setError('')}>
            关闭
          </button>
        </div>
      )}

      {adding && (
        <form
          className="card"
          style={{ marginBottom: 20, display: 'flex', flexDirection: 'column', gap: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim()) add.mutate();
          }}
        >
          <div style={{ display: 'flex', gap: 4 }}>
            {[
              { k: 'url' as const, label: '网址', icon: Link2 },
              { k: 'image' as const, label: '截图', icon: ImageIcon },
              { k: 'html' as const, label: 'HTML', icon: Code2 },
            ].map((t) => (
              <button
                key={t.k}
                type="button"
                className={`btn ${addTab === t.k ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setAddTab(t.k)}
              >
                <t.icon size={14} /> {t.label}
              </button>
            ))}
          </div>
          <label className="label" htmlFor="asset-title">标题</label>
          <input
            id="asset-title"
            className="input"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="给素材起个名字"
          />
          {addTab === 'url' && (
            <>
              <label className="label" htmlFor="asset-url">网址</label>
              <input
                id="asset-url"
                className="input"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
              />
            </>
          )}
          {addTab === 'image' && (
            <>
              <label className="label" htmlFor="asset-image">选择截图文件</label>
              <input
                id="asset-image"
                type="file"
                accept="image/*"
                onChange={(e) => setImageFile(e.target.files?.[0] || null)}
              />
            </>
          )}
          {addTab === 'html' && (
            <>
              <label className="label" htmlFor="asset-html">HTML / CSS 代码</label>
              <textarea
                id="asset-html"
                className="input"
                style={{ height: 120, padding: 10 }}
                value={html}
                onChange={(e) => setHtml(e.target.value)}
                placeholder="粘贴 HTML 或 CSS"
              />
            </>
          )}
          <div style={{ display: 'flex', gap: 12 }}>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!title.trim() || (addTab === 'image' && !imageFile) || add.isPending}
            >
              保存素材
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>取消</button>
          </div>
        </form>
      )}

      <div style={{ display: 'flex', gap: 12, marginBottom: 16, alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)' }}>
          <button
            type="button"
            className="btn btn-ghost"
            style={{
              color: tab === 'assets' ? 'var(--text)' : 'var(--muted)',
              borderBottom: tab === 'assets' ? '2px solid var(--text)' : 'none',
              borderRadius: 0,
            }}
            onClick={() => setTab('assets')}
          >
            素材 ({assets.length})
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            style={{
              color: tab === 'styles' ? 'var(--text)' : 'var(--muted)',
              borderBottom: tab === 'styles' ? '2px solid var(--text)' : 'none',
              borderRadius: 0,
            }}
            onClick={() => setTab('styles')}
          >
            风格卡 ({styles.length})
          </button>
        </div>
        <div style={{ position: 'relative', marginLeft: 'auto', width: 240 }}>
          <Search size={16} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--muted)' }} />
          <input
            className="input"
            style={{ width: '100%', paddingLeft: 32 }}
            placeholder="搜索"
            aria-label="搜索素材"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {tab === 'assets' ? (
        assets.length === 0 ? (
          <div className="empty-state" data-testid="empty-assets">
            <h2>还没有素材</h2>
            <p>添加网址、截图或 HTML；截图和 HTML 可以提取成风格卡。</p>
          </div>
        ) : (
          <div className="card" style={{ padding: 0 }}>
            {assets.map((a) => (
              <div
                key={a.id}
                data-testid="asset-row"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: '10px 16px',
                  borderBottom: '1px solid var(--rule)',
                  minHeight: 44,
                }}
              >
                {a.type === 'image' && a.file_path ? (
                  <img
                    src={`/api/assets/${a.id}/file`}
                    alt=""
                    style={{ width: 40, height: 32, objectFit: 'cover', borderRadius: 4 }}
                  />
                ) : (
                  <span style={{ color: 'var(--muted)' }}>
                    {a.type === 'url' ? <Link2 size={16} /> : <Code2 size={16} />}
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {a.title}
                  </p>
                  <p
                    className="mono muted"
                    style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {a.source_url || a.type}
                  </p>
                </div>
                {a.type !== 'url' && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    style={{ height: 30 }}
                    onClick={() => extract.mutate(a.id)}
                  >
                    <WandSparkles size={14} /> 提取风格卡
                  </button>
                )}
                <button type="button" className="btn btn-ghost" aria-label="收藏" onClick={() => toggleFav(a, 'asset')}>
                  <Star size={16} fill={a.favorite ? 'var(--text)' : 'none'} />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-danger"
                  aria-label={`删除 ${a.title}`}
                  onClick={() => setToDelete({ type: 'asset', id: a.id, name: a.title })}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )
      ) : (
        <div>
          {/* 来源工具条：内置库 / 网址抓取 / 对比 */}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="style-panel-builtin"
              className={`btn ${stylePanel === 'builtin' ? 'btn-primary' : 'btn-secondary'}`}
              style={{ height: 32, fontSize: 13 }}
              aria-expanded={stylePanel === 'builtin'}
              onClick={() => setStylePanel((p) => (p === 'builtin' ? null : 'builtin'))}
            >
              <Layers size={14} /> 内置风格库
            </button>
            <button
              type="button"
              data-testid="style-panel-url"
              className={`btn ${stylePanel === 'url' ? 'btn-primary' : 'btn-secondary'}`}
              style={{ height: 32, fontSize: 13 }}
              aria-expanded={stylePanel === 'url'}
              onClick={() => setStylePanel((p) => (p === 'url' ? null : 'url'))}
            >
              <Link2 size={14} /> 从网址抓取
            </button>
            <button
              type="button"
              data-testid="style-diff-open"
              className="btn btn-secondary"
              style={{ height: 32, fontSize: 13 }}
              disabled={styles.length < 2}
              title={styles.length < 2 ? '至少两张风格卡才能对比' : undefined}
              onClick={() => {
                setDiffA(styles[0]?.id);
                setDiffOpen(true);
              }}
            >
              <Columns2 size={14} /> 对比两张卡
            </button>
            {applyNotice && (
              <span
                role="status"
                style={{
                  marginLeft: 'auto',
                  fontSize: 12,
                  color: applyNotice.startsWith('套用失败') ? 'var(--negative)' : 'var(--positive)',
                }}
              >
                {applyNotice}
              </span>
            )}
          </div>

          {stylePanel === 'builtin' && (
            <div className="card" style={{ marginBottom: 16 }} data-testid="builtin-panel">
              <h3 style={{ fontSize: 13, fontWeight: 600 }}>内置风格库</h3>
              <p className="muted" style={{ fontSize: 12, margin: '3px 0 12px' }}>
                12 套随应用提供的基础风格，只读。复制到项目后就是一张可改的卡。
              </p>
              <StyleBuiltinGallery projectId={projectId} />
            </div>
          )}

          {stylePanel === 'url' && (
            <div className="card" style={{ marginBottom: 16 }} data-testid="url-panel">
              <h3 style={{ fontSize: 13, fontWeight: 600 }}>从网址提取</h3>
              <p className="muted" style={{ fontSize: 12, margin: '3px 0 10px' }}>
                粘贴一个公开网页地址，抓回它的配色、字号、圆角与间距。需要登录的页面抓不到，可改用「添加素材 → HTML」。
              </p>
              <StyleUrlCapture projectId={projectId} />
            </div>
          )}

          {styles.length === 0 ? (
            <div className="empty-state" data-testid="empty-styles">
              <h2>还没有风格卡</h2>
              <p>从内置风格库复制一套，或者粘个网址抓取；也可以从截图、HTML 素材里提取。</p>
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setStylePanel('builtin')}
                >
                  <Layers size={14} /> 打开内置风格库
                </button>
              </div>
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
                gap: 12,
              }}
            >
              {styles.map((s) => {
                const applied = appliedStyleId === s.id;
                return (
                  <article key={s.id} className="card" data-testid="style-card">
                    {s.preview_path && (
                      <img
                        src={`/api/styles/${s.id}/preview`}
                        alt={`${s.name} 预览`}
                        style={{
                          width: '100%',
                          aspectRatio: '16 / 9',
                          objectFit: 'cover',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          display: 'block',
                          marginBottom: 12,
                        }}
                      />
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <h3
                        style={{
                          fontSize: 14,
                          fontWeight: 600,
                          flex: 1,
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {s.name}
                      </h3>
                      {applied && (
                        <span
                          className="pill"
                          data-testid="style-applied"
                          style={{ background: 'var(--data-soft)', color: 'var(--data)', flexShrink: 0 }}
                        >
                          <Check size={11} style={{ marginRight: 3 }} /> 已套用
                        </span>
                      )}
                      <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          aria-label="收藏"
                          onClick={() => toggleFav(s, 'style')}
                        >
                          <Star size={15} fill={s.favorite ? 'var(--text)' : 'none'} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-danger"
                          aria-label={`删除 ${s.name}`}
                          onClick={() => setToDelete({ type: 'style', id: s.id, name: s.name })}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                      {s.colors.slice(0, 8).map((c, i) => (
                        <span key={i} title={c} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <span
                            style={{
                              width: 18,
                              height: 18,
                              background: c,
                              border: '1px solid var(--border)',
                              borderRadius: 3,
                            }}
                          />
                          <code className="mono" style={{ fontSize: 11 }}>{c}</code>
                        </span>
                      ))}
                      {!s.colors.length && <span className="muted" style={{ fontSize: 12 }}>无配色</span>}
                    </div>

                    <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {s.typography.slice(0, 3).map((t, i) => (
                        <div key={i} className="muted" style={{ fontSize: t.size > 18 ? 16 : 12 }}>
                          {t.size}px <span className="mono">/ {t.weight}</span>
                        </div>
                      ))}
                    </div>

                    <div className="mono muted" style={{ marginTop: 12, fontSize: 12 }}>
                      圆角 {s.radius.join(', ') || '—'} · 间距 {s.spacing.join(', ') || '—'}
                    </div>

                    <div style={{ display: 'flex', gap: 6, marginTop: 12 }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ flex: 1, height: 30, fontSize: 13 }}
                        aria-label={`套用 ${s.name} 到项目`}
                        disabled={applied || applyStyle.isPending}
                        onClick={() => applyStyle.mutate(s.id)}
                      >
                        {applied ? '已套用' : '套用到项目'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ flex: 1, height: 30, fontSize: 13 }}
                        aria-label={`编辑 ${s.name}`}
                        onClick={() => setEditingStyleId(s.id)}
                      >
                        编辑
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {editingStyleId && (
        <StyleEditor
          styleId={editingStyleId}
          projectId={projectId}
          onClose={() => setEditingStyleId(null)}
        />
      )}

      {diffOpen && (
        <StyleDiff
          projectId={projectId}
          styles={styles.map((s) => ({ id: s.id, name: s.name }))}
          initialA={diffA}
          onClose={() => setDiffOpen(false)}
        />
      )}

      <ConfirmDialog
        open={!!toDelete}
        onOpenChange={(v) => !v && setToDelete(null)}
        title="删除确认"
        description={`「${toDelete?.name || ''}」将被移入本机回收站${toDelete?.type === 'style' ? '（风格卡会直接删除）' : ''}。`}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
