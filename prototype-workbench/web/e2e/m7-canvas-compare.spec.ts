import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function apiGet(request: APIRequestContext, path: string) {
  const res = await request.get(`${API}${path}`);
  return res.json() as Promise<Record<string, unknown>>;
}

const pageHtml = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:system-ui;padding:32px;margin:0}
</style></head><body><h1 id="title">${title}</h1><p id="desc">副标题</p></body></html>`;

async function openPreview(page: Page, projectId: string, pageId: string) {
  await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
  const frame = page.frameLocator('[data-testid="preview-frame"]');
  await expect(frame.locator('#title')).toBeVisible();
  await expect
    .poll(async () =>
      frame
        .locator('body')
        .evaluate(() => Boolean((window as unknown as { __workbenchOverlay?: boolean }).__workbenchOverlay)),
    )
    .toBe(true);
  return frame;
}

test.describe('M7 画布改字与版本对比', () => {
  test('改多处文字都不自动存，点「保存修改」才生成一个版本', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '画布改字' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '首页',
      html: pageHtml('旧标题'),
    });
    const pageId = created.id as string;
    const versionCount = async () => {
      const data = (await apiGet(request, `/api/pages/${pageId}/versions`)) as {
        versions: { version_no: number }[];
      };
      return data.versions.length;
    };

    const frame = await openPreview(page, projectId, pageId);

    await page.getByRole('button', { name: '编辑文字' }).click();
    await expect
      .poll(async () => frame.locator('html').evaluate((el) => (el as HTMLElement).style.cursor))
      .toBe('text');

    // 改第一处
    await frame.locator('#title').click();
    await expect
      .poll(async () => frame.locator('#title').evaluate((el) => (el as HTMLElement).isContentEditable))
      .toBe(true);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('新标题');
    await expect(page.getByTestId('edit-state')).toContainText('有未保存改动');
    expect(await versionCount()).toBe(1);

    // 换一个元素继续改，同样不能自动存
    await frame.locator('#desc').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('新副标题');
    expect(await versionCount()).toBe(1);

    await page.getByTestId('edit-save').click();
    await expect.poll(versionCount).toBe(2);

    // 看磁盘上的真文件（/view 不做注入），两处改动都在同一个版本里
    const raw = await (await request.get(`${API}/api/pages/${pageId}/view`)).text();
    expect(raw).toContain('新标题');
    expect(raw).toContain('新副标题');
    expect(raw).not.toContain('data-wb-injected');
  });

  test('取消后改动不落盘，版本数不变且预览恢复', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '取消改字' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '首页', html: pageHtml('原标题'),
    });
    const pageId = created.id as string;

    const frame = await openPreview(page, projectId, pageId);
    await page.getByRole('button', { name: '编辑文字' }).click();
    await expect
      .poll(async () => frame.locator('html').evaluate((el) => (el as HTMLElement).style.cursor))
      .toBe('text');
    await frame.locator('#title').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('不应保存');

    await page.getByTestId('edit-cancel').click();
    await expect(frame.locator('#title')).toHaveText('原标题');

    const data = (await apiGet(request, `/api/pages/${pageId}/versions`)) as {
      versions: { version_no: number }[];
    };
    expect(data.versions.length).toBe(1);
    const raw = await (await request.get(`${API}/api/pages/${pageId}/view`)).text();
    expect(raw).not.toContain('不应保存');
  });

  test('预览旧版本时，「与上一版对比」按正在看的版本比，当前版标签只给当前版本', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '对比内容' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '详情页',
      html: pageHtml('第一版标题'),
    });
    const pageId = created.id as string;
    await apiPost(request, `/api/pages/${pageId}/versions`, { html: pageHtml('第二版标题') });
    await apiPost(request, `/api/pages/${pageId}/versions`, { html: pageHtml('第三版标题') });

    await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('#title')).toHaveText('第三版标题');

    // 预览切到 v2，再对比，应该是 v1 ↔ v2，而不是永远拿当前版 v3 来比
    await page.getByLabel('预览版本').selectOption('2');
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('#title')).toHaveText('第二版标题');
    await page.getByRole('button', { name: /与上一版对比/ }).click();

    const left = page.frameLocator('iframe[title="版本 v1"]');
    const right = page.frameLocator('iframe[title="版本 v2"]');
    await expect(left.locator('#title')).toHaveText('第一版标题');
    await expect(right.locator('#title')).toHaveText('第二版标题');

    // v2 不是当前版（v3 才是），不该被标成「当前版」
    const rightHeader = page.locator('iframe[title="版本 v2"]').locator('xpath=preceding-sibling::div[1]');
    await expect(rightHeader).toHaveText('v2');
  });

  test('只有一个版本时对比按钮不可点，避免拿同两版对比', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '单版本' });
    const projectId = project.id as string;
    const created = await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '空页',
      html: pageHtml('只有一版'),
    });
    const pageId = created.id as string;

    await page.goto(`/project/${projectId}/prototypes?page=${pageId}`);
    await expect(page.frameLocator('[data-testid="preview-frame"]').locator('#title')).toBeVisible();
    await expect(page.getByRole('button', { name: /与上一版对比/ })).toBeDisabled();
  });
});

test.describe('v0.1 初验问题回归', () => {
  test('菜单第二项是风格与素材库；新建风格卡能直接建卡并打开编辑器', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '风格卡验收' });
    const projectId = project.id as string;
    await page.goto(`/project/${projectId}`);
    const labels = await page.getByRole('navigation', { name: '工作台导航' }).getByRole('link').allTextContents();
    expect(labels[1].trim()).toBe('风格与素材库');

    await page.getByRole('link', { name: '风格与素材库' }).click();
    await page.getByTestId('style-create').click();
    // 建完自动切到风格卡页并打开编辑器
    await expect(page.getByRole('button', { name: '关闭编辑器' })).toBeVisible();
    await page.getByRole('button', { name: '关闭编辑器' }).click();
    await expect(page.getByTestId('style-card')).toHaveCount(1);
    const styles = (await apiGet(request, `/api/projects/${projectId}/styles`)) as {
      styles: { name: string }[];
    };
    expect(styles.styles[0].name).toBe('未命名风格');
  });

  test('设置里 PRD 模板可编辑正文，也能从本机导入 .md', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '模板验收' });
    const projectId = project.id as string;
    await page.goto(`/project/${projectId}/settings`);

    const rows = page.getByTestId('template-row');
    await expect(rows.first()).toBeVisible();
    const before = await rows.count();

    await page.getByRole('button', { name: /编辑模板/ }).first().click();
    await page.locator('#tpl-content').fill('# 我自己改的模板\n\n## 验收');
    await page.getByRole('button', { name: '保存模板' }).click();
    await page.reload();
    await page.getByRole('button', { name: /编辑模板/ }).first().click();
    await expect(page.locator('#tpl-content')).toHaveValue(/# 我自己改的模板/);

    await page.locator('#tpl-import').setInputFiles({
      name: '导入模板.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# 导入的模板\n\n内容'),
    });
    await expect(rows).toHaveCount(before + 1);
    await expect(page.getByText('导入模板', { exact: true })).toBeVisible();
  });

  test('需求文档「截取画面」给出可读失败提示，而不是「预览不可用」', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '截图验收' });
    const projectId = project.id as string;
    await apiPost(request, `/api/projects/${projectId}/pages`, {
      name: '首页', html: '<html><body><h1>截取验证</h1></body></html>',
    });
    await apiPost(request, `/api/projects/${projectId}/docs`, { title: 'PRD' });
    await page.goto(`/project/${projectId}/docs`);
    await page.getByRole('button', { name: 'PRD', exact: true }).click();
    await page.getByRole('button', { name: '截取画面' }).click();
    // E2E 服务带 SD_SKIP_THUMBNAIL=1，没有浏览器 → 走服务端降级，而不是旧版的 sandbox 误判
    const notice = page.getByText(/截图失败/);
    await expect(notice).toContainText('浏览器截图不可用');
    await expect(page.getByText('预览不可用')).toHaveCount(0);
  });
});

/** 1x1 PNG：拖入编辑器，模拟「把本机图片拖到正文某处」 */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

async function dropPngAtLine(editor: Locator, lineIndex: number) {
  const box = await editor.locator('.cm-line').nth(lineIndex).boundingBox();
  if (!box) throw new Error(`找不到第 ${lineIndex + 1} 行`);
  await editor.evaluate(
    (el, { x, y, dataUrl }) => {
      const bin = atob(dataUrl.split(',')[1]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      el.dispatchEvent(new DragEvent('drop', {
        bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt,
      }));
    },
    { x: box.x + 2, y: box.y + box.height / 2, dataUrl: PNG },
  );
}

test.describe('文档插图位置', () => {
  test('拖到哪行就插到哪行；点截图插到光标处，不再一律追加到末尾', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '插图位置' });
    const pid = project.id as string;
    await apiPost(request, `/api/projects/${pid}/docs`, {
      title: 'PRD', markdown: 'AAA\nBBB\nCCC',
    });
    await page.goto(`/project/${pid}/docs`);
    await page.getByRole('button', { name: 'PRD', exact: true }).click();
    const editor = page.locator('[data-testid="markdown-editor"] .cm-content');
    await expect(editor).toBeVisible();
    await expect(editor.locator('.cm-line')).toHaveCount(3);

    // 1. 拖到第 2 行：图片 Markdown 应落在第 2 行，末尾仍是 CCC
    await dropPngAtLine(editor, 1);
    await expect(page.locator('img[alt="截图 1"]')).toBeVisible();
    await expect
      .poll(async () => (await editor.innerText()).split('\n')[1])
      .toContain('![截图](');
    await expect.poll(async () => (await editor.innerText()).trim().endsWith('CCC')).toBe(true);

    // 2. 光标放到第 1 行行首，点缩略图：图片应插在开头，而不是又追加到末尾
    const first = await editor.locator('.cm-line').first().boundingBox();
    if (!first) throw new Error('找不到第 1 行');
    await page.mouse.click(first.x + 2, first.y + first.height / 2);
    await page.locator('img[alt="截图 1"]').click();
    await expect
      .poll(async () => (await editor.innerText()).split('\n')[0])
      .toContain('![截图](');
    await expect.poll(async () => (await editor.innerText()).trim().endsWith('CCC')).toBe(true);
  });
});
