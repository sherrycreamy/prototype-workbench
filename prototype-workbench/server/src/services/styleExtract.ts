import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** cheerio 解析器体积不小，惰性加载，别在启动时付这笔开销 */
let cheerioModule: typeof import('cheerio') | null = null;
function cheerio(): typeof import('cheerio') {
  cheerioModule ??= require('cheerio') as typeof import('cheerio');
  return cheerioModule;
}
import postcss from 'postcss';
import type { TypographyItem } from '@workbench/shared';

export interface ExtractedStyle {
  colors: string[];
  typography: TypographyItem[];
  radius: number[];
  spacing: number[];
}

function normalizeColor(c: string): string | null {
  const v = c.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v) || /^#[0-9a-f]{3}$/.test(v)) return v;
  const rgb = v.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgb) {
    const hex = rgb.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
    return `#${hex}`;
  }
  return null;
}

function numericValues(decl: string, unit: string | null): number[] {
  const re = unit ? new RegExp(`(-?\\d+(?:\\.\\d+)?)${unit}\\b`, 'g') : /(-?\d+(?:\.\d+)?)/g;
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(decl))) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 0 && n <= 200) out.push(n);
  }
  return out;
}

/** 从 HTML + CSS 提取颜色、字号、圆角、间距。结果稳定：同输入同输出 */
export function extractStyleFromHtml(html: string): ExtractedStyle {
  const $ = cheerio().load(html);
  const colorCount = new Map<string, number>();
  const sizes = new Set<number>();
  const weights = new Set<number>();
  const radii = new Set<number>();
  const spacings = new Set<number>();
  const samples = new Map<number, string>();

  // 接收 "prop: value" 形式的声明，先拆出属性名和值
  const collect = (declaration: string) => {
    const colon = declaration.indexOf(':');
    if (colon < 0) return;
    const prop = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    const color = normalizeColor(value);
    if (color && !['#ffffff', '#000000'].includes(color)) {
      colorCount.set(color, (colorCount.get(color) || 0) + 1);
    }
    for (const n of numericValues(value, 'px')) {
      if (prop === 'font-size') sizes.add(n);
      if (prop === 'border-radius') radii.add(n);
      if (/^(margin|padding|gap)/.test(prop) && n > 0) spacings.add(n);
    }
    if (prop === 'font-weight') {
      const fw = value.match(/(\d+)/);
      if (fw) weights.add(Number(fw[1]));
    }
  };

  $('style').each((_i, el) => {
    const css = $(el).html() || '';
    try {
      postcss.parse(css).walkDecls((decl) => collect(`${decl.prop}: ${decl.value}`));
    } catch {
      // CSS 语法错误时退化为正则扫描
      css.split(';').forEach(collect);
    }
  });
  $('[style]').each((_i, el) => {
    ($(el).attr('style') || '').split(';').forEach(collect);
  });
  $('*').each((_i, el) => {
    const text = ($(el).text() || '').trim().slice(0, 12);
    const style = ($(el).attr('style') || '').toLowerCase();
    const sizeMatch = style.match(/font-size:\s*(\d+)px/);
    if (sizeMatch && text && !samples.has(Number(sizeMatch[1]))) samples.set(Number(sizeMatch[1]), text);
  });

  const colors = [...colorCount.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([c]) => c);
  const sizeList = [...sizes].sort((a, b) => a - b).slice(0, 6);
  const typography: TypographyItem[] = sizeList.map((size) => ({
    size,
    weight: weights.has(700) ? 700 : weights.has(500) ? 500 : 400,
    sample: samples.get(size) || `示例文字 ${size}px`,
  }));

  return {
    colors: colors.length ? colors : ['#141414', '#6b6b6b', '#e6e6e6'],
    typography: typography.length ? typography : [
      { size: 24, weight: 700, sample: '标题文字' },
      { size: 14, weight: 400, sample: '正文文字' },
    ],
    radius: [...radii].sort((a, b) => a - b).slice(0, 5),
    spacing: [...spacings].sort((a, b) => a - b).slice(0, 6),
  };
}

/** 从主色生成可编辑的默认值（截图提取只自动取主色，其余给默认值） */
export function styleFromColors(colors: string[]): ExtractedStyle {
  return {
    colors: colors.slice(0, 8),
    typography: [
      { size: 24, weight: 700, sample: '标题文字' },
      { size: 16, weight: 500, sample: '小标题' },
      { size: 14, weight: 400, sample: '正文文字' },
    ],
    radius: [4, 8],
    spacing: [8, 12, 24],
  };
}
