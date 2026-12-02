import { Check, MessageSquare, Trash2, X, AlertTriangle } from 'lucide-react';
import type { CommentItem } from '@workbench/shared';

const STATUS_LABEL: Record<string, string> = {
  open: '待处理',
  resolved: '已处理',
  stale: '元素已变化',
  deleted: '已删除',
};

/** 抽屉宽度，宿主算避让距离时共用，避免两边各写一个魔法数字 */
export const COMMENT_DRAWER_WIDTH = 340;

/** 评论抽屉：按状态分组，点一条会把预览滚到对应元素 */
export function CommentDrawer({
  comments,
  onClose,
  onFocus,
  onResolve,
  onDelete,
  busy,
  focusId,
  zIndex = 50,
  topOffset = 0,
}: {
  comments: CommentItem[];
  focusId?: string | null;
  onClose: () => void;
  onFocus: (c: CommentItem) => void;
  onResolve: (c: CommentItem) => void;
  onDelete: (c: CommentItem) => void;
  busy?: boolean;
  /** 全屏面板是 2000 层，默认 50 会被它整块盖住；全屏时由宿主提到更上层 */
  zIndex?: number;
  /** 全屏时从全屏条下方开始，别盖住右上角「退出全屏」 */
  topOffset?: number;
}) {
  const open = comments.filter((c) => c.status === 'open');
  const stale = comments.filter((c) => c.status === 'stale');
  const resolved = comments.filter((c) => c.status === 'resolved');

  const group = (title: string, items: CommentItem[], showActions = true) =>
    items.length > 0 && (
      <section style={{ marginBottom: 18 }}>
        <h4 className="muted" style={{ fontSize: 11, letterSpacing: '0.04em', textTransform: 'uppercase', marginBottom: 8 }}>
          {title} · {items.length}
        </h4>
        {items.map((c) => (
          <article
            key={c.id}
            data-testid="comment-item"
            style={{
              border: `1px solid ${focusId === c.id ? 'var(--data)' : 'var(--rule)'}`,
              borderRadius: 'var(--radius-control)',
              padding: 10, marginBottom: 8, background: 'var(--surface)',
              boxShadow: focusId === c.id ? '0 0 0 2px var(--data-soft)' : 'none',
            }}
          >
            <p style={{ fontSize: 13, lineHeight: '18px' }}>{c.text}</p>
            <code
              className="mono muted"
              title={c.selector}
              style={{ display: 'block', fontSize: 10, marginTop: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {c.selector}
            </code>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
              <button
                type="button" className="btn btn-ghost" style={{ height: 22, padding: 0, fontSize: 11, color: 'var(--data)' }}
                onClick={() => onFocus(c)}
              >
                定位
              </button>
              {showActions && c.status !== 'resolved' && (
                <button
                  type="button" className="btn btn-ghost" style={{ height: 22, padding: 0, fontSize: 11 }}
                  disabled={busy}
                  onClick={() => onResolve(c)}
                >
                  <Check size={11} /> 标记已处理
                </button>
              )}
              <button
                type="button" className="btn btn-ghost btn-danger" style={{ height: 22, padding: 0, fontSize: 11 }}
                disabled={busy}
                onClick={() => onDelete(c)}
              >
                <Trash2 size={11} /> 删除
              </button>
              <span className="muted" style={{ fontSize: 10, marginLeft: 'auto' }}>
                v{c.version} · {STATUS_LABEL[c.status] ?? c.status}
              </span>
            </div>
          </article>
        ))}
      </section>
    );

  return (
    <aside
      aria-label="评论列表"
      data-testid="comment-drawer"
      style={{
        position: 'fixed', right: 0, top: topOffset, bottom: 0,
        width: COMMENT_DRAWER_WIDTH, zIndex,
        background: 'var(--surface)', borderLeft: '1px solid var(--border)',
        display: 'flex', flexDirection: 'column',
        boxShadow: '-8px 0 24px rgba(0,0,0,0.06)',
      }}
    >
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 16px', borderBottom: '1px solid var(--rule)' }}>
        <MessageSquare size={15} strokeWidth={1.75} />
        <strong style={{ fontSize: 13 }}>评论</strong>
        <span className="muted" style={{ fontSize: 11 }}>
          待处理 {open.length} · 失效 {stale.length}
        </span>
        <button type="button" aria-label="关闭评论列表" style={{ marginLeft: 'auto', color: 'var(--muted)' }} onClick={onClose}>
          <X size={15} />
        </button>
      </header>
      <div style={{ flex: 1, overflow: 'auto', padding: 16 }}>
        {comments.length === 0 ? (
          <p className="muted" style={{ fontSize: 12 }}>
            还没有评论。打开「评论模式」后点预览里的元素就能留一条。
          </p>
        ) : (
          <>
            {stale.length > 0 && (
              <div
                style={{
                  display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 11,
                  background: 'var(--pill-warning-bg)', color: 'var(--pill-warning-ink)',
                  padding: '8px 10px', borderRadius: 'var(--radius-control)', marginBottom: 12,
                }}
              >
                <AlertTriangle size={12} style={{ marginTop: 1, flexShrink: 0 }} />
                有 {stale.length} 条评论对应的元素在当前版本里找不到了，请确认后标记已处理或删除。
              </div>
            )}
            {group('待处理', open)}
            {group('元素已变化', stale)}
            {group('已处理', resolved, false)}
          </>
        )}
      </div>
    </aside>
  );
}
