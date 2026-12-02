import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

const HTML = '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>能看到我</h1></body></html>';

/** 建一个只有一页的项目，返回深链地址 */
async function makePage(request: APIRequestContext, name: string) {
  const project = await apiPost(request, '/api/projects', { name });
  const pid = project.id as string;
  const created = await apiPost(request, `/api/projects/${pid}/pages`, { name: '首页', html: HTML });
  return `/project/${pid}/prototypes?page=${created.id as string}`;
}

test.describe('原型预览首次加载', () => {
  test('首次预览请求失败时给可读错误和重试，不再留一片空白', async ({ page, request }) => {
    const url = await makePage(request, '预览容错');
    let fail = true;
    await page.route('**/api/pages/*/preview*', async (route) => {
      if (fail) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"upstream"}' });
      } else await route.continue();
    });

    await page.goto(url);
    await expect(page.getByTestId('preview-error')).toBeVisible();
    await expect(page.getByTestId('preview-error')).toContainText('预览没能加载');
    // 关键：不能挂一个 srcdoc="" 的空 iframe 假装预览存在
    await expect(page.getByTestId('preview-frame')).toHaveCount(0);

    fail = false;
    await page.getByRole('button', { name: '重试' }).click();
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('h1')).toHaveText('能看到我');
  });

  test('预览数据未到达时显示加载态，数据到达后才有 iframe', async ({ page, request }) => {
    const url = await makePage(request, '预览加载态');
    await page.route('**/api/pages/*/preview*', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });

    await page.goto(url);
    await expect(page.getByTestId('preview-loading')).toBeVisible();
    await expect(page.getByTestId('preview-frame')).toHaveCount(0);
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('h1')).toHaveText('能看到我');
  });

  test('业务错误（如当前版本文件缺失）也要显示原因，而不是空白', async ({ request }) => {
    // 直接打接口校验契约：预览路由失败时返回 error 字段而不是空 html
    const res = await request.get(`${API}/api/pages/does-not-exist/preview`);
    const body = (await res.json()) as { error?: string; html?: string };
    expect(body.error).toBeTruthy();
    expect(body.html).toBeUndefined();
  });
});
