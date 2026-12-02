/** 提示词拼装模板：第二版核心算法之一，前后端共用 */

export interface PromptPageInput {
  name: string;
  /** 页面 ID，让 Agent 能直接调工具 */
  id?: string;
  version: number;
  absolutePath: string;
}

export interface PromptStyleInput {
  name: string;
  colors: string[];
  typography: { size: number; weight: number; sample: string }[];
  radius: number[];
  spacing: number[];
}

/** 带进提示词的元素评论：选择器 + 原文，Agent 照着改 */
export interface PromptCommentInput {
  pageName: string;
  selector: string;
  text: string;
}

/** 带进提示词的需求文档摘要：只放标题 + 摘要，不塞全文 */
export interface PromptDocInput {
  title: string;
  summary: string;
}

export interface PromptInput {
  projectName: string;
  /** 项目根目录绝对路径：Agent 从这里读写，也是协议的边界 */
  projectPath?: string;
  /** DESIGN.md 绝对路径（只读） */
  designMdPath?: string;
  /** dom-tokens.json 绝对路径（只读） */
  tokensPath?: string;
  pages: PromptPageInput[];
  styles: PromptStyleInput[];
  requirement: string;
  outputFileName?: string;
  platform?: string;
  /** 勾选「带上待处理评论」时才有 */
  comments?: PromptCommentInput[];
  /** 勾选「带上需求文档」时才有 */
  docs?: PromptDocInput[];
  /**
   * protocol（默认，第二版）：协议 + 绝对路径 + 只读文件 + 禁止项
   * legacy（第一版）：保持原文案，供已习惯旧格式时回退
   */
  mode?: 'protocol' | 'legacy';
}

export const DEFAULT_OUTPUT_FILE = 'index.html';

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/* --------------------------- 第一版模板（原样保留） --------------------------- */

function buildLegacyPrompt(input: PromptInput): string {
  const outputFile = input.outputFileName || DEFAULT_OUTPUT_FILE;
  const platform = input.platform || '网页';
  const pageLines = input.pages.length
    ? input.pages
        .map(
          (p, i) =>
            `${i + 1}. 页面「${p.name}」（当前 v${p.version}）\n   绝对路径：${p.absolutePath}\n   请把结果写回该文件，文件名保持 ${outputFile}`,
        )
        .join('\n')
    : '（未勾选原型页面：请仅根据需求给出建议，不要创建文件）';

  const styleBlock = input.styles.length
    ? input.styles
        .map(
          (s, i) =>
            `风格卡 ${i + 1}「${s.name}」\n${json({
              colors: s.colors,
              typography: s.typography,
              radius: s.radius,
              spacing: s.spacing,
            })}`,
        )
        .join('\n\n')
    : '（未勾选风格卡：沿用当前页面的视觉风格）';

  return [
    `# 任务：修改本地 HTML 原型（${platform}）`,
    '',
    `项目：${input.projectName}`,
    '',
    '## 目标文件',
    pageLines,
    '',
    '## 视觉风格要求',
    styleBlock,
    '',
    '## 需求说明',
    input.requirement.trim() || '（未填写具体需求，请保持页面现状）',
    '',
    ...(input.comments && input.comments.length
      ? [
          '## 待处理的元素评论',
          '下面每条都指到具体元素，请一次性全部改掉：',
          ...input.comments.map(
            (c, i) => `${i + 1}. 页面「${c.pageName}」元素 \`${c.selector}\`：${c.text}`,
          ),
          '',
        ]
      : []),
    '## 硬性约束',
    `- 只修改上面列出的目标文件，输出文件名必须是 ${outputFile}，不要新建或改名。`,
    '- 不要改变所在目录结构，不要写入上述路径之外的任何位置。',
    '- 生成的 HTML 应当自包含，样式与脚本内联；如需引用资源，使用相对路径。',
    '- 不要联网上传任何内容，所有产出只写在本地磁盘。',
    '- 保持原有页面的可用交互，除非需求明确要求删除。',
    '',
    '## 完成后',
    '把结果写回目标文件后，回到原型工作台的提示词工作台点击「回写结果」，工具会自动识别为新版本并打开预览。',
    '',
  ].join('\n');
}

/* ----------------------------- 第二版：协议模板 ----------------------------- */

function buildProtocolPrompt(input: PromptInput): string {
  const outputFile = input.outputFileName || DEFAULT_OUTPUT_FILE;
  const platform = input.platform || '网页';
  const projectPath = input.projectPath || '（未提供：请向用户索取项目根目录）';
  const designMdPath = input.designMdPath || `${projectPath}/DESIGN.md`;
  const tokensPath = input.tokensPath || `${projectPath}/dom-tokens.json`;

  const pageLines = input.pages.length
    ? input.pages
        .map((p, i) => {
          const idLine = p.id ? `\n   页面 ID：${p.id}` : '';
          return `${i + 1}. 页面「${p.name}」（当前 v${p.version}）${idLine}\n   绝对路径：${p.absolutePath}\n   输出：改完写回同一路径，文件名保持 ${outputFile}，不要另存为别的名字`;
        })
        .join('\n')
    : '（未勾选原型页面：请只给建议，不要创建或修改任何文件）';

  const styleBlock = input.styles.length
    ? input.styles
        .map(
          (s, i) =>
            `风格卡 ${i + 1}「${s.name}」\n${json({
              colors: s.colors,
              typography: s.typography,
              radius: s.radius,
              spacing: s.spacing,
            })}`,
        )
        .join('\n\n')
    : '（未勾选风格卡：完全按 DESIGN.md 里的 token 走，不要自造视觉值）';

  const docBlock = input.docs && input.docs.length
    ? [
        '## 需求文档摘要',
        ...input.docs.map((d, i) => `${i + 1}. 「${d.title}」：${d.summary || '（无摘要）'}`),
        '',
      ]
    : [];

  return [
    `# 任务：按协议修改本地 HTML 原型（${platform}）`,
    '',
    `项目：${input.projectName}`,
    `项目根目录：${projectPath}`,
    `设计约束（只读）：${designMdPath}`,
    `DOM token（只读）：${tokensPath}`,
    '',
    '## 第一步：先读约束，再动手',
    `先读 ${designMdPath}。颜色、字号、字重、圆角、间距一律取这份文件里的 token；`,
    `需要机读值时读 ${tokensPath}。两者不一致时以 ${designMdPath} 为准。`,
    '',
    '## 目标文件（只能改这些）',
    pageLines,
    '',
    '## 视觉风格',
    styleBlock,
    '',
    ...docBlock,
    '## 需求说明',
    input.requirement.trim() || '（未填写具体需求，请保持页面现状）',
    '',
    ...(input.comments && input.comments.length
      ? [
          '## 待处理的元素评论',
          '下面每条都指到具体元素，请一次性全部改掉；改完后把对应评论标记为已处理：',
          ...input.comments.map(
            (c, i) => `${i + 1}. 页面「${c.pageName}」元素 \`${c.selector}\`：${c.text}`,
          ),
          '',
        ]
      : []),
    '## 必须遵守',
    `- 输出完整 HTML，不要省略、不要用「…」「同上」之类的占位，${outputFile} 里只有一个完整页面。`,
    `- 只改「目标文件」里列出的文件。不得新建目录或文件；不得改 ${designMdPath} 与 ${tokensPath}。`,
    '- 不得引入外部 CSS 框架、CDN 资源或网络字体；需要图标时用内联 SVG 或字符。',
    '- 样式与脚本内联；确实要引用图片时用相对路径，并放在页面同目录的 assets/ 下。',
    '- 不联网上传任何内容，所有产出只写在项目根目录内。',
    '- 保持现有交互可用，除非需求明确要求删除。',
    '',
    '## 完成后',
    `把结果写回目标文件后，回到原型工作台：新版本会被自动识别，旧版本保留，可以并排对比。`,
    '',
  ].join('\n');
}

/**
 * 生成给本机 Agent 的提示词。约定：
 * - 写明项目与页面的绝对路径，以及只读文件的路径
 * - 写明风格卡的结构化字段
 * - 明确禁止改动目录结构、禁止联网上传、禁止省略输出
 * - 快照稳定：相同输入必须产生相同输出
 */
export function buildPrompt(input: PromptInput): string {
  return input.mode === 'legacy' ? buildLegacyPrompt(input) : buildProtocolPrompt(input);
}

/* -------------------------- 「让 Agent 直接做」的一句话 -------------------------- */

export interface AgentInstructionInput {
  projectName: string;
  projectPath?: string;
  designMdPath?: string;
  pages: { id?: string; name: string; version: number }[];
  requirement: string;
  commentCount?: number;
}

export interface AgentInstruction {
  /** 可以直接粘进 Agent 对话框的一句话 */
  text: string;
  /** 建议 Agent 调用的工具，按顺序 */
  tools: { name: string; note: string }[];
  /** 只有当页面和需求都齐了才能直接下指令 */
  ready: boolean;
}

/**
 * 已接入 Agent 时，不用贴整份提示词，说一句就够——
 * 工具会自己去读 DESIGN.md 和页面，所以这句话只需要说清「改哪个、改成什么样」。
 */
export function buildAgentInstruction(input: AgentInstructionInput): AgentInstruction {
  const req = input.requirement.trim();
  const target = input.pages.length
    ? input.pages.map((p) => `《${p.name}》(v${p.version})`).join('、')
    : '';
  const ready = Boolean(req) && input.pages.length > 0;

  const commentLine =
    input.commentCount && input.commentCount > 0
      ? `顺便把《${input.pages[0]?.name ?? ''}》上那 ${input.commentCount} 条待处理评论一起改掉，改完用 resolve_comment 标记已处理。`
      : '';

  const text = ready
    ? [
        `用原型工作台的工具改「${input.projectName}」${target}：${req}。`,
        `先读 ${input.designMdPath || `${input.projectPath || '项目根目录'}/DESIGN.md`}，所有颜色和字号都取里面的 token，不要自造。`,
        '改完用 revise_prototype 建新版本，别直接覆盖文件。',
        commentLine,
      ]
        .filter(Boolean)
        .join(' ')
    : `先勾选要改的页面并写清需求，这里会生成一句可以直接粘给 Agent 的话。`;

  return {
    text,
    ready,
    tools: [
      { name: 'list_projects', note: '确认是哪个项目' },
      { name: 'get_prototype', note: '读页面当前 HTML 与版本' },
      { name: 'revise_prototype', note: '写回成新版本，旧版保留' },
      { name: 'list_comments', note: '读待处理的元素评论' },
      { name: 'resolve_comment', note: '改完后标记已处理' },
    ],
  };
}
