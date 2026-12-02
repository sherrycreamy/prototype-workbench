import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Copy, Link2, Loader2 } from 'lucide-react';
import { api, apiPost } from '@/lib/api';

interface BuiltinStyle {
  key: string;
  name: string;
  description: string;
  colors: Record<string, string>;
  preview: string;
}

interface CaptureResponse {
  id?: string;
  error?: string;
  code?: string;
  hint?: string;
}

/** 网址抓取：粘一个公开页面，抓回配色与字号 */
export function StyleUrlCapture({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const [result, setResult] = useState<{ ok: boolean; text: string; hint?: string } | null>(null);

  const capture = useMutation<CaptureResponse, Error, void>({
    mutationFn: () => apiPost(`/api/projects/${projectId}/styles/capture`, { url: url.trim() }),
    onSuccess: (r) => {
      if (r?.error) {
        setResult({ ok: false, text: r.error, hint: r.hint });
        return;
      }
      setResult({ ok: true, text: '已生成风格卡，可在下方列表里编辑或套用。' });
      setUrl('');
      void qc.invalidateQueries({ queryKey: ['styles', projectId] });
      void qc.invalidateQueries({ queryKey: ['style-summary', projectId] });
    },
    onError: (e) => setResult({ ok: false, text: e.message }),
  });

  return (
    <div>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          className="input"
          aria-label="抓取网址"
          style={{ flex: 1 }}
          placeholder="https://example.com"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && url.trim() && !capture.isPending) capture.mutate();
          }}
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={!url.trim() || capture.isPending}
          onClick={() => capture.mutate()}
        >
          {capture.isPending ? (
            <>
              <Loader2 size={14} className="spin" /> 抓取中
            </>
          ) : (
            '抓取风格'
          )}
        </button>
      </div>
      {result && (
        <p
          role="status"
          data-testid="capture-result"
          style={{
            marginTop: 10,
            fontSize: 12,
            display: 'flex',
            gap: 6,
            alignItems: 'flex-start',
            color: result.ok ? 'var(--positive)' : 'var(--negative)',
          }}
        >
          {!result.ok && <AlertCircle size={13} style={{ marginTop: 1, flexShrink: 0 }} />}
          <span>
            {result.text}
            {result.hint && <span className="muted"> —— {result.hint}</span>}
          </span>
        </p>
      )}
    </div>
  );
}

/** 12 套随包提供的风格，只读；复制一份就能改 */
export function StyleBuiltinGallery({ projectId }: { projectId: string }) {
  const qc = useQueryClient();
  const [copied, setCopied] = useState('');

  const { data } = useQuery<{ styles: BuiltinStyle[] }>({
    queryKey: ['builtin-styles'],
    queryFn: () => api('/api/styles/builtin'),
  });

  const copyBuiltin = useMutation<{ id?: string; error?: string }, Error, string>({
    mutationFn: (key) => apiPost(`/api/projects/${projectId}/styles/from-builtin`, { key }),
    onSuccess: (r, key) => {
      setCopied(r?.error ? '' : key);
      void qc.invalidateQueries({ queryKey: ['styles', projectId] });
      void qc.invalidateQueries({ queryKey: ['style-summary', projectId] });
    },
  });

  const list = data?.styles || [];

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
        gap: 10,
      }}
    >
      {list.map((s) => (
        <article
          key={s.key}
          className="card"
          data-testid="builtin-style"
          style={{ padding: 10, display: 'flex', flexDirection: 'column' }}
        >
          <img
            src={s.preview}
            alt={`${s.name} 预览`}
            style={{
              width: '100%',
              aspectRatio: '16 / 10',
              objectFit: 'cover',
              borderRadius: 5,
              border: '1px solid var(--border)',
              display: 'block',
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
            <strong
              style={{
                fontSize: 13,
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {s.name}
            </strong>
            <span style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
              {Object.values(s.colors).slice(0, 4).map((c, i) => (
                <span
                  key={i}
                  style={{
                    width: 9,
                    height: 9,
                    background: c,
                    borderRadius: 2,
                    border: '1px solid var(--border)',
                  }}
                />
              ))}
            </span>
          </div>
          <p
            className="muted"
            style={{
              fontSize: 11,
              marginTop: 3,
              lineHeight: '15px',
              height: 30,
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
            }}
          >
            {s.description}
          </p>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ marginTop: 'auto', width: '100%', height: 28, fontSize: 12 }}
            aria-label={`复制 ${s.name} 到项目`}
            disabled={copyBuiltin.isPending}
            onClick={() => copyBuiltin.mutate(s.key)}
          >
            <Copy size={12} /> {copied === s.key ? '已复制' : '复制到项目'}
          </button>
        </article>
      ))}
    </div>
  );
}

/** 兼容旧引用：两段一起渲染 */
export function StyleLibrary({ projectId }: { projectId: string }) {
  return (
    <section aria-label="风格库" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h3 style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Link2 size={14} /> 从网址提取
        </h3>
        <p className="muted" style={{ fontSize: 12, margin: '3px 0 10px' }}>
          粘贴一个公开网页地址，抓回它的配色、字号、圆角与间距。需要登录的页面抓不到，可改用「添加素材 → HTML」。
        </p>
        <StyleUrlCapture projectId={projectId} />
      </div>
      <div>
        <h3 style={{ fontSize: 13, fontWeight: 600 }}>内置风格库</h3>
        <p className="muted" style={{ fontSize: 12, margin: '3px 0 10px' }}>
          12 套随应用提供的基础风格，只读。复制到项目后可以随便改。
        </p>
        <StyleBuiltinGallery projectId={projectId} />
      </div>
    </section>
  );
}
