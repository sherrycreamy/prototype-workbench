import type { FastifyInstance } from 'fastify';
import { getDb } from '../db/index.js';
import { newId, now } from '../lib/id.js';

interface TodoInput {
  title: string;
  targetType?: 'page' | 'doc' | 'project' | 'comment' | null;
  targetId?: string | null;
  note?: string;
  dueDate?: string | null;
}

export async function todoRoutes(app: FastifyInstance) {
  app.get<{ Params: { pid: string } }>('/api/projects/:pid/todos', async (req) => ({
    todos: getDb().prepare('SELECT * FROM todos WHERE project_id = ? ORDER BY done, created_at DESC').all(req.params.pid),
  }));

  app.post<{ Params: { pid: string } }>('/api/projects/:pid/todos', async (req) => {
    const body = req.body as TodoInput;
    if (!body?.title?.trim()) return { error: '待办标题不能为空' };
    const id = newId();
    getDb()
      .prepare('INSERT INTO todos (id, project_id, title, target_type, target_id, done, note, due_date, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)')
      .run(id, req.params.pid, body.title.trim(), body.targetType || null, body.targetId || null, body.note || '', body.dueDate || null, now());
    return getDb().prepare('SELECT * FROM todos WHERE id = ?').get(id);
  });

  app.patch<{ Params: { id: string } }>('/api/todos/:id', async (req) => {
    const body = req.body as Partial<TodoInput> & { done?: number };
    const current = getDb().prepare('SELECT * FROM todos WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!current) return { error: '待办不存在' };
    getDb()
      .prepare('UPDATE todos SET title = ?, done = ?, note = ?, due_date = ?, target_type = ?, target_id = ? WHERE id = ?')
      .run(
        body.title ?? current.title,
        body.done ?? current.done,
        body.note ?? current.note,
        body.dueDate ?? current.due_date,
        body.targetType ?? current.target_type,
        body.targetId ?? current.target_id,
        req.params.id,
      );
    return getDb().prepare('SELECT * FROM todos WHERE id = ?').get(req.params.id);
  });

  app.delete<{ Params: { id: string } }>('/api/todos/:id', async (req) => {
    getDb().prepare('DELETE FROM todos WHERE id = ?').run(req.params.id);
    return { ok: true };
  });
}
