import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { validateHtml } from '../src/services/prompts.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let projectId: string;
let pageId: string;
let styleId: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m5-'));
  app = await buildApp({ dataDir: tmp });
  projectId = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '闭环测试' } })).json().id;
  pageId = (await app.inject({
    method: 'POST', url: `/api/projects/${projectId}/pages`,
    payload: { name: '登录页', html: '<html><body>v1</body></html>' },
  })).json().id;
  const asset = (await app.inject({
    method: 'POST', url: `/api/projects/${projectId}/assets`,
    payload: { type: 'html', title: '参考', html: '<style>.x{color:#1d5fbf;border-radius:8px}</style>' },
  })).json();
  styleId = (await app.inject({ method: 'POST', url: `/api/assets/${asset.id}/extract-style`, payload: {} })).json().id;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M5 提示词工作台', () => {
  it('勾选页面+风格+需求，生成提示词含路径、风格字段与需求，并记入历史', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/prompts/preview`,
      payload: { pageIds: [pageId], styleIds: [styleId], requirement: '把按钮改成主色' },
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.paths).toHaveLength(1);
    expect(data.paths[0].absolutePath).toContain(`/projects/${projectId}/prototypes/${pageId}/index.html`);
    expect(data.prompt).toContain(data.paths[0].absolutePath);
    expect(data.prompt).toContain('#1d5fbf');
    expect(data.prompt).toContain('把按钮改成主色');
    expect(data.prompt).toContain('index.html');

    const history = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/prompts/history` })).json();
    expect(history.sessions).toHaveLength(1);
    expect(history.sessions[0].prompt_text).toBe(data.prompt);
  });

  it('提示词上下文返回页面与风格卡列表', async () => {
    const ctx = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/prompt-context` })).json();
    expect(ctx.pages).toHaveLength(1);
    expect(ctx.styles).toHaveLength(1);
  });

  it('粘贴 HTML 回写生成新版本并更新当前 index.html', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/prompts/writeback`,
      payload: { pageId, html: '<html><body>回写结果 v2</body></html>' },
    });
    expect(res.json().ok).toBe(true);
    expect(res.json().version.version_no).toBe(2);
    expect(res.json().version.source).toBe('agent-writeback');

    const preview = (await app.inject({ method: 'GET', url: `/api/pages/${pageId}/preview` })).json();
    expect(preview.html).toContain('回写结果 v2');
    expect(preview.version).toBe(2);
  });

  it('回写选择数据目录内文件也可生成版本；越界文件被拒绝', async () => {
    fs.writeFileSync(path.join(tmp, 'agent-output.html'), '<html><body>来自文件</body></html>');
    const ok = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/prompts/writeback`,
      payload: { pageId, sourcePath: 'agent-output.html' },
    })).json();
    expect(ok.ok).toBe(true);

    const bad = (await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/prompts/writeback`,
      payload: { pageId, sourcePath: '../../etc/passwd' },
    })).json();
    expect(bad.error).toMatch(/越界|目录/);
  });

  it('HTML 校验拒绝空内容与非 HTML', () => {
    expect(validateHtml('').valid).toBe(false);
    expect(validateHtml('  ').valid).toBe(false);
    expect(validateHtml('just plain text').valid).toBe(false);
    expect(validateHtml('<html><body>ok</body></html>').valid).toBe(true);
    expect(validateHtml('<div>ok</div>').valid).toBe(true);
  });
});
