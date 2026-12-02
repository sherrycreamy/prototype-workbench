import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, ArrowRight } from 'lucide-react';
import type { CommentItem, Todo, PrototypePage, Document } from '@workbench/shared';
import { api, apiDelete, apiPatch, apiPost } from '@/lib/api';
import { ConfirmDialog } from '@/components/ConfirmDialog';

export function TodosPage() {
  const { projectId } = useParams();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [targetType, setTargetType] = useState<'page' | 'doc' | 'project' | ''>('');
  const [targetId, setTargetId] = useState('');
  const [adding, setAdding] = useState(false);
  const [toDelete, setToDelete] = useState<Todo | null>(null);

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['todos', projectId] });

  const { data } = useQuery<{ todos: Todo[] }>({
    queryKey: ['todos', projectId], queryFn: () => api(`/api/projects/${projectId}/todos`), enabled: !!projectId,
  });
  const { data: pagesData } = useQuery<{ pages: PrototypePage[] }>({
    queryKey: ['pages', projectId], queryFn: () => api(`/api/projects/${projectId}/pages`), enabled: !!projectId,
  });
  const { data: docsData } = useQuery<{ docs: Document[] }>({
    queryKey: ['docs', projectId], queryFn: () => api(`/api/projects/${projectId}/docs`), enabled: !!projectId,
  });
  const { data: commentData } = useQuery<{ comments: CommentItem[] }>({
    queryKey: ['comments', 'project', projectId],
    queryFn: () => api(`/api/comments?projectId=${projectId}&status=open`),
    enabled: !!projectId,
  });

  const add = useMutation({
    mutationFn: () => apiPost(`/api/projects/${projectId}/todos`, {
      title, targetType: targetType || null, targetId: targetId || null,
    }),
    onSuccess: () => { setAdding(false); setTitle(''); setTargetType(''); setTargetId(''); invalidate(); },
  });
  const toggle = useMutation({
    mutationFn: (todo: Todo) => apiPatch(`/api/todos/${todo.id}`, { done: todo.done ? 0 : 1 }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/todos/${id}`),
    onSuccess: () => { setToDelete(null); invalidate(); },
  });

  const todos = data?.todos || [];
  const openComments = commentData?.comments || [];
  const pageName = (id?: string) => pagesData?.pages.find((p) => p.id === id)?.name || '原型页';
  const targetOptions = targetType === 'page' ? pagesData?.pages || [] : targetType === 'doc' ? docsData?.docs || [] : [];
  const commentPageId = (id?: string | null) => openComments.find((c) => c.id === id)?.pageId;
  /** 从总览点评论：到对应原型页就默认展开右侧评论列表，并高亮/定位这一条 */
  const commentHref = (pageId: string, commentId?: string | null) =>
    `/project/${projectId}/prototypes?page=${encodeURIComponent(pageId)}&comments=open` +
    (commentId ? `&comment=${encodeURIComponent(commentId)}` : '');
  /** 待办卡片上直接写清要点开哪个对象，而不是一个笼统的「跳转」 */
  const targetLabel = (todo: Todo) => {
    if (todo.target_type === 'page') return pagesData?.pages.find((p) => p.id === todo.target_id)?.name || '原型页面';
    if (todo.target_type === 'doc') return docsData?.docs.find((d) => d.id === todo.target_id)?.title || '需求文档';
    if (todo.target_type === 'comment') return pageName(commentPageId(todo.target_id));
    return '项目总览';
  };
  /** 有具体 id 就深链到内容页；老数据只有类型时退回列表，不假装是深链 */
  const linkFor = (todo: Todo) => {
    const base = `/project/${projectId}`;
    if (todo.target_type === 'page' && todo.target_id) return `${base}/prototypes?page=${encodeURIComponent(todo.target_id)}`;
    if (todo.target_type === 'doc' && todo.target_id) return `${base}/docs?doc=${encodeURIComponent(todo.target_id)}`;
    if (todo.target_type === 'comment') {
      const pid = commentPageId(todo.target_id);
      if (pid) return commentHref(pid, todo.target_id);
    }
    if (todo.target_type === 'page' || todo.target_type === 'comment') return `${base}/prototypes`;
    if (todo.target_type === 'doc') return `${base}/docs`;
    return base;
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>总览 / 今日计划</h2>
          <p className="muted" style={{ marginTop: 4, fontSize: 12 }}>今天先处理哪件事？待办可以直接跳到对应的原型或文档。</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> 新增待办</button>
      </div>

      {adding && (
        <form className="card" style={{ marginBottom: 20, display: 'flex', gap: 12, alignItems: 'end', flexWrap: 'wrap' }}
          onSubmit={(e) => { e.preventDefault(); if (title.trim()) add.mutate(); }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <label className="label" htmlFor="todo-title">要做什么</label>
            <input id="todo-title" className="input" style={{ width: '100%' }} autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：把登录按钮改成主色" />
          </div>
          <div>
            <label className="label" htmlFor="todo-target-type">关联到</label>
            <select id="todo-target-type" className="input" value={targetType} onChange={(e) => { setTargetType(e.target.value as typeof targetType); setTargetId(''); }}>
              <option value="">不关联</option>
              <option value="page">原型页面</option>
              <option value="doc">需求文档</option>
            </select>
          </div>
          {targetType && (
            <div>
              <label className="label" htmlFor="todo-target">选择对象</label>
              <select id="todo-target" className="input" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                <option value="">请选择</option>
                {targetOptions.map((o) => <option key={o.id} value={o.id}>{'name' in o ? o.name : o.title}</option>)}
              </select>
            </div>
          )}
          <button type="submit" className="btn btn-primary"
            disabled={!title.trim() || (!!targetType && !targetId) || add.isPending}>添加</button>
          <button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>取消</button>
          {targetType && !targetId && (
            <p className="muted" style={{ fontSize: 12, width: '100%' }}>
              请选一个具体的{targetType === 'page' ? '原型页面' : '需求文档'}，待办才能直接跳到内容页。
            </p>
          )}
        </form>
      )}

      {openComments.length > 0 && (
        <section className="card" aria-label="待处理评论" style={{ marginBottom: 16, padding: 0 }}>
          <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--rule)', display: 'flex', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 13 }}>待处理评论</strong>
            <span className="pill pill-warning">{openComments.length}</span>
            <span className="muted" style={{ fontSize: 11, marginLeft: 'auto' }}>点一条打开评论列表并定位到那个元素</span>
          </div>
          {openComments.slice(0, 6).map((c) => (
            <Link
              key={c.id}
              to={commentHref(c.pageId, c.id)}
              data-testid="todo-comment-row"
              style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 16px', borderBottom: '1px solid var(--rule)', fontSize: 13 }}
            >
              <span className="muted" style={{ fontSize: 11, flexShrink: 0 }}>{pageName(c.pageId)}</span>
              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.text}</span>
              <ArrowRight size={13} />
            </Link>
          ))}
        </section>
      )}

      {todos.length === 0 ? (
        <div className="empty-state" data-testid="empty-todos">
          <h2>今天没有待办</h2>
          <p>新增一条待办，可以关联到原型页面或需求文档，点击直接跳转。</p>
        </div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          {todos.map((todo) => (
            <div key={todo.id} data-testid="todo-row" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 16px', borderBottom: '1px solid var(--rule)', minHeight: 44 }}>
              <input type="checkbox" aria-label={`完成 ${todo.title}`} checked={!!todo.done} onChange={() => toggle.mutate(todo)} />
              <span style={{ flex: 1, fontSize: 14, color: todo.done ? 'var(--muted)' : 'var(--text)', textDecoration: todo.done ? 'line-through' : 'none' }}>
                {todo.title}
              </span>
              {todo.target_type === 'comment' && <span className="pill">来自评论</span>}
              {todo.target_type && (
                <Link
                  to={linkFor(todo)}
                  className="btn btn-ghost"
                  data-testid="todo-link"
                  style={{ height: 30, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  title={`打开${targetLabel(todo)}`}
                >
                  {targetLabel(todo)} <ArrowRight size={14} />
                </Link>
              )}
              <button type="button" className="btn btn-ghost btn-danger" aria-label={`删除 ${todo.title}`} onClick={() => setToDelete(todo)}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)} title="删除待办"
        description={`「${toDelete?.title || ''}」将被删除。`}
        confirmLabel="确认删除"
        onConfirm={() => toDelete && remove.mutate(toDelete.id)} />
    </div>
  );
}
