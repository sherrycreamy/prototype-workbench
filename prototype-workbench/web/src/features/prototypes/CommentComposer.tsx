import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

/** 点中元素后弹出的小输入框：只问一句「这里要改什么」 */
export function CommentComposer({
  selector,
  tag,
  onCancel,
  onSubmit,
  busy,
}: {
  selector: string;
  tag: string;
  onCancel: () => void;
  onSubmit: (text: string) => void;
  busy?: boolean;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  return (
    <div
      role="dialog"
      aria-label="新增评论"
      data-testid="comment-composer"
      className="card"
      style={{ padding: 12, boxShadow: '0 10px 28px rgba(0,0,0,0.14)' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <code className="mono muted" style={{ fontSize: 11, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {tag} · {selector}
        </code>
        <button type="button" aria-label="取消评论" onClick={onCancel} style={{ color: 'var(--muted)' }}>
          <X size={13} />
        </button>
      </div>
      <textarea
        ref={ref}
        aria-label="评论内容"
        className="input"
        placeholder="这里要改什么？例如：按钮太靠下，和输入框挤在一起了"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) onSubmit(text.trim());
          if (e.key === 'Escape') onCancel();
        }}
        style={{ width: '100%', height: 76, padding: 8, resize: 'vertical', lineHeight: '18px' }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
        <button type="button" className="btn btn-ghost" style={{ height: 28 }} onClick={onCancel}>取消</button>
        <button
          type="button"
          className="btn btn-primary"
          style={{ height: 28 }}
          disabled={!text.trim() || busy}
          onClick={() => onSubmit(text.trim())}
        >
          添加评论
        </button>
      </div>
    </div>
  );
}
