import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, url: string, body: unknown) {
  const res = await request.post(`${API}${url}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head>
<body><h1 id="title">优惠券列表</h1><button id="submit" class="primary">立即领取</button></body></html>`;

test.describe('M6 上下文包 + 数据与迁移', () => {
  test('上下文包能预览到页面、评论与文档正文，并可下载 zip', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '上下文包验收' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '优惠券列表',
      html: PAGE_HTML,
    });
    const pageId = created.id as string;
    await apiPost(request, `/api/pages/${pageId}/comments`, {
      selector: '#submit',
      text: '领取后要有成功提示',
      rect: { x: 0, y: 0, w: 0, h: 0 },
      version: 1,
    });
    await apiPost(request, `/api/projects/${projectId}/docs`, {
      title: '优惠券规则',
      markdown: '# 优惠券规则\n\n每人每天限领一张。',
    });

    await page.goto(`/project/${projectId}/prompts`);
    await page.getByTestId('prompt-tab-pack').click();
    await expect(page.getByTestId('context-pack-panel')).toBeVisible();

    await page.getByRole('button', { name: /预览内容/ }).click();
    const preview = page.getByTestId('pack-preview');
    await expect(preview).toBeVisible();
    const text = await preview.inputValue();
    expect(text).toContain('优惠券列表');
    expect(text).toContain('领取后要有成功提示');
    expect(text).toContain('每人每天限领一张');
    expect(text).toContain('## 2. 页面清单');

    await expect(page.getByTestId('pack-stats')).toContainText('1 页');
    await expect(page.getByTestId('pack-stats')).toContainText('1 篇文档');

    // 下载链接指向服务端接口，且带 assets=1 的 zip 版本
    const zipHref = await page.getByTestId('pack-download-zip').getAttribute('href');
    expect(zipHref).toContain(`/api/projects/${projectId}/context-pack`);
    expect(zipHref).toContain('assets=1');

    const res = await request.get(`${API}/api/projects/${projectId}/context-pack?assets=1`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('zip');
  });

  test('设置页能看数据版本、重建索引、看 Agent 调用日志', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '设置验收' });
    const projectId = project.id as string;
    await apiPost(request, `/api/projects/${projectId}/pages`, { name: '首页', html: PAGE_HTML });
    // 造一条 MCP 调用记录
    await apiPost(request, '/api/mcp/calls', { tool: 'get_project_brief', argsDigest: 'projectId=abc', ok: true, durationMs: 12 });

    await page.goto(`/project/${projectId}/settings`);
    await expect(page.getByTestId('data-version')).toBeVisible();
    await expect(page.getByTestId('data-version')).toContainText('已是最新');

    await page.getByTestId('index-rebuild').click();
    await expect(page.getByTestId('data-notice')).toContainText('索引已重建');

    await expect(page.getByTestId('mcp-calls')).toContainText('Agent 调用日志');
    await expect(page.getByTestId('mcp-calls')).toContainText('get_project_brief');
  });
});
