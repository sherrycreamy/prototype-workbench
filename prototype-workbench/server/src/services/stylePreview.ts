import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { DesignTokens } from '@workbench/shared';

/** 用 token 画一张界面示意，作为风格卡预览图；不依赖浏览器 */

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function stylePreviewSvg(t: DesignTokens, width = 480, height = 300): string {
  const c = t.colors;
  const r = t.radius;
  const pad = t.space[1] ?? 8;
  const sideW = Math.round(width * 0.19);
  const topH = 40;
  const cardY = topH + pad * 2;
  const cardW = Math.round((width - sideW - pad * 3) / 2);
  const cardH = 88;
  const lineH = 10;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="${c.bg}"/>
  <rect width="${sideW}" height="${height}" fill="${c.surface}"/>
  <line x1="${sideW}" y1="0" x2="${sideW}" y2="${height}" stroke="${c.border}" stroke-width="1"/>
  <rect x="0" y="0" width="${width}" height="${topH}" fill="${c.surface}"/>
  <line x1="0" y1="${topH}" x2="${width}" y2="${topH}" stroke="${c.border}" stroke-width="1"/>
  <circle cx="${pad + 6}" cy="${topH / 2}" r="4" fill="${c.accent}"/>
  <rect x="${pad + 18}" y="${topH / 2 - 4}" width="88" height="8" rx="2" fill="${c.text}" opacity="0.75"/>
  <rect x="${width - pad - 72}" y="${topH / 2 - 11}" width="72" height="22" rx="${r.control}" fill="${c.primary}"/>
  <rect x="${width - pad - 62}" y="${topH / 2 - 3}" width="52" height="6" rx="2" fill="${c.surface}" opacity="0.9"/>

  <rect x="${pad}" y="${topH + pad}" width="44" height="7" rx="2" fill="${c.muted}" opacity="0.6"/>
  <rect x="${pad}" y="${topH + pad + 16}" width="${sideW - pad * 2.2}" height="14" rx="${r.control}" fill="${c.accent}" opacity="0.12"/>
  <rect x="${pad}" y="${topH + pad + 38}" width="${sideW - pad * 2.6}" height="9" rx="2" fill="${c.muted}" opacity="0.35"/>
  <rect x="${pad}" y="${topH + pad + 56}" width="${sideW - pad * 3.2}" height="9" rx="2" fill="${c.muted}" opacity="0.35"/>
  <rect x="${pad}" y="${topH + pad + 74}" width="${sideW - pad * 2.4}" height="9" rx="2" fill="${c.muted}" opacity="0.35"/>

  <rect x="${sideW + pad}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${r.card}" fill="${c.surface}" stroke="${c.border}"/>
  <rect x="${sideW + pad * 2}" y="${cardY + pad * 1.5}" width="${Math.round(cardW * 0.45)}" height="${lineH}" rx="2" fill="${c.text}" opacity="0.8"/>
  <rect x="${sideW + pad * 2}" y="${cardY + pad * 1.5 + 20}" width="${Math.round(cardW * 0.7)}" height="7" rx="2" fill="${c.muted}" opacity="0.45"/>
  <rect x="${sideW + pad * 2}" y="${cardY + pad * 1.5 + 34}" width="${Math.round(cardW * 0.6)}" height="7" rx="2" fill="${c.muted}" opacity="0.45"/>
  <rect x="${sideW + pad * 2}" y="${cardY + cardH - pad * 2.5}" width="56" height="20" rx="${r.control}" fill="${c.accent}"/>

  <rect x="${sideW + pad * 2 + cardW}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${r.card}" fill="${c.surface}" stroke="${c.border}"/>
  <rect x="${sideW + pad * 3 + cardW}" y="${cardY + pad * 1.5}" width="${Math.round(cardW * 0.38)}" height="${lineH}" rx="2" fill="${c.text}" opacity="0.8"/>
  <rect x="${sideW + pad * 3 + cardW}" y="${cardY + pad * 1.5 + 20}" width="${Math.round(cardW * 0.62)}" height="7" rx="2" fill="${c.muted}" opacity="0.45"/>
  <rect x="${sideW + pad * 3 + cardW}" y="${cardY + pad * 1.5 + 34}" width="${Math.round(cardW * 0.5)}" height="7" rx="2" fill="${c.muted}" opacity="0.45"/>
  <rect x="${sideW + pad * 3 + cardW}" y="${cardY + cardH - pad * 2.5}" width="56" height="20" rx="${r.control}" fill="${c.bg}" stroke="${c.border}"/>

  <rect x="${sideW + pad}" y="${cardY + cardH + pad}" width="${cardW * 2 + pad}" height="${height - cardY - cardH - pad * 2}" rx="${r.card}" fill="${c.surface}" stroke="${c.border}"/>
  <rect x="${sideW + pad * 2}" y="${cardY + cardH + pad * 2}" width="120" height="8" rx="2" fill="${c.muted}" opacity="0.4"/>
  <rect x="${sideW + pad * 2}" y="${cardY + cardH + pad * 2 + 18}" width="${cardW * 1.6}" height="6" rx="2" fill="${c.muted}" opacity="0.25"/>
  <rect x="${sideW + pad * 2}" y="${cardY + cardH + pad * 2 + 32}" width="${cardW * 1.3}" height="6" rx="2" fill="${c.muted}" opacity="0.25"/>
  <text x="${pad}" y="${height - 12}" font-family="${esc(t.typography.fontFamily.split(',')[0].replace(/"/g, ''))}" font-size="10" fill="${c.muted}">${esc(t.name)}</text>
</svg>
`;
}

/** 同一进程内缓存已渲染的预览图，避免每次初始化都重新光栅化 */
const previewCache = new Map<string, Buffer>();

/** 生成 preview.png；已存在则跳过。失败不抛出，预览图属可选资源 */
export async function ensurePreviewPng(tokens: DesignTokens, file: string): Promise<boolean> {
  if (fs.existsSync(file)) return true;
  const key = JSON.stringify(tokens);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let png = previewCache.get(key);
    if (!png) {
      png = await sharp(Buffer.from(stylePreviewSvg(tokens)))
        .png({ compressionLevel: 3, palette: true })
        .toBuffer();
      previewCache.set(key, png);
    }
    fs.writeFileSync(file, png);
    return true;
  } catch {
    return false;
  }
}
