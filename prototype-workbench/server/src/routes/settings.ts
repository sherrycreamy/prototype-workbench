import type { FastifyInstance } from 'fastify';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { createBackup, listBackups, restoreBackup } from '../services/backup.js';
import { getDb } from '../db/index.js';

const execAsync = promisify(exec);

export async function settingsRoutes(app: FastifyInstance, dataDir: string, host: string, port: number) {
  app.get('/api/settings', async () => ({
    dataDir,
    address: `http://${host}:${port}`,
  }));

  app.get('/api/settings/open-folder', async () => {
    try {
      if (process.platform === 'darwin') await execAsync(`open ${JSON.stringify(dataDir)}`);
      else if (process.platform === 'win32') await execAsync(`explorer ${JSON.stringify(dataDir)}`);
      else await execAsync(`xdg-open ${JSON.stringify(dataDir)}`);
      return { ok: true };
    } catch {
      return { ok: false, error: '无法打开文件夹，请手动复制路径' };
    }
  });

  app.get('/api/settings/save-state', async () => ({ status: 'saved' }));

  app.post('/api/backup', async () => {
    try {
      return { ok: true, name: await createBackup(dataDir) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  app.get('/api/backups', async () => ({ items: listBackups(dataDir) }));

  app.post<{ Params: { name: string } }>('/api/backups/:name/restore', async (req) => {
    try {
      return { ok: true, ...(await restoreBackup(dataDir, req.params.name)) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  app.get('/api/settings/health', async () => {
    try {
      getDb().prepare('SELECT 1').get();
      return { db: 'ok', dataDir };
    } catch (err) {
      return { db: 'error', error: (err as Error).message };
    }
  });
}
