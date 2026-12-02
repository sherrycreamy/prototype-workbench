/**
 * 元素选择器工具。
 * 预览页里的注入脚本会按同一套规则生成选择器（浏览器侧内联一份实现），
 * 服务端只用这里做校验与规范化，避免两边格式漂移。
 */

export interface SelectorPart {
  tag: string;
  id?: string | null;
  testId?: string | null;
  classes?: string[] | null;
  /** 同标签同级中的序号，从 1 开始；省略表示同级唯一 */
  index?: number | null;
}

const IDENT_RE = /^[A-Za-z0-9_-]+$/;
const MAX_SELECTOR_LENGTH = 400;

/** 只允许简单标识符，避免把任意字符串拼进选择器 */
export function escapeIdent(value: string): string {
  if (IDENT_RE.test(value)) return value;
  return value.replace(/[^A-Za-z0-9_-]/g, (ch) => `\\${ch}`);
}

function partToSelector(part: SelectorPart): string {
  if (part.id && IDENT_RE.test(part.id)) return `#${part.id}`;
  let s = part.tag.toLowerCase();
  if (part.testId && IDENT_RE.test(part.testId)) s += `[data-testid="${part.testId}"]`;
  const classes = (part.classes || []).filter((c) => IDENT_RE.test(c)).slice(0, 2);
  if (classes.length) s += classes.map((c) => `.${c}`).join('');
  if (part.index && part.index > 0) s += `:nth-of-type(${part.index})`;
  return s;
}

/** 从根到目标拼选择器；命中 id 时直接以 id 结尾，最短且稳定 */
export function buildSelector(parts: SelectorPart[]): string {
  if (!parts.length) return '';
  for (let i = parts.length - 1; i >= 0; i--) {
    const id = parts[i].id;
    if (id && IDENT_RE.test(id)) {
      return `#${id}`;
    }
  }
  return parts.map(partToSelector).join(' > ');
}

/** 校验选择器能否安全用于 querySelector 与高亮；不接受伪元素、属性注入与超长串 */
export function isValidSelector(selector: string): boolean {
  const s = selector.trim();
  if (!s || s.length > MAX_SELECTOR_LENGTH) return false;
  // 注意：">" 是合法的子代组合符，不能一并禁掉
  if (/[`{}<]/.test(s)) return false;
  if (/::/.test(s)) return false;
  if (s.includes('\\')) return false;
  return /^[#.\w\s>:[\]="'()-]+$/.test(s);
}

/** 规范化：压缩空白，去掉首尾的组合符 */
export function normalizeSelector(selector: string): string {
  return selector
    .replace(/\s*>\s*/g, ' > ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s>]+|[\s>]+$/g, '')
    .trim();
}
