import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, RotateCw, Save, X } from 'lucide-react';
import { completeTokens, tokensToMarkdown, validateTokens, type DesignTokens } from '@workbench/shared';
import { api, apiPost } from '@/lib/api';

interface StyleStateResponse {
  id: string;
  name: string;
  tokens: DesignTokens;
  fromFile: boolean;
  warnings: string[];
  designMd: string | null;
}

const COLOR_LABELS: Record<string, string> = {
  bg: '底色',
  surface: '卡片 / 面板',
  text: '正文',
  muted: '次要文字',
  border: '分隔线',
  primary: '主按钮',
  accent: '强调色',
};

function listToText(list: number[]): string {
  return list.join(', ');
}
function textToList(text: string): number[] {
  return text
    .split(/[,，\s]+/)
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n) && n >= 0);
}
function textToLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.replace(/^[\s-*]+/, '').trim())
    .filter(Boolean);
}

/** 风格卡编辑器：表单改 token，写回 DESIGN.md + dom-tokens.json */
export function StyleEditor({
  styleId,
  projectId,
  onClose,
}: {
  styleId: string;
  projectId: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<DesignTokens | null>(null);
  const [notice, setNotice] = useState('');

  const { data } = useQuery<StyleStateResponse>({
    queryKey: ['style-state', styleId],
    queryFn: () => api(`/api/styles/${styleId}/state`),
  });

  useEffect(() => {
    if (data?.tokens && !draft) setDraft(data.tokens);
  }, [data, draft]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['styles', projectId] });
    void qc.invalidateQueries({ queryKey: ['style-state', styleId] });
  };

  const save = useMutation<{ ok?: boolean; error?: string }, Error, void>({
    mutationFn: () =>
      api(`/api/styles/${styleId}/tokens`, {
        method: 'PUT',
        body: JSON.stringify({ tokens: draft }),
      }),
    onSuccess: (r) => {
      if (r?.error) {
        setNotice(`保存失败：${r.error}`);
        return;
      }
      setNotice('已写入 DESIGN.md 与 dom-tokens.json');
      invalidate();
    },
    onError: (e) => setNotice(`保存失败：${e.message}`),
  });

  // 文件被外部（Agent 或编辑器）改过时，以文件为准重载
  const reload = useMutation<{ changed?: boolean; tokens?: DesignTokens; error?: string }, Error, void>({
    mutationFn: () => apiPost(`/api/styles/${styleId}/reload`, {}),
    onSuccess: (r) => {
      if (r?.error) {
        setNotice(`重载失败：${r.error}`);
        return;
      }
      if (r?.tokens) setDraft(r.tokens);
      setNotice(r?.changed ? '已按磁盘上的文件重载' : '文件与记录一致，无需重载');
      invalidate();
    },
    onError: (e) => setNotice(`重载失败：${e.message}`),
  });

  if (!draft) {
    return (
      <Shell onClose={onClose} title="编辑风格卡">
        <p className="muted">{data ? '这张卡还没有可用的 token。' : '加载中…'}</p>
      </Shell>
    );
  }

  const errors = validateTokens(draft).errors;

  return (
    <Shell
      onClose={onClose}
      title={`编辑风格卡 · ${draft.name || '未命名'}`}
      footer={
        <>
          <button
            type="button"
            className="btn btn-primary"
            disabled={errors.length > 0 || save.isPending}
            onClick={() => save.mutate()}
          >
            <Save size={14} /> {save.isPending ? '保存中…' : '保存'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={reload.isPending}
            onClick={() => reload.mutate()}
          >
            <RotateCw size={14} /> 从文件重载
          </button>
          <button type="button" className="btn btn-ghost" style={{ marginLeft: 'auto' }} onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {data?.warnings?.length ? (
        <p style={{ display: 'flex', gap: 6, fontSize: 12, color: 'var(--warning)', marginBottom: 12 }}>
          <AlertTriangle size={13} style={{ marginTop: 1, flexShrink: 0 }} /> {data.warnings.join('；')}
        </p>
      ) : null}

      <label className="label" htmlFor="style-name">名称</label>
      <input
        id="style-name"
        className="input"
        style={{ width: '100%' }}
        value={draft.name}
        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
      />

      <label className="label" htmlFor="style-desc" style={{ marginTop: 12 }}>适用场景</label>
      <input
        id="style-desc"
        className="input"
        style={{ width: '100%' }}
        value={draft.description}
        onChange={(e) => setDraft({ ...draft, description: e.target.value })}
      />

      <h4 style={{ fontSize: 13, fontWeight: 600, margin: '18px 0 8px' }}>颜色</h4>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {Object.entries(draft.colors).map(([key, value]) => (
          <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
            <input
              type="color"
              aria-label={`${COLOR_LABELS[key] ?? key} 取色`}
              value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}
              onChange={(e) =>
                setDraft({ ...draft, colors: { ...draft.colors, [key]: e.target.value } })
              }
              style={{
                width: 26,
                height: 24,
                padding: 0,
                border: '1px solid var(--control)',
                borderRadius: 4,
                background: 'none',
                flexShrink: 0,
              }}
            />
            <span style={{ width: 66, color: 'var(--muted)', flexShrink: 0 }}>
              {COLOR_LABELS[key] ?? key}
            </span>
            <input
              className="input mono"
              aria-label={`${key} 色值`}
              value={value}
              onChange={(e) =>
                setDraft({ ...draft, colors: { ...draft.colors, [key]: e.target.value } })
              }
              style={{ height: 26, flex: 1, minWidth: 0, fontSize: 11 }}
            />
          </label>
        ))}
      </div>

      <h4 style={{ fontSize: 13, fontWeight: 600, margin: '18px 0 8px' }}>字体与字号</h4>
      <input
        className="input"
        aria-label="字体族"
        style={{ width: '100%' }}
        value={draft.typography.fontFamily}
        onChange={(e) =>
          setDraft({ ...draft, typography: { ...draft.typography, fontFamily: e.target.value } })
        }
      />
      <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr 1fr', gap: 8, marginTop: 8 }}>
        <label style={{ fontSize: 12 }}>
          <span className="muted">字号阶梯（px）</span>
          <input
            className="input mono"
            aria-label="字号阶梯"
            style={{ width: '100%', marginTop: 4, fontSize: 12 }}
            value={listToText(draft.typography.scale)}
            onChange={(e) =>
              setDraft({
                ...draft,
                typography: { ...draft.typography, scale: textToList(e.target.value) },
              })
            }
          />
        </label>
        <label style={{ fontSize: 12 }}>
          <span className="muted">字重</span>
          <input
            className="input mono"
            aria-label="字重"
            style={{ width: '100%', marginTop: 4, fontSize: 12 }}
            value={listToText(draft.typography.weights)}
            onChange={(e) =>
              setDraft({
                ...draft,
                typography: { ...draft.typography, weights: textToList(e.target.value) },
              })
            }
          />
        </label>
        <label style={{ fontSize: 12 }}>
          <span className="muted">行高 正文 / 标题</span>
          <span style={{ display: 'flex', gap: 4, marginTop: 4 }}>
            {(['body', 'heading'] as const).map((k) => (
              <input
                key={k}
                className="input mono"
                type="number"
                step="0.05"
                aria-label={`行高 ${k}`}
                style={{ width: '100%', fontSize: 12 }}
                value={draft.typography.lineHeight[k]}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    typography: {
                      ...draft.typography,
                      lineHeight: { ...draft.typography.lineHeight, [k]: Number(e.target.value) },
                    },
                  })
                }
              />
            ))}
          </span>
        </label>
      </div>

      <h4 style={{ fontSize: 13, fontWeight: 600, margin: '18px 0 8px' }}>圆角与间距</h4>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
        {(['card', 'control', 'pill'] as const).map((key) => (
          <label key={key} style={{ fontSize: 12 }}>
            <span className="muted">{key === 'card' ? '卡片' : key === 'control' ? '控件' : '标签'}</span>
            <input
              className="input mono"
              type="number"
              aria-label={`${key} 圆角`}
              style={{ width: '100%', marginTop: 4, fontSize: 12 }}
              value={draft.radius[key]}
              onChange={(e) =>
                setDraft({ ...draft, radius: { ...draft.radius, [key]: Number(e.target.value) } })
              }
            />
          </label>
        ))}
      </div>
      <label style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
        <span className="muted">间距阶梯（px）</span>
        <input
          className="input mono"
          aria-label="间距阶梯"
          style={{ width: '100%', marginTop: 4, fontSize: 12 }}
          value={listToText(draft.space)}
          onChange={(e) => setDraft({ ...draft, space: textToList(e.target.value) })}
        />
      </label>

      <h4 style={{ fontSize: 13, fontWeight: 600, margin: '18px 0 8px' }}>约束（每行一条）</h4>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <label style={{ fontSize: 12 }}>
          <span className="muted">必须遵守</span>
          <textarea
            className="input"
            aria-label="必须遵守"
            style={{ width: '100%', height: 76, marginTop: 4, padding: 8, fontSize: 12, lineHeight: '18px', resize: 'vertical' }}
            value={draft.rules.join('\n')}
            onChange={(e) => setDraft({ ...draft, rules: textToLines(e.target.value) })}
          />
        </label>
        <label style={{ fontSize: 12 }}>
          <span className="muted">禁止</span>
          <textarea
            className="input"
            aria-label="禁止"
            style={{ width: '100%', height: 76, marginTop: 4, padding: 8, fontSize: 12, lineHeight: '18px', resize: 'vertical' }}
            value={draft.forbidden.join('\n')}
            onChange={(e) => setDraft({ ...draft, forbidden: textToLines(e.target.value) })}
          />
        </label>
      </div>

      <h4 style={{ fontSize: 13, fontWeight: 600, margin: '18px 0 8px' }}>DESIGN.md 预览</h4>
      <pre
        data-testid="design-md-preview"
        className="mono"
        style={{
          maxHeight: 180,
          overflow: 'auto',
          background: 'var(--raised)',
          borderRadius: 'var(--radius-control)',
          padding: 10,
          fontSize: 11,
          lineHeight: '16px',
          whiteSpace: 'pre-wrap',
          margin: 0,
        }}
      >
        {/* 直接渲染当前草稿，不用磁盘上的旧内容，改一个颜色就能看到 */}
        {tokensToMarkdown(completeTokens(draft))}
      </pre>

      {errors.length > 0 && (
        <ul style={{ marginTop: 10, color: 'var(--negative)', fontSize: 12, paddingLeft: 18 }}>
          {errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
      {notice && <p style={{ marginTop: 10, fontSize: 12 }} role="status">{notice}</p>}
    </Shell>
  );
}

function Shell({
  title,
  children,
  footer,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-label={title}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.32)',
        zIndex: 70,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="card"
        style={{ width: 660, maxHeight: '86vh', display: 'flex', flexDirection: 'column', padding: 0 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', padding: '16px 20px 12px' }}>
          <h3 style={{ fontSize: 15, fontWeight: 600, flex: 1 }}>{title}</h3>
          <button type="button" aria-label="关闭编辑器" onClick={onClose} style={{ color: 'var(--muted)' }}>
            <X size={16} />
          </button>
        </div>
        <div style={{ flex: 1, overflow: 'auto', padding: '0 20px 20px' }}>{children}</div>
        {footer && (
          <div
            style={{
              display: 'flex',
              gap: 8,
              alignItems: 'center',
              padding: '12px 20px',
              borderTop: '1px solid var(--border)',
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
