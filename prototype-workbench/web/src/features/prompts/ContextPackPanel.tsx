import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Eye, Package, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';

interface ContextPreview {
  markdown: string;
  name: string;
  stats: { pages: number; docs: number; comments: number; hasStyle: boolean; bytes: number };
}

interface Props {
  projectId: string;
  /** 左侧已勾选的页面；为空表示全部 */
  selectedPages: string[];
}

/**
 * 上下文包：把项目该知道的（页面清单、风格约束、待处理评论、需求文档）整理成一份 md，
 * 需要正文原件时再连页面 HTML 一起打包。给 Agent 用，也给自己存档用。
 */
export function ContextPackPanel({ projectId, selectedPages }: Props) {
  const [includeDocs, setIncludeDocs] = useState(true);
  const [onlySelected, setOnlySelected] = useState(false);
  const [preview, setPreview] = useState<ContextPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const scopeIds = onlySelected && selectedPages.length > 0 ? selectedPages : [];

  const params = useMemo(() => {
    const p = new URLSearchParams();
    if (!includeDocs) p.set('includeDocs', '0');
    if (scopeIds.length) p.set('pageIds', scopeIds.join(','));
    return p;
  }, [includeDocs, scopeIds]);

  const previewQuery = useMemo(() => {
    const s = params.toString();
    return s ? `?${s}` : '';
  }, [params]);

  const zipQuery = useMemo(() => {
    const p = new URLSearchParams(params);
    p.set('assets', '1');
    return `?${p.toString()}`;
  }, [params]);

  const { data: docCount } = useQuery<{ docs: unknown[] }>({
    queryKey: ['docs', projectId],
    queryFn: () => api(`/api/projects/${projectId}/docs`),
    enabled: !!projectId,
  });

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api<ContextPreview>(`/api/projects/${projectId}/context-preview${previewQuery}`);
      setPreview(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div data-testid="context-pack-panel" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <h3 style={{ fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Package size={14} /> 上下文包
        </h3>
        <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
          一份自包含的说明：项目概况、页面清单、风格约束、待处理评论、需求文档正文。丢给 Agent 就能开工，不用它自己翻目录。
        </p>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input
            type="checkbox"
            data-testid="pack-include-docs"
            checked={includeDocs}
            onChange={(e) => setIncludeDocs(e.target.checked)}
          />
          附上需求文档正文
          <span className="muted" style={{ fontSize: 12 }}>
            （当前 {docCount?.docs.length ?? 0} 篇）
          </span>
        </label>
        <label
          style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: selectedPages.length ? 'pointer' : 'not-allowed', opacity: selectedPages.length ? 1 : 0.5 }}
          title={selectedPages.length ? '' : '先在左边勾选页面'}
        >
          <input
            type="checkbox"
            data-testid="pack-only-selected"
            checked={onlySelected && selectedPages.length > 0}
            disabled={selectedPages.length === 0}
            onChange={(e) => setOnlySelected(e.target.checked)}
          />
          只导出已勾选的 {selectedPages.length || 0} 个页面
        </label>
      </div>

      {error && <p style={{ fontSize: 12, color: 'var(--negative)' }}>{error}</p>}

      {preview && (
        <div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12 }} className="muted">
            <span data-testid="pack-stats">
              {preview.stats.pages} 页 · {preview.stats.docs} 篇文档 · {preview.stats.comments} 条待处理
              {preview.stats.hasStyle ? ' · 含风格约束' : ' · 无风格约束'}
            </span>
            <span className="mono">{(preview.stats.bytes / 1024).toFixed(1)} KB</span>
          </div>
          <textarea
            readOnly
            data-testid="pack-preview"
            aria-label="上下文包预览"
            value={preview.markdown}
            style={{
              width: '100%', height: 300, marginTop: 8, padding: 12, resize: 'vertical',
              border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface)',
              fontFamily: 'var(--font-mono)', fontSize: 12, lineHeight: 1.6,
            }}
          />
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-secondary" onClick={() => void load()} disabled={loading}>
          {loading ? <RefreshCw size={14} className="spin" /> : <Eye size={14} />} 预览内容
        </button>
        <a
          className="btn btn-secondary"
          data-testid="pack-download-md"
          href={`/api/projects/${projectId}/context-pack${previewQuery}`}
          download
        >
          <Download size={14} /> 下载 .md
        </a>
        <a
          className="btn btn-primary"
          data-testid="pack-download-zip"
          href={`/api/projects/${projectId}/context-pack${zipQuery}`}
          download
        >
          <Download size={14} /> 下载 zip
        </a>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>
        .md 是纯文字版；zip 里还含 DESIGN.md、dom-tokens.json、pages.json、各页面 index.html 与文档正文原件。
      </p>
    </div>
  );
}
