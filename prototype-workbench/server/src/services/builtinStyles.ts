import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeTokens, tokensToJson, tokensToMarkdown, type DesignTokens } from '@workbench/shared';
import { atomicWrite, safeResolve } from '../lib/fs.js';
import { ensurePreviewPng } from './stylePreview.js';

export interface BuiltinStyle {
  key: string;
  tokens: DesignTokens;
}

const BASE_RULES = ['新页面必须引用本文件里的 token，不得自造颜色', '不得引入外部 CSS 框架或组件库'];
const BASE_FORBIDDEN = ['不使用渐变、发光、彩色描边', '不使用超过两档的阴影'];

function style(key: string, tokens: Partial<DesignTokens>): BuiltinStyle {
  return {
    key,
    tokens: completeTokens({
      ...tokens,
      rules: tokens.rules ?? BASE_RULES,
      forbidden: tokens.forbidden ?? BASE_FORBIDDEN,
    }),
  };
}

const SANS = '-apple-system, "PingFang SC", sans-serif';
const SERIF = 'Georgia, "Songti SC", serif';
const MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';

export const BUILTIN_STYLES: BuiltinStyle[] = [
  style('achromatic-ledger', {
    name: '无彩台账',
    description: '适合长时间沉浸工作的工具型产品：仪表盘、管理台账、内部系统。不适合营销落地页。',
    colors: { bg: '#f2f4f7', surface: '#ffffff', text: '#141414', muted: '#6b7280', border: '#e3e6ea', primary: '#141414', accent: '#1d5fbf' },
    typography: { fontFamily: SANS, scale: [12, 14, 16, 20, 28], weights: [400, 500, 600], lineHeight: { body: 1.6, heading: 1.3 } },
    radius: { card: 8, control: 6, pill: 999 },
    space: [4, 8, 12, 16, 24, 32],
    shadow: { card: 'none', popover: '0 8px 24px rgba(0,0,0,.08)' },
  }),
  style('warm-paper', {
    name: '暖白纸质',
    description: '适合阅读型、内容型产品：笔记、文档、轻量后台。需要长时间阅读正文时优先。',
    colors: { bg: '#faf7f2', surface: '#fffdf9', text: '#2b2622', muted: '#7a7167', border: '#e8e0d4', primary: '#2b2622', accent: '#b4632c' },
    typography: { fontFamily: SERIF, scale: [13, 15, 17, 22, 30], weights: [400, 500, 600], lineHeight: { body: 1.75, heading: 1.35 } },
    radius: { card: 6, control: 4, pill: 999 },
    space: [4, 8, 12, 20, 28, 40],
    shadow: { card: 'none', popover: '0 6px 20px rgba(60,45,30,.10)' },
    forbidden: ['不使用渐变、发光', '不使用纯黑文字', '不使用锐利直角'],
  }),
  style('cool-slate', {
    name: '冷灰专业',
    description: '适合 B 端数据产品：报表、监控、审批流。信息密度高时用它保持冷静。',
    colors: { bg: '#eef1f5', surface: '#ffffff', text: '#1b2430', muted: '#5f6b7a', border: '#d6dde6', primary: '#1b2430', accent: '#2f6fb3' },
    typography: { fontFamily: SANS, scale: [12, 13, 15, 18, 24], weights: [400, 500, 700], lineHeight: { body: 1.55, heading: 1.28 } },
    radius: { card: 6, control: 4, pill: 4 },
    space: [2, 6, 10, 14, 20, 28],
    shadow: { card: '0 1px 2px rgba(18,32,50,.06)', popover: '0 10px 26px rgba(18,32,50,.12)' },
    rules: [...BASE_RULES, '表格与表单必须优先保证可读性，密度高于留白'],
  }),
  style('dark-focus', {
    name: '深色专注',
    description: '适合创作、调试、监控类夜间界面。白天使用需保证环境光不刺眼。',
    colors: { bg: '#0f1115', surface: '#171a20', text: '#e8eaed', muted: '#8b93a1', border: '#262b34', primary: '#e8eaed', accent: '#5b9dff' },
    typography: { fontFamily: SANS, scale: [12, 14, 16, 20, 26], weights: [400, 500, 600], lineHeight: { body: 1.65, heading: 1.3 } },
    radius: { card: 10, control: 8, pill: 999 },
    space: [4, 8, 12, 16, 24, 32],
    shadow: { card: 'none', popover: '0 12px 32px rgba(0,0,0,.5)' },
    forbidden: ['不使用纯黑底 #000', '不使用高饱和大面积色块', '不使用白色描边'],
  }),
  style('big-type', {
    name: '大字报',
    description: '适合发布会、活动页、单点主张的展示型界面。不适合需要密集操作的后台。',
    colors: { bg: '#ffffff', surface: '#f5f5f5', text: '#0a0a0a', muted: '#5a5a5a', border: '#dcdcdc', primary: '#0a0a0a', accent: '#e0402a' },
    typography: { fontFamily: SANS, scale: [14, 18, 24, 36, 56], weights: [500, 700, 900], lineHeight: { body: 1.5, heading: 1.1 } },
    radius: { card: 2, control: 2, pill: 0 },
    space: [8, 16, 24, 40, 64, 96],
    shadow: { card: 'none', popover: '0 6px 18px rgba(0,0,0,.12)' },
    rules: ['标题必须显著大于正文，字号对比至少 2.5 倍', '一屏只表达一个主张'],
    forbidden: ['不使用柔和阴影', '不使用圆润卡片', '不使用超过三种字号'],
  }),
  style('minimal-air', {
    name: '极简留白',
    description: '适合品牌官网、作品集、工具落地页。需要克制表达时用它。',
    colors: { bg: '#ffffff', surface: '#ffffff', text: '#111111', muted: '#8a8a8a', border: '#ececec', primary: '#111111', accent: '#111111' },
    typography: { fontFamily: SANS, scale: [12, 14, 16, 22, 34], weights: [400, 500, 600], lineHeight: { body: 1.7, heading: 1.25 } },
    radius: { card: 4, control: 2, pill: 999 },
    space: [8, 16, 24, 32, 48, 64],
    shadow: { card: 'none', popover: '0 4px 16px rgba(0,0,0,.06)' },
    rules: ['留白优先，宁可少放内容', '不使用强调色，层级只靠字号与间距'],
    forbidden: ['不使用彩色强调', '不使用分割线之外的装饰元素'],
  }),
  style('black-gold', {
    name: '黑金',
    description: '适合会员、金融、私域运营的高价值感界面。不适合日常工具。',
    colors: { bg: '#0d0d0d', surface: '#161616', text: '#f0ece4', muted: '#9a938a', border: '#2a2723', primary: '#c9a227', accent: '#c9a227' },
    typography: { fontFamily: SERIF, scale: [13, 15, 18, 24, 34], weights: [400, 500, 700], lineHeight: { body: 1.65, heading: 1.25 } },
    radius: { card: 2, control: 2, pill: 0 },
    space: [6, 12, 18, 26, 36, 52],
    shadow: { card: 'none', popover: '0 10px 28px rgba(0,0,0,.6)' },
    rules: ['金色只用于主操作与关键数字', '其余一律低饱和中性色'],
    forbidden: ['不使用第二种彩色', '不使用大圆角', '不使用亮色渐变'],
  }),
  style('indigo-violet', {
    name: '靛紫',
    description: '适合 SaaS、协作工具、AI 产品。需要在同类产品中有辨识度时用它。',
    colors: { bg: '#f5f4fb', surface: '#ffffff', text: '#1d1b2e', muted: '#6b6787', border: '#e2dff0', primary: '#4b3fbf', accent: '#7c5cff' },
    typography: { fontFamily: SANS, scale: [12, 14, 16, 20, 28], weights: [400, 500, 600], lineHeight: { body: 1.6, heading: 1.3 } },
    radius: { card: 12, control: 8, pill: 999 },
    space: [4, 8, 12, 16, 24, 32],
    shadow: { card: '0 1px 3px rgba(60,50,140,.08)', popover: '0 12px 30px rgba(60,50,140,.16)' },
    forbidden: ['不使用紫色与橙色混搭', '不使用彩色阴影'],
  }),
  style('warm-clay-serif', {
    name: '暖陶衬线',
    description: '适合生活方式、内容电商、餐饮类界面。需要温度和质感时用它。',
    colors: { bg: '#f7efe9', surface: '#fffaf6', text: '#33251f', muted: '#8a6f63', border: '#e6d5c9', primary: '#8c4a2f', accent: '#b5643c' },
    typography: { fontFamily: SERIF, scale: [13, 15, 17, 21, 30], weights: [400, 500, 600], lineHeight: { body: 1.7, heading: 1.3 } },
    radius: { card: 10, control: 6, pill: 999 },
    space: [4, 10, 16, 24, 32, 44],
    shadow: { card: 'none', popover: '0 8px 22px rgba(90,50,30,.12)' },
    forbidden: ['不使用冷色系强调', '不使用纯白大面积背景'],
  }),
  style('terminal-green', {
    name: '终端绿',
    description: '适合开发者工具、日志、命令行类界面。需要强调「技术感」时用它，不宜用于客户侧页面。',
    colors: { bg: '#0b0f0c', surface: '#10160f', text: '#c9f0cf', muted: '#6f8a74', border: '#1e2a20', primary: '#2fbf5f', accent: '#7fe08a' },
    typography: { fontFamily: MONO, scale: [12, 13, 14, 18, 22], weights: [400, 500, 700], lineHeight: { body: 1.6, heading: 1.3 } },
    radius: { card: 2, control: 2, pill: 0 },
    space: [4, 8, 12, 16, 24, 32],
    shadow: { card: 'none', popover: '0 8px 20px rgba(0,0,0,.55)' },
    rules: ['等宽字体只用于代码与数据，正文保持可读', '状态色只用绿与琥珀两种'],
    forbidden: ['不使用柔和圆角', '不使用图片大图铺底', '不使用多彩图表'],
  }),
  style('editorial-magazine', {
    name: '杂志排版',
    description: '适合长文、专题、研究报告。需要强版面节奏时用它。',
    colors: { bg: '#fbfaf7', surface: '#ffffff', text: '#14130f', muted: '#6d6a60', border: '#e4e0d5', primary: '#14130f', accent: '#9b2c2c' },
    typography: { fontFamily: SERIF, scale: [13, 15, 18, 24, 40], weights: [400, 600, 700], lineHeight: { body: 1.8, heading: 1.2 } },
    radius: { card: 0, control: 0, pill: 0 },
    space: [6, 12, 18, 28, 40, 56],
    shadow: { card: 'none', popover: '0 8px 24px rgba(20,19,15,.12)' },
    rules: ['首行不缩进，段间距大于行距', '引用与图注必须使用更小字号并左对齐'],
    forbidden: ['不使用圆角卡片', '不使用投影装饰', '不使用彩色按钮以外的填充色'],
  }),
  style('soft-round', {
    name: '软圆角',
    description: '适合面向普通消费者的 App 与小程序。需要亲和、低门槛时用它。',
    colors: { bg: '#f4f7fb', surface: '#ffffff', text: '#1a2333', muted: '#6a7688', border: '#e2e9f2', primary: '#2f6df6', accent: '#ff7a45' },
    typography: { fontFamily: SANS, scale: [13, 15, 17, 21, 26], weights: [400, 500, 600], lineHeight: { body: 1.6, heading: 1.3 } },
    radius: { card: 16, control: 12, pill: 999 },
    space: [6, 10, 14, 18, 24, 32],
    shadow: { card: '0 2px 8px rgba(47,109,246,.08)', popover: '0 12px 28px rgba(26,35,51,.14)' },
    rules: ['主按钮必须使用 primary，强调色只用于提醒', '点击区域不小于 44px'],
    forbidden: ['不使用锐利直角', '不使用纯黑白灰的层级'],
  }),
];

export const DEFAULT_STYLE_KEY = 'achromatic-ledger';

export function getBuiltinStyle(key: string): BuiltinStyle | undefined {
  return BUILTIN_STYLES.find((s) => s.key === key);
}

export function defaultProjectTokens(): DesignTokens {
  return completeTokens(getBuiltinStyle(DEFAULT_STYLE_KEY)!.tokens);
}

export function builtinStyleDir(dataDir: string, key: string): string {
  return safeResolve(dataDir, 'builtin-styles', key);
}

/** 随包发布的预览图目录；dev 与 build 后路径都成立（../assets 相对 services） */
function bundledPreviewPath(key: string): string {
  return fileURLToPath(new URL(`../assets/builtin-preview/${key}.png`, import.meta.url));
}

/** 把内置风格卡物化到数据目录；已存在的不覆盖，除非 force */
export async function ensureBuiltinStyles(dataDir: string, force = false): Promise<void> {
  // 预览图优先复制随包发布的 PNG；只有缺失时才回落到实时光栅化
  const fallback: Array<{ tokens: DesignTokens; file: string }> = [];
  for (const item of BUILTIN_STYLES) {
    const dir = builtinStyleDir(dataDir, item.key);
    fs.mkdirSync(dir, { recursive: true });
    const md = path.join(dir, 'DESIGN.md');
    const json = path.join(dir, 'dom-tokens.json');
    const png = path.join(dir, 'preview.png');
    if (force || !fs.existsSync(md)) atomicWrite(md, tokensToMarkdown(item.tokens));
    if (force || !fs.existsSync(json)) atomicWrite(json, tokensToJson(item.tokens));
    if (fs.existsSync(png)) continue;
    const bundled = bundledPreviewPath(item.key);
    if (fs.existsSync(bundled)) {
      fs.copyFileSync(bundled, png);
    } else {
      fallback.push({ tokens: item.tokens, file: png });
    }
  }
  if (fallback.length === 0) return;
  await Promise.all(fallback.map((p) => ensurePreviewPng(p.tokens, p.file)));
}
