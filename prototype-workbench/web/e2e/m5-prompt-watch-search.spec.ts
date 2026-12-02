import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, url: string, body: unknown) {
  const res = await request.post(`${API}${url}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function apiGet(request: APIRequestContext, url: string) {
  const res = await request.get(`${API}${url}`);
  return res.json() as Promise<Record<string, unknown>>;
}

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head>
<body><h1 id="title">结算流程</h1><button id="submit" class="primary">提交订单</button></body></html>`;

test.describe('M5 提示词协议版 + 搜索', () => {
  test('提示词带项目/页面/DESIGN.md 路径与约束，评论按元素列出', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '协议提示词验收' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '结算流程',
      html: PAGE_HTML,
    });
    const pageId = created.id as string;
    await apiPost(request, `/api/projects/${projectId}/styles/from-builtin`, { key: 'achromatic-ledger' });
    await apiPost(request, `/api/pages/${pageId}/comments`, {
      selector: '#title',
      text: '标题和按钮之间空隙太小',
      rect: { x: 0, y: 0, w: 0, h: 0 },
      version: 1,
    });

    await page.goto(`/project/${projectId}/prompts`);
    await page.locator('input[type="checkbox"]').first().check();
    await page.getByLabel('带上待处理评论').check();
    await page.getByLabel('需求说明').fill('把提交按钮改成主色填充');
    await page.getByRole('button', { name: /生成提示词/ }).click();

    const prompt = page.getByTestId('prompt-preview');
    await expect(prompt).toBeVisible();
    const text = await prompt.innerText();
    // 项目绝对路径 + 页面绝对路径 + DESIGN.md 路径
    expect(text).toContain('/projects/');
    expect(text).toContain(`/projects/${projectId}/prototypes/${pageId}/index.html`);
    expect(text).toContain(`/projects/${projectId}/DESIGN.md`);
    expect(text).toContain(`/projects/${projectId}/dom-tokens.json`);
    // 约束条款
    expect(text).toContain('输出完整 HTML');
    expect(text).toContain('不得新建目录或文件');
    expect(text).toContain('不得引入外部 CSS 框架');
    // 按元素列出的评论
    expect(text).toContain('## 待处理的元素评论');
    expect(text).toContain('`#title`：标题和按钮之间空隙太小');
    expect(text).toContain('把提交按钮改成主色填充');

    // 复制提示词（第一版路径仍然可用）
    await page.getByRole('button', { name: '复制', exact: true }).click();
    await expect(page.getByRole('button', { name: '已复制' })).toBeVisible();

    // 另一条路径：一句话让 Agent 自己做
    await page.getByTestId('prompt-tab-agent').click();
    const instruction = page.getByTestId('agent-instruction');
    await expect(instruction).toBeVisible();
    const sentence = await instruction.innerText();
    expect(sentence).toContain('结算流程');
    expect(sentence).toContain('把提交按钮改成主色填充');
    expect(sentence).toContain('revise_prototype');
    expect(sentence).toContain('待处理评论');
    await page.getByRole('button', { name: /复制这句话/ }).click();
    await expect(page.getByRole('button', { name: /已复制这句话/ })).toBeVisible();

    // 三个路径都要在界面上看得见
    await expect(page.getByText('Agent 会读这两个只读文件')).toBeVisible();
    await expect(page.getByTestId('path-strip').filter({ hasText: 'DESIGN.md' })).toBeVisible();
  });

  test('首页搜索能跨项目搜到页面并跳转', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '搜索跳转验收' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '订单详情页',
      html: PAGE_HTML,
    });
    const pageId = created.id as string;

    await page.goto('/');
    await page.getByLabel('搜索项目').fill('订单详情页');

    const box = page.getByTestId('global-search-results');
    await expect(box).toBeVisible();
    await expect(box.getByTestId('search-result').first()).toContainText('订单详情页');

    // 点结果直接进到那个页面
    await box.getByTestId('search-result').first().click();
    await expect(page).toHaveURL(new RegExp(`/project/${projectId}/prototypes\\?page=${pageId}`));
  });

  test('搜索没有结果时不显示结果区', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('搜索项目').fill('绝对不存在的关键词zzz');
    await page.waitForTimeout(600);
    await expect(page.getByTestId('global-search-results')).toBeHidden();
  });

  test('设置页能开关文件监听', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '监听开关验收' });
    const projectId = project.id as string;

    await page.goto(`/project/${projectId}/settings`);
    const toggle = page.getByTestId('watch-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle).toContainText('正在监听');

    await toggle.click();
    await expect(toggle).toContainText('已关闭');
    const off = await apiGet(request, '/api/settings/watch');
    expect(off.enabled).toBe(false);

    // 复原，别影响后面的用例
    await toggle.click();
    await expect(toggle).toContainText('正在监听');
  });
});
