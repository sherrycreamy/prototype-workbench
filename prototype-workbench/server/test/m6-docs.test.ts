import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import unzipper from 'unzipper';
import { buildApp } from '../src/app.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let projectId: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m6-'));
  app = await buildApp({ dataDir: tmp });
  projectId = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '文档测试' } })).json().id;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M6 需求文档', () => {
  it('内置标准 PRD 模板，可新建、编辑、删除模板', async () => {
    const list = (await app.inject({ method: 'GET', url: '/api/templates' })).json().templates;
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list[0].name).toBe('标准 PRD');

    const created = (await app.inject({ method: 'POST', url: '/api/templates', payload: { name: '我的模板', content: '# 标题' } })).json();
    expect(created.name).toBe('我的模板');
    const patched = (await app.inject({ method: 'PATCH', url: `/api/templates/${created.id}`, payload: { content: '# 改后' } })).json();
    expect(patched.content).toBe('# 改后');
    await app.inject({ method: 'DELETE', url: `/api/templates/${created.id}` });
    const after = (await app.inject({ method: 'GET', url: '/api/templates' })).json().templates;
    expect(after.some((t: { id: string }) => t.id === created.id)).toBe(false);
  });

  it('从模板新建文档，内容落盘，编辑生成版本，可回看', async () => {
    const template = (await app.inject({ method: 'GET', url: '/api/templates' })).json().templates[0];
    const doc = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs`,
      payload: { title: '登录需求', templateId: template.id },
    })).json();
    expect(doc.markdown).toContain('需求文档');
    const file = path.join(tmp, 'projects', projectId, 'docs', `${doc.id}.md`);
    expect(fs.existsSync(file)).toBe(true);

    const updated = (await app.inject({
      method: 'PATCH', url: `/api/docs/${doc.id}`, payload: { markdown: '# 改后正文' },
    })).json();
    expect(updated.current_version).toBe(2);
    expect(fs.readFileSync(file, 'utf8')).toBe('# 改后正文');

    const versions = (await app.inject({ method: 'GET', url: `/api/docs/${doc.id}/versions` })).json().versions;
    expect(versions.map((v: { version_no: number }) => v.version_no)).toEqual([1, 2]);
    expect(versions[0].markdown).toContain('需求文档');
  });

  it('截图保存后插入相对路径，导出含图片时打包 zip 且内容完整', async () => {
    const doc = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs`, payload: { title: '带图文档', markdown: '# 带图文档' },
    })).json();

    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    const shot = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs/${doc.id}/screenshot`,
      payload: { imageBase64: `data:image/png;base64,${png}` },
    })).json();
    expect(shot.ok).toBe(true);
    expect(shot.path).toMatch(/^\.\.\/assets\/screenshot-.*\.png$/);

    await app.inject({
      method: 'PATCH', url: `/api/docs/${doc.id}`,
      payload: { markdown: `# 带图文档\n\n![截图](${shot.path})` },
    });

    const exportRes = await app.inject({ method: 'GET', url: `/api/docs/${doc.id}/export` });
    expect(exportRes.statusCode).toBe(200);
    expect(exportRes.headers['content-type']).toContain('application/zip');

    const zipPath = path.join(tmp, 'export-test.zip');
    fs.writeFileSync(zipPath, exportRes.rawPayload);
    const entries: string[] = [];
    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(zipPath)
        .pipe(unzipper.Parse())
        .on('entry', (entry: { path: string; buffer: () => Promise<Buffer>; autodrain: () => void }) => {
          entries.push(entry.path);
          if (entry.path.endsWith('.md')) {
            void entry.buffer().then((buf: Buffer) => {
              expect(buf.toString()).toContain('![截图]');
            });
          } else entry.autodrain();
        })
        .on('close', () => resolve())
        .on('error', reject);
    });
    expect(entries.some((e) => e.endsWith('.md'))).toBe(true);
    expect(entries.some((e) => e.includes('screenshot-') && e.endsWith('.png'))).toBe(true);
  });

  it('无图片文档导出为 .md，内容正确', async () => {
    const doc = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs`, payload: { title: '纯文本文档', markdown: '# 纯文本\n正文' },
    })).json();
    const res = await app.inject({ method: 'GET', url: `/api/docs/${doc.id}/export` });
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.body).toBe('# 纯文本\n正文');
  });

  it('生成写文档提示词：目标是文档自己的 .md，带页面绝对路径，不再要求输出 HTML', async () => {
    const page = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/pages`, payload: { name: '登录页', html: '<html></html>' },
    })).json();
    const doc = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs`, payload: { title: 'PRD', markdown: '# 模板正文' },
    })).json();
    const res = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs/${doc.id}/doc-prompt`,
      payload: { pageIds: [page.id], requirement: '补充登录失败态' },
    })).json();
    // 回写目标必须是这篇文档的 md 文件，而不是原型 index.html
    expect(res.docPath).toBe(path.join(tmp, 'projects', projectId, 'docs', `${doc.id}.md`));
    expect(res.prompt).toContain(res.docPath);
    expect(res.prompt).toContain('update_doc');
    expect(res.prompt).not.toContain('输出完整 HTML');
    // 参考资料仍要给页面绝对路径
    expect(res.prompt).toContain('/projects/');
    expect(res.prompt).toContain('登录页');
    expect(res.prompt).toContain('补充登录失败态');
  });

  it('删除文档后不再列出', async () => {
    const doc = (await app.inject({ method: 'POST', url: `/api/projects/${projectId}/docs`, payload: { title: '待删' } })).json();
    const del = await app.inject({ method: 'DELETE', url: `/api/docs/${doc.id}` });
    expect(del.json()).toMatchObject({ ok: true });
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/docs` })).json().docs).toHaveLength(0);
  });
});
