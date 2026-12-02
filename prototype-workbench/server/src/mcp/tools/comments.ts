import type { ToolDef } from '../types.js';
import { ToolError } from '../types.js';
import { optionalString, requireString } from '../guard.js';
import { getJson, sendJson } from './projects.js';

/** 评论域。Agent 读 open 的评论、改完标 resolved，评论原文来自界面点选元素后留下。 */

interface CommentRow {
  id: string;
  project_id: string;
  page_id: string;
  version_no: number;
  selector: string;
  text: string;
  status: string;
  created_at: string;
  rect_json?: string;
}

const listCommentsTool: ToolDef = {
  name: 'list_comments',
  title: '读取评论',
  description: '读取元素级评论，默认只返回 open 的。可只给 projectId 或 pageId 缩小范围。',
  write: false,
  inputSchema: {
    type: 'object',
    properties: {
      projectId: { type: 'string', description: '项目 ID' },
      pageId: { type: 'string', description: '页面 ID' },
      status: {
        type: 'string',
        description: '状态筛选：open / resolved / stale，默认 open',
        enum: ['open', 'resolved', 'stale', 'deleted', 'all'],
      },
    },
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const projectId = optionalString(args, 'projectId');
    const pageId = optionalString(args, 'pageId');
    if (!projectId && !pageId) throw new ToolError('需要提供 projectId 或 pageId');
    const status = optionalString(args, 'status') ?? 'open';
    const qs = new URLSearchParams();
    if (projectId) qs.set('projectId', projectId);
    if (pageId) qs.set('pageId', pageId);
    qs.set('status', status);
    const data = await getJson<{ comments: CommentRow[] }>(ctx.api, `/api/comments?${qs.toString()}`);
    return {
      total: (data.comments ?? []).length,
      status,
      comments: (data.comments ?? []).map((c) => ({
        id: c.id,
        pageId: c.page_id,
        projectId: c.project_id,
        version: c.version_no,
        selector: c.selector,
        text: c.text,
        status: c.status,
        createdAt: c.created_at,
      })),
      hint: '改完对应位置后用 resolve_comment 标记，界面上会自动消失并留历史',
    };
  },
};

const resolveCommentTool: ToolDef = {
  name: 'resolve_comment',
  title: '标记评论已处理',
  description: '把一条评论标记为已解决，可附带改为「在哪个版本解决的」。',
  write: true,
  inputSchema: {
    type: 'object',
    properties: {
      commentId: { type: 'string', description: '评论 ID' },
      resolvedVersion: { type: 'number', description: '在哪个版本解决的，可选' },
      resolvedBy: { type: 'string', description: '谁解决的，例如 agent 名称，可选' },
    },
    required: ['commentId'],
    additionalProperties: false,
  },
  async handler(args, ctx) {
    const commentId = requireString(args, 'commentId', 'commentId');
    const payload: Record<string, unknown> = { status: 'resolved' };
    if (typeof args.resolvedVersion === 'number') payload.resolved_version = args.resolvedVersion;
    if (typeof args.resolvedBy === 'string') payload.resolved_by = args.resolvedBy;
    else payload.resolved_by = 'mcp';
    const updated = await sendJson<CommentRow>(ctx.api, 'PATCH', `/api/comments/${commentId}`, payload);
    return { ok: true, commentId: updated.id, status: updated.status };
  },
};

export const commentTools: ToolDef[] = [listCommentsTool, resolveCommentTool];
