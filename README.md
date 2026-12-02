# 原型工作台 · Prototype Workbench

> 一个**只在本机运行**的个人原型设计工作台：管理 HTML 原型、风格卡与需求文档，勾选内容拼出提示词交给本机 AI Agent，回写后自动形成新版本。所有内容以明文文件落盘，刷新、关闭、重启都不丢。

> [!IMPORTANT]
> 这是**个人自用的本地工具**，不是在线服务：不联网、不上传、无账号、无云同步。本公开仓库只包含设计文档、源码与测试，**不含任何用户数据**；文档里的绝对路径均为占位符。

---

## 它解决什么

原型文件散在各处、改完找不到上一版、风格约束靠口头交代、给 Agent 的提示词每次都要重新拼——这个工作台把四件事收进一个本地闭环：

1. **原型有版本**：每个页面一个目录，`index.html` 是当前版，历史版本只增不覆盖，随时对比回溯。
2. **约束写进文件**：`DESIGN.md`（人读规则）+ `dom-tokens.json`（机读令牌），Agent 先读再写。
3. **上下文能搬走**：提示词工作台按协议拼出绝对路径与约束；还能导出上下文包、设计包。
4. **文件是唯一真源**：SQLite 只是可随时重建的索引，删掉 `app.db` 不丢内容。

## 功能一览

| 模块 | 主要能力 |
| --- | --- |
| 项目与原型 | 新建项目、从本机目录导入；页面预览（iframe 沙箱）、全屏、版本阶梯与对比、批量改文字一次提交成一个版本 |
| 元素评论 | 在预览里点击元素留评论、标记失效自愈、总览待处理评论深链到具体原型并自动展开抽屉 |
| 风格与素材 | 12 套内置风格、网页/截图取色、手改令牌、两套风格逐项对比合成新卡 |
| 提示词工作台 | 协议版提示词（项目根 + 设计约束 + 页面 ID + 输出契约）、上下文包 md/zip 导出 |
| 需求文档 | Markdown 双栏编辑与自动保存；按**当前滚轮位置/视口**截图并插到光标处；PRD 模板支持 `.md/.txt/.doc/.docx` 导入；导出 `.md` 或 `.docx`（正文真源恒为 `.md`） |
| 本机 Agent | 本地 stdio MCP（21 个工具）+ HTTP 适配，设置页可生成接入配置；也支持纯复制提示词的人工路径 |
| 设计包导出 | `design-bundle`：`tree.json` / `tokens.json` / `page.svg` / `page.png` / `assets/` / `manifest.json`，可下载 zip |
| 数据与检索 | FTS5 trigram 全局搜索、整目录备份恢复、软删除回收站、文件监听自动存版、重建索引 |

## 快速开始

### 环境

- **Node.js 22+**、npm 10+（`better-sqlite3` 是原生模块，运行时 Node 大版本需与安装依赖时一致，否则会报 `ERR_DLOPEN_FAILED`）
- macOS / Windows / Linux 均可；截图、设计包导出与 E2E 需要本机 Playwright Chromium（`npx playwright install chromium`）

### 安装与启动

所有应用代码都在 `prototype-workbench/` 子目录：

```bash
cd prototype-workbench
npm install
npm run dev          # 开发模式：Fastify 4321 + Vite 5173，浏览器打开 http://127.0.0.1:5173
```

生产模式（单进程，Fastify 同时托管前端）：

```bash
npm run build
npm start            # http://127.0.0.1:4321
```

macOS 也可以直接双击 `prototype-workbench/启动原型工作台.command`：缺依赖自动装、缺产物自动构建、已在运行就直接开页面、关窗口即停服务；脚本会自动挑选能加载原生数据库模块的 Node。

### 常用环境变量

程序不读取 `.env` 文件，请通过命令行或启动脚本环境传入：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `SD_DATA_DIR` | `~/SpaceDesignLocal/` | 数据目录，**改这里等于换一整套数据** |
| `SD_PORT` | `4321` | 服务端端口；MCP HTTP 适配层也用它 |
| `SD_HOST` | `127.0.0.1` | MCP 适配层连接服务端的地址 |
| `SD_NO_OPEN` | 未设置 | 设置后启动时不自动打开浏览器 |
| `SD_SKIP_THUMBNAIL` | 未设置 | 跳过缩略图生成（调试用） |
| `SD_DEBUG_WATCH` | 未设置 | 输出文件监听调试信息 |

## 数据放在哪里

默认 `~/SpaceDesignLocal/`，**在仓库之外**，可用 `SD_DATA_DIR` 覆盖：

```text
~/SpaceDesignLocal/
├── app.db                         # 索引：可删、可重建，不是数据源
├── projects/<项目ID>/
│   ├── project.json / DESIGN.md / dom-tokens.json
│   ├── prototypes/<页面ID>/index.html + meta.json + comments.json
│   │   └── versions/v1/…          # 历史版本，永不覆盖
│   ├── docs/<文档ID>.md           # 文档正文
│   ├── styles/<风格ID>/…          # 风格卡
│   ├── assets/                    # 截图等资源
│   └── exports/design-bundle/…    # 设计包产物
├── templates/ trash/ logs/ migrations/ backups/
```

- **改文件 = 改数据**：用任何编辑器改 `index.html` / `docs/*.md` / `DESIGN.md`，文件监听会把它吸收成新版本；在工作台里改也会立刻写回文件。
- **隐私边界**：预览与导出把相对资源解析到虚构域名 `http://sd.local`，由服务端从本机磁盘兑现；外域请求一律拦截并记录，不联网抓取、不上传原型内容。
- **仓库边界**：`.gitignore` 排除 `node_modules/`、`dist/`、测试产物、日志、数据库、`.env*`、`.DS_Store` 与 `.workbuddy/`；原型 HTML、文档、评论、导出包都不入库。

## 架构速览

```text
浏览器（React 19 / Vite 6）
   │  HTTP /api/*
   ▼
Fastify 5 服务端 ──► 明文文件（唯一真源）
   │                └─ SQLite（WAL + FTS5，可重建索引）
   ▲
   └── 本机 Agent ── stdio MCP（21 工具）── HTTP 适配层
                     Playwright Chromium（截图 / 设计包）
```

| 目录 | 职责 |
| --- | --- |
| `prototype-workbench/shared/` | 协议类型、设计令牌、提示词拼装（TS 库） |
| `prototype-workbench/server/` | Fastify 路由、文件协议、SQLite 索引、MCP、截图与设计包导出 |
| `prototype-workbench/web/` | React 界面与 Playwright E2E |
| `prototype-workbench/scripts/` | 性能核对、迁移演练 |

技术栈：TypeScript、Fastify 5、better-sqlite3、React 19、Vite 6、TanStack Query 5、Zustand 5、Radix、原生 CSS 设计令牌、Vitest、Playwright。

## 开发命令

在 `prototype-workbench/` 下执行：

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 同时起服务端（4321）与前端（5173） |
| `npm run build` | 依次构建 shared / server / web |
| `npm start` | 单进程生产模式 |
| `npm test` | 单元测试（Vitest，三个 workspace） |
| `npm run e2e` | Playwright E2E，使用独立端口与 `/tmp/pw-e2e-data`，**不碰真实数据** |
| `npm run test:all` | 单测 + E2E |
| `npm run typecheck` / `npm run lint` | TypeScript 检查 / ESLint |
| `npm run perf` / `npm run drill` | 性能核对 / 迁移演练（都需先 `npm run build`） |

改过 `server/src/assets/preview-overlay.js` 或服务端源码后，需 `npm run build` 并重启服务；纯前端改动构建后刷新页面即可。详细约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [prd.md](prd.md) | 产品需求（v2 正式版，含对标分析） |
| [prd-v1-archive.md](prd-v1-archive.md) | 第一版 PRD 存档 |
| [development-plan-v2.md](development-plan-v2.md) | 第二版开发计划 |
| [development-plan.md](development-plan.md) | 第一版开发计划 |
| [visual-spec.md](visual-spec.md) | 视觉与组件规范（achromatic-ledger） |
| [decision-log.md](decision-log.md) | 决策记录 |
| [acceptance-report.md](acceptance-report.md) | 第一版验收记录 |
| [CHANGELOG.md](CHANGELOG.md) | 变更记录 |
| [prototype-workbench/README.md](prototype-workbench/README.md) | **完整使用手册**：数据目录协议、主流程、MCP 工具清单、设计包字段、升级迁移、FAQ |

## 边界与现状

- `design-bundle` 是**中间格式**，不是 `.fig` / `.rp`：两者是私有格式且无公开写入 API。Figma 侧需要本地插件读 `tree.json`；Axure 只能用 `page.svg` / `page.png` 做图片元件，交互需重做。本项目不接入 Figma 官方 MCP（需联网上传原型内容）。
- 老 `.doc` 二进制格式只能用 macOS `textutil` 降级成纯文本，建议另存为 `.docx` 再导入。
- 前端生产构建的主 JS chunk 超过 Vite 默认提示阈值；本地单用户工具，不影响功能。
- 这是持续迭代中的个人项目，不提供托管服务、兼容性承诺或技术支持。

## 许可证与状态

**暂未指定开源许可证**：本项目为个人自用工具，保留所有权利。公开仓库仅用于阅读与参考；除 GitHub 平台自身条款外，未额外授予复制、修改、分发或商用许可。如需使用，请先联系仓库所有者。

仓库中的账号、路径、会话标识等本机信息已在发布前清理，提交使用 GitHub 提供的 noreply 邮箱。
