# 本地原型工作台 · 第一版开发计划

| 项目 | 内容 |
| --- | --- |
| 对应 PRD | `prd.md` v1.0 |
| 计划版本 | v1.0 |
| 日期 | 2026-12-02 |
| 目标 | 交付可在本机浏览器使用、数据不丢的第一版 |
| 预计工作量 | 12–14 个工作日（单人 + AI 辅助） |
| 技术前提 | macOS 26.7.3、Node v22.22.2、npm 10.9.7（已确认） |

## 1. 计划前提与已确认决策

开工前的 3 个问题已经决策，以下内容作为实施基线，不再阻塞开发：

| 已确认事项 | 决策 | 影响 |
| --- | --- | --- |
| 今日计划 | 保留，做成项目内轻量待办视图 | 增加约 1 天工作量 |
| 数据目录 | `~/SpaceDesignLocal/`，支持 `SD_DATA_DIR` 覆盖 | 目录初始化与备份逻辑 |
| 回写文件名 | 默认 `index.html`，同时允许手动选文件或粘贴 HTML | 提示词模板与文件监听 |

「今日计划」已确认保留，M7 工作量按原计划计算。

## 2. 技术选型

| 层 | 选型 | 理由 |
| --- | --- | --- |
| 运行时 | Node.js 22 + TypeScript | 本机已安装；前后端同语言；以后打包桌面应用可复用 |
| 后端框架 | Fastify 5 | 轻量、启动快、内置 schema 校验、静态文件插件成熟 |
| 数据库 | SQLite（better-sqlite3，WAL 模式） | 单文件、零配置、本机可靠；适合元数据 |
| 文件存储 | 本机目录 + 原子写入 | HTML、图片、Markdown 直接落盘，可被 Agent 读写 |
| 前端 | React 19 + Vite 7 + TypeScript | 组件化、开发热更新快；构建产物可由 Fastify 托管 |
| 路由 | React Router 7 | 首页与工作台两级路由 |
| 数据请求 | TanStack Query 5 | 缓存、失效、加载/错误状态统一 |
| 局部状态 | Zustand 5 | 勾选集合、编辑器草稿等跨组件状态 |
| 样式 | CSS 变量 + Tailwind CSS 4 | 先立设计 token，后续视觉规范可直接替换 |
| 基础组件 | Radix UI primitives + lucide-react | 弹窗、下拉、标签页、提示等无样式基座 |
| Markdown 编辑 | CodeMirror 6 | 轻量、可控、支持自定义拖拽 |
| Markdown 渲染 | react-markdown + remark-gfm | 预览与导出格式一致 |
| HTML 解析 | cheerio + postcss | 提取配色、字号、圆角、间距 |
| 图片处理 | sharp | 截图取色、缩略图压缩 |
| 缩略图 | Playwright（Chromium） | 复用 E2E 依赖，服务端截本地预览页，稳定 |
| 备份 | archiver + unzipper | 整目录 zip 与恢复 |
| 文件监听 | chokidar | 监听 Agent 回写文件变化 |
| 测试 | Vitest + Playwright | 单测关键算法，E2E 覆盖验收标准 |
| 工程 | npm workspaces + ESLint + Prettier | 单仓库前后端，脚本统一 |

约束：服务只监听 `127.0.0.1`，不做登录与鉴权；所有文件访问必须限制在数据目录内，防止路径穿越。

## 3. 工程结构

```
prototype-workbench/
├── package.json                 # workspaces + 统一脚本
├── server/
│   ├── src/
│   │   ├── index.ts             # 启动、端口、打开浏览器
│   │   ├── app.ts               # Fastify 实例与插件
│   │   ├── config.ts            # 数据目录、端口、环境变量
│   │   ├── db/
│   │   │   ├── index.ts         # 连接、WAL、迁移入口
│   │   │   └── migrations/      # 001_init.sql ...
│   │   ├── routes/              # projects/pages/assets/styles/prompts/docs/todos/backup
│   │   ├── services/            # 业务逻辑
│   │   ├── lib/                 # 路径安全、原子写、ID、zip
│   │   └── workers/             # 缩略图、文件监听
│   └── test/
├── web/
│   ├── src/
│   │   ├── main.tsx
│   │   ├── app/                 # 路由与全局外壳
│   │   ├── pages/               # 首页、工作台各模块
│   │   ├── components/          # 通用组件
│   │   ├── features/            # 按模块拆分的逻辑
│   │   ├── lib/                 # api client、剪贴板、格式化
│   │   └── styles/              # tokens.css、全局样式
│   └── e2e/
├── shared/                      # 前后端共享类型与提示词模板
└── README.md
```

## 4. 数据与文件设计

### 4.1 SQLite 表

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| projects | id, name, platform, cover_path, created_at, updated_at, deleted_at | 项目 |
| prototype_pages | id, project_id, name, sort_order, current_version, created_at, updated_at, deleted_at | 原型页面 |
| prototype_versions | id, page_id, version_no, file_path, source, note, created_at | 原型版本，只增不改 |
| assets | id, project_id, type, title, source_url, file_path, raw_html, tags, favorite, created_at, deleted_at | 素材，type = url/image/html |
| style_cards | id, project_id, name, source_asset_id, colors_json, typography_json, radius_json, spacing_json, created_at, updated_at | 风格卡 |
| prompt_sessions | id, project_id, selected_json, requirement_text, prompt_text, created_at | 提示词生成记录 |
| documents | id, project_id, title, template_id, markdown, status, current_version, created_at, updated_at | 需求文档 |
| document_versions | id, document_id, version_no, markdown, created_at | 文档版本 |
| templates | id, name, content, created_at, updated_at | PRD 模板 |
| todos | id, project_id, title, target_type, target_id, done, note, due_date, created_at | 今日计划 |
| settings | key, value | 数据目录等配置 |
| trash | id, entity_type, entity_id, original_path, trashed_path, created_at | 回收站索引 |

### 4.2 文件目录

```
~/SpaceDesignLocal/
├── app.db
├── projects/<项目ID>/
│   ├── project.json                 # 由 SQLite 生成的只读快照
│   ├── prototypes/<页面ID>/
│   │   ├── index.html               # 当前版本（Agent 回写目标）
│   │   ├── meta.json                # 页面快照
│   │   ├── thumbnail.png
│   │   └── versions/v1/index.html
│   ├── assets/
│   ├── styles/
│   └── docs/<文档ID>.md
├── templates/
├── today.json
├── trash/
└── backups/YYYYMMDD-HHMM.zip
```

### 4.3 关键约定

- **单一事实来源**：SQLite 存元数据；HTML、图片、Markdown 存文件。`project.json`、`meta.json` 是保存时生成的快照，不反向读取，避免双写冲突。
- **版本号**：按页面自增整数；新版本写入 `versions/v{n}/index.html`，同时更新当前 `index.html`，旧版本永不覆盖。
- **原子写入**：先写同目录临时文件，`fsync` 后 rename；数据库用事务。
- **路径安全**：所有文件操作先 `path.resolve`，校验仍在数据目录内；拒绝 `..`、绝对路径越界。
- **回写识别**：优先读取页面目录下的 `index.html`；也允许用户在界面里手动选择文件或粘贴 HTML。
- **删除**：只改 `deleted_at` 并把文件移入 `trash/<时间>-<类型>-<id>/`，不物理删除。

## 5. API 清单

| 分组 | 方法与路径 | 用途 |
| --- | --- | --- |
| 项目 | GET /api/projects | 列表、搜索、统计数 |
| | POST /api/projects | 新建 |
| | POST /api/projects/import | 从本机文件夹导入 |
| | GET /api/projects/:id | 详情 |
| | PATCH /api/projects/:id | 重命名、平台等 |
| | POST /api/projects/:id/duplicate | 复制项目 |
| | DELETE /api/projects/:id | 移入回收站 |
| 原型 | GET /api/projects/:pid/pages | 页面列表 |
| | POST /api/projects/:pid/pages | 粘贴 HTML 或导入文件 |
| | PATCH /api/pages/:id | 重命名、排序 |
| | DELETE /api/pages/:id | 移入回收站 |
| | GET /api/pages/:id/versions | 版本列表 |
| | POST /api/pages/:id/versions | 保存新版本 |
| | POST /api/pages/:id/versions/:v/activate | 设为当前版本 |
| | GET /api/pages/:id/preview | 预览（返回可 iframe 的 URL） |
| | GET /api/pages/:id/compare?v1=&v2= | 版本对比数据 |
| 素材 | GET/POST /api/projects/:pid/assets | 列表、新增 |
| | PATCH/DELETE /api/assets/:id | 编辑、移入回收站 |
| | POST /api/assets/:id/extract-style | 提取风格卡 |
| 风格 | GET/POST /api/projects/:pid/styles | 列表、新增 |
| | PATCH/DELETE /api/styles/:id | 编辑、删除 |
| 提示词 | POST /api/projects/:pid/prompts/preview | 生成提示词 |
| | POST /api/projects/:pid/prompts/writeback | 粘贴或选文件回写，生成新版本 |
| | GET /api/projects/:pid/prompts/history | 历史记录 |
| 文档 | GET/POST /api/projects/:pid/docs | 列表、新建 |
| | PATCH/DELETE /api/docs/:id | 编辑、删除 |
| | GET /api/docs/:id/versions | 文档版本 |
| | GET /api/docs/:id/export | 导出 .md（含图片时打包 zip） |
| 模板 | GET/POST /api/templates | 模板列表、新建 |
| | PATCH/DELETE /api/templates/:id | 编辑、删除 |
| 今日计划 | GET/POST /api/projects/:pid/todos | 列表、新增 |
| | PATCH/DELETE /api/todos/:id | 完成、编辑、删除 |
| 备份 | POST /api/backup | 立即备份 |
| | GET /api/backups | 备份列表 |
| | POST /api/backups/:name/restore | 恢复（先自动备份当前） |
| 设置 | GET/PATCH /api/settings | 数据目录、打开文件夹 |

## 6. 里程碑与任务

### M0 工程脚手架（0.5–1 天）

目标：一条命令能跑起前后端，构建后能由后端托管。

任务：

- [ ] 初始化 npm workspaces，建立 `server`、`web`、`shared` 三个包。
- [ ] 配置 TypeScript、ESLint、Prettier、路径别名。
- [ ] Fastify 启动在 `127.0.0.1:4321`，提供 `/api/health`。
- [ ] Vite 开发服务器代理 `/api`；生产构建输出由 Fastify 静态托管。
- [ ] 根脚本：`dev`、`build`、`start`、`test`、`e2e`。
- [ ] 启动后自动打开浏览器（可用 `open` 命令，失败则打印地址）。

交付物：空壳应用可启动，首页显示占位。

验收：`npm run dev` 后浏览器出现应用外壳；`npm run build && npm start` 同样可访问。

### M1 本地数据底座（1.5–2 天）

目标：数据真正落到本机，重启不丢。

任务：

- [ ] 数据目录解析：默认 `~/SpaceDesignLocal/`，支持 `SD_DATA_DIR` 覆盖；首次启动自动建目录。
- [ ] SQLite 连接、WAL、迁移机制（`user_version` + SQL 文件）。
- [ ] 建表：projects、settings、trash（其余表随模块增量迁移）。
- [ ] 原子写工具、ID 生成、路径安全校验。
- [ ] 项目 CRUD 服务与 API；首页项目列表、新建、空状态。
- [ ] 顶部保存状态组件（保存中 / 已保存到本机 / 保存失败）。
- [ ] 打开数据文件夹接口（仅允许数据目录）。
- [ ] 备份与恢复服务：zip 打包、恢复前自动备份、恢复二次确认。

交付物：可新建项目并在重启后看到。

验收：PRD 验收第 1、9、10、11 条中的项目与备份部分。

### M2 首页与项目管理（1 天）

目标：首页达到 PRD 第 3 节的结构。

任务：

- [ ] 项目卡片：名称、平台、原型数、文档数、最近修改、缩略图。
- [ ] 搜索、重命名、复制项目、移入回收站。
- [ ] 从本机文件夹导入：选择含 HTML 的目录，生成项目与首个页面。
- [ ] 回收站入口与恢复。
- [ ] 首页底部数据目录展示。

交付物：首页可完成全部项目级操作。

验收：新建、导入、搜索、复制、删除、恢复均可用。

### M3 原型管理（2–2.5 天）

目标：HTML 原型能进得来、看得见、留得住版本。

任务：

- [ ] 页面列表与排序；新增页面（粘贴 HTML / 导入文件）。
- [ ] 导入文件时复制同目录资源（图片、CSS、JS）到页面目录，重写相对路径；提示用户优先使用自包含 HTML。
- [ ] 预览路由：只读静态服务 + iframe 沙箱（`allow-scripts allow-forms`，不加 `allow-same-origin`）。
- [ ] 版本服务：创建版本、列出、设为当前；当前 `index.html` 同步更新。
- [ ] 版本对比：左右两个 iframe 并排，可切换版本。
- [ ] 缩略图：Playwright 截预览页，失败时用占位图，不阻塞主流程。
- [ ] 删除页面进回收站。

交付物：原型管理模块可用。

验收：PRD 验收第 2、3 条。

### M4 风格与素材库（2 天）

目标：素材能收集，风格能提取和复用。

任务：

- [ ] 素材新增：网址（存 URL + 标题）、截图上传、粘贴 HTML。
- [ ] 素材列表、标签、搜索、收藏、删除。
- [ ] HTML/CSS 风格提取：统计颜色、字号、圆角、间距，输出结构化 JSON。
- [ ] 截图提取：sharp 取主色；字号/圆角/间距给出可编辑默认值。
- [ ] 风格卡编辑器：颜色色块、字号阶梯、圆角、间距，可手改。
- [ ] 风格卡列表、搜索、收藏、带入提示词工作台。

交付物：风格与素材库模块可用。

验收：PRD 验收第 4 条。

### M5 提示词工作台（2 天）

目标：跑通「勾选 → 提示词 → 回写 → 新版本」闭环。

任务：

- [ ] 三栏布局与空状态。
- [ ] 勾选原型页面（含版本）、风格卡、填写需求说明。
- [ ] 提示词模板：产品背景、页面清单、绝对路径、风格 JSON、需求、输出文件名、禁止改目录。
- [ ] 实时预览、一键复制、复制成功反馈与下一步引导。
- [ ] 回写：粘贴 HTML 或选择文件；校验大小与基本 HTML 结构；创建新版本。
- [ ] chokidar 监听页面目录 `index.html` 变化，防抖后自动生成版本（可关闭）。
- [ ] 回写后自动跳转预览。
- [ ] 提示词历史记录。

交付物：核心闭环可用。

验收：PRD 验收第 5、6 条。

### M6 需求文档（2.5 天）

目标：文档能写、能对照、能导出。

任务：

- [ ] 模板 CRUD；内置一份「标准 PRD」模板。
- [ ] 从模板新建文档，关联原型页面。
- [ ] CodeMirror Markdown 编辑器，1 秒防抖自动保存。
- [ ] 文档版本：保存时生成版本，可回看。
- [ ] 双栏对照：左 iframe 预览，右编辑器，可拖动分隔条。
- [ ] 截图：预览区「截取当前画面」生成 PNG，进入缩略图条；支持拖入编辑器，落盘到 `assets/`，插入相对路径。
- [ ] 导出 `.md`；含本地图片时同时打包 zip。
- [ ] 生成写文档提示词。

交付物：需求文档模块可用。

验收：PRD 验收第 7 条。

### M7 今日计划、设置与收尾（1 天）

目标：补齐待办与设置，完成全局体验。

任务：

- [ ] 今日计划：新增、完成、跳转、删除；按项目过滤。
- [ ] 设置页：数据目录展示、PRD 模板管理、备份列表、立即备份、恢复。
- [ ] 全局空状态、错误提示、确认弹窗统一组件。
- [ ] 所有删除二次确认并进回收站。
- [ ] 键盘可用性与基础无障碍（焦点、Esc 关闭弹窗）。

交付物：全部页面可用。

验收：PRD 验收第 8、9、12 条。

### M8 联调、验收与文档（2 天）

目标：按 PRD 验收标准逐条过。

任务：

- [ ] Playwright 覆盖 12 条验收标准的主路径。
- [ ] 单元测试：提示词生成、风格提取、版本号、路径安全、备份恢复。
- [ ] 手动回归：刷新、关闭浏览器、重启服务、重启电脑。
- [ ] 修复缺陷，补齐 README（启动、数据目录、备份、常见问题）。
- [ ] 性能检查：100 个项目/500 个版本下的列表与预览加载。

交付物：可交付第一版 + 验收记录。

验收：12 条验收标准全部通过。

## 7. 排期建议

| 时间 | 内容 | 产出 |
| --- | --- | --- |
| 第 1 天 | M0 + M1 开始 | 脚手架、数据目录、建表 |
| 第 2–3 天 | M1 + M2 | 项目 CRUD、首页、备份 |
| 第 4–6 天 | M3 | 原型导入、预览、版本、对比 |
| 第 7–8 天 | M4 | 素材、风格提取、风格卡 |
| 第 9–10 天 | M5 | 提示词与回写闭环 |
| 第 11–13 天 | M6 | 文档、双栏、截图、导出 |
| 第 14 天 | M7 + M8 | 待办、设置、验收、修 bug |

说明：按每天 6–8 小时有效开发估算；若只利用业余时间，按实际投入顺延，里程碑顺序不变。

## 8. 测试计划

### 单元测试（Vitest）

- 提示词生成：给定页面、风格、需求，输出包含路径、文件名、风格字段，快照稳定。
- 风格提取：固定 HTML/CSS 样例，颜色、字号、圆角、间距结果符合预期。
- 版本号：并发保存不重复，旧版本不被覆盖。
- 路径安全：`../`、绝对路径、符号链接越界均被拒绝。
- 备份恢复：zip 内容完整，恢复前自动备份。

### E2E（Playwright）

1. 新建项目 → 导入 HTML → 预览 → 刷新 → 数据仍在。
2. 保存两次 → 版本 v1/v2 → 切回 v1 → 当前版本正确。
3. 添加截图 → 提取风格卡 → 编辑颜色 → 保存。
4. 勾选原型与风格 → 生成提示词 → 复制 → 回写 HTML → 出现 v3。
5. 新建文档 → 双栏 → 截图拖入 → 导出 .md。
6. 删除项目 → 回收站可见 → 恢复。
7. 备份 → 清空 → 恢复 → 数据回来。
8. 重启服务后首页数据仍在。

### 手动检查

- 关闭浏览器再打开、重启电脑后数据仍在。
- 顶部保存状态准确，无「上传/同步/云端」字样。
- 所有空状态有下一步引导。
- 所有删除有二次确认。

## 9. PRD 验收对照

| PRD 验收标准 | 验证方式 | 对应里程碑 |
| --- | --- | --- |
| 1 重启不丢 | 手动重启 + E2E | M1、M8 |
| 2 新增原型可预览 | E2E | M3 |
| 3 版本递增、旧版可看、可对比 | E2E | M3 |
| 4 截图提取风格卡 | E2E + 单测 | M4 |
| 5 提示词含路径/风格/要求，可复制 | 单测 + E2E | M5 |
| 6 回写生成新版本并预览 | E2E | M5 |
| 7 双栏、截图拖入、导出正确 | E2E | M6 |
| 8 保存状态与本机文案 | 手动 + E2E | M1、M7 |
| 9 删除二次确认、进回收站 | E2E | M1、M2、M7 |
| 10 备份与恢复 | E2E + 手动 | M1、M7 |
| 11 空状态引导 | 手动 | M2、M7 |
| 12 今日计划可用 | E2E | M7 |

## 10. 风险与应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| Agent 回写路径不一致 | 闭环断掉 | 提示词写死绝对路径与文件名；界面显示路径；同时支持手动选文件与监听 |
| HTML 引用外部资源导致预览缺失 | 预览不完整 | 导入时复制同目录资源并重写路径；提示优先自包含 HTML |
| iframe 沙箱限制导致脚本或截图异常 | 预览/缩略图失败 | 沙箱只开 scripts/forms；缩略图走服务端 Playwright，失败用占位图 |
| 截图风格提取不准 | 风格卡不可用 | 只自动取主色；字号/圆角/间距给默认值并可手改 |
| 文档图片导出丢失 | 文档不可移植 | 含图片时导出 zip（md + assets），并在界面说明 |
| 误删或迁移失败 | 数据丢失 | 软删除 + 回收站；迁移前自动备份；原子写 |
| 以后打包桌面应用返工 | 进度延误 | API 与前端解耦，路径全部走配置；不依赖浏览器专有 API |

## 11. 开工检查清单

- [x] 确认「今日计划」保留。
- [x] 确认数据目录 `~/SpaceDesignLocal/`。
- [x] 确认回写文件名 `index.html`。
- [x] 确认 Node 22 / npm 10 环境（已满足）。
- [x] 确认第一版不做直连 AI、MCP、拖拽画布。
- [x] 视觉风格与组件规范已批准。

> 视觉风格与组件规范已定稿，可按 M0–M8 顺序实现，不再先用中性占位样式开发。
