# 本地原型工作台 · 第二版开发计划（Agent 直连版）

| 项目 | 内容 |
| --- | --- |
| 对应 PRD | `prd.md` v2.0 |
| 计划版本 | v2.0 |
| 日期 | 2026-12-02 |
| 起点 | 第一版已交付：36 项单测 + 7 项 E2E 全绿，数据格式 v1 |
| 目标 | 交付「Agent 直接读写 + 标准文件协议 + 元素评论」的第二版，v1 数据无损升级 |
| 预计工作量 | 17 个工作日（单人 + AI 辅助），6 个里程碑 |
| 技术前提 | macOS 26.7.3、Node v22.22.2、npm 10.9.7（已确认） |

## 1. 已确认决策（不再阻塞）

| 事项 | 决策 | 对计划的影响 |
| --- | --- | --- |
| 直连大模型 API | 不进 v2，放 P2 | 不做密钥管理、不做模型路由，省约 2.5 天 |
| 风格抓取方式 | 服务端 URL 解析，不做浏览器插件 | 省掉 NativeMessaging 与扩展开发，约 3 天 |
| 评论附截图 | 不附，只存选择器 + rect + 文字 | 省存储与清理逻辑，约 0.5 天 |
| 文档推送飞书/钉钉 | 不做 | 省 OAuth、签名、失败重试，约 2 天 |
| 新项目默认风格 | 内置「无彩台账」，继承 v1 视觉规范 | M0 必须先产出这一套 |
| 外部文件变化 | 默认 3 秒防抖自动存版，设置可关 | M5 做，需可关闭开关 |

四项砍掉后，v2 从「功能对齐」收敛为「协作链路打通」。这是本计划最重要的一次范围裁剪。

## 2. 第二版的技术主张

### 2.1 一句话架构变化

第一版是「SQLite 主 + 文件副本」；第二版倒过来，**文件是唯一事实来源，SQLite 退化为可重建的索引**。

```
         ┌──────────────────────────────┐
         │  浏览器界面（React）          │
         └───────────┬──────────────────┘
                     │ HTTP + SSE
         ┌───────────▼──────────────────┐
         │  Fastify 服务（唯一写入口）    │
         │  routes → services → 文件层    │
         └───────────┬──────────────────┘
              ┌──────┴───────┐
              ▼              ▼
     数据目录（事实来源）   SQLite（索引，可删重建）
              ▲
              │ HTTP（本机 127.0.0.1）
     ┌────────┴─────────┐
     │ MCP 适配层（stdio）│ ← AI Agent 调用
     └──────────────────┘
```

**关键决策：MCP 不直接碰数据库。** MCP 进程是一个瘦适配层，把工具调用翻译成本机 HTTP 请求，所有写操作仍然只经过 Fastify 这一个入口。这样避免双进程写 SQLite 的锁竞争，也避免两套业务逻辑漂移。代价是 MCP 依赖工作台在运行；服务未启动时，适配层尝试自动拉起一次，失败则返回明确提示。

### 2.2 协议层的三条硬规则

1. **Agent 需要的都落明文**：`DESIGN.md`、`dom-tokens.json`、`pages.json`、`docs.json`、`comments.json`。界面展示什么，文件里就有什么。
2. **索引可删**：删掉 `app.db` 后重启，能从文件目录完整重建项目、页面、版本、文档、风格卡清单。
3. **写入原子**：临时目录 → 校验 → 落位 → 更新清单 → 更新索引；任一步失败回滚，不留半个版本。

## 3. 技术选型增量

| 用途 | 选型 | 说明 |
| --- | --- | --- |
| MCP 协议 | `@modelcontextprotocol/sdk` | 官方 SDK，stdio transport；版本在实现时锁定 |
| 进程拉起 | `node:child_process` + health 轮询 | MCP 适配层检测服务未启动时拉起一次 |
| 事件推送 | SSE（`text/event-stream`） | Agent 写入后界面实时提示，比轮询省资源 |
| YAML/TOML 读写 | `smol-toml`（Codex 用 TOML） | 其他 Agent 均为 JSON，直接读写 |
| HTML 解析复用 | cheerio + postcss（已有） | 资源路径重写、URL 抓取解析 |
| 内容哈希 | `node:crypto` sha1 | 资源文件命名，无需新依赖 |
| 文件监听复用 | chokidar（已有） | 升级为「外部改动检测 + 防抖存版」 |
| 全局搜索 | SQLite FTS5 虚表 | 跨项目搜页面/文档/风格卡，满足 200ms |

不引入 ORM、不引入状态管理新库、不引入 UI 组件库。前端沿用现有 Tailwind + Radix + CSS 变量。

## 4. 数据与协议设计

### 4.1 SQLite 增量迁移（002_v2.sql）

| 表 | 变更 | 说明 |
| --- | --- | --- |
| `projects` | 增 `source`、`style_id`、`data_version` | 来源（new/import）、当前套用风格、该项目的数据版本 |
| `prototype_versions` | 增 `manifest_json`、`asset_count` | 该版本引用的资源清单 |
| `documents` | 增 `file_path` | 正文 md 的相对路径 |
| `style_cards` | 增 `design_md`、`tokens_json`、`preview_path`、`builtin_key` | 双文件化；`builtin_key` 非空表示内置卡副本 |
| `comments` | 新表 | id, project_id, page_id, version_no, selector, rect_json, text, status, created_at, resolved_at, resolved_by, resolved_version |
| `mcp_calls` | 新表 | id, tool, args_digest, ok, error, duration_ms, created_at |
| `search_index` | 新表（FTS5） | kind, ref_id, project_id, title, body |
| `settings` | 增键 | `data_version`、`mcp_enabled`、`watch_files`、`watch_debounce_ms` |

索引：`comments(page_id, status)`、`mcp_calls(created_at DESC)`、`search_index` 用 FTS5 自带。

`mcp_calls` 保留最近 1000 条，超出按时间删除；日志文件 `mcp.log` 滚动上限 2MB。

### 4.2 目录结构（v2 目标态）

```
~/SpaceDesignLocal/
├── app.db
├── projects/<项目ID>/
│   ├── project.json
│   ├── DESIGN.md                  # 项目级设计规则
│   ├── dom-tokens.json            # 项目级 token
│   ├── prototypes/
│   │   ├── pages.json
│   │   └── <页面ID>/
│   │       ├── index.html
│   │       ├── meta.json
│   │       ├── comments.json
│   │       ├── assets/<sha1-12>.<ext>
│   │       └── versions/vN/{index.html, manifest.json}
│   ├── styles/<风格ID>/{DESIGN.md, dom-tokens.json, preview.png}
│   ├── assets/
│   └── docs/{docs.json, <文档ID>.md}
├── templates/
├── builtin-styles/<key>/{DESIGN.md, dom-tokens.json, preview.png}
├── today.json
├── mcp.log
├── migrations/v2-report.json
└── backups/{YYYYMMDD-HHMMSS.zip, pre-migrate-*.zip, mcp-config/*.json}
```

### 4.3 关键算法与规则

| 规则 | 具体做法 |
| --- | --- |
| 资源哈希命名 | `sha1(内容)` 取前 12 位 + 原扩展名；同名同内容只存一份；HTML 内引用重写为 `./assets/<hash>.<ext>` |
| 版本清单 | `manifest.json` = `{ version, generatedAt, assets: [hash...] }`，保存后按哈希排序去重 |
| 版本写入 | 写入 `versions/.tmp-vN/` → 解析校验 → 重命名 `versions/vN/` → 写 `index.html` → 更新 `pages.json` → 更新 DB（事务）→ 失败则删临时目录 |
| 元素选择器 | 优先 `#id` → `[data-testid]` → 唯一 class 组合 → `nth-of-type` 路径（最多 6 层）；生成后用 `querySelectorAll` 校验唯一，不唯一则加长路径 |
| 评论 stale 判定 | 预览加载时注入脚本逐条校验选择器；命中 0 个则回报 `stale`，不自动删除 |
| 迁移幂等 | `settings.data_version` + 每项目 `project.json.dataVersion`；已迁移跳过，逐项写报告 |
| 索引重建 | 提供 `rebuildIndex()`：清空 `projects/pages/versions/docs/styles` 索引表，从文件目录全量扫描重建 |
| 防抖存版 | chokidar 监听 `index.html`；变更后 3s 内无新变更才存版；自己写入时置 `suppress` 标记避免自触发 |
| 搜索 | FTS5 建 `kind + title + body`；写入时同步；`GET /api/search?q=` 走 MATCH，结果按 kind 分组 |

### 4.4 新增 API

| 分组 | 方法与路径 | 用途 |
| --- | --- | --- |
| 系统 | GET `/api/system` | 应用版本、数据版本、服务状态 |
| 迁移 | POST `/api/migrate` | 执行 v1→v2 迁移 |
| | POST `/api/migrate/rollback` | 用 pre-migrate 备份回滚 |
| | GET `/api/migrate/report` | 迁移报告 |
| 事件 | GET `/api/events` | SSE：版本新增、评论变更、迁移进度 |
| 评论 | GET `/api/projects/:pid/comments?status=` | 评论列表 |
| | POST `/api/pages/:id/comments` | 新增评论 |
| | PATCH `/api/comments/:id` | 改文字、改状态 |
| | DELETE `/api/comments/:id` | 软删除 |
| 风格 | GET `/api/styles/builtin` | 内置风格卡列表 |
| | POST `/api/styles/:id/apply` | 套用到项目（写项目根两文件） |
| | POST `/api/projects/:pid/styles/from-url` | 从网址提取风格卡 |
| | GET `/api/styles/:id/files` | 读双文件原文 |
| 文档 | GET `/api/docs/:id/context-pack` | 导出上下文包 |
| 搜索 | GET `/api/search?q=&kind=` | 全局搜索 |
| MCP | GET `/api/mcp/status` | 是否启用、最近调用、连接次数 |
| | GET `/api/mcp/logs?limit=` | 调用日志 |
| | POST `/api/mcp/logs/clear` | 清空 |
| Agent | GET `/api/agents` | 检测结果与接入状态 |
| | POST `/api/agents/:id/connect` | 写入配置（先备份） |
| | POST `/api/agents/:id/disconnect` | 移除配置 |
| 索引 | POST `/api/index/rebuild` | 从文件重建索引 |

## 5. 里程碑与任务

依赖顺序：M0 是所有后续的前置；M1/M3/M4 可并行；M2 依赖 M1；M5 依赖 M0+M3；M6 收尾。

### M0 协议层与数据迁移（3.5 天）

目标：项目目录变成 Agent 能读的标准协议；v1 数据无损升级且可回滚。

任务：

- [ ] 新增 `server/src/protocol/`：`designMd.ts`（序列化/解析）、`tokens.ts`（schema、默认值、校验、补全）、`manifest.ts`（pages.json / docs.json / comments.json 读写）、`selector.ts`（选择器生成与唯一性校验，纯函数）。
- [ ] `002_v2.sql`：按 4.1 建表与加列，`settings.data_version = 2`。
- [ ] 资源层：`lib/hash.ts`（sha1 前 12 位）、`services/assetsStore.ts`（内容寻址写入、引用计数、无引用清理）。
- [ ] 改造 `services/pages.ts`：`saveVersion` 走「临时目录 → 校验 → 落位 → manifest」；`versionHtml`/`currentHtml` 兼容 v1 旧布局（版本目录带 assets 全量）与 v2 新布局。
- [ ] 改造 `services/project.ts`：建项目时生成 `DESIGN.md` + `dom-tokens.json`（默认内置「无彩台账」）+ `pages.json`；`duplicateProject` 复制全部版本与资源。
- [ ] 内置「无彩台账」一套（DESIGN.md + tokens + preview.png），落地 `builtin-styles/`。
- [ ] 迁移服务 `services/migrate.ts`：pre-migrate 备份 → 逐项目迁移（tokens、pages.json、版本 manifest、资源去重、风格卡双文件、文档落盘、空 comments.json）→ 写报告 → 置版本号；支持重复执行跳过已完成项。
- [ ] 回滚：用 pre-migrate 备份整体恢复，完成后重建索引。
- [ ] `rebuildIndex()`：清索引表 → 扫描目录 → 重建 projects/pages/versions/docs/styles。
- [ ] 测试 `server/test/m0-protocol.test.ts`：DESIGN.md 与 tokens 往返序列化、缺键补全、非法颜色拒绝；哈希去重（同图两次只存一份）；版本写入失败回滚（注入校验失败）；选择器唯一性；迁移幂等（跑两次结果一致）；回滚后数据回到 v1 形态。

交付物：新目录结构可用，v1 数据可升级可回滚，索引可重建。

验收：PRD 验收 1、2、6，及「删掉 app.db 后能重建」。

风险控制：迁移必须用真实 v1 数据目录做 fixture（从当前 `~/SpaceDesignLocal/` 复制一份脱敏样本进 `server/test/fixtures/v1-data/`），不用手造数据。

### M1 MCP 服务内核（2.5 天）

目标：17 个工具可用，行为与界面一致，越界与非法输入被拦。

任务：

- [ ] 新增 `server/src/mcp/`：`stdio.ts`（入口，stdio transport）、`bridge.ts`（HTTP 客户端 + 服务自动拉起）、`tools/`（按域拆 4 个文件）、`guard.ts`（路径、体积、HTML 校验）、`log.ts`。
- [ ] 17 个工具按 PRD 6.2 实现，全部转调本机 HTTP API，不含业务逻辑。
- [ ] `workbench_session` 返回：数据目录、项目清单、默认风格、协议摘要、回写约定（这是 Agent 第一次调用就该拿到的上下文）。
- [ ] 守卫：路径必须在数据目录内；HTML ≤ 10MB；必须含 `<html`/`</html>`；拒绝 `file://`、`http://` 外链脚本（记警告不阻断，除 `<script src>` 指向外域）。
- [ ] 日志：每次调用记 `mcp_calls` 一行 + `mcp.log` 一行（工具、参数摘要、耗时、结果），不落 HTML 正文。
- [ ] 服务未启动时：`bridge` 尝试拉起 `node server/dist/index.js`，轮询 `/api/health` 最多 5 秒；失败返回「工作台未启动」。
- [ ] 测试 `server/test/m1-mcp.test.ts`：直接调用工具 handler（不启 stdio），逐个断言读写结果；越界路径拒绝；超限 HTML 拒绝；并发两次 `revise_prototype` 版本号连续不覆盖；服务不可达时错误信息可读。

交付物：`node server/dist/mcp/stdio.js` 可被任意 MCP 客户端启动。

验收：PRD 验收 3、4、5、15。

### M2 Agent 接入与事件通道（2 天）

目标：一键接入 6 家 Agent，写入安全可回退；Agent 写入后界面实时可见。

任务：

- [ ] `services/agents.ts`：检测 6 家（可执行文件或配置目录存在）；返回名称、配置路径、接入状态、最后检测时间。
- [ ] `services/mcpConfig.ts`：读原配置 → 备份到 `backups/mcp-config/` → 合并或写入条目 → 回读校验 → 返回结果；移除时精确删除自己写入的键，或恢复备份。
- [ ] 配置格式分两类：JSON（Claude Code、Cursor、VS Code、Claude Desktop、WorkBuddy）与 TOML（Codex）。实现时逐个对照当期官方文档确认字段，路径允许界面手填覆盖。
- [ ] 设置页「接入 Agent」区域：卡片列表、状态、接入/移除按钮、路径可编辑、失败原因展示。
- [ ] SSE 事件通道 `GET /api/events`：版本新增、评论变更、迁移进度、MCP 调用。仅本机，无鉴权（沿用 v1 边界）。
- [ ] 顶部 MCP 状态灯：未启用 / 已启用未连接 / 最近 24h 有调用；点开显示最近 5 条调用。
- [ ] Agent 写入提示：收到 `version.created` 且 `source=agent` 时，顶部提示「Agent 更新了《页面名》vN」，点击跳预览。
- [ ] 测试 `server/test/m2-agents.test.ts`：用临时目录伪造 6 家配置 → 接入写入正确 → 原文件有备份 → 移除后恢复原状 → 配置文件损坏时不写坏（先校验再写）。
- [ ] E2E：接入 → 状态变已接入 → 移除 → 恢复。

交付物：接入流程可用，事件可见。

验收：PRD 验收 10，及状态灯与提示。

### M3 元素评论（2.5 天）

目标：预览里点元素能留评论，评论能被 Agent 读到、能自动消解。

任务：

- [ ] 注入脚本 `web/public/preview-overlay.js`：由预览路由在返回 HTML 时注入（不改原文件）；实现元素拾取、高亮、坐标回传、选择器生成（调用与 `selector.ts` 同源的逻辑，前端内联一份并保证算法一致）、stale 校验。
- [ ] 预览容器通信：`postMessage` 双向；宿主只接受同源 iframe 消息；不 `allow-same-origin` 的限制下用 `postMessage` 传递，坐标由 iframe 内计算。
- [ ] `services/comments.ts` + 路由：增删改查、按页面/状态过滤、状态流转（open → resolved / stale）。
- [ ] 原型管理 UI：评论模式开关、点选高亮、输入弹层、画布标记点（按 rect 定位）、右侧评论抽屉（列表、跳转、标记已处理、删除）。
- [ ] 版本变化后：预览加载时校验所有 open 评论的选择器，失效转 `stale` 并提示「元素可能已变化，请确认或删除」。
- [ ] 评论进提示词：勾选「带上待处理评论」时按元素列出（选择器 + 原文）。
- [ ] 今日计划聚合：待处理评论数进项目卡片角标与今日计划；评论处理后对应待办自动完成。
- [ ] 测试 `server/test/m3-comments.test.ts`：CRUD、状态流转、stale 转换、按状态过滤、软删除后不再出现在 open 列表。
- [ ] E2E：点元素留评论 → 标记出现 → MCP 读到 → resolve → 标记消失。

交付物：评论闭环可用。

验收：PRD 验收 7、8、9。

### M4 风格库与 URL 抓取（2.5 天）

目标：12 套内置风格可用；粘网址能出风格卡。

任务：

- [ ] 补齐 11 套内置风格卡（加上 M0 的无彩台账共 12 套）：暖白纸质、冷灰专业、深色专注、大字报、极简留白、黑金、靛紫、暖陶衬线、终端绿、杂志排版、软圆角。每套含 `DESIGN.md` + `dom-tokens.json` + `preview.png`（预览图用 Playwright 生成一次并入库，运行时不生成）。
- [ ] `services/styleFiles.ts`：风格卡 DB ↔ 文件双向同步；文件被外部改动时重载并提示冲突。
- [ ] 风格卡编辑器改造：表单编辑写入双文件；展示 `DESIGN.md` 原文预览。
- [ ] `services/urlCapture.ts`：fetch（8s 超时、5MB 上限、仅 http/https）→ cheerio 解析 `<style>` 与内联 style → postcss 提取颜色/字体/字号/圆角/间距 → 归一化为 tokens → 生成卡与预览。
- [ ] 失败处理：需要登录、403、超时、体积超限，分别给不同提示，并引导「粘贴 HTML」。
- [ ] 「套用到项目」：写项目根 `DESIGN.md` + `dom-tokens.json`，更新 `projects.style_id`，提示会影响后续 Agent 生成。
- [ ] 风格卡对比：两卡 token 差异表（新增/缺失/改值）。
- [ ] 测试 `server/test/m4-styles.test.ts`：12 套卡结构校验（键齐全、颜色格式、数值范围）；URL 抓取用本地 fixture HTML（不起外网）；超时与超限分支；套用后项目根文件内容正确。

交付物：风格库可用，抓取可用。

验收：PRD 验收 11、12。

### M5 提示词协议版 + 文件监听 + 全局搜索（2 天）

目标：提示词从「一段话」升级为「协议 + 绝对路径 + 禁止项」；外部改动自动存版；搜索服务端化。

任务：

- [ ] 重写 `shared/src/prompt.ts`：新增协议段（项目绝对路径、页面绝对路径、`DESIGN.md` 路径、只能改这个文件、不得新建目录、不得引入外部 CSS 框架、不得改 `DESIGN.md`、输出完整 HTML 不省略）；保留 v1 模板为 `legacy=1` 选项。
- [ ] 提示词工作台双路径 Tab：「让 Agent 直接做」（已接入时展示一句可直接粘的话 + 建议工具名）与「复制提示词」。
- [ ] 评论带入、文档摘要带入开关。
- [ ] 文件监听升级 `workers/watcher.ts`：监听各页面 `index.html`，3s 防抖，自写抑制，变更后自动存版并广播事件；设置可关。
- [ ] 全局搜索：FTS5 索引写入（项目/页面/文档/风格卡），`GET /api/search`，首页搜索框接入，结果分组并可跳转。
- [ ] 顺手修 v1 遗留：前端路由级 code splitting（当前单 chunk 923KB）。
- [ ] 测试：提示词快照（含协议段与路径）；监听防抖（连续 3 次写入只产生 1 个版本）；自写不触发；搜索 1000 条数据 < 200ms；索引重建后搜索结果一致。

交付物：提示词协议版上线，监听与搜索可用。

验收：PRD 验收 13、14、16。

### M6 文档文件化与收尾验收（2 天）

目标：全部 P0/P1 落地，全量回归通过与文档更新。

任务：

- [ ] 文档正文落 `docs/<id>.md` + `docs.json`；`updateDoc` 同步写文件与索引；冲突时以文件为准并提示。
- [ ] 上下文包导出：一份 md（文档正文 + 页面清单 + 风格约束 + 待处理评论）+ 可选页面 HTML 打包 zip。
- [ ] 设置页补齐：数据版本与迁移入口、迁移报告、回滚、MCP 日志、文件监听开关、索引重建。
- [ ] 更新 `README.md`：v2 能力、目录协议说明、MCP 接入步骤、迁移与回滚、常见问题。
- [ ] 全量回归：v1 的 12 条验收 + v2 的 17 条；单测、E2E、类型、lint、构建全绿。
- [ ] 性能核对：冷启动 < 2s、搜索 < 200ms、保存 < 300ms、MCP 读 p95 < 100ms。
- [ ] 用真实数据目录做一次完整演练：备份 → 迁移 → 使用 → 回滚 → 再迁移。

交付物：v2 可交付版本 + 文档。

验收：PRD 第 11 节全部 17 条。

## 6. 工作量汇总

| 里程碑 | 内容 | 天数 | 前置 |
| --- | --- | --- | --- |
| M0 | 协议层与数据迁移 | 3.5 | — |
| M1 | MCP 服务内核 | 2.5 | M0 |
| M2 | Agent 接入与事件通道 | 2.0 | M1 |
| M3 | 元素评论 | 2.5 | M0 |
| M4 | 风格库与 URL 抓取 | 2.5 | M0 |
| M5 | 提示词协议版 + 监听 + 搜索 | 2.0 | M0、M3 |
| M6 | 文档文件化与收尾验收 | 2.0 | 全部 |
| 合计 | | 17.0 | |

并行建议：M1 与 M3 可同时开（一个写后端工具层，一个写前端拾取层），M4 可与 M1/M3 并行。串行最慢 17 天，合理并行可压到 13–14 天。

## 7. 验收标准映射

| PRD 验收 | 覆盖里程碑 | 验证方式 |
| --- | --- | --- |
| 1 v1 数据迁移一致、可回滚 | M0 | 真实 v1 fixture 迁移 + 数量比对 + 回滚 |
| 2 协议文件存在且与界面一致 | M0 | 读文件断言 + 手改 tokens 重载 |
| 3 Agent 能列出项目与页面 | M1、M2 | 接入后真实调用 |
| 4 Agent 改页面生成新版本 | M1 | MCP `revise_prototype` + 界面断言 |
| 5 连续改两次版本连续 | M1 | 并发写测试 |
| 6 带图页面资源不重复 | M0 | 哈希计数断言 |
| 7 点元素留评论并落盘 | M3 | E2E + `comments.json` 断言 |
| 8 resolve 后消失且留历史 | M3 | E2E |
| 9 选择器失效转 stale | M3 | 换版后预览校验 |
| 10 接入/移除且原配置有备份 | M2 | 临时配置目录测试 |
| 11 内置 12 套风格可用 | M4 | 结构校验 + 套用断言 |
| 12 URL 抓取成功与失败分支 | M4 | 本地 fixture + 错误路径 |
| 13 提示词含路径与约束 | M5 | 快照 |
| 14 未接入时人工路径仍可用 | M5 | 关闭 MCP 跑 E2E |
| 15 非法 HTML 被拒且无残留 | M1 | 注入非法输入 + 目录无新增 |
| 16 搜索 200ms 内返回 | M5 | 1000 条数据压测 |
| 17 v1 全量回归 | M6 | 原有 7 项 E2E 全跑 |

## 8. 测试策略

| 层级 | 范围 | 工具 |
| --- | --- | --- |
| 纯函数单测 | 协议序列化、token 校验、选择器、哈希、提示词 | Vitest（快、无 IO） |
| 服务集成 | 迁移、评论、风格文件同步、抓取、搜索 | Vitest + 临时数据目录（每个用例独立 tmp） |
| MCP 工具 | 17 个工具 handler、守卫、并发 | Vitest，直接调 handler 不启 stdio |
| E2E | 接入、评论闭环、Agent 写入提示、人工回写、搜索跳转 | Playwright，独立数据目录，命令内先清空再启动（沿用 v1 修好的方式） |
| 迁移演练 | 真实 v1 目录 | 脚本 + 手工核对清单 |
| 性能 | 搜索、保存、冷启动、MCP | 脚本采样，记录在 README |

硬要求：

- 每个里程碑必须有测试，测试不过不进下一阶段。
- 不允许删测试、跳过测试、降低断言来「通过」。
- 迁移相关测试必须使用真实 v1 数据 fixture，不用手造样本。

## 9. 风险与应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 迁移破坏 v1 数据 | 高 | pre-migrate 全量备份 + 幂等 + 回滚 + 真实 fixture 演练；迁移前不删任何原文件，只新增 |
| MCP 与界面双写冲突 | 高 | MCP 只走 HTTP，不直连数据库；服务端单写入口 + 事务 |
| Agent 配置格式变动 | 中 | 只写确定字段、写前备份、写后回读校验、路径可手动指定、失败可一键还原 |
| 元素选择器不稳定 | 中 | 四级优先策略 + 唯一性校验 + 失效转 stale 不丢评论 |
| URL 抓取受限（登录/反爬） | 中 | 超时与体积上限、明确失败提示、回退粘贴 HTML |
| 资源改造影响旧版本读取 | 中 | 读取层兼容 v1/v2 两种布局，迁移不移动旧版本目录，只补 manifest |
| SSE 在长时间挂起后断连 | 低 | 前端自动重连 + 心跳 25s |
| 12 套风格卡质量参差 | 低 | 每套必须通过结构校验脚本 + 人工过一遍预览图 |
| 打包体积继续膨胀 | 低 | M5 做路由级分包，构建阈值告警 |

## 10. 交付定义（Definition of Done）

一个里程碑算完成，必须同时满足：

1. 任务清单全部勾选，或明确记录未做项及原因。
2. 该里程碑测试通过，且全量已有测试不回归。
3. 类型检查、ESLint、构建通过。
4. 涉及界面的，实际打开看过，布局与视觉规范一致。
5. 涉及数据的，用真实目录验证过，不只是测试用例通过。
6. 更新本里程碑相关的 README 段落。

## 11. 开工顺序建议

先做 M0，不要先做 MCP。原因：MCP 的工具签名依赖协议层的文件布局与 token 格式，协议没定就写工具，后面必然返工。M0 完成后，M1 与 M3 并行，M4 插空，最后 M5、M6 收口。
