import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bot, X } from 'lucide-react';
import { useWorkbenchEvents } from '@/lib/events';

interface Toast {
  id: number;
  projectId?: string;
  pageId?: string;
  title: string;
  detail: string;
}

let seq = 0;

/**
 * Agent 写回提示：只在来源是 agent 的新版本上弹，点一下跳到该页面预览。
 * 自己手动存版本不弹——那是用户刚做的事，不需要再告诉他一遍。
 */
export function AgentToast() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const navigate = useNavigate();

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  useWorkbenchEvents((event) => {
    if (event.type !== 'version.created') return;
    const source = String(event.data?.source ?? '');
    if (source !== 'agent') return;
    const id = ++seq;
    setToasts((list) => [
      ...list.slice(-2),
      {
        id,
        projectId: event.projectId,
        pageId: event.pageId,
        title: 'Agent 更新了原型',
        detail: `${event.message ?? ''}`,
      },
    ]);
  });

  useEffect(() => {
    if (toasts.length === 0) return;
    const timers = toasts.map((t) => setTimeout(() => dismiss(t.id), 8000));
    return () => timers.forEach(clearTimeout);
  }, [toasts, dismiss]);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      style={{ position: 'fixed', right: 24, bottom: 24, display: 'flex', flexDirection: 'column', gap: 8, zIndex: 60 }}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="card"
          style={{ width: 320, padding: 14, boxShadow: '0 10px 28px rgba(0,0,0,0.12)' }}
        >
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
            <Bot size={16} strokeWidth={1.75} style={{ marginTop: 2, flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <p style={{ fontWeight: 600, fontSize: 13 }}>{t.title}</p>
              <p className="muted" style={{ fontSize: 12, marginTop: 2 }}>{t.detail}</p>
              {t.pageId && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ padding: 0, height: 22, marginTop: 6, fontSize: 12, color: 'var(--data)' }}
                  onClick={() => {
                    navigate(`/project/${t.projectId}/prototypes?page=${t.pageId}`);
                    dismiss(t.id);
                  }}
                >
                  查看这一版
                </button>
              )}
            </div>
            <button type="button" aria-label="关闭提示" onClick={() => dismiss(t.id)} style={{ color: 'var(--muted)' }}>
              <X size={14} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
