import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function apiGet(request: APIRequestContext, path: string) {
  const res = await request.get(`${API}${path}`);
  return res.json() as Promise<Record<string, unknown>>;
}

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:system-ui;padding:32px;margin:0}
button{padding:8px 16px;border-radius:6px;border:1px solid #ccc;background:#fff}
.primary{background:#141414;color:#fff;border-color:#141414}
</style></head><body>
<h1 id="title">确认订单</h1>
<button class="primary">提交订单</button>
</body></html>`;

async function openPreview(page: Page, projectId: string, pageId: string) {
  await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
  const frame = page.frameLocator('[data-testid="preview-frame"]');
  await expect(frame.locator('#title')).toBeVisible();
  // 等注入脚本就绪
  await expect
    .poll(async () =>
      frame
        .locator('body')
        .evaluate(() => Boolean((window as unknown as { __workbenchOverlay?: boolean }).__workbenchOverlay)),
    )
    .toBe(true);
  return frame;
}

test.describe('M3 元素评论', () => {
  test('点元素留评论 → 标记出现 → MCP 读到 → 标记解决 → 标记消失', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '评论闭环' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '结算页',
      html: PAGE_HTML,
    });
    const pageId = created.id as string;

    const frame = await openPreview(page, projectId, pageId);

    // 1. 打开评论模式，点标题
    await page.getByRole('button', { name: '评论模式' }).click();
    // 按钮点了不等于 iframe 里已切到评论模式：等注入脚本把光标改成十字，
    // 再点元素，否则这次点击会被当成普通浏览点击吞掉。
    await expect
      .poll(async () => frame.locator('html').evaluate((el) => (el as HTMLElement).style.cursor))
      .toBe('crosshair');
    await frame.locator('#title').click({ force: true });

    const composer = page.getByTestId('comment-composer');
    await expect(composer).toBeVisible();
    await expect(composer.locator('code')).toContainText('#title');

    // 2. 写一条并提交
    await page.getByLabel('评论内容').fill('标题和按钮之间空隙太小');
    await page.getByRole('button', { name: '添加评论' }).click();
    await expect(composer).toBeHidden();

    // 3. 画布上出现标记点
    await expect(frame.locator('[data-wb-comment]')).toHaveCount(1);

    const list = await apiGet(request, `/api/comments?pageId=${pageId}`);
    const comments = list.comments as { id: string; selector: string; text: string; status: string }[];
    expect(comments).toHaveLength(1);
    expect(comments[0].selector).toBe('#title');
    expect(comments[0].status).toBe('open');

    // 4. MCP 能读到这条评论
    const transport = new StdioClientTransport({
      command: process.execPath,
      // Playwright 的工作目录是 web/，这里必须用绝对路径
      args: [path.resolve(process.cwd(), '../server/dist/mcp/stdio.js')],
      // MCP 走 HTTP 适配层，端口必须跟 E2E 后端一致，否则会打到本机正在运行的正式服务
      env: {
        ...process.env,
        SD_DATA_DIR: '/tmp/pw-e2e-data',
        SD_PORT: String(new URL(API).port || 4321),
      } as Record<string, string>,
      stderr: 'ignore',
    });
    const client = new Client({ name: 'e2e', version: '0.0.1' });
    await client.connect(transport);
    try {
      const listed = await client.callTool({ name: 'list_comments', arguments: { pageId } });
      const text = (listed.content as { type: string; text: string }[])[0].text;
      expect(text).toContain('标题和按钮之间空隙太小');

      // 5. MCP 标记解决
      const resolved = await client.callTool({
        name: 'resolve_comment',
        arguments: { commentId: comments[0].id, resolvedBy: 'agent' },
      });
      expect(resolved.isError).not.toBe(true);
    } finally {
      await client.close();
    }

    // 6. 界面上的标记点跟着消失（SSE 推动缓存刷新）
    await expect(frame.locator('[data-wb-comment]')).toHaveCount(0, { timeout: 15_000 });

    const after = await apiGet(request, `/api/comments?pageId=${pageId}&status=all`);
    const row = (after.comments as { id: string; status: string; resolvedBy: string }[]).find(
      (c) => c.id === comments[0].id,
    );
    expect(row?.status).toBe('resolved');
    expect(row?.resolvedBy).toBe('agent');
  });

  test('评论抽屉能定位并标记已处理', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '抽屉验收' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '详情页',
      html: PAGE_HTML,
    });
    const pageId = created.id as string;
    await apiPost(request, `/api/pages/${pageId}/comments`, {
      selector: '#title',
      text: '抽屉里要能看到这条',
      rect: { x: 0, y: 0, w: 0, h: 0 },
      version: 1,
    });

    await openPreview(page, projectId, pageId);
    await page.getByRole('button', { name: '打开评论列表' }).click();

    const drawer = page.getByTestId('comment-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByTestId('comment-item')).toHaveCount(1);
    await expect(drawer).toContainText('抽屉里要能看到这条');

    await drawer.getByRole('button', { name: /定位/ }).click();
    await drawer.getByRole('button', { name: /标记已处理/ }).click();
    await expect(drawer.getByText('待处理 · 1')).toBeHidden();

    const after = await apiGet(request, `/api/comments?pageId=${pageId}&status=all`);
    expect((after.comments as { status: string }[])[0].status).toBe('resolved');
  });
});
