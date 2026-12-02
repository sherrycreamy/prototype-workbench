import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

const API = process.env.E2E_API_BASE || 'http://127.0.0.1:4321';
/** 用临时文件冒充 Agent 配置，绝不碰真实用户目录 */
const FAKE_CONFIG = '/tmp/pw-e2e-data/fake-cursor-mcp.json';

async function apiPost(request: APIRequestContext, path: string, body: unknown) {
  const res = await request.post(`${API}${path}`, { data: body });
  return res.json() as Promise<Record<string, unknown>>;
}
async function apiGet(request: APIRequestContext, path: string) {
  const res = await request.get(`${API}${path}`);
  return res.json() as Promise<Record<string, unknown>>;
}

async function openSettings(page: Page, projectId: string) {
  await page.goto(`/project/${projectId}/settings`);
  await expect(page.getByRole('heading', { name: '接入 Agent' })).toBeVisible();
}

test.describe('M2 Agent 接入', () => {
  test('接入 → 状态变已接入 → 移除 → 配置恢复原状', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '接入验收' });
    const pid = project.id as string;

    // 指向一个临时配置文件，避免动真实 Agent 配置
    const seed = await request.patch(`${API}/api/agents/cursor/path`, { data: { path: FAKE_CONFIG } });
    expect((await seed.json()).ok).toBe(true);

    await openSettings(page, pid);
    const card = page.locator('.card').filter({ hasText: 'Cursor' }).first();
    // 是否装在本机取决于运行环境，这里只确认卡片在、能接入
    await expect(card).toBeVisible();
    await expect(card.getByRole('button', { name: '接入' })).toBeVisible();

    await card.getByRole('button', { name: '接入' }).click();
    await expect(card.getByText('已接入', { exact: true })).toBeVisible();
    await expect(card.getByText(/已接入。原配置已备份/)).toBeVisible();

    // 接口侧确认真写进去了
    const agents = await apiGet(request, '/api/agents');
    const cursor = (agents.agents as { key: string; connected: boolean; configPath: string }[]).find(
      (a) => a.key === 'cursor',
    );
    expect(cursor?.connected).toBe(true);
    expect(cursor?.configPath).toBe(FAKE_CONFIG);

    await card.getByRole('button', { name: '移除' }).click();
    await expect(card.getByText(/已移除/)).toBeVisible();
    await expect(card.getByText('已接入', { exact: true })).toHaveCount(0);

    const after = await apiGet(request, '/api/agents');
    const cursorAfter = (after.agents as { key: string; connected: boolean }[]).find((a) => a.key === 'cursor');
    expect(cursorAfter?.connected).toBe(false);
  });

  test('顶部 MCP 状态灯显示状态，点开能看最近调用', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '状态灯验收' });
    const pid = project.id as string;
    await page.goto(`/project/${pid}`);

    const light = page.getByRole('button', { name: 'MCP 状态' });
    await expect(light).toBeVisible();

    await light.click();
    const popover = page.getByRole('dialog', { name: 'MCP 调用记录' });
    await expect(popover).toBeVisible();
    await expect(popover.getByText('近 24h')).toBeVisible();
    // 没有接入时给出明确引导，而不是空面板
    await expect(popover.getByText(/还没有 Agent 接入|最近没有调用/).first()).toBeVisible();
  });

  test('配置文件路径可以手填覆盖，非绝对路径被拒', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '路径验收' });
    const pid = project.id as string;

    const bad = await request.patch(`${API}/api/agents/codex/path`, { data: { path: 'relative/config.toml' } });
    expect((await bad.json()).ok).toBe(false);

    await openSettings(page, pid);
    const card = page.locator('.card').filter({ hasText: 'Codex' }).first();
    await card.getByRole('button', { name: '修改 Codex 路径' }).click();
    const input = card.getByLabel('Codex 配置文件路径');
    await input.fill('/tmp/pw-e2e-data/codex-config.toml');
    await card.getByRole('button', { name: '保存' }).click();

    await expect
      .poll(async () => {
        const res = await apiGet(request, '/api/agents');
        const codex = (res.agents as { key: string; configPath: string }[]).find((a) => a.key === 'codex');
        return codex?.configPath;
      })
      .toBe('/tmp/pw-e2e-data/codex-config.toml');
  });
});

test.describe('接入状态在设置页与提示词工作台之间保持一致', () => {
  test('设置里显示已接入 → 提示词工作台也显示已接入；关闭 MCP 显示未启用', async ({ page, request }) => {
    const project = await apiPost(request, '/api/projects', { name: '状态一致验收' });
    const pid = project.id as string;
    // 提示词工作台在没有可选页面/风格时只显示空状态，先给它一个页面
    await apiPost(request, `/api/projects/${pid}/pages`, {
      name: '首页', html: '<html><body><h1>hi</h1></body></html>',
    });

    // 固定到临时配置，并保证起点是未接入
    const seeded = await request.patch(`${API}/api/agents/cursor/path`, { data: { path: FAKE_CONFIG } });
    expect((await seeded.json()).ok).toBe(true);
    await apiPost(request, '/api/agents/cursor/disconnect', {});

    await openSettings(page, pid);
    const card = page.locator('.card').filter({ hasText: 'Cursor' }).first();
    await card.getByRole('button', { name: '接入' }).click();
    await expect(card.getByText('已接入', { exact: true })).toBeVisible();

    // 两个接口必须是同一个事实：设置页读 /api/agents，工作台读 /api/mcp/status
    const status = await apiGet(request, '/api/mcp/status');
    expect(status.connectedCount as number).toBeGreaterThanOrEqual(1);
    expect(status.connectedAgents as string[]).toContain('Cursor');

    await page.goto(`/project/${pid}/prompts`);
    await page.getByTestId('prompt-tab-agent').click();
    const pill = page.getByTestId('agent-connected-pill');
    await expect(pill).toHaveText('已接入');

    // MCP 总开关关掉时，不能糊成一个「未接入」，要说清楚是没启用
    await apiPost(request, '/api/mcp/enabled', { enabled: false });
    await page.goto(`/project/${pid}/settings`);
    await page.goto(`/project/${pid}/prompts`);
    await page.getByTestId('prompt-tab-agent').click();
    await expect(page.getByTestId('agent-connected-pill')).toHaveText('MCP 未启用');
    await apiPost(request, '/api/mcp/enabled', { enabled: true });
  });
});
