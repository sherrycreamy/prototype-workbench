# 开发约定

本项目是个人自用的本地工具，仓库公开用于留存与阅读。这份文档记录持续开发时遵守的约定，方便换机器后恢复上下文。

## 环境与布局

- Node.js 22+、npm 10+；`better-sqlite3` 按 Node 大版本 ABI 编译，**安装依赖和运行服务要用同一个 Node**。
- npm workspaces：`shared`（协议与提示词）、`server`（Fastify + 文件协议 + MCP）、`web`（React 界面）。
- 所有应用代码在 `prototype-workbench/`；根目录只放设计文档与仓库说明。

## 验证基线

每完成一个可独立验证的改动，至少确认以下命令通过：

```bash
cd prototype-workbench
npm run typecheck     # 三个 workspace
npm run lint          # ESLint 0 error / 0 warning
npm test              # Vitest 单元测试
npm run e2e           # Playwright E2E
npm run build         # shared / server / web
```

约定：

- **绝不删测试或降低验收标准**；回归失败就修实现或修期望值，不跳过用例。
- E2E 固定使用隔离端口 `4323` / `5174` 与 `/tmp/pw-e2e-data`，每次运行前清空，**不触碰真实数据目录**。
- Playwright 的 webServer 启动的是 `server/dist/index.js`：改过服务端源码后**必须先 `npm run build` 再跑 E2E**，否则新路由会被 SPA fallback 吃掉。
- 改过 `server/src/assets/preview-overlay.js` 或服务端路由后，需重启界面服务（注入脚本有进程内缓存）；纯前端改动构建后刷新页面即可。
- 性能核对 `npm run perf`、迁移演练 `npm run drill` 都走 `/tmp` 临时数据目录，且先 `npm run build`。

## 提交约定

- 每完成一个可独立验证的改动（功能 / 修复 / 文档同步）提交一次；纯检查、临时调试、验证未通过的改动不提交。
- 提交信息用简短的中文祈使句，例如 `fix: 全屏预览下评论抽屉被面板盖住`。
- 提交使用 GitHub 提供的 noreply 邮箱，不写入真实个人邮箱或本机用户名。

## 文档与数据约定

- **正文唯一真源恒为 `.md`**：Word 只用于「模板导入（转 Markdown）」与「成品导出（生成 `.docx`）」两端，不进编辑器、版本或全文检索。
- **用户数据不入库**：默认数据目录 `~/SpaceDesignLocal/` 在仓库之外；原型 HTML、文档、评论、导出包、数据库、日志、`.env*` 都不提交。
- **发布前脱敏**：文档与测试里不写真实工作区绝对路径、账号邮箱、会话标识、密钥或本机用户名；示例路径统一用 `/absolute/path/...`、`/Users/me/...` 这类占位符。
- **视觉规范**以 `visual-spec.md` 为准，组件颜色与间距走 `web/src/styles/tokens.css`，不写裸 hex。

## 报告问题

发现问题请附：操作步骤、界面提示/控制台报错、Node 版本、以及是否刚改过服务端源码或预览注入脚本（很多"不生效"问题都源于没重新构建或没重启服务）。常见症状可直接查 `prototype-workbench/README.md` 的「常见问题」章节。
