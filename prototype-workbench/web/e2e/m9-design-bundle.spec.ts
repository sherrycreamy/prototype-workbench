import { test, expect, type APIRequestContext } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>导出验收</title><style>
body{background:#f7f8fa;color:#141414;font-family:-apple-system,sans-serif;font-size:16px}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:16px}
</style></head><body><h1 id="title">导出验收</h1><div class="card"><p>这里是正文</p></div></body></html>`;

async function makePage(request: APIRequestContext, name: string) {
  const project = await apiPost(request, '/api/projects', { name });
  const pid = project.id as string;
  const created = await apiPost(request, `/api/projects/${pid}/pages`, { name: '首页', html: HTML });
  return { url: `/project/${pid}/prototypes?page=${created.id as string}`, pageId: created.id as string };
}

async function versionCount(request: APIRequestContext, pageId: string) {
  const res = await request.get(`${API}/api/pages/${pageId}/versions`);
  return ((await res.json()) as { versions: unknown[] }).versions.length;
}

test.describe('design-bundle 导出', () => {
  test('界面导出后产物可下载，节点树是浏览器实测，且不产生新版本', async ({ page, request }) => {
    test.setTimeout(60_000);
    const { url, pageId } = await makePage(request, '设计包导出');
    await page.goto(url);
    await expect(page.getByTestId('preview-frame')).toBeVisible();

    const before = await versionCount(request, pageId);
    await page.getByTestId('export-design-bundle').click();
    const result = page.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 20_000 });
    await expect(result).toContainText('浏览器实测');
    await expect(result).toContainText('个节点');
    await expect(result).toContainText('不是 .fig / .rp');

    const href = (await page.getByTestId('export-download').getAttribute('href')) as string;
    expect(href).toBe(`/api/pages/${pageId}/export/bundle`);
    const zip = await request.get(`${API}${href}`);
    expect(zip.status()).toBe(200);
    expect(zip.headers()['content-type']).toContain('zip');
    expect((await zip.body()).subarray(0, 2).toString()).toBe('PK');

    const manifestRes = await request.get(`${API}/api/pages/${pageId}/export`);
    const manifest = (await manifestRes.json()) as { exists: boolean; manifest: { version: number; mode: string; files: Array<{ path: string }> } };
    expect(manifest.exists).toBe(true);
    expect(manifest.manifest.mode).toBe('browser');
    expect(manifest.manifest.files.map((f) => f.path)).toEqual(
      expect.arrayContaining(['tree.json', 'tokens.json', 'page.svg', 'page.png']),
    );

    const treeRes = await request.get(`${API}/api/pages/${pageId}/export/file?name=tree.json`);
    const tree = (await treeRes.json()) as {
      nodes: Array<{ selector: string; text: string | null; bbox: { width: number } | null }>;
      externalResources: string[];
    };
    const title = tree.nodes.find((n) => n.selector === '#title');
    expect(title?.text).toBe('导出验收');
    expect(title?.bbox?.width).toBeGreaterThan(0);
    expect(tree.externalResources).toEqual([]);

    // 导出是派生产物，绝不能顺手存一个新版本
    expect(await versionCount(request, pageId)).toBe(before);
  });

  test('切换预览到历史版本时，导出的是那一版且当前版本不变', async ({ page, request }) => {
    test.setTimeout(60_000);
    const { url, pageId } = await makePage(request, '历史版本导出');
    await apiPost(request, `/api/pages/${pageId}/versions`, {
      html: HTML.replace('导出验收', '第二版内容'),
    });
    await page.goto(url);
    await expect(page.getByTestId('preview-frame')).toBeVisible();
    await page.getByLabel('预览版本').selectOption('1');

    await page.getByTestId('export-design-bundle').click();
    const result = page.getByTestId('export-result');
    await expect(result).toBeVisible({ timeout: 20_000 });
    await expect(result).toContainText('已导出 v1');

    const manifestRes = await request.get(`${API}/api/pages/${pageId}/export`);
    const body = (await manifestRes.json()) as { manifest: { version: number; source: { htmlFile: string } } };
    expect(body.manifest.version).toBe(1);
    expect(body.manifest.source.htmlFile).toContain('versions/v1/index.html');
    const meta = await (await request.get(`${API}/api/pages/${pageId}/meta`)).json() as { current_version: number };
    expect(meta.current_version).toBe(2);
  });

  test('格式清单如实说明中间格式边界，不承诺直接产出 .fig / .rp', async ({ request }) => {
    const res = await request.get(`${API}/api/export/formats`);
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      formats: Array<{ file: string }>;
      fidelity: { unsupported: string[]; note: string };
      targets: Array<{ id: string; local: boolean }>;
    };
    expect(body.formats.map((f) => f.file)).toEqual(
      expect.arrayContaining(['tree.json', 'tokens.json', 'page.svg', 'page.png', 'assets/', 'manifest.json']),
    );
    expect(body.fidelity.unsupported.some((s) => s.includes('动态面板'))).toBe(true);
    expect(body.fidelity.note).toContain('.fig');
    expect(body.fidelity.note).toContain('.rp');
    expect(body.targets.find((t) => t.id === 'figma-mcp')?.local).toBe(false);
  });
});
