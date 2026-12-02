import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';
/** 合法 1x1 PNG：文档保存接口会真的把它写到 assets/ */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

interface CapturePayload {
  viewport: {
    width: number;
    height: number;
    scrollX: number;
    scrollY: number;
    scrollTarget: string | null;
  };
  fullPage: boolean;
}

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

const LONG_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;font-family:system-ui}
.band{height:900px;padding:24px}
#a{background:#ffdddd}#b{background:#ddffdd}#c{background:#ddddff}
</style></head><body>
<div id="a" class="band"><h1>顶部</h1></div>
<div id="b" class="band"><h1>滚动后</h1></div>
<div id="c" class="band"><h1>底部</h1></div>
</body></html>`;

async function openDocWithPreview(page: Page, request: APIRequestContext) {
  const project = await apiPost(request, '/api/projects', { name: '滚轮位置截图' });
  const projectId = project.id as string;
  await apiPost(request, `/api/projects/${projectId}/pages`, { name: '长页面', html: LONG_HTML });
  await apiPost(request, `/api/projects/${projectId}/docs`, { title: 'PRD', markdown: 'AAA' });
  await page.goto(`/project/${projectId}/docs`);
  await page.getByRole('button', { name: 'PRD', exact: true }).click();
  const frame = page.frameLocator('iframe[title="原型预览"]');
  await expect(frame.locator('#a')).toBeVisible();
  return { frame, iframe: page.locator('iframe[title="原型预览"]') };
}

/** 拦截截图接口：E2E 服务关掉了浏览器，但界面链路（payload + 插图）照常验证 */
async function stubScreenshot(page: Page, payloads: CapturePayload[]) {
  await page.route('**/api/pages/*/screenshot', async (route) => {
    const body = route.request().postDataJSON() as CapturePayload;
    payloads.push(body);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        imageBase64: PNG,
        viewport: { width: body.viewport.width, height: body.viewport.height },
        scroll: { scrollX: body.viewport.scrollX, scrollY: body.viewport.scrollY },
      }),
    });
  });
}

test.describe('文档截取画面按滚轮位置', () => {
  test('滚到中段再点「截取画面」，请求带当前滚动量和预览实际尺寸，并插到光标处', async ({ page, request }) => {
    const payloads: CapturePayload[] = [];
    await stubScreenshot(page, payloads);
    const { frame, iframe } = await openDocWithPreview(page, request);

    await frame.locator('body').evaluate(() => window.scrollTo(0, 1000));
    const label = page.getByTestId('preview-scroll-label');
    await expect
      .poll(async () => Number((await label.textContent() || '').match(/y=(\d+)/)?.[1] ?? 0))
      .toBeGreaterThan(900);
    // 插入截图后下方会多一条缩略图栏、iframe 会变矮，取景尺寸必须按点击前这一刻量
    const box = await iframe.boundingBox();

    await page.getByTestId('capture-view').click();
    await expect.poll(() => payloads.length).toBe(1);
    const sent = payloads[0];
    expect(sent.fullPage).toBe(false);
    expect(sent.viewport.scrollY).toBeGreaterThan(900);
    expect(sent.viewport.scrollX).toBe(0);
    expect(box).not.toBeNull();
    expect(Math.abs(sent.viewport.width - (box?.width ?? 0))).toBeLessThan(25);
    expect(Math.abs(sent.viewport.height - (box?.height ?? 0))).toBeLessThan(25);

    const editor = page.locator('[data-testid="markdown-editor"] .cm-content');
    await expect.poll(async () => await editor.innerText()).toContain('![截图](');
    await expect(page.locator('img[alt="截图 1"]')).toBeVisible();
    await expect(page.getByTestId('docs-notice')).toContainText('当前滚轮位置');
  });

  test('「截取整页」请求 fullPage=true，可和当前视野分两次插入', async ({ page, request }) => {
    const payloads: CapturePayload[] = [];
    await stubScreenshot(page, payloads);
    const { frame } = await openDocWithPreview(page, request);

    await frame.locator('body').evaluate(() => window.scrollTo(0, 1000));
    await page.getByTestId('capture-full-page').click();
    await expect.poll(() => payloads.length).toBe(1);
    expect(payloads[0].fullPage).toBe(true);
    expect(payloads[0].viewport.scrollY).toBeGreaterThan(900);
    await expect(page.getByTestId('docs-notice')).toContainText('已截取整页');
    await expect(page.locator('img[alt="截图 1"]')).toBeVisible();
  });

  test('预览脚本没上报时按 iframe 实际尺寸兜底，不退回写死的 1200×800', async ({ page, request }) => {
    const payloads: CapturePayload[] = [];
    await stubScreenshot(page, payloads);
    await page.route('**/api/preview/overlay.js', async (route) => {
      await route.fulfill({ status: 200, contentType: 'text/javascript', body: '/* 旧版脚本，无滚动上报 */' });
    });
    const { iframe } = await openDocWithPreview(page, request);
    const box = await iframe.boundingBox();

    await page.getByTestId('capture-view').click();
    await expect.poll(() => payloads.length).toBe(1);
    expect(box).not.toBeNull();
    expect(Math.abs(payloads[0].viewport.width - (box?.width ?? 0))).toBeLessThan(25);
    expect(Math.abs(payloads[0].viewport.height - (box?.height ?? 0))).toBeLessThan(25);
    expect(payloads[0].viewport.scrollY).toBe(0);
  });
});
