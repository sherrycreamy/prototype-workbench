import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function apiGet(request: APIRequestContext, path: string) {
  const res = await request.get(`${API}${path}`);
  return res.json() as Promise<Record<string, unknown>>;
}

const withTarget = (text: string) =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body><h1 id="target">${text}</h1><p>正文</p></body></html>`;
const withoutTarget = (text: string) =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body><h1>${text}</h1><p>正文</p></body></html>`;

async function makePage(request: APIRequestContext, name: string, html: string) {
  const project = await apiPost(request, '/api/projects', { name });
  const pid = project.id as string;
  const created = await apiPost(request, `/api/projects/${pid}/pages`, { name: '页面', html });
  return { pid, pageId: created.id as string };
}

async function statusOf(request: APIRequestContext, pageId: string) {
  const d = await apiGet(request, `/api/comments?pageId=${pageId}&status=all`);
  return (d.comments as { status: string }[])[0]?.status;
}

test.describe('M8 评论失效判定', () => {
  test('预览历史版本时，不会把当前版本的好评论误标失效', async ({ page, request }) => {
    // v1 没有 #target，v2（当前版）才有；评论锚定在 v2
    const { pid, pageId } = await makePage(request, '历史版本校验', withoutTarget('旧版'));
    await apiPost(request, `/api/pages/${pageId}/versions`, { html: withTarget('当前版'), source: 'manual' });
    await apiPost(request, `/api/pages/${pageId}/comments`, { selector: '#target', text: '这里要改', version: 2 });

    await page.goto(`/project/${pid}/prototypes?page=${pageId}`);
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('#target')).toBeVisible();
    await expect.poll(() => statusOf(request, pageId)).toBe('open');

    // 切到 v1：这个历史版本里找不到元素，但不能因此改当前版本评论的状态
    await page.getByLabel('预览版本').selectOption('1');
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('h1')).toContainText('旧版');
    await page.waitForTimeout(1200);
    expect(await statusOf(request, pageId)).toBe('open');

    await page.getByLabel('预览版本').selectOption('2');
    await page.waitForTimeout(800);
    expect(await statusOf(request, pageId)).toBe('open');
  });

  test('当前版本里元素真的没了，评论仍然会被标失效', async ({ page, request }) => {
    const { pid, pageId } = await makePage(request, '元素真没了', withTarget('当前版'));
    await apiPost(request, `/api/pages/${pageId}/comments`, { selector: '#target', text: '标题要改' });
    await apiPost(request, `/api/pages/${pageId}/versions`, { html: withoutTarget('新版'), source: 'manual' });

    await page.goto(`/project/${pid}/prototypes?page=${pageId}`);
    await expect.poll(() => statusOf(request, pageId), { timeout: 15_000 }).toBe('stale');
  });

  test('被误标失效的评论，元素回来后自动恢复成待处理', async ({ page, request }) => {
    const { pid, pageId } = await makePage(request, '失效自愈', withTarget('当前版'));
    await apiPost(request, `/api/pages/${pageId}/comments`, { selector: '#target', text: '这条被误判过' });
    // 人为制造一次误判（等价于旧实现那次空集合校验）
    await apiPost(request, `/api/pages/${pageId}/comments/validate`, { selectors: [] });
    expect(await statusOf(request, pageId)).toBe('stale');

    await page.goto(`/project/${pid}/prototypes?page=${pageId}`);
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('#target')).toBeVisible();
    await expect.poll(() => statusOf(request, pageId), { timeout: 15_000 }).toBe('open');
  });
});
