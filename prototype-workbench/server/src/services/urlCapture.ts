import { completeTokens, type DesignTokens } from '@workbench/shared';
import { extractStyleFromHtml } from './styleExtract.js';

/**
 * 粘一个网址，抓回它的视觉风格。
 * 只读公开页面：限 http/https、8 秒超时、5MB 上限，失败要说清楚下一步该怎么办。
 */

export const CAPTURE_TIMEOUT_MS = 8000;
export const CAPTURE_MAX_BYTES = 5 * 1024 * 1024;

export type CaptureErrorCode = 'invalid-url' | 'timeout' | 'too-large' | 'auth' | 'http' | 'network' | 'empty';

export class UrlCaptureError extends Error {
  readonly code: CaptureErrorCode;
  /** 给用户的下一步建议 */
  readonly hint: string;

  constructor(code: CaptureErrorCode, message: string, hint: string) {
    super(message);
    this.name = 'UrlCaptureError';
    this.code = code;
    this.hint = hint;
  }
}

export interface CaptureOptions {
  timeoutMs?: number;
  maxBytes?: number;
}

export interface CaptureResult {
  tokens: DesignTokens;
  finalUrl: string;
  bytes: number;
  colorCount: number;
}

/* ---------------------------- 颜色推算 ---------------------------- */

function rgbOf(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function saturation(hex: string): number {
  const [r, g, b] = rgbOf(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

function mix(a: string, b: string, t: number): string {
  const ra = rgbOf(a);
  const rb = rgbOf(b);
  const out = ra.map((v, i) => Math.round(v + (rb[i] - v) * t));
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** 把抓到的一堆颜色归到 7 个语义槽位 */
export function tokensFromPalette(colors: string[], name: string, fontFamily?: string): DesignTokens {
  const list = [...new Set(colors.filter((c) => /^#[0-9a-f]{6}$/.test(c.toLowerCase())))];
  if (list.length === 0) list.push('#141414', '#ffffff', '#f2f4f7');

  const byLum = [...list].sort((a, b) => luminance(a) - luminance(b));
  const darkest = byLum[0];
  const lightest = byLum[byLum.length - 1];
  // 主色取饱和度最高的那个；全是灰就退回最深的
  const accent = [...list].sort((a, b) => saturation(b) - saturation(a) || luminance(a) - luminance(b))[0];
  const accentIsColorful = saturation(accent) > 0.25 && luminance(accent) < 0.6;

  const text = luminance(darkest) < 0.5 ? darkest : '#141414';
  const bg = luminance(lightest) > 0.8 ? lightest : mix(lightest, '#ffffff', 0.5);
  const surface = luminance(bg) > 0.97 ? '#ffffff' : mix(bg, '#ffffff', 0.7);
  const border = mix(bg, text, 0.12);
  const muted = mix(text, bg, 0.45);

  return completeTokens({
    name,
    description: `从网页抓取并归一化得到的风格，主色 ${accent}。`,
    colors: {
      bg,
      surface,
      text,
      muted,
      border,
      primary: accentIsColorful ? accent : text,
      accent: accentIsColorful ? accent : '#1d5fbf',
    },
    typography: { fontFamily },
  });
}

function pickFontFamily(html: string): string | undefined {
  // 允许带引号的字体名，例如 font-family:"Noto Serif SC", Georgia, serif
  const m = /font-family\s*:\s*([^;}]+)/i.exec(html);
  if (!m) return undefined;
  const value = m[1].trim().replace(/["']/g, '').replace(/\s+/g, ' ');
  return value.length > 0 && value.length < 120 ? value : undefined;
}

/** 抓取并归一化；网络与体积异常都转成可读错误 */
export async function captureUrl(rawUrl: string, options: CaptureOptions = {}): Promise<CaptureResult> {
  const timeoutMs = options.timeoutMs ?? CAPTURE_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? CAPTURE_MAX_BYTES;

  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new UrlCaptureError('invalid-url', '这不是一个合法的网址', '请填写完整地址，例如 https://example.com');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UrlCaptureError('invalid-url', `只支持 http / https，收到 ${url.protocol}`, '请换成普通网页地址');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'user-agent': 'PrototypeWorkbench/0.2 (+local)',
        accept: 'text/html,application/xhtml+xml',
      },
    });
  } catch (err) {
    const name = (err as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new UrlCaptureError('timeout', `打开网址超过 ${timeoutMs / 1000} 秒没有响应`, '稍后重试，或改用「粘贴 HTML」');
    }
    throw new UrlCaptureError('network', `连不上这个网址：${(err as Error).message}`, '确认网络与地址后重试，或改用「粘贴 HTML」');
  }

  if (res.status === 401 || res.status === 403) {
    throw new UrlCaptureError('auth', `这个网址拒绝了访问（${res.status}）`, '这个页面需要登录，请改用「粘贴 HTML」把页面源码贴进来');
  }
  if (!res.ok) {
    throw new UrlCaptureError('http', `网址返回 ${res.status}`, '换个能公开打开的地址，或改用「粘贴 HTML」');
  }

  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    throw new UrlCaptureError('too-large', `页面体积 ${(declared / 1024 / 1024).toFixed(1)}MB，超过上限`, '这个页面太大，请改用「粘贴 HTML」只贴关键片段');
  }

  let html = '';
  let bytes = 0;
  if (res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: false });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new UrlCaptureError('too-large', '页面体积超过 5MB 上限', '这个页面太大，请改用「粘贴 HTML」只贴关键片段');
      }
      html += decoder.decode(value, { stream: true });
    }
    html += decoder.decode();
  } else {
    html = await res.text();
    bytes = Buffer.byteLength(html);
  }

  if (!html.trim()) {
    throw new UrlCaptureError('empty', '抓到的是空页面', '确认地址指向一个真实页面，或改用「粘贴 HTML」');
  }

  const extracted = extractStyleFromHtml(html);
  const family = pickFontFamily(html);
  const name = url.hostname.replace(/^www\./, '') || '网页风格';
  const tokens = tokensFromPalette(extracted.colors, name, family);
  // 抓到的字号/圆角/间距比默认值更贴近这个页面，能覆盖就覆盖
  if (extracted.typography.length >= 2) tokens.typography.scale = extracted.typography.map((t) => t.size).sort((a, b) => a - b);
  if (extracted.radius.length) {
    tokens.radius.card = extracted.radius[extracted.radius.length - 1];
    tokens.radius.control = extracted.radius[0];
  }
  if (extracted.spacing.length >= 3) tokens.space = extracted.spacing.slice(0, 6).sort((a, b) => a - b);

  return {
    tokens: completeTokens(tokens),
    finalUrl: res.url || url.toString(),
    bytes,
    colorCount: extracted.colors.length,
  };
}
