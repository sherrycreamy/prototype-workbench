import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function makePageWithComment(request: APIRequestContext, name: string) {
  const project = await apiPost(request, '/api/projects', { name });
  const projectId = project.id as string;
  const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
    name: '详情页',
    html: '<!doctype html><html><body style="background:#fafafa"><h1 id="title">页面内容</h1></body></html>',
  });
  const pageId = created.id as string;
  const comment = await apiPost(request, `/api/pages/${pageId}/comments`, {
    selector: '#title', text: '这里的标题要改', rect: { x: 0, y: 0, w: 0, h: 0 }, version: 1,
  });
  return { projectId, pageId, commentId: comment.id as string };
}

test.describe('全屏预览下的评论抽屉', () => {
  test('全屏点「评论」弹出抽屉且是最上层，退出全屏按钮仍可点、iframe 不重载', async ({ page, request }) => {
    const { projectId, pageId } = await makePageWithComment(request, '全屏评论抽屉层级');
    await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.locator('#title')).toBeVisible();
    await frame.locator('body').evaluate(() => {
      (window as unknown as { __marker?: string }).__marker = 'kept';
    });

    await page.getByTestId('enter-fullscreen').click();
    await expect(page.getByTestId('fullscreen-bar')).toBeVisible();
    await page.getByRole('button', { name: '打开评论列表' }).click();

    const drawer = page.getByTestId('comment-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('这里的标题要改');

    const layers = await page.evaluate(() => {
      const drawerEl = document.querySelector('[data-testid="comment-drawer"]') as HTMLElement;
      const panelEl = document.querySelector('[data-testid="preview-panel"]') as HTMLElement;
      const barEl = document.querySelector('[data-testid="fullscreen-bar"]') as HTMLElement;
      const exitEl = document.querySelector('[data-testid="exit-fullscreen"]') as HTMLElement;
      const d = drawerEl.getBoundingClientRect();
      const b = barEl.getBoundingClientRect();
      const e = exitEl.getBoundingClientRect();
      const hitDrawer = document.elementFromPoint(d.x + d.width / 2, d.y + 60) as HTMLElement | null;
      const hitExit = document.elementFromPoint(e.x + e.width / 2, e.y + e.height / 2) as HTMLElement | null;
      return {
        drawerZ: Number(getComputedStyle(drawerEl).zIndex),
        panelZ: Number(getComputedStyle(panelEl).zIndex),
        drawerTop: d.top,
        barBottom: b.bottom,
        hitInsideDrawer: !!hitDrawer?.closest('[data-testid="comment-drawer"]'),
        hitExitButton: !!hitExit?.closest('[data-testid="exit-fullscreen"]'),
      };
    });
    // 旧行为：抽屉 z-index 50，被 z-index 2000 的不透明全屏面板整块盖住，
    // 点「评论」看起来毫无反应（实际 DOM 已经渲染了）。
    expect(layers.drawerZ).toBeGreaterThan(layers.panelZ);
    expect(layers.hitInsideDrawer).toBe(true);
    expect(layers.hitExitButton).toBe(true);
    expect(layers.drawerTop).toBeGreaterThanOrEqual(layers.barBottom - 1);
    expect(await frame.locator('body').evaluate(() => (window as unknown as { __marker?: string }).__marker)).toBe('kept');

    await page.getByTestId('exit-fullscreen').click();
    await expect(page.getByTestId('fullscreen-bar')).toHaveCount(0);
    // 退出全屏后抽屉不该突然消失，只是回到普通浮层层级
    await expect(drawer).toBeVisible();
    await expect(drawer).toHaveCSS('z-index', '50');
    await page.getByRole('button', { name: '打开评论列表' }).click();
    await expect(drawer).toHaveCount(0);
  });

  test('全屏点画布上的评论标记，也能打开抽屉并高亮那一条', async ({ page, request }) => {
    const { projectId, pageId, commentId } = await makePageWithComment(request, '全屏评论标记');
    await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.locator('#title')).toBeVisible();
    await expect(frame.locator(`[data-wb-comment="${commentId}"]`)).toBeVisible();

    await page.getByTestId('enter-fullscreen').click();
    await expect(page.getByTestId('fullscreen-bar')).toBeVisible();
    await frame.locator(`[data-wb-comment="${commentId}"]`).click();

    const drawer = page.getByTestId('comment-drawer');
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('这里的标题要改');
    await expect(page.getByTestId('comment-item').filter({ hasText: '这里的标题要改' }))
      .toHaveCSS('border-top-color', 'rgb(29, 95, 191)');
    const onTop = await page.evaluate(() => {
      const d = (document.querySelector('[data-testid="comment-drawer"]') as HTMLElement).getBoundingClientRect();
      const hit = document.elementFromPoint(d.x + d.width / 2, d.y + 60) as HTMLElement | null;
      return !!hit?.closest('[data-testid="comment-drawer"]');
    });
    expect(onTop).toBe(true);
  });

  test('全屏且抽屉打开时，评论输入框避开抽屉，不会被盖住右半边', async ({ page, request }) => {
    const { projectId, pageId } = await makePageWithComment(request, '全屏评论输入框');
    await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
    const frame = page.frameLocator('[data-testid="preview-frame"]');
    await expect(frame.locator('#title')).toBeVisible();

    await page.getByTestId('enter-fullscreen').click();
    await page.getByRole('button', { name: '打开评论列表' }).click();
    const drawer = page.getByTestId('comment-drawer');
    await expect(drawer).toBeVisible();

    await page.getByRole('button', { name: '评论模式' }).click();
    await expect
      .poll(async () => frame.locator('html').evaluate((el) => (el as HTMLElement).style.cursor))
      .toBe('crosshair');
    await frame.locator('#title').click({ force: true });

    const composer = page.getByTestId('comment-composer');
    await expect(composer).toBeVisible();
    const composerBox = await composer.boundingBox();
    const drawerBox = await drawer.boundingBox();
    expect(composerBox).not.toBeNull();
    expect(drawerBox).not.toBeNull();
    expect(composerBox!.x + composerBox!.width).toBeLessThanOrEqual(drawerBox!.x + 1);
    // 输入框本身也要在最上层可点（不是只留了个位置）
    const hit = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="comment-composer"]') as HTMLElement;
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width - 8, r.y + 8) as HTMLElement | null;
      return !!top?.closest('[data-testid="comment-composer"]');
    });
    expect(hit).toBe(true);
  });
});
