import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

test.describe('导航与取景', () => {
  test('左侧菜单可收起、刷新后保持，收起时导航仍可点', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '侧边栏验收' });
    const pid = project.id as string;
    await page.goto(`/project/${pid}`);
    const sidebar = page.getByTestId('sidebar');
    await expect(sidebar).toHaveAttribute('data-collapsed', 'false');
    expect((await sidebar.boundingBox())?.width ?? 0).toBeGreaterThan(200);

    await page.getByTestId('sidebar-toggle').click();
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    expect((await sidebar.boundingBox())?.width ?? 0).toBeLessThan(80);
    await expect(page.getByRole('link', { name: '原型管理' })).toBeVisible();
    await page.getByRole('link', { name: '原型管理' }).click();
    await expect(page).toHaveURL(new RegExp(`/project/${pid}/prototypes`));

    await page.reload();
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-collapsed', 'true');
    await page.getByTestId('sidebar-toggle').click();
    await expect(page.getByTestId('sidebar')).toHaveAttribute('data-collapsed', 'false');
    expect((await page.getByTestId('sidebar').boundingBox())?.width ?? 0).toBeGreaterThan(200);
  });

  test('原型预览可全屏，Esc 与按钮都能退出，且预览不被重载', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '全屏验收' });
    const pid = project.id as string;
    const created = await apiPost(request, `/api/projects/${pid}/pages`, {
      name: '首页',
      html: '<!doctype html><html><body style="background:#fafafa"><h1 id="title">全屏内容</h1></body></html>',
    });
    const pageId = created.id as string;
    await page.goto(`/project/${pid}/prototypes?page=${pageId}`);
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.locator('#title')).toBeVisible();
    // 全屏只改外层容器定位，iframe 不该重新加载
    await frame.locator('body').evaluate(() => {
      (window as unknown as { __marker?: string }).__marker = 'kept';
    });

    const panel = page.getByTestId('preview-panel');
    const viewport = page.viewportSize();
    await page.getByTestId('enter-fullscreen').click();
    await expect(page.getByTestId('fullscreen-bar')).toBeVisible();
    const full = await panel.boundingBox();
    expect(full?.width ?? 0).toBeGreaterThan((viewport?.width ?? 1280) - 2);
    expect(full?.height ?? 0).toBeGreaterThan((viewport?.height ?? 720) - 2);
    expect(await frame.locator('body').evaluate(() => (window as unknown as { __marker?: string }).__marker)).toBe('kept');
    await expect(frame.locator('#title')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('fullscreen-bar')).toHaveCount(0);
    expect((await panel.boundingBox())?.width ?? 0).toBeLessThan((viewport?.width ?? 1280) - 2);

    await page.getByTestId('enter-fullscreen').click();
    await page.getByTestId('exit-fullscreen').click();
    await expect(page.getByTestId('fullscreen-bar')).toHaveCount(0);
  });

  test('待办关联具体原型/文档后，点击直达内容页而不是列表', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '待办深链验收' });
    const pid = project.id as string;
    const created = await apiPost(request, `/api/projects/${pid}/pages`, {
      name: '登录页', html: '<!doctype html><html><body><h1 id="title">登录页内容</h1></body></html>',
    });
    const pageId = created.id as string;
    const doc = await apiPost(request, `/api/projects/${pid}/docs`, {
      title: '需求说明', markdown: 'DOC-BODY-唯一文本',
    });
    const docId = doc.id as string;

    await page.goto(`/project/${pid}`);
    // 选了关联类型就必须选具体对象，避免再产生只能跳列表的待办
    await page.getByRole('button', { name: '新增待办' }).click();
    await page.locator('#todo-title').fill('先看登录页');
    await page.locator('#todo-target-type').selectOption('page');
    await expect(page.getByRole('button', { name: '添加', exact: true })).toBeDisabled();
    await page.locator('#todo-target').selectOption(pageId);
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByTestId('todo-row')).toHaveCount(1);
    const pageLink = page.getByTestId('todo-link').filter({ hasText: '登录页' });
    await expect(pageLink).toHaveAttribute('href', new RegExp(`page=${pageId}`));
    await pageLink.click();
    await expect(page).toHaveURL(new RegExp(`prototypes\\?page=${pageId}`));
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('#title')).toBeVisible();

    await page.goto(`/project/${pid}`);
    await page.getByRole('button', { name: '新增待办' }).click();
    await page.locator('#todo-title').fill('补需求说明');
    await page.locator('#todo-target-type').selectOption('doc');
    await page.locator('#todo-target').selectOption(docId);
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByTestId('todo-row')).toHaveCount(2);
    const docLink = page.getByTestId('todo-link').filter({ hasText: '需求说明' });
    await expect(docLink).toHaveAttribute('href', new RegExp(`doc=${docId}`));
    await docLink.click();
    await expect(page).toHaveURL(new RegExp(`docs\\?doc=${docId}`));
    const editor = page.locator('[data-testid="markdown-editor"] .cm-content');
    await expect(editor).toBeVisible();
    await expect.poll(async () => await editor.innerText()).toContain('DOC-BODY-唯一文本');
    await expect(page.getByTestId('doc-row')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '← 文档列表' })).toBeVisible();
  });
});
