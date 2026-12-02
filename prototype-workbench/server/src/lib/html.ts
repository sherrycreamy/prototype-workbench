/** HTML 校验与本地资源引用重写。只做字符串级替换，保持原 HTML 结构不变。 */

export const MAX_HTML_BYTES = 10 * 1024 * 1024;

export interface HtmlCheck {
  valid: boolean;
  error?: string;
}

export function validateHtml(html: string): HtmlCheck {
  if (typeof html !== 'string' || !html.trim()) return { valid: false, error: 'HTML 内容为空' };
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
    return { valid: false, error: 'HTML 超过 10MB 限制，请拆分页面或压缩资源' };
  }
  const lower = html.toLowerCase();
  if (!lower.includes('<html')) return { valid: false, error: '缺少 <html> 标签，不是完整页面' };
  if (!lower.includes('</html>')) return { valid: false, error: '缺少 </html> 闭合标签，页面不完整' };
  return { valid: true };
}

/** 判断引用是否为「需要一并收进 assets 的本机相对资源」 */
export function isLocalRef(raw: string): boolean {
  const v = raw.trim();
  if (!v) return false;
  if (/^(https?:)?\/\//i.test(v)) return false;
  if (/^(data:|blob:|mailto:|tel:|javascript:|about:|#)/i.test(v)) return false;
  if (v.startsWith('/')) return false; // 站点绝对路径，无法判定本机文件，保持原样
  return true;
}

export function stripQueryAndHash(url: string): string {
  return url.split('#')[0].split('?')[0];
}

export interface RewriteResult {
  html: string;
  found: string[];
}

/**
 * 重写 HTML 内本机资源引用。
 * - src / poster：全量处理
 * - href：只处理样式表与图标，避免把 <a href="detail.html"> 当资源拷走
 * - CSS url(...)：全量处理
 * mapper 返回 null 表示无法处理，保留原引用。
 */
export function rewriteLocalRefs(html: string, mapper: (url: string) => string | null): RewriteResult {
  const found: string[] = [];
  const attrRe = /(\s(?:src|poster)\s*=\s*)("([^"]*)"|'([^']*)')/gi;
  let out = html.replace(attrRe, (whole, prefix: string, quoted: string, dq?: string, sq?: string) => {
    const url = dq ?? sq ?? '';
    if (!isLocalRef(url)) return whole;
    found.push(url);
    const next = mapper(url);
    if (!next) return whole;
    const q = quoted[0];
    return `${prefix}${q}${next}${q}`;
  });

  const hrefRe = /(\shref\s*=\s*)("([^"]*)"|'([^']*)')/gi;
  out = out.replace(hrefRe, (whole, prefix: string, quoted: string, dq?: string, sq?: string) => {
    const url = dq ?? sq ?? '';
    if (!isLocalRef(url)) return whole;
    if (!/\.(css|ico|png|svg|webp|woff2?)$/i.test(stripQueryAndHash(url))) return whole;
    found.push(url);
    const next = mapper(url);
    if (!next) return whole;
    const q = quoted[0];
    return `${prefix}${q}${next}${q}`;
  });

  const cssRe = /url\((\s*['"]?)([^'")]+)(['"]?\s*)\)/gi;
  out = out.replace(cssRe, (whole, pre: string, url: string, post: string) => {
    if (!isLocalRef(url)) return whole;
    found.push(url);
    const next = mapper(url);
    return next ? `url(${pre}${next}${post})` : whole;
  });

  return { html: out, found: [...new Set(found)] };
}
