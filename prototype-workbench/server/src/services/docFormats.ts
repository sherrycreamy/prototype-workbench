/**
 * Markdown ↔ Word 的纯本机转换。
 *
 * 约定：工作台里文档正文的**唯一真源仍然是 .md**（编辑器、Agent 写回、版本、搜索都不变）。
 * Word 只出现在两端：导入模板时把 .doc/.docx 转成 Markdown，导出成品时把 Markdown 生成 .docx。
 *
 * 不调用 Word / LibreOffice / 在线服务：导出直接拼最小 OOXML 包（archiver + sharp 读图），
 * 导入用 unzipper 读 word/document.xml + cheerio 解析；老 .doc 二进制格式只能用 macOS
 * 自带 textutil 降级成纯文本。这样图片能真正嵌进 docx，也不依赖联网。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import archiver from 'archiver';
import * as unzipper from 'unzipper';
import * as cheerio from 'cheerio';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** mdast 的最小结构，只取用得到的字段，避免把解析器的类型细节散到各处 */
interface MdNode {
  type: string;
  value?: string;
  depth?: number;
  ordered?: boolean;
  url?: string;
  alt?: string;
  lang?: string;
  align?: Array<string | null>;
  children?: MdNode[];
}

interface ImageAsset {
  rId: string;
  name: string;
  buffer: Buffer;
  ext: string;
}

interface LinkTarget {
  rId: string;
  url: string;
}

export interface WordConvertResult {
  markdown: string;
  warnings: string[];
}

/** OOXML/HTML 共用的转义：文本里的 & < > " ' 和非法控制字符都要处理 */
function escapeXml(text: string): string {
  const clean = Array.from(text)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
    })
    .join('');
  return clean
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function textRun(text: string, opts: { bold?: boolean; italic?: boolean; code?: boolean } = {}): string {
  if (!text) return '';
  const rPr = [
    opts.code ? '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>' : '',
    opts.bold ? '<w:b/>' : '',
    opts.italic ? '<w:i/>' : '',
    opts.code ? '<w:shd w:val="clear" w:fill="F2F4F7"/>' : '',
  ].join('');
  return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function paragraphXml(body: string, pPr = ''): string {
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${body}</w:p>`;
}

/** 图片 drawing：EMU = px * 9525，页面可用宽度约 6.5 英寸 */
function drawingXml(image: ImageAsset, cx: number, cy: number): string {
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">
<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${image.rId.replace(/\D/g, '') || 1}" name="${escapeXml(image.name)}"/>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
<pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="${escapeXml(image.name)}"/><pic:cNvPicPr/></pic:nvPicPr>
<pic:blipFill><a:blip r:embed="${image.rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>
<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>
</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

/**
 * 把 Markdown 渲染成 .docx（Buffer）。
 * resolveImage 由调用方提供：只兑现本机 projects/<pid>/assets 下的相对路径，绝不联网抓取。
 */
export async function markdownToDocx(
  markdown: string,
  options: { resolveImage?: (src: string) => { buffer: Buffer; ext: string } | null } = {},
): Promise<{ buffer: Buffer; warnings: string[] }> {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown) as unknown as MdNode;
  const warnings: string[] = [];
  const images: ImageAsset[] = [];
  const links: LinkTarget[] = [];
  const blocks: string[] = [];
  let relSeq = 10;

  const inlineRuns = async (nodes: MdNode[], marks: { bold?: boolean; italic?: boolean; code?: boolean } = {}): Promise<string> => {
    let out = '';
    for (const node of nodes || []) {
      switch (node.type) {
        case 'text':
          out += textRun(node.value || '', marks);
          break;
        case 'strong':
          out += await inlineRuns(node.children || [], { ...marks, bold: true });
          break;
        case 'emphasis':
          out += await inlineRuns(node.children || [], { ...marks, italic: true });
          break;
        case 'delete':
          out += await inlineRuns(node.children || [], marks);
          break;
        case 'inlineCode':
          out += textRun(node.value || '', { ...marks, code: true });
          break;
        case 'break':
          out += textRun(' ', marks);
          break;
        case 'link': {
          const label = await inlineRuns(node.children || [], marks);
          const url = (node.url || '').trim();
          if (!url || !/^(https?:|mailto:|#)/i.test(url)) {
            out += label + textRun(`（${url || node.value || ''}）`, marks);
            break;
          }
          const rId = `rId${relSeq++}`;
          links.push({ rId, url });
          out += `<w:hyperlink r:id="${rId}">${label || textRun(url)}</w:hyperlink>`;
          break;
        }
        case 'image': {
          const src = node.url || '';
          const found = options.resolveImage?.(src) ?? null;
          if (!found) {
            warnings.push(`图片未嵌入：${src || '(空路径)'}`);
            out += textRun(`[图片：${node.alt || src}]`, marks);
            break;
          }
          let width = 600;
          let height = 400;
          try {
            const meta = await sharp(found.buffer).metadata();
            width = meta.width || width;
            height = meta.height || height;
          } catch {
            warnings.push(`图片尺寸读取失败，按默认大小嵌入：${src}`);
          }
          const ratio = Math.min(1, 5700000 / (width * 9525));
          const cx = Math.max(1, Math.round(width * 9525 * ratio));
          const cy = Math.max(1, Math.round(height * 9525 * ratio));
          const rId = `rId${relSeq++}`;
          const ext = found.ext.replace(/^\./, '').toLowerCase();
          const name = `image${images.length + 1}.${ext}`;
          images.push({ rId, name, buffer: found.buffer, ext });
          out += drawingXml({ rId, name, buffer: found.buffer, ext }, cx, cy);
          break;
        }
        default:
          if (node.children) out += await inlineRuns(node.children, marks);
          else if (node.value) out += textRun(node.value, marks);
      }
    }
    return out;
  };

  const plainText = (nodes: MdNode[]): string =>
    (nodes || []).map((n) => n.value || (n.children ? plainText(n.children) : '')).join('');

  const renderBlock = async (node: MdNode): Promise<string> => {
    switch (node.type) {
      case 'heading': {
        const depth = Math.min(6, Math.max(1, node.depth || 1));
        return paragraphXml(await inlineRuns(node.children || []), `<w:pStyle w:val="Heading${depth}"/>`);
      }
      case 'paragraph':
        return paragraphXml(await inlineRuns(node.children || []));
      case 'blockquote': {
        const inner = await Promise.all((node.children || []).map(renderBlock));
        // 引用块：左缩进 + 灰竖线，块内段落仍是正常段落
        return inner.map((p) => p.replace('<w:p>', '<w:p><w:pPr><w:ind w:left="720"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="B9C0C9"/></w:pBdr></w:pPr>')).join('');
      }
      case 'code': {
        const lines = (node.value || '').split('\n');
        return lines.map((line) => paragraphXml(textRun(line, { code: true }), '<w:ind w:left="360"/>')).join('');
      }
      case 'list': {
        const ordered = !!node.ordered;
        const parts: string[] = [];
        let index = 1;
        for (const item of node.children || []) {
          const inner = item.children || [];
          const first = inner[0];
          const prefix = ordered ? `${index++}. ` : '• ';
          if (first?.type === 'paragraph') {
            parts.push(paragraphXml(textRun(prefix) + await inlineRuns(first.children || []), '<w:ind w:left="480"/>'));
            for (const extra of inner.slice(1)) parts.push(await renderBlock(extra));
          } else {
            parts.push(paragraphXml(textRun(prefix) + await inlineRuns(inner), '<w:ind w:left="480"/>'));
          }
        }
        return parts.join('');
      }
      case 'table': {
        const rows = node.children || [];
        if (!rows.length) return '';
        const cols = Math.max(1, ...rows.map((r) => (r.children || []).length));
        const body = await Promise.all(rows.map(async (row, ri) => {
          const cells = row.children || [];
          const tcs = await Promise.all(cells.map(async (c) => {
            const content = await inlineRuns(c.children || [], { bold: ri === 0 });
            return `<w:tc><w:tcPr><w:tcW w:w="${Math.floor(9000 / cols)}" w:type="dxa"/>${ri === 0 ? '<w:shd w:val="clear" w:fill="F2F4F7"/>' : ''}</w:tcPr>${paragraphXml(content)}</w:tc>`;
          }));
          return `<w:tr>${ri === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${tcs.join('')}</w:tr>`;
        }));
        return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="9000" w:type="dxa"/>
<w:tblBorders><w:top w:val="single" w:sz="4" w:color="D5D9DF"/><w:left w:val="single" w:sz="4" w:color="D5D9DF"/>
<w:bottom w:val="single" w:sz="4" w:color="D5D9DF"/><w:right w:val="single" w:sz="4" w:color="D5D9DF"/>
<w:insideH w:val="single" w:sz="4" w:color="D5D9DF"/><w:insideV w:val="single" w:sz="4" w:color="D5D9DF"/></w:tblBorders>
</w:tblPr>${body.join('')}</w:tbl>`;
      }
      case 'thematicBreak':
        return paragraphXml('', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D5D9DF"/></w:pBdr>');
      case 'html':
        warnings.push('Markdown 中的原始 HTML 未写入 Word，请改用 Markdown 语法');
        return '';
      default:
        if (node.children) return (await Promise.all(node.children.map(renderBlock))).join('');
        return paragraphXml(textRun(plainText([node])));
    }
  };

  for (const child of tree.children || []) blocks.push(await renderBlock(child));

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
<w:body>${blocks.join('')}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
</w:body></w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="PingFang SC"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
${[1, 2, 3, 4, 5, 6].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="${Math.max(22, 48 - (n - 1) * 6)}"/></w:rPr></w:style>`).join('')}
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/></w:style>
</w:styles>`;

  const imageRels = images.map((i) => `<Relationship Id="${i.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${i.name}"/>`).join('');
  const linkRels = links.map((l) => `<Relationship Id="${l.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(l.url)}" TargetMode="External"/>`).join('');
  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
${imageRels}${linkRels}</Relationships>`;

  const imageDefaults = Array.from(new Set(images.map((i) => i.ext))).map((ext) => {
    const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'svg' ? 'image/svg+xml' : `image/${ext}`;
    return `<Default Extension="${ext}" ContentType="${mime}"/>`;
  }).join('');
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>${imageDefaults}
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.on('data', (c: Buffer) => chunks.push(c));
    archive.on('end', () => resolve());
    archive.on('error', reject);
    archive.append(contentTypes, { name: '[Content_Types].xml' });
    archive.append(rootRels, { name: '_rels/.rels' });
    archive.append(documentXml, { name: 'word/document.xml' });
    archive.append(stylesXml, { name: 'word/styles.xml' });
    archive.append(relsXml, { name: 'word/_rels/document.xml.rels' });
    for (const image of images) archive.append(image.buffer, { name: `word/media/${image.name}` });
    void archive.finalize();
  });
  return { buffer: Buffer.concat(chunks), warnings };
}

/** 从 docx 的 word/document.xml 还原成 Markdown：优先认 pStyle，其次按字号启发式 */
export async function docxToMarkdown(buffer: Buffer): Promise<WordConvertResult> {
  const warnings: string[] = [];
  // unzipper 的 Open.buffer 在运行时可用但声明里没暴露，这里只声明我们用到的形状
  interface ZipEntry { path: string; buffer(): Promise<Buffer> }
  const openZip = (unzipper as unknown as { Open: { buffer: (b: Buffer) => Promise<{ files: ZipEntry[] }> } }).Open.buffer;
  let dir: { files: ZipEntry[] };
  try {
    dir = await openZip(buffer);
  } catch {
    throw new Error('这不是有效的 .docx 文件（无法解包），请确认文件未损坏，或先用 Word 另存为 .docx');
  }
  const entry = dir.files.find((f) => f.path === 'word/document.xml');
  if (!entry) throw new Error('这个 .docx 里没有 word/document.xml，可能不是 Word 文档');
  const xml = (await entry.buffer()).toString('utf8');
  const $ = cheerio.load(xml, { xmlMode: true });
  const body = $('w\\:body');
  if (!body.length) throw new Error('这个 .docx 缺少正文结构');

  // 超链接地址在 rels 里，正文只有 r:id
  const relEntry = dir.files.find((f) => f.path === 'word/_rels/document.xml.rels');
  const linkTargets = new Map<string, string>();
  if (relEntry) {
    const $rel = cheerio.load((await relEntry.buffer()).toString('utf8'), { xmlMode: true });
    $rel('Relationship').each((_i, el) => {
      const id = $rel(el).attr('Id');
      const target = $rel(el).attr('Target');
      if (id && target && ($rel(el).attr('Type') || '').includes('/hyperlink')) linkTargets.set(id, target);
    });
  }

  const nodeName = (n: unknown): string => (n as { name?: string })?.name || '';
  const $as = (n: unknown) => $(n as never);
  const textOf = (n: unknown): string => {
    let out = '';
    $as(n).find('w\\:t, w\\:tab, w\\:br').each((_i, el) => {
      const name = nodeName(el);
      if (name === 'w:tab') out += '\t';
      else if (name === 'w:br') out += ' ';
      else out += $(el).text();
    });
    return out;
  };

  const paragraphToMarkdown = (p: unknown): string => {
    const $p = $as(p);
    const style = $p.find('w\\:pStyle').first().attr('w:val') || '';
    const headingMatch = style.match(/^heading\s*([1-6])$/i) || style.match(/^标题\s*([1-6])$/) || style.match(/^([1-6])$/);
    let prefix = '';
    if (headingMatch) prefix = '#'.repeat(Number(headingMatch[1])) + ' ';
    else {
      // textutil 生成的 docx 没有 pStyle，只用大字号 + 粗体表示标题
      const sz = Number($p.find('w\\:sz').first().attr('w:val') || 0);
      if (sz >= 40) prefix = '# ';
      else if (sz >= 30) prefix = '## ';
      else if (sz >= 26) prefix = '### ';
    }
    let text = '';
    const hasNumPr = $p.find('w\\:numPr').length > 0;
    // 只遍历直接子节点，hyperlink 里的 run 才不会被重复算一遍
    const children = $p.children('w\\:r, w\\:hyperlink').toArray();
    const nodes = children.length ? children : $p.find('w\\:r').toArray();
    for (const node of nodes) {
      const $node = $(node);
      if (nodeName(node) === 'w:hyperlink') {
        const label = textOf(node).trim();
        const url = linkTargets.get($node.attr('r:id') || '') || '';
        text += url ? `[${label || url}](${url})` : label;
        continue;
      }
      const raw = textOf(node);
      if (!raw) continue;
      const bold = $node.find('w\\:b').length > 0;
      const italic = $node.find('w\\:i').length > 0;
      let piece = raw;
      if (bold && piece.trim()) piece = `**${piece.trim()}**`;
      if (italic && piece.trim()) piece = `*${piece.trim()}*`;
      text += piece;
    }
    const hasImage = $p.find('w\\:drawing, w\\:pict').length > 0;
    if (!text.trim() && !hasImage) return '';
    if (hasImage) {
      warnings.push('Word 中的图片没有导入为 Markdown 图片（文字已保留）');
      text += '[图片]';
    }
    // textutil 把列表写成「tab + • + tab + 文本」的普通段落
    const bullet = text.match(/^\s*[•·]\s*(?:\t\s*)?(.+)$/);
    const numbered = text.match(/^\s*(\d+)[.)]\s*(?:\t\s*)?(.+)$/);
    if (!prefix && bullet) text = `- ${bullet[1].trim()}`;
    else if (!prefix && numbered) text = `${numbered[1]}. ${numbered[2].trim()}`;
    else if (!prefix && hasNumPr) text = `- ${text.trim()}`;
    else text = prefix + text.trim();
    return text;
  };

  // 块之间要空一行，否则 GFM 表格/列表重新解析时会被当成上一段的延续
  const groups: string[][] = [];
  let pendingLines: string[] = [];
  const flush = () => {
    if (pendingLines.length) { groups.push(pendingLines); pendingLines = []; }
  };
  body.children().each((_i, child) => {
    const name = nodeName(child);
    if (name === 'w:p') {
      const md = paragraphToMarkdown(child);
      if (!md) return;
      if (/^(?:[-*]|\d+\.)\s/.test(md)) pendingLines.push(md);
      else { flush(); groups.push([md]); }
    } else if (name === 'w:tbl') {
      flush();
      const rows: string[][] = [];
      $(child).children('w\\:tr').each((_j, tr) => {
        const cells: string[] = [];
        $(tr).children('w\\:tc').each((_k, tc) => {
          cells.push($(tc).find('w\\:p').toArray().map((p) => paragraphToMarkdown(p)).join(' ').replace(/\|/g, '\\|').trim());
        });
        rows.push(cells);
      });
      if (rows.length) {
        const cols = Math.max(...rows.map((r) => r.length));
        const line = (cells: string[]) => `| ${Array.from({ length: cols }, (_x, i) => cells[i] || '').join(' | ')} |`;
        // Word 表头默认带粗体；GFM 表格的 `---` 分隔行已经表示表头，不必再写 **xxx**
        const header = rows[0].map((c) => c.replace(/\*\*(.+?)\*\*/g, '$1'));
        groups.push([
          line(header),
          `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`,
          ...rows.slice(1).map(line),
        ]);
      }
    }
  });
  flush();

  const markdown = groups.map((g) => g.join('\n')).join('\n\n').trim() + '\n';
  if (!markdown.trim()) warnings.push('这个 Word 文件没有可提取的文字内容');
  return { markdown, warnings };
}

/** 老 .doc 是 CDF 二进制，本机只能靠 macOS 自带 textutil 降级成纯文本 */
export async function legacyDocToMarkdown(buffer: Buffer): Promise<WordConvertResult> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sd-doc-import-'));
  const file = path.join(tmpDir, `${randomUUID()}.doc`);
  try {
    await fs.writeFile(file, buffer);
    let stdout: string;
    try {
      const result = await execFileAsync('/usr/bin/textutil', ['-convert', 'txt', '-stdout', file], {
        encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 20_000,
      });
      stdout = result.stdout;
    } catch (err) {
      throw new Error(`本机 textutil 无法读取这个 .doc（${(err as Error).message}）；请用 Word 另存为 .docx 后导入`);
    }
    const text = stdout.replace(/\r\n/g, '\n').trim();
    if (!text) throw new Error('这个 .doc 里没读到文字');
    return {
      markdown: `${text}\n`,
      warnings: ['老 .doc 是二进制格式，只能提取纯文本，标题/表格/图片格式已丢失；建议用 Word 另存为 .docx 再导入'],
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function wordToMarkdown(buffer: Buffer, ext: 'doc' | 'docx'): Promise<WordConvertResult> {
  if (!buffer.length) throw new Error('文件内容为空');
  // docx 是 zip，用魔数挡掉明显不是 Word 的文件
  if (ext === 'docx' && buffer.subarray(0, 2).toString('binary') !== 'PK') {
    throw new Error('这不是有效的 .docx 文件（缺少 zip 文件头）');
  }
  return ext === 'docx' ? docxToMarkdown(buffer) : legacyDocToMarkdown(buffer);
}
