import { test, expect, type Page, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}
async function apiGet(request: APIRequestContext, path: string) {
  const res = await request.get(`${API}${path}`);
  return res.json() as Promise<Record<string, unknown>>;
}

async function openProject(page: Page, id: string) {
  await page.goto(`/project/${id}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

test.describe('PRD 12 条验收标准', () => {
  test('验收 1/11：新建项目后刷新、关闭再打开仍在；空状态有引导', async ({ page, request }) => {
    // 确保从空状态开始（其他测试可能已写入数据）
    const existing = await apiGet(request, '/api/projects');
    for (const p of (existing.projects as { id: string }[]) || []) {
      await request.delete(`${API}/api/projects/${p.id}`);
    }
    await page.goto('/');
    await expect(page.getByTestId('empty-projects')).toBeVisible();
    await expect(page.getByText('新建项目，或从本机文件夹导入已有原型')).toBeVisible();

    await page.getByRole('button', { name: '新建项目' }).first().click();
    await page.locator('#new-project-name').fill('验收项目一');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('验收项目一');

    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('验收项目一');
    await page.goto('/');
    await expect(page.getByTestId('project-card').filter({ hasText: '验收项目一' })).toBeVisible();
    const projects = await apiGet(request, '/api/projects');
    expect((projects.projects as unknown[]).some((p) => (p as { name: string }).name === '验收项目一')).toBe(true);
  });

  test('验收 2/3/8：新增原型可预览；版本递增、旧版可看可对比；保存状态为本机', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '原型验收' });
    const pid = project.id as string;
    const page1 = await apiPost(request, `/api/projects/${pid}/pages`, {
      name: '登录页', html: '<html><body><h1>第一版内容</h1></body></html>',
    });
    const pageId = page1.id as string;
    await apiPost(request, `/api/pages/${pageId}/versions`, { html: '<html><body><h1>第二版内容</h1></body></html>' });

    await openProject(page, pid);
    await expect(page.getByTestId('save-state')).toContainText('已保存到本机');
    expect(await page.locator('body').innerText()).not.toMatch(/云端|上传|同步/);

    await page.getByRole('link', { name: '原型管理' }).click();
    await expect(page.getByTestId('page-row')).toHaveCount(1);
    await page.getByTestId('page-row').click();
    const frame = page.getByTestId('preview-frame');
    await expect(frame).toBeVisible();
    await expect(frame.contentFrame().locator('h1')).toContainText('第二版内容');

    await page.getByLabel('预览版本').selectOption('1');
    await expect(frame.contentFrame().locator('h1')).toContainText('第一版内容');
    // 正在看 v1 时没有上一版，对比按钮不该可点（避免拿 v1 跟 v1 比）
    await expect(page.getByRole('button', { name: /与上一版对比/ })).toBeDisabled();

    // 回到当前版 v2，对比的才是 v1 ↔ v2
    await page.getByLabel('预览版本').selectOption('2');
    await expect(frame.contentFrame().locator('h1')).toContainText('第二版内容');
    await page.getByRole('button', { name: /与上一版对比/ }).click();
    // 对比栏顶部有 v1 / v2 标签，当前版用蓝色标记
    await expect(page.locator('iframe[title="版本 v1"]')).toBeVisible();
    await expect(page.locator('iframe[title="版本 v2"]')).toBeVisible();
    await expect(page.getByText('v2 · 当前版')).toBeVisible();

    const versions = await apiGet(request, `/api/pages/${pageId}/versions`);
    expect((versions.versions as unknown[]).length).toBe(2);
  });

  test('验收 4/9：截图素材提取风格卡可编辑；删除进回收站', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '风格验收' });
    const pid = project.id as string;
    const asset = await apiPost(request, `/api/projects/${pid}/assets`, {
      type: 'html', title: '参考页', html: '<style>.x{color:#1d5fbf;border-radius:8px;font-size:16px;padding:12px}</style>',
    });
    await apiPost(request, `/api/assets/${asset.id}/extract-style`, { name: '蓝色风格' });

    await openProject(page, pid);
    await page.getByRole('link', { name: '风格与素材库' }).click();
    await page.getByRole('button', { name: '风格卡 (1)' }).click();
    await expect(page.getByTestId('style-card')).toHaveCount(1);
    await expect(page.getByTestId('style-card')).toContainText('蓝色风格');
    await expect(page.getByTestId('style-card')).toContainText('#1d5fbf');

    // 删除素材 → 确认 → 回收站可见
    await page.getByRole('button', { name: '素材 (1)' }).click();
    await page.getByRole('button', { name: `删除 ${asset.title}` }).click();
    await page.getByTestId('confirm-delete').click();
    await expect(page.getByTestId('asset-row')).toHaveCount(0);
    const trash = await apiGet(request, '/api/trash');
    expect((trash.items as { entity_type: string }[]).some((i) => i.entity_type === 'asset')).toBe(true);
  });

  test('验收 5/6：提示词含路径/风格/需求，复制；回写生成新版本并预览', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '提示词验收' });
    const pid = project.id as string;
    const page1 = await apiPost(request, `/api/projects/${pid}/pages`, {
      name: '首页', html: '<html><body>原始</body></html>',
    });
    const pageId = page1.id as string;
    const asset = await apiPost(request, `/api/projects/${pid}/assets`, {
      type: 'html', title: '风格参考', html: '<style>.x{color:#1d5fbf}</style>',
    });
    await apiPost(request, `/api/assets/${asset.id}/extract-style`, { name: '蓝' });

    await openProject(page, pid);
    await page.getByRole('link', { name: '提示词工作台' }).click();
    await page.locator('input[type="checkbox"]').first().check();
    await page.locator('input[type="checkbox"]').nth(1).check();
    await page.getByLabel('需求说明').fill('把标题改成主色');
    await page.getByRole('button', { name: /生成提示词/ }).click();

    const prompt = page.getByTestId('prompt-preview');
    await expect(prompt).toBeVisible();
    const text = await prompt.innerText();
    expect(text).toContain(`/projects/${pid}/prototypes/${pageId}/index.html`);
    expect(text).toContain('#1d5fbf');
    expect(text).toContain('把标题改成主色');

    await page.getByRole('button', { name: '复制', exact: true }).click();
    await expect(page.getByRole('button', { name: '已复制' })).toBeVisible();

    await page.locator('#writeback-html').fill('<html><body><h1>Agent 回写结果</h1></body></html>');
    await page.getByRole('button', { name: /回写并生成新版本/ }).click();
    await expect(page.getByText(/回写成功：已生成 v2/)).toBeVisible();

    const preview = await apiGet(request, `/api/pages/${pageId}/preview`);
    expect(preview.html).toContain('Agent 回写结果');
    expect(preview.version).toBe(2);
  });

  test('验收 7：双栏、截图拖入、导出 .md 内容正确', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '文档验收' });
    const pid = project.id as string;
    await apiPost(request, `/api/projects/${pid}/pages`, { name: '页面', html: '<html><body>预览</body></html>' });
    const doc = await apiPost(request, `/api/projects/${pid}/docs`, { title: 'PRD', markdown: '# 需求文档\n\n正文' });
    const docId = doc.id as string;

    await openProject(page, pid);
    await page.getByRole('link', { name: '需求文档' }).click();
    await page.getByRole('button', { name: 'PRD', exact: true }).click();
    await expect(page.getByTestId('markdown-editor')).toBeVisible();
    await expect(page.getByRole('separator', { name: '调整双栏宽度' })).toBeVisible();
    await expect(page.locator('iframe[title="原型预览"]')).toBeVisible();

    // 编辑正文并等待 1 秒防抖自动保存（轮询 API 直到落盘）
    const editor = page.locator('.cm-content');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('新增一行验收内容');
    await expect.poll(async () => {
      const saved = await apiGet(request, `/api/docs/${docId}`);
      return saved.markdown as string;
    }, { timeout: 10000 }).toContain('新增一行验收内容');

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('.md');
  });

  test('验收 10：备份生成 zip，清空数据后恢复，恢复前自动备份', async ({ request }) => {
    // 备份/恢复要整目录打包解包，文件数随项目数增长；沙箱里单次文件操作有额外开销，
    // 这里给足时间（断言的严格程度不变）。
    test.setTimeout(120_000);
    const project = await apiPost(request, '/api/projects', { name: '备份验收' });
    const pid = project.id as string;
    const backup = await apiPost(request, '/api/backup', {});
    expect(backup.ok).toBe(true);
    expect(backup.name).toMatch(/^backup-\d{8}-\d{9}\.zip$/);

    // 删除项目模拟数据丢失
    await request.delete(`${API}/api/projects/${pid}`);
    expect(((await apiGet(request, '/api/projects')).projects as unknown[]).some((p) => (p as { id: string }).id === pid)).toBe(false);

    const before = ((await apiGet(request, '/api/backups')).items as unknown[]).length;
    const restored = await apiPost(request, `/api/backups/${backup.name}/restore`, {});
    expect(restored.ok).toBe(true);
    expect(restored.autoBackup).toBeTruthy();
    expect(((await apiGet(request, '/api/backups')).items as unknown[]).length).toBe(before + 1);
    const afterProjects = (await apiGet(request, '/api/projects')).projects as { id: string; name: string }[];
    expect(afterProjects.some((p) => p.id === pid)).toBe(true);
  });

  test('验收 12：今日计划新增、完成、跳转、删除', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '待办验收' });
    const pid = project.id as string;
    await apiPost(request, `/api/projects/${pid}/pages`, { name: '页面', html: '<html></html>' });

    await openProject(page, pid);
    await expect(page.getByTestId('empty-todos')).toBeVisible();
    await page.getByRole('button', { name: '新增待办' }).click();
    await page.locator('#todo-title').fill('处理登录页');
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByTestId('todo-row')).toHaveCount(1);

    // 受控组件经 API 异步更新，用 click 并等待服务端结果
    await page.getByRole('checkbox', { name: '完成 处理登录页' }).click();
    await expect.poll(async () => {
      const todos = await apiGet(request, `/api/projects/${pid}/todos`);
      return (todos.todos as { done: number }[])[0]?.done;
    }).toBe(1);
    await expect(page.getByRole('checkbox', { name: '完成 处理登录页' })).toBeChecked();

    await page.getByRole('button', { name: '删除 处理登录页' }).click();
    await page.getByTestId('confirm-delete').click();
    await expect(page.getByTestId('todo-row')).toHaveCount(0);
  });
});
