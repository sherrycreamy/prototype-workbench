import { describe, it, expect } from 'vitest';
import { buildPrompt, buildAgentInstruction, type PromptInput } from '../src/prompt.js';

const base: PromptInput = {
  projectName: '登录改版',
  projectPath: '/Users/me/SpaceDesignLocal/projects/p1',
  designMdPath: '/Users/me/SpaceDesignLocal/projects/p1/DESIGN.md',
  tokensPath: '/Users/me/SpaceDesignLocal/projects/p1/dom-tokens.json',
  pages: [
    {
      id: 'pg1',
      name: '登录页',
      version: 2,
      absolutePath: '/Users/me/SpaceDesignLocal/projects/p1/prototypes/pg1/index.html',
    },
  ],
  styles: [
    {
      name: '克制蓝',
      colors: ['#1d5fbf', '#141414'],
      typography: [{ size: 16, weight: 500, sample: '正文' }],
      radius: [6, 8],
      spacing: [12, 24],
    },
  ],
  requirement: '把登录按钮改成主色填充',
};

describe('M0 提示词模板（第一版格式，legacy）', () => {
  const legacy = (input: PromptInput) => buildPrompt({ ...input, mode: 'legacy' });

  it('包含路径、风格字段、需求与硬性约束', () => {
    const text = legacy(base);
    expect(text).toContain('/Users/me/SpaceDesignLocal/projects/p1/prototypes/pg1/index.html');
    expect(text).toContain('#1d5fbf');
    expect(text).toContain('把登录按钮改成主色填充');
    expect(text).toContain('不要改变所在目录结构');
    expect(text).toContain('index.html');
  });

  it('相同输入产生相同输出（快照稳定）', () => {
    expect(legacy(base)).toBe(legacy(base));
  });

  it('空勾选时给出明确占位文字', () => {
    const text = legacy({ ...base, pages: [], styles: [], requirement: '' });
    expect(text).toContain('未勾选原型页面');
    expect(text).toContain('未勾选风格卡');
    expect(text).toContain('未填写具体需求');
  });
});

describe('M5 提示词协议版（默认）', () => {
  it('写明项目根目录、DESIGN.md 与 dom-tokens.json 的绝对路径', () => {
    const text = buildPrompt(base);
    expect(text).toContain('项目根目录：/Users/me/SpaceDesignLocal/projects/p1');
    expect(text).toContain('设计约束（只读）：/Users/me/SpaceDesignLocal/projects/p1/DESIGN.md');
    expect(text).toContain('DOM token（只读）：/Users/me/SpaceDesignLocal/projects/p1/dom-tokens.json');
  });

  it('写明页面绝对路径与页面 ID，便于 Agent 直接调工具', () => {
    const text = buildPrompt(base);
    expect(text).toContain('/projects/p1/prototypes/pg1/index.html');
    expect(text).toContain('页面 ID：pg1');
    expect(text).toContain('页面「登录页」（当前 v2）');
  });

  it('约束条款覆盖省略输出、越界写入与外部依赖', () => {
    const text = buildPrompt(base);
    expect(text).toContain('输出完整 HTML');
    expect(text).toContain('不得新建目录或文件');
    expect(text).toContain('不得引入外部 CSS 框架');
    expect(text).toContain('不联网上传');
  });

  it('按元素列出评论，并要求改完标记已处理', () => {
    const text = buildPrompt({
      ...base,
      comments: [{ pageName: '登录页', selector: 'button.primary', text: '按钮太窄' }],
    });
    expect(text).toContain('## 待处理的元素评论');
    expect(text).toContain('`button.primary`：按钮太窄');
    expect(text).toContain('标记为已处理');
  });

  it('勾选文档时只带标题与摘要，不塞全文', () => {
    const text = buildPrompt({
      ...base,
      docs: [{ title: '登录改版 PRD', summary: '要支持手机号与邮箱两种登录' }],
    });
    expect(text).toContain('## 需求文档摘要');
    expect(text).toContain('「登录改版 PRD」：要支持手机号与邮箱两种登录');
  });

  it('没勾选页面时明确要求不要动文件', () => {
    const text = buildPrompt({ ...base, pages: [], requirement: '给点建议' });
    expect(text).toContain('不要创建或修改任何文件');
  });

  it('协议版同样快照稳定', () => {
    expect(buildPrompt(base)).toBe(buildPrompt(base));
  });
});

describe('M5 「让 Agent 直接做」的一句话', () => {
  it('页面与需求都齐了才算 ready', () => {
    expect(buildAgentInstruction({ projectName: 'X', pages: [], requirement: '改' }).ready).toBe(false);
    expect(
      buildAgentInstruction({
        projectName: 'X',
        pages: [{ name: '首页', version: 1 }],
        requirement: '',
      }).ready,
    ).toBe(false);
    expect(
      buildAgentInstruction({
        projectName: 'X',
        pages: [{ name: '首页', version: 1 }],
        requirement: '把标题放大',
      }).ready,
    ).toBe(true);
  });

  it('句子里包含设计约束路径与改版工具', () => {
    const result = buildAgentInstruction({
      projectName: '登录改版',
      projectPath: '/tmp/p1',
      designMdPath: '/tmp/p1/DESIGN.md',
      pages: [{ id: 'pg1', name: '登录页', version: 3 }],
      requirement: '按钮改成主色',
      commentCount: 2,
    });
    expect(result.text).toContain('《登录页》(v3)');
    expect(result.text).toContain('/tmp/p1/DESIGN.md');
    expect(result.text).toContain('revise_prototype');
    expect(result.text).toContain('2 条待处理评论');
    expect(result.tools.map((t) => t.name)).toEqual([
      'list_projects',
      'get_prototype',
      'revise_prototype',
      'list_comments',
      'resolve_comment',
    ]);
  });
});
