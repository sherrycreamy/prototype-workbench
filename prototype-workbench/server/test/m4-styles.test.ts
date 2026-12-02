import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { extractStyleFromHtml } from '../src/services/styleExtract.js';

let tmp: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let projectId: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m4-'));
  app = await buildApp({ dataDir: tmp });
  projectId = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '风格测试' } })).json().id;
});
afterEach(async () => {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('M4 风格提取算法', () => {
  it('从 HTML/CSS 提取颜色、字号、圆角、间距，结果稳定', () => {
    const html = `<!doctype html><html><head><style>
      body { color: #1d5fbf; }
      .card { border-radius: 8px; padding: 24px; margin: 12px; }
      .btn { border-radius: 6px; font-size: 14px; font-weight: 500; gap: 12px; }
      h1 { font-size: 24px; font-weight: 700; }
    </style></head><body><h1 style="color: #1d5fbf">标题</h1></body></html>`;
    const a = extractStyleFromHtml(html);
    expect(a.colors).toContain('#1d5fbf');
    expect(a.radius).toContain(8);
    expect(a.radius).toContain(6);
    expect(a.spacing).toContain(24);
    expect(a.spacing).toContain(12);
    expect(a.typography.map((t) => t.size)).toEqual(expect.arrayContaining([14, 24]));
    expect(a).toEqual(extractStyleFromHtml(html));
  });

  it('空 HTML 也返回可用的默认风格', () => {
    const style = extractStyleFromHtml('<html><body></body></html>');
    expect(style.colors.length).toBeGreaterThan(0);
    expect(style.typography.length).toBeGreaterThan(0);
  });
});

describe('M4 素材与风格卡 API', () => {
  it('新增 HTML 素材并提取风格卡，风格卡可编辑、收藏、列表', async () => {
    const asset = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/assets`,
        payload: {
          type: 'html', title: '参考页', tags: ['登录'],
          html: '<style>.x{color:#1d5fbf;border-radius:8px;font-size:16px;padding:12px}</style>',
        },
      })
    ).json();
    expect(asset.id).toBeTruthy();

    const extracted = (
      await app.inject({ method: 'POST', url: `/api/assets/${asset.id}/extract-style`, payload: { name: '蓝色风格' } })
    ).json();
    expect(extracted.name).toBe('蓝色风格');
    expect(extracted.colors).toContain('#1d5fbf');
    expect(extracted.radius).toContain(8);

    const patched = (
      await app.inject({
        method: 'PATCH',
        url: `/api/styles/${extracted.id}`,
        payload: { name: '改名', favorite: 1, colors: ['#123456'] },
      })
    ).json();
    expect(patched).toMatchObject({ name: '改名', favorite: 1, colors: ['#123456'] });

    const styles = (await app.inject({ method: 'GET', url: `/api/projects/${projectId}/styles` })).json().styles;
    expect(styles).toHaveLength(1);
    expect(styles[0].name).toBe('改名');
  });

  it('新建空白风格卡（tokens: {}）双文件落盘，编辑器能读到默认 token', async () => {
    const card = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/styles`,
        payload: { name: '空白卡', tokens: {} },
      })
    ).json();
    expect(card.id).toBeTruthy();

    const state = (await app.inject({ method: 'GET', url: `/api/styles/${card.id}/state` })).json();
    expect(state.name).toBe('空白卡');
    expect(state.tokens.colors.bg).toMatch(/^#[0-9a-f]{6}$/);
    expect(state.designMd).toContain('空白卡');
    // 文件也在项目目录里，删除 app.db 后能重建
    expect(
      fs.existsSync(path.join(tmp, 'projects', projectId, 'styles', card.id, 'dom-tokens.json')),
    ).toBe(true);
  });

  it('网址与截图素材可新增，截图文件落盘', async () => {
    const urlAsset = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/assets`,
        payload: { type: 'url', title: '参考网站', source_url: 'https://example.com' },
      })
    ).json();
    expect(urlAsset.source_url).toBe('https://example.com');

    // 1x1 红色 PNG
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    const imageAsset = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/assets`,
        payload: { type: 'image', title: '截图', imageBase64: `data:image/png;base64,${png}` },
      })
    ).json();
    expect(imageAsset.file_path).toBeTruthy();
    expect(fs.existsSync(imageAsset.file_path)).toBe(true); // file_path 已是绝对路径

    const file = await app.inject({ method: 'GET', url: `/api/assets/${imageAsset.id}/file` });
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toContain('image/png');
  });

  it('删除素材进回收站，风格卡删除后不再列出', async () => {
    const asset = (
      await app.inject({ method: 'POST', url: `/api/projects/${projectId}/assets`, payload: { type: 'url', title: '待删' } })
    ).json();
    await app.inject({ method: 'DELETE', url: `/api/assets/${asset.id}` });
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/assets` })).json().assets).toHaveLength(0);
    const trash = (await app.inject({ method: 'GET', url: '/api/trash' })).json().items;
    expect(trash.some((t: { entity_type: string }) => t.entity_type === 'asset')).toBe(true);

    const style = (await app.inject({ method: 'POST', url: `/api/projects/${projectId}/styles`, payload: { name: '待删风格' } })).json();
    await app.inject({ method: 'DELETE', url: `/api/styles/${style.id}` });
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}/styles` })).json().styles).toHaveLength(0);
  });
});
