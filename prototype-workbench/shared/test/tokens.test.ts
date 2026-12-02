import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TOKENS,
  completeTokens,
  markdownToTokens,
  tokensToJson,
  tokensToMarkdown,
  tokensFromJson,
  validateTokens,
  type DesignTokens,
} from '../src/tokens.js';
import { buildSelector, isValidSelector, normalizeSelector } from '../src/selector.js';

describe('token 协议', () => {
  it('默认 token 通过校验', () => {
    const result = validateTokens(completeTokens(DEFAULT_TOKENS));
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('DESIGN.md 与 token 往返一致', () => {
    const source: DesignTokens = completeTokens({
      name: '测试风格',
      description: '用于单元测试的风格。',
      colors: { bg: '#f0f0f0', surface: '#ffffff', text: '#101010', muted: '#777777', border: '#dddddd', primary: '#101010', accent: '#3366ff' },
      typography: { fontFamily: 'Inter, sans-serif', scale: [12, 14, 18, 24], weights: [400, 600], lineHeight: { body: 1.7, heading: 1.25 } },
      radius: { card: 10, control: 6, pill: 999 },
      space: [4, 8, 16, 24],
      shadow: { card: 'none', popover: '0 8px 24px rgba(0,0,0,.1)' },
      rules: ['只用列出的颜色'],
      forbidden: ['不用渐变'],
    });

    const parsed = markdownToTokens(tokensToMarkdown(source));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.tokens).toEqual(source);
  });

  it('dom-tokens.json 往返一致，缺字段自动补齐', () => {
    const partial = { name: '半套', colors: { bg: '#ffffff' } };
    const tokens = completeTokens(partial);
    expect(tokens.colors.text).toBe(DEFAULT_TOKENS.colors.text);
    expect(tokens.typography.scale.length).toBeGreaterThan(0);

    const back = tokensFromJson(tokensToJson(tokens));
    expect(back).toEqual(tokens);
  });

  it('非法颜色被丢弃并回落默认值', () => {
    const tokens = completeTokens({ colors: { bg: 'rgb(1,2,3)', text: '#GGGGGG', accent: '#123456' } });
    expect(tokens.colors.bg).toBe(DEFAULT_TOKENS.colors.bg);
    expect(tokens.colors.text).toBe(DEFAULT_TOKENS.colors.text);
    expect(tokens.colors.accent).toBe('#123456');
  });

  it('校验能识别字号乱序、圆角越界、行高异常', () => {
    const bad = completeTokens({ name: 'x' });
    bad.typography.scale = [24, 12];
    bad.radius.card = 2000;
    bad.typography.lineHeight.body = 5;
    const result = validateTokens(bad);
    expect(result.valid).toBe(false);
    expect(result.errors.join()).toContain('字号阶梯必须从小到大');
    expect(result.errors.join()).toContain('圆角');
    expect(result.errors.join()).toContain('行高');
  });

  it('DESIGN.md 缺段时给出 warning 但仍有可用 token', () => {
    const parsed = markdownToTokens('# 只有标题');
    expect(parsed.warnings.length).toBeGreaterThan(0);
    expect(parsed.tokens.name).toBe('只有标题');
    expect(parsed.tokens.colors.bg).toBe(DEFAULT_TOKENS.colors.bg);
  });
});

describe('选择器工具', () => {
  it('有 id 时直接返回 id', () => {
    expect(buildSelector([{ tag: 'body' }, { tag: 'button', id: 'submit' }])).toBe('#submit');
  });

  it('无 id 时拼标签、data-testid、class 与同级序号', () => {
    const selector = buildSelector([
      { tag: 'main' },
      { tag: 'div', classes: ['card'], index: 2 },
      { tag: 'button', testId: 'primary', classes: ['btn', 'btn-main', 'extra'] },
    ]);
    expect(selector).toBe('main > div.card:nth-of-type(2) > button[data-testid="primary"].btn.btn-main');
  });

  it('拒绝伪元素、反引号与超长选择器', () => {
    expect(isValidSelector('div::before')).toBe(false);
    expect(isValidSelector('div`x')).toBe(false);
    expect(isValidSelector('a'.repeat(500))).toBe(false);
    expect(isValidSelector('main > div.card:nth-of-type(2)')).toBe(true);
  });

  it('规范化压缩空白与多余组合符', () => {
    expect(normalizeSelector('  main   >   div  ')).toBe('main > div');
  });
});
