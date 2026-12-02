import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LayoutDashboard, Layers, Palette, TerminalSquare, FileText, Settings as SettingsIcon, FolderOpen,
  PanelLeftClose, PanelLeftOpen,
} from 'lucide-react';
import { api } from '@/lib/api';
import { SaveState } from '@/components/SaveState';
import { McpStatusLight } from '@/components/McpStatusLight';
import { useWorkbenchEvents } from '@/lib/events';
import { AgentToast } from '@/components/AgentToast';
import type { Project } from '@workbench/shared';

const navItems = [
  { to: '', label: '总览 / 今日计划', icon: LayoutDashboard, end: true },
  { to: 'styles', label: '风格与素材库', icon: Palette },
  { to: 'prototypes', label: '原型管理', icon: Layers },
  { to: 'prompts', label: '提示词工作台', icon: TerminalSquare },
  { to: 'docs', label: '需求文档', icon: FileText },
  { to: 'settings', label: '设置', icon: SettingsIcon },
];

const SIDEBAR_KEY = 'sd.sidebar.collapsed';

export function Workbench() {
  const { projectId } = useParams();
  const [folderError, setFolderError] = useState('');
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) === '1'; } catch { return false; }
  });
  const { data: project } = useQuery<Project>({
    queryKey: ['project', projectId],
    queryFn: () => api(`/api/projects/${projectId}`),
    enabled: !!projectId,
  });

  useEffect(() => {
    try { localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0'); } catch { /* 隐私模式下忽略 */ }
  }, [collapsed]);

  const qc = useQueryClient();
  // 别处（Agent / 另一个窗口）改了数据，这里立刻刷新对应缓存
  useWorkbenchEvents((event) => {
    if (event.type === 'version.created') {
      void qc.invalidateQueries({ queryKey: ['pages', projectId] });
      if (event.pageId) {
        void qc.invalidateQueries({ queryKey: ['versions', event.pageId] });
        void qc.invalidateQueries({ queryKey: ['preview', event.pageId] });
      }
    }
    if (event.type.startsWith('comment.')) {
      void qc.invalidateQueries({ queryKey: ['comments'] });
    }
    if (event.type === 'project.created' || event.type === 'project.deleted') {
      void qc.invalidateQueries({ queryKey: ['projects'] });
    }
  });

  const base = `/project/${projectId}`;
  const toggleLabel = collapsed ? '展开侧边栏' : '收起侧边栏';

  return (
    <div style={{ display: 'flex', minHeight: '100%', width: '100%' }}>
      <aside
        data-testid="sidebar"
        data-collapsed={collapsed ? 'true' : 'false'}
        style={{
          width: collapsed ? 56 : 'var(--sidebar-width)',
          borderRight: '1px solid var(--border)',
          padding: collapsed ? '16px 6px' : '20px 12px',
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
        }}
      >
        {/* 收起/展开入口常驻右上角：收起成图标条后仍在同一位置能点回来 */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, marginBottom: 8 }}>
          <Link to="/" aria-label="返回项目列表" title="返回项目列表"
            style={{ padding: collapsed ? 0 : '0 8px', fontSize: 14, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span className="mono" style={{ color: 'var(--muted)' }}>←</span>
            {!collapsed && <span>原型工作台</span>}
          </Link>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="sidebar-toggle"
            aria-label={toggleLabel}
            aria-expanded={!collapsed}
            title={toggleLabel}
            onClick={() => setCollapsed((v) => !v)}
            style={{
              width: 26, height: 26, minWidth: 26, flexShrink: 0, padding: 0,
              border: '1px solid var(--control)', borderRadius: 6,
            }}
          >
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
        </div>
        {!collapsed ? (
          <div style={{ padding: '8px 8px 16px', borderBottom: '1px solid var(--rule)', marginBottom: 8 }}>
            <p className="muted" style={{ fontSize: 12, marginBottom: 4 }}>当前项目</p>
            <p style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {project?.name || '加载中…'}
            </p>
          </div>
        ) : (
          <div title={`当前项目：${project?.name || '加载中…'}`}
            style={{ borderBottom: '1px solid var(--rule)', marginBottom: 8, padding: '8px 4px 12px' }} />
        )}
        <nav aria-label="工作台导航" style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={`${base}${item.to ? `/${item.to}` : ''}`}
                end={item.end}
                className="nav-item"
                aria-label={item.label}
                title={collapsed ? item.label : undefined}
                style={({ isActive }) => ({
                  display: 'flex', alignItems: 'center', gap: 10,
                  justifyContent: collapsed ? 'center' : 'flex-start',
                  height: 34, padding: collapsed ? '0' : '0 12px', borderRadius: 6,
                  background: isActive ? 'var(--active)' : 'transparent',
                  color: 'var(--text)', fontSize: 14,
                })}
              >
                <Icon size={16} strokeWidth={1.75} />
                {!collapsed && item.label}
              </NavLink>
            );
          })}
        </nav>
        <button
          type="button"
          className="btn btn-secondary"
          aria-label="打开数据文件夹"
          title="打开数据文件夹"
          style={{ marginTop: 12, width: '100%', justifyContent: 'center' }}
          onClick={async () => {
            const r = await fetch('/api/settings/open-folder');
            const d = await r.json();
            if (!d.ok) setFolderError(d.error || '无法打开');
          }}
        >
          <FolderOpen size={15} /> {!collapsed && '打开数据文件夹'}
        </button>
        {folderError && <p className="muted" style={{ fontSize: 12, padding: '4px 8px' }}>{folderError}</p>}
      </aside>
      <main style={{ flex: 1, minWidth: 0, padding: '32px 36px', overflow: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 28 }}>
          <h1>{project?.name || '项目'}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <McpStatusLight />
            <SaveState />
          </div>
        </div>
        <Outlet />
      </main>
      <AgentToast />
    </div>
  );
}
