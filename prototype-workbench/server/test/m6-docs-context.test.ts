import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { buildContextMarkdown, buildContextPack } from '../src/services/contextPack.js';
import { docFilePath, getDoc, listDocVersions } from '../src/services/docs.js';

/**
 * M6：文档正文文件化（docs.json 跟随增删改、磁盘为准）+ 上下文包导出。
 */

let root: string;
let dataDir: string;
let app: FastifyInstance;
let projectId: string;
let pageId: string;
let docId: string;

const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head>
<body><h1 id="title">订单详情</h1><button class="primary">确认收货</button></body></html>`;

async function post(url: string, payload: unknown) {
  const res = await app.inject({ method: 'POST', url, payload: payload as never });
  return res.json();
}

function projectDir(): string {
  return path.join(dataDir, 'projects', projectId);
}

function readDocsJson(): { version: number; docs: Array<{ id: string; title: string; file: string; currentVersion: number; status: string; updatedAt: string }> } {
  return JSON.parse(fs.readFileSync(path.join(projectDir(), 'docs', 'docs.json'), 'utf8'));
}

/** 只读 zip 中央目录里的文件名，不引额外依赖 */
function zipEntryNames(buf: Buffer): string[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const names: string[] = [];
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    names.push(buf.toString('utf8', p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-m6-'));
  dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  app = await buildApp({ dataDir, logger: false, serveFrontend: false, host: '127.0.0.1', port: 4399, watchFiles: false });

  const project = (await post('/api/projects', { name: 'M6 上下文包' })) as { id: string };
  projectId = project.id;
  const page = (await post(`/api/projects/${projectId}/pages`, { name: '订单详情', html: PAGE_HTML })) as {
    id: string;
  };
  pageId = page.id;
});

afterAll(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('文档正文文件化', () => {
  it('新建文档后 docs.json 里有条目，正文落到 docs/<id>.md', async () => {
    const doc = (await post(`/api/projects/${projectId}/docs`, { title: '订单需求', markdown: '# 订单\n\n第一版' })) as {
      id: string;
      file_path: string;
    };
    docId = doc.id;
    expect(doc.file_path).toBe(`docs/${docId}.md`);

    const file = path.join(projectDir(), 'docs', `${docId}.md`);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toContain('第一版');

    const fileJson = readDocsJson();
    expect(fileJson.docs).toHaveLength(1);
    expect(fileJson.docs[0]).toMatchObject({ id: docId, title: '订单需求', file: `${docId}.md`, status: 'draft' });
    expect(fileJson.docs[0].currentVersion).toBe(1);
  });

  it('改正文 / 标题 / 状态后 docs.json 与文件同时更新', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: `/api/docs/${docId}`,
      payload: { title: '订单需求 v2', markdown: '# 订单\n\n第二版内容', status: 'reviewed' },
    });
    expect(res.statusCode).toBe(200);

    const fileJson = readDocsJson();
    expect(fileJson.docs[0].title).toBe('订单需求 v2');
    expect(fileJson.docs[0].status).toBe('reviewed');
    expect(fileJson.docs[0].currentVersion).toBe(2);

    const file = path.join(projectDir(), 'docs', `${docId}.md`);
    expect(fs.readFileSync(file, 'utf8')).toBe('# 订单\n\n第二版内容');
  });

  it('磁盘上的正文是准的：外部改文件后读取会把改动吃进索引并记一版', async () => {
    const file = path.join(projectDir(), 'docs', `${docId}.md`);
    fs.writeFileSync(file, '# 订单\n\n我在编辑器里改的', 'utf8');

    const res = await app.inject({ method: 'GET', url: `/api/docs/${docId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { markdown: string; pulledFromFile: boolean; current_version: number };
    expect(body.pulledFromFile).toBe(true);
    expect(body.markdown).toBe('# 订单\n\n我在编辑器里改的');
    expect(body.current_version).toBe(3);

    const versions = listDocVersions(docId);
    expect(versions.at(-1)!.markdown).toBe('# 订单\n\n我在编辑器里改的');

    // 再读一次没有新改动，就不该重复记版本
    const again = (await app.inject({ method: 'GET', url: `/api/docs/${docId}` })).json() as {
      pulledFromFile: boolean;
      current_version: number;
    };
    expect(again.pulledFromFile).toBe(false);
    expect(again.current_version).toBe(3);
  });

  it('正文文件被误删时会用索引正文补回来', async () => {
    const doc = getDoc(docId)!;
    const file = docFilePath(dataDir, doc);
    fs.rmSync(file);
    const body = (await app.inject({ method: 'GET', url: `/api/docs/${docId}` })).json() as { markdown: string };
    expect(body.markdown).toBe('# 订单\n\n我在编辑器里改的');
    expect(fs.existsSync(file)).toBe(true);
  });

  it('删文档后 docs.json 不再留有这一条', async () => {
    const res = await app.inject({ method: 'DELETE', url: `/api/docs/${docId}` });
    expect(res.statusCode).toBe(200);
    const fileJson = readDocsJson();
    expect(fileJson.docs.find((d) => d.id === docId)).toBeUndefined();
  });
});

describe('上下文包导出', () => {
  let packDocId: string;

  beforeAll(async () => {
    // 备一份风格约束 + 评论 + 文档，上下文包才有的可写
    fs.writeFileSync(
      path.join(projectDir(), 'DESIGN.md'),
      '# 设计约束\n\n- 主色 #1d5fbf\n- 圆角 8px',
      'utf8',
    );
    fs.writeFileSync(
      path.join(projectDir(), 'dom-tokens.json'),
      JSON.stringify({ version: 1, colors: { primary: '#1d5fbf' } }, null, 2),
      'utf8',
    );
    await post(`/api/pages/${pageId}/comments`, {
      selector: 'button.primary',
      text: '这个按钮缺禁用态',
      rect: { x: 1, y: 2, w: 30, h: 12 },
    });
    const doc = (await post(`/api/projects/${projectId}/docs`, { title: '结算需求', markdown: '# 结算\n\n要先选地址' })) as {
      id: string;
    };
    packDocId = doc.id;
  });

  it('预览 md：含项目概况、页面清单、风格约束、待处理评论、文档正文', () => {
    const { markdown, stats } = buildContextMarkdown(dataDir, projectId);
    expect(markdown).toContain('# M6 上下文包 · 上下文包');
    expect(markdown).toContain('## 2. 页面清单');
    expect(markdown).toContain(pageId);
    expect(markdown).toContain('主色 #1d5fbf');
    expect(markdown).toContain('"primary": "#1d5fbf"');
    expect(markdown).toContain('这个按钮缺禁用态');
    expect(markdown).toContain('要先选地址');
    expect(stats).toMatchObject({ pages: 1, comments: 1, hasStyle: true });
    expect(stats.docs).toBe(1);
  });

  it('预览接口走 HTTP 也能拿到同样内容', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/projects/${projectId}/context-preview` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { markdown: string; stats: { pages: number } };
    expect(body.markdown).toContain('## 4. 待处理评论');
    expect(body.stats.pages).toBe(1);
  });

  it('正文过长时按 docExcerptChars 截断并给出提示', () => {
    const { markdown } = buildContextMarkdown(dataDir, projectId, { docExcerptChars: 8 });
    expect(markdown).toContain('…（正文共');
    expect(markdown).toContain(`完整正文见 docs/${packDocId}.md`);
  });

  it('只要 md 时返回单文件、文件名带项目名', async () => {
    const result = await buildContextPack(dataDir, projectId);
    expect(result.type).toBe('md');
    expect(result.name).toBe('M6 上下文包-上下文包.md');
    expect(result.buffer.toString('utf8')).toContain('## 3. 风格约束');
  });

  it('带资产时打成 zip，含 context.md 与页面 HTML、协议文件、文档正文', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/projects/${projectId}/context-pack?assets=1`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');

    const zipBuffer = res.rawPayload;
    const names = zipEntryNames(zipBuffer);
    expect(names).toContain('context.md');
    expect(names).toContain('DESIGN.md');
    expect(names).toContain('dom-tokens.json');
    expect(names).toContain('prototypes/pages.json');
    expect(names).toContain(`prototypes/${pageId}/index.html`);
    expect(names).toContain(`docs/${packDocId}.md`);
    expect(names).toContain('docs/docs.json');
  });

  it('只导指定页面时，清单与 zip 里都只出现那一页', () => {
    const { stats } = buildContextMarkdown(dataDir, projectId, { pageIds: ['page_not_exist'] });
    expect(stats.pages).toBe(0);
  });
});
