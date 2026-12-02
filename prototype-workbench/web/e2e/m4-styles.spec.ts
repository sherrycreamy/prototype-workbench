import { test, expect, type APIRequestContext } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';
const DATA_DIR = '/tmp/pw-e2e-data';

async function apiPost(request: APIRequestContext, url: string, body: unknown) {
  const res = await request.post(`${API}${url}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}

async function apiGet(request: APIRequestContext, url: string) {
  const res = await request.get(`${API}${url}`);
  return res.json() as Promise<Record<string, unknown>>;
}

const FIXTURE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{background:#fbf7f2;color:#1b1b1b;font-family:"Iowan Old Style",Georgia,serif;padding:40px}
h1{font-size:34px}
.card{background:#ffffff;border:1px solid #e4ddd2;border-radius:14px;padding:24px;margin:16px 0}
.btn{background:#b4471f;color:#fff;border-radius:8px;padding:10px 18px;border:none}
</style></head><body><h1>手作陶器</h1><div class="card"><p>粗陶、低温釉、手拉坯。</p><button class="btn">看看盘子</button></div></body></html>`;

/** 起一个本地页面，别在验收里碰外网 */
async function startFixture(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    if (req.url === '/secret') {
      res.writeHead(403, { 'content-type': 'text/html' });
      res.end('<h1>forbidden</h1>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_HTML);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test.describe('M4 风格库与 URL 抓取', () => {
  test('内置风格库 → 复制到项目 → 套用 → 项目根 DESIGN.md 落盘', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '内置风格验收' });
    const projectId = project.id as string;

    await page.goto(`/project/${projectId}/styles`);
    await page.getByRole('button', { name: /风格卡 \(/ }).click();
    await expect(page.getByTestId('empty-styles')).toBeVisible();

    // 1. 打开内置库，12 套都得在
    await page.getByTestId('style-panel-builtin').click();
    const builtins = page.getByTestId('builtin-style');
    await expect(builtins).toHaveCount(12);
    for (const card of await builtins.all()) {
      await expect(card.locator('img')).toBeVisible();
    }

    // 2. 复制第一套
    const firstName = await builtins.first().locator('strong').innerText();
    await builtins.first().getByRole('button', { name: /复制 .* 到项目/ }).click();
    await expect(page.getByTestId('style-card')).toHaveCount(1);
    await expect(page.getByTestId('style-card')).toContainText(firstName);

    // 复制出来的卡带预览图，且是磁盘上真实存在的文件
    await expect(page.getByTestId('style-card').locator('img')).toBeVisible();

    // 3. 套用到项目
    await page.getByRole('button', { name: new RegExp(`套用 ${firstName} 到项目`) }).click();
    await expect(page.getByTestId('style-applied')).toHaveCount(1);
    await expect(page.getByRole('status').filter({ hasText: '项目根的 DESIGN.md 已更新' })).toBeVisible();

    // 4. 项目根必须有 DESIGN.md 与 dom-tokens.json
    const root = path.join(DATA_DIR, 'projects', projectId);
    expect(fs.existsSync(path.join(root, 'DESIGN.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'dom-tokens.json'))).toBe(true);

    const md = await apiGet(request, `/api/projects/${projectId}/design-md`);
    expect(md.content).toContain(`# ${firstName}`);
    expect(md.content).toContain('## 颜色');

    const tokens = JSON.parse(fs.readFileSync(path.join(root, 'dom-tokens.json'), 'utf8')) as {
      name: string;
      colors: Record<string, string>;
    };
    expect(tokens.name).toBe(firstName);
    expect(tokens.colors.bg).toMatch(/^#[0-9a-f]{6}$/);
  });

  test('粘网址抓风格 → 编辑器改颜色 → 双文件同步', async ({ page, request }) => {
    const fixture = await startFixture();
    try {
      const project = await apiPost(request, '/api/projects', { name: '抓取验收' });
      const projectId = project.id as string;

      await page.goto(`/project/${projectId}/styles`);
      await page.getByRole('button', { name: /风格卡 \(/ }).click();
      await page.getByTestId('style-panel-url').click();

      await page.getByLabel('抓取网址').fill(fixture.origin);
      await page.getByRole('button', { name: '抓取风格' }).click();

      await expect(page.getByTestId('capture-result')).toContainText('已生成风格卡');
      await expect(page.getByTestId('style-card')).toHaveCount(1);

      // 抓回来的配色要贴近 fixture，而不是默认的灰蓝
      const styles = await apiGet(request, `/api/projects/${projectId}/styles`);
      const card = (styles.styles as { id: string; name: string; colors: string[] }[])[0];
      expect(card.colors.map((c) => c.toLowerCase())).toContain('#b4471f');

      // 打开编辑器，改主按钮颜色
      const editor = page.getByRole('dialog', { name: /编辑风格卡/ });
      await page.getByRole('button', { name: new RegExp(`编辑 ${card.name}`) }).click();
      await expect(editor).toBeVisible();
      await expect(editor.getByTestId('design-md-preview')).toContainText('## 颜色');

      await editor.getByLabel('primary 色值').fill('#0f766e');
      // 预览是跟着草稿走的，不用保存就能看到
      await expect(editor.getByTestId('design-md-preview')).toContainText('#0f766e');
      await editor.getByRole('button', { name: '保存' }).click();
      await expect(editor.getByRole('status')).toContainText('已写入 DESIGN.md');

      const state = await apiGet(request, `/api/styles/${card.id}/state`);
      const tokens = state.tokens as { colors: Record<string, string> };
      expect(tokens.colors.primary).toBe('#0f766e');

      // 磁盘上的两份文件都改了
      const dir = path.join(DATA_DIR, 'projects', projectId, 'styles', card.id);
      const json = JSON.parse(fs.readFileSync(path.join(dir, 'dom-tokens.json'), 'utf8')) as {
        colors: Record<string, string>;
      };
      expect(json.colors.primary).toBe('#0f766e');
      expect(fs.readFileSync(path.join(dir, 'DESIGN.md'), 'utf8')).toContain('#0f766e');

      // 再按文件重载，不报冲突
      await editor.getByRole('button', { name: '从文件重载' }).click();
      await expect(editor.getByRole('status')).toContainText('文件与记录一致');
    } finally {
      await fixture.close();
    }
  });

  test('抓取失败的提示要说清下一步', async ({ page, request }) => {
    const fixture = await startFixture();
    try {
      const project = await apiPost(request, '/api/projects', { name: '抓取失败验收' });
      const projectId = project.id as string;

      await page.goto(`/project/${projectId}/styles`);
      await page.getByRole('button', { name: /风格卡 \(/ }).click();
      await page.getByTestId('style-panel-url').click();

      // 403：提示改用粘贴 HTML
      await page.getByLabel('抓取网址').fill(`${fixture.origin}/secret`);
      await page.getByRole('button', { name: '抓取风格' }).click();
      const result = page.getByTestId('capture-result');
      await expect(result).toContainText('这个网址拒绝了访问（403）');
      await expect(result).toContainText('粘贴 HTML');

      // 非 http/https：直接拒绝
      await page.getByLabel('抓取网址').fill('ftp://example.com');
      await page.getByRole('button', { name: '抓取风格' }).click();
      await expect(result).toContainText('只支持 http / https');

      await expect(page.getByTestId('style-card')).toHaveCount(0);
    } finally {
      await fixture.close();
    }
  });

  test('两张卡对比只列不同项', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '对比验收' });
    const projectId = project.id as string;

    const builtins = await apiGet(request, '/api/styles/builtin');
    const list = builtins.styles as { key: string }[];
    for (const key of [list[0].key, list[1].key]) {
      await apiPost(request, `/api/projects/${projectId}/styles/from-builtin`, { key });
    }

    await page.goto(`/project/${projectId}/styles`);
    await page.getByRole('button', { name: /风格卡 \(/ }).click();
    await expect(page.getByTestId('style-card')).toHaveCount(2);

    await page.getByTestId('style-diff-open').click();
    const dialog = page.getByRole('dialog', { name: '风格卡对比' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('diff-row').first()).toBeVisible();
    expect(await dialog.getByTestId('diff-row').count()).toBeGreaterThan(0);

    // 看完就能直接选用其中一套
    await dialog.getByRole('button', { name: '用左边这套' }).click();
    await expect(dialog.getByRole('status')).toContainText('已套用');
    await dialog.getByRole('button', { name: '关闭对比' }).click();
    await expect(page.getByTestId('style-applied')).toHaveCount(1);
  });
});

test('M4 风格混合：逐项取右侧，合成一张新卡', async ({ page, request }) => {
  const project = await apiPost(request, '/api/projects', { name: '风格混合验收' });
  const projectId = project.id as string;
  await apiPost(request, `/api/projects/${projectId}/styles/from-builtin`, { key: 'achromatic-ledger' });
  await apiPost(request, `/api/projects/${projectId}/styles/from-builtin`, { key: 'warm-paper' });

  await page.goto(`/project/${projectId}/styles`);
  await page.getByRole('button', { name: /风格卡 \(/ }).click();
  await page.getByTestId('style-diff-open').click();

  const rows = page.getByTestId('diff-row');
  await expect(rows.first()).toBeVisible();
  // 取前三行里右边的值
  const picks = page.getByTestId('pick-b');
  await picks.nth(0).click();
  await picks.nth(1).click();

  await page.getByTestId('mix-name').fill('混合验收卡');
  await page.getByTestId('mix-create').click();
  await expect(page.getByTestId('diff-notice')).toContainText('已合成');

  await page.getByLabel('关闭对比').click();
  await expect(page.getByText('混合验收卡').first()).toBeVisible();
});
