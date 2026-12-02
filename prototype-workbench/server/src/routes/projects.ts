import type { FastifyInstance } from 'fastify';
import type { Platform } from '@workbench/shared';
import {
  createProject,
  deleteProject,
  duplicateProject,
  getProject,
  importProject,
  listProjects,
  listTrash,
  updateProject,
} from '../services/project.js';
import { restoreFromTrash } from '../lib/trash.js';

interface IdParams {
  id: string;
}

export async function projectRoutes(app: FastifyInstance, dataDir: string) {
  app.get('/api/projects', async (req) => {
    const q = req.query as { search?: string };
    return { projects: listProjects(q.search || '') };
  });

  app.post('/api/projects', async (req) => {
    const body = req.body as { name: string; platform?: Platform };
    if (!body?.name?.trim()) return { error: '项目名不能为空' };
    return createProject(dataDir, body.name.trim(), body.platform || 'web');
  });

  app.post('/api/projects/import', async (req) => {
    const body = req.body as { sourceDir: string; name?: string };
    if (!body?.sourceDir) return { error: '请选择本机目录' };
    try {
      return importProject(dataDir, body.sourceDir, body.name);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get<{ Params: IdParams }>('/api/projects/:id', async (req, reply) => {
    const project = getProject(req.params.id);
    if (!project) return reply.code(404).send({ error: '项目不存在' });
    return project;
  });

  app.patch<{ Params: IdParams }>('/api/projects/:id', async (req) => {
    const body = req.body as { name?: string; platform?: Platform };
    try {
      return updateProject(dataDir, req.params.id, body);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.post<{ Params: IdParams }>('/api/projects/:id/duplicate', async (req) => {
    try {
      return duplicateProject(dataDir, req.params.id);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.delete<{ Params: IdParams }>('/api/projects/:id', async (req) => {
    try {
      return deleteProject(dataDir, req.params.id);
    } catch (err) {
      return { error: (err as Error).message };
    }
  });

  app.get('/api/trash', async () => ({ items: listTrash() }));

  app.post<{ Params: IdParams }>('/api/trash/:id/restore', async (req) => {
    try {
      restoreFromTrash(req.params.id);
      return { ok: true };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
}
