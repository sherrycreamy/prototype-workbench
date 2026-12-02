import fs from 'node:fs';
import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MD = '# 需求背景\n\n这是**加粗**正文。\n\n| 字段 | 说明 |\n| --- | --- |\n| A | 甲 |\n';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function makeProject(request: APIRequestContext, name: string) {
  const project = await apiPost(request, '/api/projects', { name });
  return project.id as string;
}

/** 借导出接口拿一份真实 docx，当作「用户手上的 Word 模板」，闭环验证 */
async function exportedDocx(request: APIRequestContext, projectId: string): Promise<Buffer> {
  const doc = await apiPost(request, `/api/projects/${projectId}/docs`, { title: 'Word 模板源', markdown: MD });
  const res = await request.get(`${API}/api/docs/${doc.id}/export?format=docx`);
  expect(res.ok()).toBeTruthy();
  expect(res.headers()['content-type']).toContain(DOCX_MIME);
  return Buffer.from(await res.body());
}

test.describe('M14 Word 模板与导出格式', () => {
  test('设置页上传 .docx 模板 → 转成 Markdown 存入模板 → 新建文档能用它', async ({ page, request }) => {
    const projectId = await makeProject(request, 'Word 模板导入验收');
    const buffer = await exportedDocx(request, projectId);
    expect(buffer.subarray(0, 2).toString('binary')).toBe('PK');

    await page.goto(`/project/${projectId}/settings`);
    await expect(page.getByText('PRD 模板')).toBeVisible();
    await page.locator('#tpl-import').setInputFiles({
      name: '回环模板.docx',
      mimeType: DOCX_MIME,
      buffer,
    });

    await expect(page.getByRole('status').filter({ hasText: '已导入模板' })).toBeVisible();
    const row = page.getByTestId('template-row').filter({ hasText: '回环模板' });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: /编辑模板/ }).click();
    const content = page.locator('#tpl-content');
    await expect(content).toHaveValue(/# 需求背景/);
    await expect(content).toHaveValue(/\*\*加粗\*\*/);
    await expect(content).toHaveValue(/\| 字段 \| 说明 \|/);

    // 模板能真正用来建文档
    await page.goto(`/project/${projectId}/docs`);
    await page.getByRole('button', { name: '新建文档' }).click();
    await page.locator('#doc-title').fill('从 Word 模板建的文档');
    await page.locator('#doc-tpl').selectOption({ label: '回环模板' });
    await page.getByRole('button', { name: '创建', exact: true }).click();
    // 创建成功后会直接打开编辑器，列表此不显示
    await expect(page.getByRole('heading', { name: '从 Word 模板建的文档' })).toBeVisible();
    const docs = (await (await request.get(`${API}/api/projects/${projectId}/docs`)).json()) as { docs: { markdown: string }[] };
    expect(docs.docs.some((d) => d.markdown.includes('# 需求背景'))).toBe(true);
  });

  test('文档页可选 .md / .docx，下载的是对应文件，格式偏好刷新后保持', async ({ page, request }) => {
    const projectId = await makeProject(request, '导出格式验收');
    const doc = await apiPost(request, `/api/projects/${projectId}/docs`, { title: '需求说明', markdown: MD });
    await page.goto(`/project/${projectId}/docs?doc=${doc.id}`);
    await expect(page.getByTestId('export-format')).toBeVisible();

    const select = page.getByTestId('export-format');
    await expect(select).toHaveValue('md');
    await select.selectOption('docx');

    const [docxDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出', exact: true }).click(),
    ]);
    expect(docxDownload.suggestedFilename()).toMatch(/\.docx$/);
    const docxBuf = fs.readFileSync((await docxDownload.path())!);
    expect(docxBuf.subarray(0, 2).toString('binary')).toBe('PK');
    expect(docxBuf.includes(Buffer.from('word/document.xml'))).toBe(true);
    await expect(page.getByTestId('docs-notice')).toContainText('Word (.docx)');

    await page.reload();
    await expect(page.getByTestId('export-format')).toHaveValue('docx');

    await page.getByTestId('export-format').selectOption('md');
    const [mdDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出', exact: true }).click(),
    ]);
    expect(mdDownload.suggestedFilename()).toMatch(/\.md$/);
    expect(fs.readFileSync((await mdDownload.path())!, 'utf8')).toContain('# 需求背景');
  });

  test('坏 Word 文件给可读提示，不会生成空模板', async ({ page, request }) => {
    const projectId = await makeProject(request, '坏文件验收');
    await page.goto(`/project/${projectId}/settings`);
    await expect(page.getByText('PRD 模板')).toBeVisible();
    await page.locator('#tpl-import').setInputFiles({
      name: '坏模板.docx',
      mimeType: DOCX_MIME,
      buffer: Buffer.from('this is not a docx'),
    });
    await expect(page.getByRole('status').filter({ hasText: '模板导入失败' })).toContainText('.docx');
    await expect(page.getByTestId('template-row').filter({ hasText: '坏模板' })).toHaveCount(0);
  });
});
