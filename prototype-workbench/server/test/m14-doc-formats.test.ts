import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import archiver from 'archiver';
import * as unzipper from 'unzipper';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { docFilePath, getDoc, listDocVersions } from '../src/services/docs.js';
import { DOCX_MIME, docxToMarkdown, legacyDocToMarkdown, markdownToDocx, wordToMarkdown } from '../src/services/docFormats.js';

/** M14：Word 模板导入 + 文档导出 .docx。正文真源始终是 .md。 */

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const HAS_TEXTUTIL = fs.existsSync('/usr/bin/textutil');

const openZip = (unzipper as unknown as {
  Open: { buffer: (b: Buffer) => Promise<{ files: Array<{ path: string; buffer(): Promise<Buffer> }> }> };
}).Open.buffer;

async function zipParts(buf: Buffer): Promise<Record<string, string>> {
  const dir = await openZip(buf);
  const out: Record<string, string> = {};
  for (const f of dir.files) out[f.path] = (await f.buffer()).toString('utf8');
  return out;
}

/** 手工拼一个最小 docx，用来测「别人用 Word 写的模板」而不是我们生成的 docx */
async function makeDocx(documentXml: string, relsXml?: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const archive = archiver('zip');
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolve());
    archive.on('error', reject);
    archive.append('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>', { name: '[Content_Types].xml' });
    archive.append('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>', { name: '_rels/.rels' });
    archive.append(documentXml, { name: 'word/document.xml' });
    if (relsXml) archive.append(relsXml, { name: 'word/_rels/document.xml.rels' });
    void archive.finalize();
  });
  return Buffer.concat(chunks);
}

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const p = (style: string, text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

describe('M14 Word 格式转换（纯本机）', () => {
  it('Markdown → docx：标题/表格/列表/超链接/代码块都在 OOXML 里，图片真的嵌进 word/media', async () => {
    const md = '# 需求背景\n\n正文 **加粗**。\n\n- 甲\n- 乙\n\n| 字段 | 说明 |\n| --- | --- |\n| A | 甲 |\n\n[官网](https://example.com)\n\n![截图](../assets/shot.png)\n\n```ts\nconst a = 1;\n```\n';
    const { buffer, warnings } = await markdownToDocx(md, {
      resolveImage: (src) => (src.endsWith('shot.png') ? { buffer: PNG, ext: 'png' } : null),
    });
    expect(buffer.subarray(0, 2).toString('binary')).toBe('PK');
    expect(warnings).toEqual([]);

    const parts = await zipParts(buffer);
    expect(Object.keys(parts)).toEqual(expect.arrayContaining([
      '[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml',
      'word/_rels/document.xml.rels', 'word/media/image1.png',
    ]));
    const doc = parts['word/document.xml'];
    expect(doc).toContain('Heading1');
    expect(doc).toContain('需求背景');
    expect(doc).toContain('<w:tbl>');
    expect(doc).toContain('<w:b/>');
    expect(doc).toContain('Courier New');
    expect(doc).toContain('<a:blip r:embed=');
    expect(parts['word/_rels/document.xml.rels']).toContain('/image" Target="media/image1.png"');
    expect(parts['word/_rels/document.xml.rels']).toContain('https://example.com');
    expect(parts['word/styles.xml']).toContain('Heading2');
    expect(parts['[Content_Types].xml']).toContain('Extension="png"');
  });

  it('docx → Markdown：往返能还原标题、表格、列表、粗斜体与超链接', async () => {
    const md = '# 需求背景\n\n这是**加粗**和*斜体*，还有 [官网](https://example.com)。\n\n## 功能清单\n\n- 第一项\n- 第二项\n\n| 字段 | 说明 |\n| --- | --- |\n| A | 甲 |\n';
    const { buffer } = await markdownToDocx(md);
    const back = await docxToMarkdown(buffer);
    expect(back.markdown).toContain('# 需求背景');
    expect(back.markdown).toContain('## 功能清单');
    expect(back.markdown).toContain('**加粗**');
    expect(back.markdown).toContain('*斜体*');
    expect(back.markdown).toContain('[官网](https://example.com)');
    expect(back.markdown).toMatch(/- 第一项\n- 第二项/);
    // 表格前后必须空行，否则重新解析时 GFM 表格会被当成上一段的延续
    expect(back.markdown).toMatch(/\n\n\| .*字段.* \| .*说明.* \|\n\| --- \| --- \|/);
    expect(back.warnings).toEqual([]);
  });

  it('别人用 Word 写的模板：Heading2 / 表格 / 链接按 pStyle 还原', async () => {
    const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://docs.example.com/spec" TargetMode="External"/></Relationships>`;
    const docXml = `<?xml version="1.0"?><w:document ${W_NS}><w:body>
${p('Heading2', '功能需求')}
<w:p><w:r><w:t>参考</w:t></w:r><w:hyperlink r:id="rId7"><w:r><w:t>规格说明</w:t></w:r></w:hyperlink></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>字段</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>说明</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
</w:body></w:document>`;
    const result = await wordToMarkdown(await makeDocx(docXml, rels), 'docx');
    expect(result.markdown).toContain('## 功能需求');
    expect(result.markdown).toContain('[规格说明](https://docs.example.com/spec)');
    expect(result.markdown).toContain('| A | 甲 |');
  });

  it('图片只给 warning，不把二进制塞进 Markdown 模板', async () => {
    const { buffer } = await markdownToDocx('![截图](../assets/shot.png)\n', {
      resolveImage: () => ({ buffer: PNG, ext: 'png' }),
    });
    const result = await docxToMarkdown(buffer);
    expect(result.markdown).toContain('[图片]');
    expect(result.warnings.join('')).toContain('图片没有导入');
  });

  it('非 docx / 损坏文件给可读错误，不抛栈给界面', async () => {
    await expect(wordToMarkdown(Buffer.from('hello'), 'docx')).rejects.toThrow(/不是有效的 .docx/);
    await expect(wordToMarkdown(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), 'docx')).rejects.toThrow();
    await expect(wordToMarkdown(Buffer.alloc(0), 'docx')).rejects.toThrow(/内容为空/);
  });

  it.skipIf(!HAS_TEXTUTIL)('textutil 生成的 docx 没有 pStyle 时，靠字号兜底识别标题', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-docx-tt-'));
    try {
      const html = path.join(tmp, 'a.html');
      fs.writeFileSync(html, '<html><head><meta charset="utf-8"></head><body><h1>需求背景</h1><p>正文内容</p></body></html>');
      const out = execFileSync('/usr/bin/textutil', ['-convert', 'docx', '-output', path.join(tmp, 'a.docx'), html]);
      void out;
      const result = await docxToMarkdown(fs.readFileSync(path.join(tmp, 'a.docx')));
      expect(result.markdown).toContain('需求背景');
      expect(result.markdown).toContain('正文内容');
      expect(result.markdown).toMatch(/^#{1,3} .*需求背景/m);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it.skipIf(!HAS_TEXTUTIL)('老 .doc 用 textutil 降级成纯文本，并明确警告格式丢失', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-doc-legacy-'));
    try {
      const html = path.join(tmp, 'a.html');
      fs.writeFileSync(html, '<html><head><meta charset="utf-8"></head><body><h1>老模板</h1><p>纯文本内容</p></body></html>');
      execFileSync('/usr/bin/textutil', ['-convert', 'doc', '-output', path.join(tmp, 'a.doc'), html]);
      const result = await legacyDocToMarkdown(fs.readFileSync(path.join(tmp, 'a.doc')));
      expect(result.markdown).toContain('老模板');
      expect(result.markdown).toContain('纯文本内容');
      expect(result.warnings.join('')).toContain('另存为 .docx');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('M14 路由：模板导入与导出格式', () => {
  let tmp: string;
  let app: FastifyInstance;
  let projectId: string;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-m14-'));
    app = await buildApp({ dataDir: tmp });
    projectId = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '格式验收' } })).json().id;
  });
  afterEach(async () => {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const createDoc = async (markdown: string) =>
    (await app.inject({ method: 'POST', url: `/api/projects/${projectId}/docs`, payload: { title: '需求说明', markdown } })).json() as { id: string };

  it('导入 .docx 模板 → 模板表里是 Markdown，建文档时能用它', async () => {
    const docXml = `<?xml version="1.0"?><w:document ${W_NS}><w:body>${p('Heading1', 'PRD 模板')}${p('Heading2', '背景与目标')}<w:p><w:r><w:t>写清楚为什么做</w:t></w:r></w:p></w:body></w:document>`;
    const buffer = await makeDocx(docXml);
    const res = await app.inject({
      method: 'POST', url: '/api/templates/import',
      payload: { name: 'Word 模板.docx', ext: 'docx', base64: buffer.toString('base64') },
    });
    const body = res.json() as { ok: boolean; error?: string; template?: { id: string; content: string } };
    expect(body.ok).toBe(true);
    expect(body.template?.content).toContain('# PRD 模板');
    expect(body.template?.content).toContain('## 背景与目标');

    const created = await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs`,
      payload: { title: '从 Word 模板建', templateId: body.template?.id },
    });
    expect(created.json().markdown).toContain('# PRD 模板');
  });

  it('导入参数非法时返回可读原因，不写脏模板', async () => {
    const badExt = await app.inject({ method: 'POST', url: '/api/templates/import', payload: { name: 'x.pdf', ext: 'pdf', base64: 'AAAA' } });
    expect(badExt.json()).toMatchObject({ ok: false });
    expect(badExt.json().error).toContain('只支持');
    const empty = await app.inject({ method: 'POST', url: '/api/templates/import', payload: { name: 'x.docx', ext: 'docx', base64: '' } });
    expect(empty.json()).toMatchObject({ ok: false });
    const notWord = await app.inject({ method: 'POST', url: '/api/templates/import', payload: { name: 'x.docx', ext: 'docx', base64: Buffer.from('hello').toString('base64') } });
    expect(notWord.json().ok).toBe(false);
    expect(notWord.json().error).toContain('.docx');
    const templates = (await app.inject({ url: '/api/templates' })).json() as { templates: { name: string }[] };
    expect(templates.templates.some((t) => t.name === 'x' || t.name === 'x.docx')).toBe(false);
  });

  it('导出 docx 返回 Word MIME / 文件名 / 合法 OOXML；md 行为不变', async () => {
    const doc = await createDoc('# 标题\n\n正文内容\n');
    const docxRes = await app.inject({ url: `/api/docs/${doc.id}/export?format=docx` });
    expect(docxRes.statusCode).toBe(200);
    expect(docxRes.headers['content-type']).toContain(DOCX_MIME);
    expect(String(docxRes.headers['content-disposition'])).toContain('.docx');
    expect(docxRes.rawPayload.subarray(0, 2).toString('binary')).toBe('PK');
    const parts = await zipParts(docxRes.rawPayload);
    expect(parts['word/document.xml']).toContain('Heading1');

    const mdRes = await app.inject({ url: `/api/docs/${doc.id}/export?format=md` });
    expect(mdRes.headers['content-type']).toContain('text/markdown');
    expect(mdRes.payload).toContain('# 标题');
  });

  it('含截图的文档导出 docx 会嵌入图片；真源 .md 与版本数都不变', async () => {
    const doc = await createDoc('# 初始\n');
    const shot = await app.inject({
      method: 'POST', url: `/api/projects/${projectId}/docs/${doc.id}/screenshot`,
      payload: { imageBase64: `data:image/png;base64,${PNG.toString('base64')}` },
    });
    const shotPath = shot.json().path as string;
    expect(shotPath).toMatch(/^\.\.\/assets\/.+\.png$/);
    const md = `# 带图需求\n\n![截图](${shotPath})\n`;
    await app.inject({ method: 'PATCH', url: `/api/docs/${doc.id}`, payload: { markdown: md, saveVersion: false } });

    const before = fs.readFileSync(docFilePath(tmp, getDoc(doc.id)!), 'utf8');
    const versionsBefore = listDocVersions(doc.id).length;
    const res = await app.inject({ url: `/api/docs/${doc.id}/export?format=docx` });
    const parts = await zipParts(res.rawPayload);
    expect(Object.keys(parts)).toContain('word/media/image1.png');
    expect(parts['word/document.xml']).toContain('<a:blip r:embed=');
    expect(fs.readFileSync(docFilePath(tmp, getDoc(doc.id)!), 'utf8')).toBe(before);
    expect(listDocVersions(doc.id).length).toBe(versionsBefore);
    expect(getDoc(doc.id)?.markdown).toBe(md);
  });
});
