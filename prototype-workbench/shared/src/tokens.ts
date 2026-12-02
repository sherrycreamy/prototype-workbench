/**
 * 设计 token 协议：DESIGN.md（人读）与 dom-tokens.json（机读）的唯一真源。
 * 纯函数、无依赖，前后端共用。
 */

export type ColorTokens = Record<string, string>;

export interface TypographyTokens {
  fontFamily: string;
  scale: number[];
  weights: number[];
  lineHeight: { body: number; heading: number };
}

export interface RadiusTokens {
  card: number;
  control: number;
  pill: number;
}

export interface ShadowTokens {
  card: string;
  popover: string;
}

export interface DesignTokens {
  name: string;
  version: number;
  /** 适用场景，一句话 */
  description: string;
  colors: ColorTokens;
  typography: TypographyTokens;
  radius: RadiusTokens;
  space: number[];
  shadow: ShadowTokens;
  /** 必须遵守 */
  rules: string[];
  /** 禁止 */
  forbidden: string[];
}

/** 必须有值的颜色键，其余键允许扩展 */
export const REQUIRED_COLOR_KEYS = ['bg', 'surface', 'text', 'muted', 'border', 'primary', 'accent'] as const;

/** 颜色用途说明，只用于生成 DESIGN.md，不进入 dom-tokens.json */
export const COLOR_USAGE: Record<string, string> = {
  bg: '页面底色',
  surface: '卡片、面板',
  text: '正文',
  muted: '次要文字',
  border: '分隔线、描边',
  primary: '主按钮',
  accent: '只用于当前选中项',
};

export const DEFAULT_TOKENS: DesignTokens = {
  name: '未命名风格',
  version: 1,
  description: '未说明适用范围。',
  colors: {
    bg: '#f7f8fa',
    surface: '#ffffff',
    text: '#141414',
    muted: '#6b7280',
    border: '#e5e7eb',
    primary: '#141414',
    accent: '#1d5fbf',
  },
  typography: {
    fontFamily: '-apple-system, "PingFang SC", sans-serif',
    scale: [12, 14, 16, 20, 28],
    weights: [400, 500, 600],
    lineHeight: { body: 1.6, heading: 1.3 },
  },
  radius: { card: 8, control: 6, pill: 999 },
  space: [4, 8, 12, 16, 24, 32],
  shadow: { card: 'none', popover: '0 8px 24px rgba(0,0,0,.08)' },
  rules: ['新页面必须引用本文件里的 token，不得自造颜色', '不得引入外部 CSS 框架或组件库'],
  forbidden: ['不使用渐变、发光、彩色描边', '不使用超过两档的阴影'],
};

const HEX_RE = /^#[0-9a-f]{6}$/;

function isHex(v: unknown): v is string {
  return typeof v === 'string' && HEX_RE.test(v.toLowerCase());
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function numArray(v: unknown, fallback: number[]): number[] {
  if (!Array.isArray(v)) return [...fallback];
  const out = v.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  return out.length ? out : [...fallback];
}

function strArray(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return [...fallback];
  const out = v.filter((s): s is string => typeof s === 'string' && s.trim() !== '');
  return out.length ? out : [...fallback];
}

/** 入参允许字段级缺省：调用方常常只知道颜色或字号，不该被迫写全 */
export type TokensInput = Partial<Omit<DesignTokens, 'colors' | 'typography' | 'radius' | 'shadow'>> & {
  colors?: Partial<ColorTokens>;
  typography?: Partial<Omit<TypographyTokens, 'lineHeight'>> & {
    lineHeight?: Partial<TypographyTokens['lineHeight']>;
  };
  radius?: Partial<RadiusTokens>;
  shadow?: Partial<ShadowTokens>;
};

/** 用默认值补齐缺失字段；颜色统一小写十六进制 */
export function completeTokens(input: TokensInput = {}): DesignTokens {
  const colors: ColorTokens = { ...DEFAULT_TOKENS.colors };
  for (const [k, v] of Object.entries(input.colors || {})) {
    if (isHex(v)) colors[k] = v.toLowerCase();
  }
  const typo = input.typography || ({} as Partial<TypographyTokens>);
  return {
    name: (input.name || DEFAULT_TOKENS.name).trim() || DEFAULT_TOKENS.name,
    version: num(input.version, 1),
    description: (input.description || DEFAULT_TOKENS.description).trim() || DEFAULT_TOKENS.description,
    colors,
    typography: {
      fontFamily: typo.fontFamily || DEFAULT_TOKENS.typography.fontFamily,
      scale: numArray(typo.scale, DEFAULT_TOKENS.typography.scale).sort((a, b) => a - b),
      weights: numArray(typo.weights, DEFAULT_TOKENS.typography.weights).sort((a, b) => a - b),
      lineHeight: {
        body: num(typo.lineHeight?.body, DEFAULT_TOKENS.typography.lineHeight.body),
        heading: num(typo.lineHeight?.heading, DEFAULT_TOKENS.typography.lineHeight.heading),
      },
    },
    radius: {
      card: num(input.radius?.card, DEFAULT_TOKENS.radius.card),
      control: num(input.radius?.control, DEFAULT_TOKENS.radius.control),
      pill: num(input.radius?.pill, DEFAULT_TOKENS.radius.pill),
    },
    space: numArray(input.space, DEFAULT_TOKENS.space).sort((a, b) => a - b),
    shadow: {
      card: input.shadow?.card ?? DEFAULT_TOKENS.shadow.card,
      popover: input.shadow?.popover ?? DEFAULT_TOKENS.shadow.popover,
    },
    rules: strArray(input.rules, DEFAULT_TOKENS.rules),
    forbidden: strArray(input.forbidden, DEFAULT_TOKENS.forbidden),
  };
}

export interface TokenValidation {
  valid: boolean;
  errors: string[];
}

/** 校验 token 是否符合协议；completeTokens 之后仍不合格的视为硬错误 */
export function validateTokens(tokens: DesignTokens): TokenValidation {
  const errors: string[] = [];
  if (!tokens.name.trim()) errors.push('缺少风格名称');
  for (const key of REQUIRED_COLOR_KEYS) {
    if (!(key in tokens.colors)) errors.push(`缺少颜色 token：${key}`);
    else if (!isHex(tokens.colors[key])) errors.push(`颜色 ${key} 必须是 6 位十六进制`);
  }
  for (const [key, value] of Object.entries(tokens.colors)) {
    if (!isHex(value)) errors.push(`颜色 ${key} 必须是 6 位十六进制`);
  }
  if (tokens.typography.scale.length === 0) errors.push('字号阶梯不能为空');
  if (tokens.typography.scale.some((n) => n <= 0 || n > 200)) errors.push('字号必须在 1–200 之间');
  const asc = [...tokens.typography.scale].sort((a, b) => a - b);
  if (asc.join() !== tokens.typography.scale.join()) errors.push('字号阶梯必须从小到大');
  if (tokens.typography.weights.some((n) => n < 100 || n > 900 || n % 100 !== 0)) {
    errors.push('字重必须是 100–900 的百位整数');
  }
  for (const key of ['body', 'heading'] as const) {
    const v = tokens.typography.lineHeight[key];
    if (!(v >= 1 && v <= 3)) errors.push(`行高 ${key} 必须在 1–3 之间`);
  }
  for (const key of ['card', 'control', 'pill'] as const) {
    const v = tokens.radius[key];
    if (!(v >= 0 && v <= 999)) errors.push(`圆角 ${key} 必须在 0–999 之间`);
  }
  if (tokens.space.length === 0) errors.push('间距阶梯不能为空');
  if (tokens.space.some((n) => n < 0 || n > 200)) errors.push('间距必须在 0–200 之间');
  return { valid: errors.length === 0, errors };
}

/** 生成 DOM token；与 DESIGN.md 一一对应 */
export function tokensToJson(tokens: DesignTokens): string {
  const { name, version, colors, typography, radius, space, shadow } = completeTokens(tokens);
  return JSON.stringify({ name, version, colors, typography, radius, space, shadow }, null, 2) + '\n';
}

/** 解析 dom-tokens.json；解析失败抛错，字段缺失自动补齐 */
export function tokensFromJson(text: string): DesignTokens {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`dom-tokens.json 不是合法 JSON：${(err as Error).message}`);
  }
  if (!raw || typeof raw !== 'object') throw new Error('dom-tokens.json 内容必须是对象');
  return completeTokens(raw as Partial<DesignTokens>);
}

function pxList(list: number[]): string {
  return list.map((n) => `${n}px`).join('，');
}

/** 生成给人读的 DESIGN.md；结构固定，保证可被 markdownToTokens 解析回来 */
export function tokensToMarkdown(input: DesignTokens): string {
  const t = completeTokens(input);
  const colorRows = Object.entries(t.colors)
    .map(([key, value]) => `| \`--color-${key}\` | \`${value}\` | ${COLOR_USAGE[key] || '自定义'} |`)
    .join('\n');
  const shadowCard = t.shadow.card === 'none' ? '常驻卡片不加阴影' : `常驻卡片用 \`${t.shadow.card}\``;
  return `# ${t.name}

## 适用场景
${t.description}

## 颜色

| Token | 值 | 用途 |
| --- | --- | --- |
${colorRows}

## 字体
- 字体族：\`${t.typography.fontFamily}\`
- 字号阶梯：${t.typography.scale.join(' / ')}
- 字重：${t.typography.weights.join(' / ')}
- 行高：正文 ${t.typography.lineHeight.body}，标题 ${t.typography.lineHeight.heading}

## 圆角
- 卡片 ${t.radius.card}px，控件 ${t.radius.control}px，标签 ${t.radius.pill}px

## 间距
- ${t.space.join(' / ')}

## 阴影
- ${shadowCard}；浮层用 \`${t.shadow.popover}\`

## 必须遵守
${t.rules.map((r) => `- ${r}`).join('\n')}

## 禁止
${t.forbidden.map((r) => `- ${r}`).join('\n')}
`;
}

function sectionText(md: string, heading: string): string {
  const re = new RegExp(`##\\s*${heading}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`);
  const m = md.match(re);
  return m ? m[1].trim() : '';
}

function listItems(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').trim())
    .filter(Boolean);
}

function nums(text: string): number[] {
  return (text.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter((n) => Number.isFinite(n));
}

export interface ParsedDesignMarkdown {
  tokens: DesignTokens;
  warnings: string[];
}

/** 解析 DESIGN.md。宽松读取，缺项用默认值补齐并记 warning */
export function markdownToTokens(md: string): ParsedDesignMarkdown {
  const warnings: string[] = [];
  const partial: Partial<DesignTokens> = {};

  const title = md.match(/^\s*#\s+(.+)$/m);
  if (title) partial.name = title[1].trim();
  else warnings.push('缺少一级标题，风格名使用默认值');

  const desc = sectionText(md, '适用场景');
  if (desc) partial.description = desc;
  else warnings.push('缺少「适用场景」段落');

  const colorSection = sectionText(md, '颜色');
  const colors: ColorTokens = {};
  const rowRe = /\|\s*`?--color-([a-z0-9-]+)`?\s*\|\s*`?(#[0-9a-fA-F]{6})`?\s*\|/g;
  let m: RegExpExecArray | null;
  while ((m = rowRe.exec(colorSection))) colors[m[1]] = m[2].toLowerCase();
  if (Object.keys(colors).length) partial.colors = colors;
  else warnings.push('「颜色」表格里没有解析到 --color-* 行');

  const fontSection = sectionText(md, '字体');
  const fontFamily = fontSection.match(/字体族[：:]\s*`([^`]+)`/);
  const scaleLine = fontSection.match(/字号阶梯[：:]\s*(.+)/);
  const weightLine = fontSection.match(/字重[：:]\s*(.+)/);
  const lh = fontSection.match(/行高[：:]\s*正文\s*([\d.]+)\s*[，,]\s*标题\s*([\d.]+)/);
  partial.typography = {
    fontFamily: fontFamily ? fontFamily[1].trim() : DEFAULT_TOKENS.typography.fontFamily,
    scale: scaleLine ? nums(scaleLine[1]) : [...DEFAULT_TOKENS.typography.scale],
    weights: weightLine ? nums(weightLine[1]) : [...DEFAULT_TOKENS.typography.weights],
    lineHeight: {
      body: lh ? Number(lh[1]) : DEFAULT_TOKENS.typography.lineHeight.body,
      heading: lh ? Number(lh[2]) : DEFAULT_TOKENS.typography.lineHeight.heading,
    },
  };
  if (!fontFamily) warnings.push('缺少「字体族」');
  if (!scaleLine) warnings.push('缺少「字号阶梯」');

  const radiusSection = sectionText(md, '圆角');
  const rc = radiusSection.match(/卡片\s*(\d+)/);
  const rk = radiusSection.match(/控件\s*(\d+)/);
  const rp = radiusSection.match(/标签\s*(\d+)/);
  partial.radius = {
    card: rc ? Number(rc[1]) : DEFAULT_TOKENS.radius.card,
    control: rk ? Number(rk[1]) : DEFAULT_TOKENS.radius.control,
    pill: rp ? Number(rp[1]) : DEFAULT_TOKENS.radius.pill,
  };
  if (!rc && !rk && !rp) warnings.push('缺少「圆角」数值');

  const spaceSection = sectionText(md, '间距');
  if (spaceSection) partial.space = nums(spaceSection.replace(/px/g, ''));
  else warnings.push('缺少「间距」段落');

  const shadowSection = sectionText(md, '阴影');
  const popover = shadowSection.match(/浮层用\s*`([^`]+)`/);
  partial.shadow = {
    card: /不加阴影/.test(shadowSection) ? 'none' : (shadowSection.match(/常驻卡片用\s*`([^`]+)`/)?.[1] ?? 'none'),
    popover: popover ? popover[1].trim() : DEFAULT_TOKENS.shadow.popover,
  };

  const rules = listItems(sectionText(md, '必须遵守'));
  if (rules.length) partial.rules = rules;
  const forbidden = listItems(sectionText(md, '禁止'));
  if (forbidden.length) partial.forbidden = forbidden;

  return { tokens: completeTokens(partial), warnings };
}

/** 供提示词引用的极简摘要，避免把整份 md 塞进提示词 */
export function tokensSummary(t: DesignTokens): string {
  return [
    `风格：${t.name}`,
    `底色 ${t.colors.bg} / 表面 ${t.colors.surface} / 正文 ${t.colors.text} / 强调 ${t.colors.accent}`,
    `字体 ${t.typography.fontFamily}，字号 ${t.typography.scale.join('/')}`,
    `圆角 卡片${t.radius.card} 控件${t.radius.control}，间距 ${pxList(t.space)}`,
  ].join('；');
}
