import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function makePage(request: APIRequestContext, projectName: string) {
  const project = await apiPost(request, '/api/projects', { name: projectName });
  const projectId = project.id as string;
  const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
    name: '详情页',
    html: '<!doctype html><html><body style="background:#fafafa"><h1 id="title">页面内容</h1><div style="height:900px"></div></body></html>',
  });
  return { projectId, pageId: created.id as string };
}

test.describe('界面收尾：全屏层叠 / 侧边栏 icon / 评论深链', () => {
  test('全屏预览是不透明的独立最高层，底层界面不再透出，iframe 不重载', async ({ page, request }) => {
    const { projectId, pageId } = await makePage(request, '全屏层级验收');
    await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.locator('#title')).toBeVisible();
    await frame.locator('body').evaluate(() => {
      (window as unknown as { __marker?: string }).__marker = 'kept';
    });

    const viewport = page.viewportSize();
    await page.getByTestId('enter-fullscreen').click();
    await expect(page.getByTestId('fullscreen-bar')).toBeVisible();

    const info = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="preview-panel"]') as HTMLElement;
      const cs = getComputedStyle(panel);
      const topHit = document.elementFromPoint(10, 10) as HTMLElement | null;
      return {
        bg: cs.backgroundColor,
        zIndex: Number(cs.zIndex),
        rect: panel.getBoundingClientRect().toJSON(),
        children: Array.from(panel.children).map((c) => c.getBoundingClientRect().toJSON()),
        hitInsidePanel: !!topHit?.closest('[data-testid="preview-panel"]'),
        hitText: topHit?.textContent?.slice(0, 40) ?? '',
      };
    });
    // --bg 不存在时会退化成 rgba(0,0,0,0)，底层侧边栏/标题/按钮会全部透上来叠在一起
    expect(info.bg).toBe('rgb(255, 255, 255)');
    expect(info.zIndex).toBeGreaterThanOrEqual(1000);
    expect(info.rect.width).toBeGreaterThan((viewport?.width ?? 1280) - 2);
    expect(info.rect.height).toBeGreaterThan((viewport?.height ?? 720) - 2);
    expect(info.hitInsidePanel).toBe(true);
    // 各条依次排列，不互相压叠
    for (let i = 1; i < info.children.length; i += 1) {
      expect(info.children[i].top).toBeGreaterThanOrEqual(info.children[i - 1].bottom - 1);
    }

    // 底层「新增页面」按钮所在位置命中的应是全屏层，而不是按钮
    const addBox = await page.getByRole('button', { name: '新增页面' }).boundingBox();
    expect(addBox).not.toBeNull();
    const hitText = await page.evaluate(
      ({ x, y }) => (document.elementFromPoint(x, y) as HTMLElement | null)?.textContent?.trim() ?? '',
      { x: addBox!.x + addBox!.width / 2, y: addBox!.y + addBox!.height / 2 },
    );
    expect(hitText).not.toContain('新增页面');
    expect(info.hitText).not.toContain('全屏层级验收');
    expect(await frame.locator('body').evaluate(() => (window as unknown as { __marker?: string }).__marker)).toBe('kept');

    await page.getByTestId('exit-fullscreen').click();
    await expect(page.getByTestId('fullscreen-bar')).toHaveCount(0);
  });

  test('收起/展开入口常驻菜单右上角 icon，两态都能点且不挡导航', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '侧边栏 icon 验收' });
    const projectId = project.id as string;
    await page.goto(`/project/${projectId}`);
    const sidebar = page.getByTestId('sidebar');
    const toggle = page.getByTestId('sidebar-toggle');

    const outer = await sidebar.boundingBox();
    const expanded = await toggle.boundingBox();
    expect(outer).not.toBeNull();
    expect(expanded).not.toBeNull();
    expect(expanded!.y).toBeLessThan(outer!.y + 60);
    expect(expanded!.x + expanded!.width).toBeLessThanOrEqual(outer!.x + outer!.width + 1);
    expect(expanded!.x).toBeGreaterThan(outer!.x + outer!.width - 70);
    await expect(page.getByText('收起菜单')).toHaveCount(0);

    await toggle.click();
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    const collapsedOuter = await sidebar.boundingBox();
    const collapsedToggle = await toggle.boundingBox();
    expect(collapsedOuter!.width).toBeLessThan(80);
    expect(collapsedToggle!.y).toBeLessThan(collapsedOuter!.y + 60);
    expect(collapsedToggle!.x + collapsedToggle!.width).toBeLessThanOrEqual(collapsedOuter!.x + collapsedOuter!.width + 1);
    await expect(page.getByRole('link', { name: '返回项目列表' })).toBeVisible();
    await page.getByRole('link', { name: '原型管理' }).click();
    await expect(page).toHaveURL(new RegExp(`/project/${projectId}/prototypes`));

    await toggle.click();
    await expect(sidebar).toHaveAttribute('data-collapsed', 'false');
    expect((await sidebar.boundingBox())!.width).toBeGreaterThan(200);
  });

  test('总览待处理评论点击后默认打开评论抽屉，并高亮目标评论', async ({ page, request }) => {
    const { projectId, pageId } = await makePage(request, '评论深链验收');
    const comment = await apiPost(request, `/api/pages/${pageId}/comments`, {
      selector: '#title', text: '这里的标题要改', rect: { x: 0, y: 0, w: 0, h: 0 }, version: 1,
    });
    const commentId = comment.id as string;
    expect(commentId).toBeTruthy();

    await page.goto(`/project/${projectId}`);
    const row = page.getByTestId('todo-comment-row').filter({ hasText: '这里的标题要改' });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute('href', /comments=open/);
    await expect(row).toHaveAttribute('href', new RegExp(`comment=${commentId}`));
    await row.click();

    await expect(page).toHaveURL(new RegExp(`prototypes\\?page=${pageId}.*comments=open`));
    const drawer = page.getByTestId('comment-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('这里的标题要改');
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('#title')).toBeVisible();
    await expect(
      page.getByTestId('comment-item').filter({ hasText: '这里的标题要改' }),
    ).toHaveCSS('border-top-color', 'rgb(29, 95, 191)');

    // 不带深链参数时抽屉仍是默认关闭，避免每次进原型页都弹出来
    await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
    await expect(page.getByTestId('comment-drawer')).toHaveCount(0);
  });
});
