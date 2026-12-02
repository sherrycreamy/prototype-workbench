import { useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Check,
  Copy,
  Eye,
  FileText,
  History,
  Layers,
  Package,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { PrototypePage, StyleCardParsed, PromptSession } from '@workbench/shared';
import { api, apiPost } from '@/lib/api';
import { PathStrip } from '@/components/PathStrip';
import type { McpStatus } from '@/components/McpStatusLight';
import { ContextPackPanel } from './ContextPackPanel';

interface AgentInstruction {
  text: string;
  tools: { name: string; note: string }[];
  ready: boolean;
}

interface PreparedPrompt {
  prompt: string;
  instruction: AgentInstruction;
  paths: { pageId: string; name: string; version: number; absolutePath: string }[];
  files: { projectPath: string; designMdPath: string; tokensPath: string };
  projectName: string;
}

interface PromptContext {
  pages: PrototypePage[];
  styles: StyleCardParsed[];
  docs: { id: string; title: string }[];
  files: { projectPath: string; designMdPath: string; tokensPath: string; designMdExists: boolean };
  projectName: string;
}

type PromptTab = 'copy' | 'agent' | 'pack';

export function PromptsPage() {
  const { projectId = '' } = useParams();
  const [selectedPages, setSelectedPages] = useState<string[]>([]);
  const [selectedStyles, setSelectedStyles] = useState<string[]>([]);
  const [requirement, setRequirement] = useState('');
  const [includeComments, setIncludeComments] = useState(false);
  const [includeDocs, setIncludeDocs] = useState(false);
  const [useLegacy, setUseLegacy] = useState(false);
  const [tab, setTab] = useState<PromptTab>('copy');
  const [copied, setCopied] = useState<'' | 'prompt' | 'instruction'>('');
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [targetPageId, setTargetPageId] = useState('');
  const [writebackHtml, setWritebackHtml] = useState('');
  const [sourcePath, setSourcePath] = useState('');
  const [result, setResult] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  const { data: ctx } = useQuery<PromptContext>({
    queryKey: ['prompt-context', projectId],
    queryFn: () => api(`/api/projects/${projectId}/prompt-context`),
    enabled: !!projectId,
  });

  const { data: mcp } = useQuery<McpStatus>({
    queryKey: ['mcp-status'],
    queryFn: () => api('/api/mcp/status'),
    refetchInterval: 15_000,
  });

  const preview = useMutation<PreparedPrompt, Error, void>({
    mutationFn: () =>
      apiPost(`/api/projects/${projectId}/prompts/preview`, {
        pageIds: selectedPages,
        styleIds: selectedStyles,
        requirement,
        includeComments,
        includeDocs,
        mode: useLegacy ? 'legacy' : 'protocol',
      }),
    onSuccess: (data) => {
      setResult(data.prompt);
      if (!targetPageId && data.paths[0]) setTargetPageId(data.paths[0].pageId);
    },
  });

  const writeback = useMutation<
    { ok: boolean; version?: { version_no: number }; error?: string },
    Error,
    void
  >({
    mutationFn: () =>
      apiPost(`/api/projects/${projectId}/prompts/writeback`, {
        pageId: targetPageId,
        html: writebackHtml || undefined,
        sourcePath: sourcePath || undefined,
      }),
    onSuccess: (data) => {
      if (data.ok) {
        setResult(`回写成功：已生成 v${data.version?.version_no}。可以在原型管理中打开预览。`);
        setWritebackHtml('');
        setSourcePath('');
      } else {
        setResult(`回写失败：${data.error}`);
      }
    },
  });

  const { data: historyData } = useQuery<{ sessions: PromptSession[] }>({
    queryKey: ['prompt-history', projectId],
    queryFn: () => api(`/api/projects/${projectId}/prompts/history`),
    enabled: showHistory,
  });

  const toggle = (list: string[], set: (v: string[]) => void, id: string) => {
    set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const copyText = async (text: string, which: 'prompt' | 'instruction') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      // 两条路径各有一个「已复制」，先清掉上一个计时器，别互相把状态抹掉
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(''), 2000);
    } catch {
      setResult('复制失败，请手动选择文本复制。');
    }
  };

  const pages = ctx?.pages || [];
  const styles = ctx?.styles || [];
  const docs = ctx?.docs || [];
  const selected = pages.filter((p) => selectedPages.includes(p.id));
  // 与「设置 → 接入 Agent」同源：/api/mcp/status 的 connectedCount 来自同一份 agentStates。
  // 注意后端没有 status 字段，只有 state(disabled/active/idle/unconnected)，别再按 status 判断。
  const connectedCount = mcp?.connectedCount ?? 0;
  const agentConnected = !!mcp?.enabled && connectedCount > 0;
  const agentLabel = !mcp
    ? '检测中…'
    : !mcp.enabled
      ? 'MCP 未启用'
      : connectedCount > 0
        ? '已接入'
        : '未接入';
  const agentHint = !mcp?.enabled
    ? 'MCP 已关闭：去「设置 → 接入 Agent」上方的状态灯重新启用，或直接用左边的「复制提示词」走手动路径。'
    : '还没接 Agent：去「设置 → 接入 Agent」接一个，或直接用左边的「复制提示词」走手动路径。';
  const instruction = preview.data?.instruction;
  const canGenerate = selectedPages.length > 0 || selectedStyles.length > 0 || requirement.trim().length > 0;

  const files = useMemo(
    () =>
      ctx?.files ?? {
        projectPath: '',
        designMdPath: '',
        tokensPath: '',
        designMdExists: false,
      },
    [ctx],
  );

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
        <div>
          <h2 style={{ fontSize: 16, fontWeight: 600 }}>提示词工作台</h2>
          <p className="muted" style={{ marginTop: 4, fontSize: 12 }}>
            提示词里写清项目路径、页面路径与 DESIGN.md；接入 Agent 后也可以只说一句让它自己去读。
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => setShowHistory(!showHistory)}>
          <History size={15} /> {showHistory ? '隐藏历史' : '历史记录'}
        </button>
      </div>

      {showHistory && (
        <div className="card" style={{ marginBottom: 20, maxHeight: 200, overflow: 'auto' }}>
          {!historyData?.sessions.length ? (
            <p className="muted">还没有生成过提示词。</p>
          ) : (
            historyData.sessions.map((s) => (
              <div key={s.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--rule)', fontSize: 12 }}>
                <span className="muted">{new Date(s.created_at).toLocaleString('zh-CN')}</span>
                <span style={{ marginLeft: 12 }}>{s.requirement_text.slice(0, 60) || '（无需求说明）'}</span>
              </div>
            ))
          )}
        </div>
      )}

      {pages.length === 0 && styles.length === 0 ? (
        <div className="empty-state" data-testid="empty-prompts">
          <h2>还没有可选的原型和风格</h2>
          <p>先在「原型管理」添加一个页面，或在「风格与素材库」提取一张风格卡。</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
          {/* 第一栏：勾选内容 */}
          <section
            className="card"
            aria-label="勾选内容"
            style={{ display: 'flex', flexDirection: 'column', minHeight: 560 }}
          >
            <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>1. 勾选内容</h3>
            <p className="muted" style={{ fontSize: 12, marginBottom: 12 }}>勾选这次要发给 Agent 的原型与风格。</p>
            <div style={{ flex: 1, overflow: 'auto' }}>
              <p className="muted" style={{ fontSize: 12, marginBottom: 6 }}>原型页面</p>
              {pages.length === 0 ? (
                <p className="muted" style={{ fontSize: 12 }}>暂无页面</p>
              ) : (
                pages.map((p) => (
                  <label
                    key={p.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '7px 0',
                      cursor: 'pointer',
                      fontSize: 14,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedPages.includes(p.id)}
                      onChange={() => toggle(selectedPages, setSelectedPages, p.id)}
                    />
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {p.name}
                    </span>
                    <span className="mono muted">v{p.current_version}</span>
                  </label>
                ))
              )}

              <p className="muted" style={{ fontSize: 12, margin: '16px 0 6px' }}>风格卡</p>
              {styles.length === 0 ? (
                <p className="muted" style={{ fontSize: 12 }}>暂无风格卡</p>
              ) : (
                styles.map((s) => (
                  <label
                    key={s.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '7px 0',
                      cursor: 'pointer',
                      fontSize: 14,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedStyles.includes(s.id)}
                      onChange={() => toggle(selectedStyles, setSelectedStyles, s.id)}
                    />
                    <span style={{ flex: 1 }}>{s.name}</span>
                    <span style={{ display: 'flex', gap: 2 }}>
                      {s.colors.slice(0, 3).map((c, i) => (
                        <span
                          key={i}
                          style={{ width: 12, height: 12, background: c, borderRadius: 2, border: '1px solid var(--border)' }}
                        />
                      ))}
                    </span>
                  </label>
                ))
              )}

              <div style={{ marginTop: 10, borderTop: '1px solid var(--rule)' }}>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '10px 0 4px',
                    cursor: 'pointer',
                    fontSize: 14,
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label="带上待处理评论"
                    checked={includeComments}
                    onChange={(e) => setIncludeComments(e.target.checked)}
                  />
                  <span>带上待处理评论</span>
                  <span className="muted" style={{ fontSize: 11 }}>按元素列进提示词</span>
                </label>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '4px 0 8px',
                    cursor: 'pointer',
                    fontSize: 14,
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label="带上需求文档"
                    checked={includeDocs}
                    onChange={(e) => setIncludeDocs(e.target.checked)}
                    disabled={docs.length === 0}
                  />
                  <span style={{ color: docs.length === 0 ? 'var(--muted)' : 'inherit' }}>带上需求文档摘要</span>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {docs.length === 0 ? '这个项目还没有文档' : `${docs.length} 篇`}
                  </span>
                </label>
              </div>

              <p className="muted" style={{ fontSize: 12, margin: '8px 0 6px' }}>需求说明</p>
              <textarea
                aria-label="需求说明"
                className="input"
                style={{ width: '100%', height: 100, padding: 10, resize: 'vertical' }}
                placeholder="描述这次要让 Agent 做什么修改…"
                value={requirement}
                onChange={(e) => setRequirement(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: 12, width: '100%' }}
              onClick={() => preview.mutate()}
              disabled={preview.isPending || !canGenerate}
            >
              {preview.isPending ? '生成中…' : '生成提示词'} <ArrowRight size={15} />
            </button>
          </section>

          {/* 第二栏：双路径 */}
          <section
            className="card"
            aria-label="提示词预览"
            style={{ display: 'flex', flexDirection: 'column', minHeight: 560 }}
          >
            <div
              role="tablist"
              aria-label="提示词路径"
              style={{
                display: 'flex',
                gap: 4,
                flexWrap: 'wrap',
                rowGap: 2,
                borderBottom: '1px solid var(--border)',
                marginBottom: 12,
              }}
            >
              {[
                { k: 'copy' as const, label: '复制提示词', icon: FileText },
                { k: 'agent' as const, label: '让 Agent 直接做', icon: Sparkles },
                { k: 'pack' as const, label: '导出上下文包', icon: Package },
              ].map((t) => (
                <button
                  key={t.k}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.k}
                  data-testid={`prompt-tab-${t.k}`}
                  className="btn btn-ghost"
                  style={{
                    color: tab === t.k ? 'var(--text)' : 'var(--muted)',
                    borderBottom: tab === t.k ? '2px solid var(--text)' : 'none',
                    borderRadius: 0,
                    height: 32,
                    fontSize: 13,
                    padding: '0 10px',
                  }}
                  onClick={() => setTab(t.k)}
                >
                  <t.icon size={13} /> {t.label}
                </button>
              ))}
            </div>

            {tab === 'copy' ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <h3 style={{ fontSize: 14, fontWeight: 600 }}>完整提示词</h3>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <label
                      className="muted"
                      style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
                      title="第一版的旧文案，想沿用旧格式时勾上"
                    >
                      <input type="checkbox" checked={useLegacy} onChange={(e) => setUseLegacy(e.target.checked)} />
                      旧版格式
                    </label>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ height: 30 }}
                      onClick={() => copyText(result, 'prompt')}
                      disabled={!result}
                    >
                      {copied === 'prompt' ? (
                        <>
                          <Check size={14} /> 已复制
                        </>
                      ) : (
                        <>
                          <Copy size={14} /> 复制
                        </>
                      )}
                    </button>
                  </div>
                </div>
                {!result ? (
                  <div
                    className="empty-state"
                    style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}
                  >
                    <h2>提示词会显示在这里</h2>
                    <p>勾选左侧内容并点击「生成提示词」。</p>
                  </div>
                ) : (
                  <>
                    <pre
                      data-testid="prompt-preview"
                      style={{
                        flex: 1,
                        margin: 0,
                        padding: 14,
                        background: 'var(--raised)',
                        borderRadius: 6,
                        fontSize: 12,
                        lineHeight: 1.6,
                        overflow: 'auto',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        fontFamily: 'var(--font-mono)',
                      }}
                    >
                      {result}
                    </pre>
                    {copied === 'prompt' && (
                      <p className="muted" style={{ marginTop: 8, fontSize: 12 }}>
                        去本机 Agent 粘贴执行；完成后在右侧「回写结果」把 HTML 放回来。
                      </p>
                    )}
                  </>
                )}
              </>
            ) : tab === 'agent' ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <h3 style={{ fontSize: 14, fontWeight: 600 }}>跟 Agent 说一句</h3>
                  <span
                    className="pill"
                    data-testid="agent-connected-pill"
                    title={connectedCount > 0 ? `已接入：${mcp?.connectedAgents.join('、')}` : undefined}
                    style={
                      agentConnected
                        ? { background: 'var(--data-soft)', color: 'var(--data)' }
                        : undefined
                    }
                  >
                    {agentLabel}
                  </span>
                </div>

                {!instruction ? (
                  <div className="empty-state" style={{ flex: 1, display: 'grid', placeItems: 'center' }}>
                    <div>
                      <h2>先点下方「生成提示词」</h2>
                      <p>会用你勾选的页面和需求，拼出一句可以直接粘给 Agent 的话。</p>
                    </div>
                  </div>
                ) : (
                  <>
                    <div
                      data-testid="agent-instruction"
                      style={{
                        background: 'var(--raised)',
                        borderRadius: 6,
                        padding: 12,
                        fontSize: 13,
                        lineHeight: '20px',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {instruction.text}
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      style={{ marginTop: 10, width: '100%', height: 32 }}
                      onClick={() => copyText(instruction.text, 'instruction')}
                      disabled={!instruction.ready}
                    >
                      {copied === 'instruction' ? (
                        <>
                          <Check size={14} /> 已复制这句话
                        </>
                      ) : (
                        <>
                          <Copy size={14} /> 复制这句话
                        </>
                      )}
                    </button>

                    <p className="muted" style={{ fontSize: 12, margin: '16px 0 6px' }}>
                      Agent 会按这个顺序调工具
                    </p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {instruction.tools.map((t) => (
                        <div key={t.name} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                          <Terminal size={12} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                          <code className="mono" style={{ fontSize: 11 }}>{t.name}</code>
                          <span className="muted" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {t.note}
                          </span>
                        </div>
                      ))}
                    </div>

                    {!agentConnected && (
                      <p
                        className="muted"
                        style={{ marginTop: 12, fontSize: 12, display: 'flex', gap: 6, alignItems: 'flex-start' }}
                      >
                        <Layers size={13} style={{ marginTop: 1, flexShrink: 0 }} />
                        {agentHint}
                      </p>
                    )}
                  </>
                )}
              </div>
            ) : (
              <ContextPackPanel projectId={projectId} selectedPages={selectedPages} />
            )}
          </section>

          {/* 第三栏：回写 */}
          <section
            className="card"
            aria-label="回写结果"
            style={{ display: 'flex', flexDirection: 'column', minHeight: 560 }}
          >
            <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>3. 回写结果</h3>
            <p className="muted" style={{ fontSize: 12, marginBottom: 12 }}>
              Agent 产出后，粘贴 HTML 或选择本机文件，生成新版本。
            </p>
            <label className="label" htmlFor="target-page">目标页面</label>
            <select
              id="target-page"
              className="input"
              value={targetPageId}
              onChange={(e) => setTargetPageId(e.target.value)}
            >
              <option value="">请选择页面</option>
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (v{p.current_version})
                </option>
              ))}
            </select>
            <label className="label" style={{ marginTop: 12 }} htmlFor="writeback-html">粘贴 HTML</label>
            <textarea
              id="writeback-html"
              className="input"
              style={{ flex: 1, minHeight: 120, padding: 10, resize: 'vertical' }}
              placeholder="把 Agent 生成的 HTML 粘贴到这里"
              value={writebackHtml}
              onChange={(e) => {
                setWritebackHtml(e.target.value);
                setSourcePath('');
              }}
            />
            <div style={{ margin: '12px 0' }}>
              <p className="muted" style={{ fontSize: 12, marginBottom: 6 }}>或选择数据目录内的文件</p>
              <input
                className="input"
                style={{ width: '100%' }}
                aria-label="本机文件路径"
                placeholder="例如：projects/xxx/prototypes/yyy/index.html"
                value={sourcePath}
                onChange={(e) => {
                  setSourcePath(e.target.value);
                  setWritebackHtml('');
                }}
              />
            </div>
            {selected[0] && (
              <PathStrip path={`${selected[0].name} → index.html（v${selected[0].current_version}）`} label="目标文件" />
            )}
            <button
              type="button"
              className="btn btn-primary"
              style={{ marginTop: 12, width: '100%' }}
              onClick={() => writeback.mutate()}
              disabled={!targetPageId || (!writebackHtml.trim() && !sourcePath.trim()) || writeback.isPending}
            >
              {writeback.isPending ? '回写中…' : '回写并生成新版本'} <Eye size={15} />
            </button>

            {files.projectPath && (
              <div style={{ marginTop: 14, borderTop: '1px solid var(--rule)', paddingTop: 10 }}>
                <p className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Agent 会读这两个只读文件</p>
                <PathStrip path={files.designMdPath} label="DESIGN.md" />
                <div style={{ height: 6 }} />
                <PathStrip path={files.tokensPath} label="dom-tokens.json" />
                {!files.designMdExists && (
                  <p style={{ marginTop: 8, fontSize: 11, color: 'var(--warning)' }}>
                    项目还没有 DESIGN.md，去「风格与素材库」套用一套风格就会生成。
                  </p>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
