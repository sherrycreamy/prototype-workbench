# 原型工作台（本地版 · v2）

个人使用的本机原型工作台。管理 HTML 原型、风格卡、需求文档；勾选内容拼出提示词，交给本机 AI Agent 生成或修改 HTML；结果回写后自动形成新版本，随时回溯。

**v2 的核心变化：文件是唯一真源。** 所有内容都以明文文件存在数据目录里，SQLite 降级成「可随时重建的索引」——删掉 `app.db` 不会丢任何内容，只会丢一点查询速度。同时开放 MCP 服务，Agent 可以直接读写项目数据，而不是只靠复制粘贴提示词。

所有数据保存在本机，不联网、不上传、不同步。

## 环境

- Node.js 22+、npm 10+
- macOS / Windows / Linux（只要 Node 可用）

## 启动

```bash
npm install
npm run dev          # 开发模式：Fastify 4321 + Vite 5173，浏览器打开 http://127.0.0.1:5173
```

生产模式（单服务，Fastify 同时托管前端）：

```bash
npm run build
npm start            # http://127.0.0.1:4321
```

启动后会自动打开浏览器；如果自动打开失败，手动访问上面显示的地址即可。

日常使用可以双击项目根目录的 `启动原型工作台.command`（macOS，可拖到桌面或 Dock）：缺依赖会自动装、缺产物会自动构建、已在运行就直接开页面、关窗口即停服务。脚本还会自动挑一个能加载数据库模块的 Node，所以默认 Node 是 24 也不影响双击启动。

**Node 版本必须和原生模块匹配。** `better-sqlite3` 是按某个 Node 大版本的 ABI 编译的，`npm install` 时用哪个版本，之后就得用哪个版本跑。混用会报 `ERR_DLOPEN_FAILED` + `NODE_MODULE_VERSION` 不匹配。手动在终端跑时如果遇到，两种解法：

```bash
npm rebuild better-sqlite3   # 在当前 Node 下重建（要联网下载预编译包）
# 或改用安装依赖时的那个 Node
```

## 数据目录

默认 `~/SpaceDesignLocal/`。可用环境变量覆盖：

```bash
SD_DATA_DIR=/path/to/data npm start
SD_PORT=4321 npm start
```

目录结构（v2 协议）：

```
~/SpaceDesignLocal/
├── app.db                          # 索引，可删可重建
├── projects/<项目ID>/
│   ├── project.json                # 项目元信息
│   ├── DESIGN.md                   # 套用风格后生成的视觉约束（Agent 先读这个）
│   ├── dom-tokens.json             # 设计令牌（颜色/字号/圆角/间距）
│   ├── prototypes/
│   │   ├── pages.json              # 页面清单，与 DB 同名镜像
│   │   └── <页面ID>/
│   │       ├── index.html          # 当前版本，也是 Agent 回写目标
│   │       ├── meta.json
│   │       ├── comments.json       # 该页的元素评论
│   │       ├── thumbnail.png
│   │       └── versions/v1/
│   │           ├── index.html      # 历史版本，永不覆盖
│   │           └── manifest.json
│   ├── docs/
│   │   ├── docs.json               # 文档清单
│   │   └── <文档ID>.md             # 文档正文
│   ├── styles/<风格ID>/
│   │   ├── DESIGN.md               # 该风格卡的约束说明
│   │   └── dom-tokens.json
│   └── assets/                     # 截图等资源
├── templates/
├── trash/                          # 回收目录（软删除）
├── logs/mcp.log                    # Agent 调用日志（只记工具名与参数摘要）
├── migrations/v2-report.json       # 最近一次升级报告
└── backups/backup-YYYYMMDD-HHMMSSmmm.zip
```

**改文件 = 改数据。** 用任何编辑器改 `index.html`、`docs/<id>.md`、`DESIGN.md`、`dom-tokens.json`，工作台会检测到并把它吸收成新版本（见下方「文件监听」）。反过来，在工作台里改内容也会立刻写回文件。

**刷新、关闭浏览器、重启服务、重启电脑，数据都不会丢失。**

## 使用主流程

1. 首页新建项目，或「从本机导入」选择含 HTML 的文件夹。
2. 进入项目 → 原型管理 → 新增页面（粘贴 HTML / 导入文件 / 留空建空白页）。预览里点「编辑文字」可以连续改多处文字，改完点「保存修改」才生成一个新版本，点「取消」丢弃改动；「与上一版对比」按当前正在预览的版本比，只有真正是当前版的那一栏才标「当前版」。预览工具栏的「全屏」会把同一个预览铺满屏幕（不重载页面、不丢滚动位置和评论标记），按 Esc 或点「退出全屏」返回；对比视图下先退出对比再全屏。全屏面板是不透明的独立最高层，底层菜单、项目标题、页面列表都不会再透上来叠在一起。全屏下点「评论 N」或点画布上的评论标记，右侧评论抽屉同样会弹出（浮在全屏层之上、从全屏条下方开始，右上角「退出全屏」仍可点），评论输入框也会自动避开抽屉。
3. 风格与素材库 → 「添加素材」存网址/截图/HTML，「新建风格卡」直接建一张可编辑的空白卡；12 套内置风格可复制套用，也能填网址抓取配色，或手改 `dom-tokens.json`。套用后项目根会落 `DESIGN.md` + `dom-tokens.json`。想把两套揉成一套：风格卡 → 「对比」→ 在差异表里逐项点选要取哪边的值 → 合成一张新卡，未选的项跟随左边。
4. 提示词工作台 → 勾选原型 + 填需求 → 生成提示词。提示词是**协议版**：给出项目根、`DESIGN.md`、`dom-tokens.json` 三条绝对路径 + 页面 ID + 必须遵守的约束 + 要求的完整输出。
5. 两条路走：**复制提示词**去任意 Agent 手动执行；或接好 MCP 后点「让 Agent 直接做」，一句话让它自己调工具。
6. Agent 产出后回写（粘贴 HTML 或选本机文件）→ 自动生成新版本；如果开了文件监听，Agent 直接写 `index.html` 也会自动存版。
7. 需求文档 → 从 PRD 模板新建 → 左侧看原型、右侧写 Markdown（自动保存）→ 把预览滚到要截的位置，点「截取画面」：服务端按**预览窗口实际尺寸 + 当前滚轮位置**截那一屏（不再固定 1200×800 从顶部截），插到**光标处**；想一次截全点「截取整页」拿长图。拖入本地图片则插到**松手那一行**，下方截图条点一下也插到光标处（不会一律追加到文末）→ 工具栏「导出格式」可选 **Markdown (.md)** 或 **Word (.docx)**，选择记在本机、下次打开保持；md 含图时打包 zip，docx 会把截图真正嵌进 Word 文档（含图时会把图片放进 `word/media`）。**正文真源始终是 `.md`**，编辑器、Agent 写回、版本、搜索都不变。「写文档提示词」让 Agent 把 Markdown **写回这篇文档自己的 .md 文件**（或用 `update_doc`），不改原型 HTML。PRD 模板在设置里可以编辑正文，也能从本机导入 `.md` / `.txt` / `.doc` / `.docx`（Word 会转成 Markdown 后入库）。
8. 想归档或换机器：提示词工作台 → 「导出上下文包」，一份 md 含页面清单、风格约束、待处理评论、文档正文；也可以打成 zip 连页面 HTML 一起带走。
9. 想把原型交给设计工具：原型管理 → 「导出设计包」，产出 `design-bundle/`（节点树 + 令牌映射 + SVG/PNG + 资源），可下载 zip；详见下方「设计包导出」。**这是中间格式，不是 `.fig` / `.rp`**。
10. 左侧菜单**右上角的小图标**用来收起/展开侧边栏：收起后变成 56px 图标条，图标仍在右上角，点一下就能展开。状态存在本机，刷新/重启都保持；悬停能看名称，点图标照样切页。
11. 总览 / 今日计划：新增待办时选「原型页面」或「需求文档」并**挑到具体对象**（没选对象不能提交）；列表里点对象名会直接进到那一页的预览 / 那篇文档的正文，不再只跳模块列表。「待处理评论」区块点任意一条，会跳到对应原型页并**默认展开右侧评论列表**，同时高亮那条评论、把预览定位到对应元素；来自评论的待办同理。不带这个深链参数进入原型页时，抽屉仍是默认关闭。

## 接入 MCP（让 Agent 直接读写）

工作台自带一个本地 stdio MCP 服务（21 个工具），Agent 通过它读写项目，**不直连 SQLite**。

工具按域分五组：

- 项目：`list_projects` / `get_project` / `workbench_session`
- 原型：`list_prototypes` / `get_prototype` / `create_prototype` / `revise_prototype` / `add_page`
- 资产：`list_styles` / `get_style` / `create_style`、`list_elements` / `get_element`（素材库：网页、截图、HTML 片段，列表只给摘要，取正文按 id）
- 文档与评论：`list_docs` / `get_doc` / `create_doc` / `update_doc`、`list_comments` / `resolve_comment`
- 设计包：`list_export_formats`（先看能转什么）/ `export_design_bundle(pageId, version?)`（返回本机产物绝对路径）

设置页 → 「接入 Agent」会显示当前可用的配置和一条复制即用的命令。手动配置时（以 Claude Code 为例）：

```json
{
  "mcpServers": {
    "prototype-workbench": {
      "command": "/绝对路径/node",
      "args": ["/绝对路径/prototype-workbench/server/dist/mcp/stdio.js"],
      "env": {
        "SD_DATA_DIR": "/absolute/path/to/SpaceDesignLocal",
        "SD_HOST": "127.0.0.1",
        "SD_PORT": "4321"
      }
    }
  }
}
```

要点：

- `SD_DATA_DIR` 必须和界面里的数据目录一致，否则 Agent 看到的是另一套数据。
- MCP 进程只通过 HTTP 适配层访问服务端，所以**界面服务要开着**（`npm start`）。
- 每次工具调用都会记进 `logs/mcp.log`，界面上「设置 → 数据与迁移 → Agent 调用日志」也能看到最近 20 次。

## 设计包导出（design-bundle）

在原型管理页点「导出设计包」，默认导出当前版本；先用版本下拉切到历史版本，导出的就是那一版。产物落在 `projects/<项目ID>/exports/design-bundle/<页面ID>/`，界面给「下载 zip」，`GET /api/pages/:id/export/bundle` 也能直接取。

| 文件 | 内容 |
| --- | --- |
| `tree.json` | 浏览器实测的节点树：bbox、`getComputedStyle` 精选字段、颜色归一为 hex、直接文本、图片引用、层级与元素选择器（和评论锚点同一套规则）、归一字体 |
| `tokens.json` | 项目 `dom-tokens.json` / `DESIGN.md` → Figma Variables（COLOR 带 0–1 RGBA / FLOAT）、textStyles、effects，以及 Axure 样式表与调色板 |
| `page.svg` | 按节点 bbox 重建的可编辑矢量结构图（矩形 + 文本 + 图片），不是浏览器渲染截图 |
| `page.png` | 本机浏览器实拍位图，像素级对照用 |
| `assets/` | 页面引用的本地图片与 data URI，按内容哈希去重收进来 |
| `manifest.json` | 版本、HTML 文件与 sha256、文件清单、节点/资源/外链计数、警告；清单不含自身（它无法记录自己的字节数） |

接口：`GET /api/export/formats`（格式与保真度契约）、`POST /api/pages/:id/export`（body 可带 `version` / `viewport`）、`GET /api/pages/:id/export`（上次导出清单）、`GET /api/pages/:id/export/file?name=tree.json`（读单个产物，路径限制在导出目录内）、`GET /api/pages/:id/export/bundle`（zip）。Agent 用 `export_design_bundle` 拿到的就是这些文件的本机绝对路径。

**纯本地约束**：浏览器把相对资源解析到虚构域名 `http://sd.local`，所有请求由服务端从本机磁盘兑现；外域请求一律拦截并记进 `externalResources`，**不联网抓取、不上传原型内容**，字体找不到时归一到 `system-ui` / `PingFang SC` 等本机字体栈。导出目录在 `exports/` 下，不写 `index.html`、不产生新版本。

**保真度边界**：能转布局位置尺寸、颜色字号字重行高圆角间距、文本与图片、DOM 层级；转不了 CSS 动画/伪元素/响应式、JS 交互，以及 Axure 的动态面板/中继器/条件逻辑。`.fig`（ZIP + Kiwi 编码）与 `.rp` 都是私有格式、无公开写入 API，所以本包是**下游导入侧的输入**，不是可直接打开的设计文件：

- 纯本地 Figma：写一个本地插件读 `tree.json` + `tokens.json`，用 `createFrame` / `createText` / `createNodeFromSvg` 建图层（本次未做，属导入侧）。
- Figma 官方 MCP：零开发，但要联网 + Figma 账号与席位，原型内容会上传云端，**与本机原则冲突，本项目不接入**。
- Axure：只能消费 `page.svg` / `page.png` 做图片元件或可粘贴中间物，交互必须重做；不建议自研 `.rp` 生成器。

## 升级、迁移与回滚

v1 数据（只有 `app.db`）第一次用 v2 打开时，需要升级到文件结构。

- 界面：设置 → 数据与迁移 → 「检查并升级数据」。升级前**自动整包备份**，升级后显示每个项目迁移了多少页面/版本/文档/风格。
- 命令行：不用命令行，界面就够了。
- **回滚**：同一区块的「回滚到升级前」，用升级前备份覆盖当前数据；回滚前也会先自动备份当前状态。
- 升级报告存在 `migrations/v2-report.json`，界面上能看到最近一次结果。

常见提示：

- `需要升级` = 数据目录里还有 v1 内容，点一次升级即可。
- `已是最新` = 无需操作。
- 升级只动文件结构，不改历史版本内容；升级失败会保留备份，可直接回滚。

## 文件监听

Agent 或编辑器直接改文件时，工作台会把这些改动变成版本：

- 只认 `projects/<pid>/prototypes/<pageId>/index.html`，别的文件不管。
- 连续改动按防抖窗口合并（默认 3 秒，可在设置里改），只存最后一次内容。
- 工作台自己写的文件会被「自写抑制」挡掉，不会自己给自己造版本。
- 内容没变化就不存版。
- 设置 → 「文件监听」可以随时关掉，并看到最近事件。

## 全局搜索

首页搜索框：项目名、页面名、文档正文、评论、风格卡一起搜。

- 3 个字及以上走 FTS5 trigram，支持中文子串；1–2 个字退回 `LIKE`。
- 搜索命中会直接跳转到对应位置。
- 索引坏了或删了 `app.db`：设置 → 「重建索引」，几秒内从文件重建完毕，结果与之前一致。

## 备份与恢复

设置页可「立即备份」，把整个数据目录打包成 `backups/` 下的 zip；可从备份恢复，**恢复前会自动先备份当前数据**，并需二次确认。所有删除都是软删除，进本机回收站，可在首页「回收站」恢复。

## 测试

```bash
npm test             # 单元测试（Vitest，shared + server + web）
npm run e2e          # Playwright E2E：验收主线 + 各里程碑回归用例
npm run test:all     # 单测 + E2E
npm run typecheck    # TypeScript 类型检查
npm run lint         # ESLint
```

首次运行 E2E 需要 Chromium（安装依赖时已含）；如缺失，执行 `npx playwright install chromium`。E2E 使用独立数据目录 `/tmp/pw-e2e-data`，每次运行前自动清空，不影响你的真实数据。

另外两个一次性脚本（都要先 `npm run build`）：

```bash
npm run perf      # 性能核对：造 20 项目 / 100 页面，量冷启动、保存、搜索、MCP 读
npm run drill     # 迁移演练：备份 → 迁移 → 使用 → 回滚 → 再迁移，全程走真实接口
```

两个脚本都用 `/tmp` 下的临时数据目录，跑完可以直接删。

**参考数值**（在一台 8GB 内存的 macOS 开发机上测得，负载较高时）：保存新版本 p95 ≈ 100ms，搜索 p95 ≈ 30–45ms，MCP 读 p95 ≈ 10ms。冷启动 2–3.5s，其中约 1.1s 是 Node 加载 Fastify / better-sqlite3 的固定开销（本机单是 `import('fastify')` 就在 0.7–2.5s 之间抖动），建库 50ms、样式物化 3ms、监听端口 55ms —— 也就是说 2s 目标的瓶颈在运行时加载，不在我们的初始化逻辑。

## 常见问题

- **端口被占用**：用 `SD_PORT=其它端口 npm start` 换端口。
- **预览里外链图片/样式缺失**：优先使用自包含 HTML；导入时会复制同目录资源并重写相对路径。
- **改成中文搜不到**：1–2 个字会退化为模糊匹配，速度略慢但结果齐全；3 个字以上才走索引。
- **Agent 写了文件但没生成版本**：检查设置里「文件监听」是否开着，以及文件路径是否正好是 `prototypes/<页面ID>/index.html`。
- **Agent 看到的还是旧内容**：MCP 读的是文件，界面读的是索引+文件合并结果；如果手改了文件，刷新一下页面即可（读取时会自动同步）。
- **首次进原型页预览一片空白**：多半是预览接口首次请求没成功（服务刚重启、端口切换、请求超时）。现在数据没到会显示「正在加载预览…」，请求失败会显示原因并给「重试」按钮，不会再挂一个空 iframe 假装预览存在；切一下版本或进入对比也能触发重新读取。
- **评论待处理数变 0，抽屉提示「元素已变化」**：以前预览历史版本时会拿那个版本的 DOM 去校验当前版本的评论，一次没命中就把评论永久标失效，且不会恢复。现在只在预览当前版本时校验，元素重新命中会自动恢复成待处理；预览历史版本时画布不再画评论标记。改过预览注入脚本后需重启服务一次，重启并刷新页面，之前被误判的评论会自愈。
- **「截取画面」总是截到页面顶部 / 内容不全**：旧版固定 1200×800、永远从 `(0,0)` 截。现在点按钮时会向预览 iframe 要当前滚轮位置和可视区尺寸，服务端按同尺寸渲染、滚到同一位置截当前视野；原型用内部 `overflow:auto` 容器滚动时也能识别（传容器选择器）。想一次拿全用旁边「截取整页」，整页超过 16000px 会提示按滚轮位置分段截。改了预览注入脚本和服务端，**需要停掉界面服务再双击 `启动原型工作台.command` 重启一次**，重启后刷新页面；没重启时预览脚本旧，会退回按 iframe 尺寸从顶部截。
- **点待办还是只进到列表页**：只有老数据（只存了关联类型、没存具体对象 id）会退回模块列表；现在新建待办必须选到具体对象，按钮上也会直接显示对象名。想给老待办补关联，删掉重建一条即可（暂未提供改关联对象的编辑入口）。
- **全屏预览怎么退出**：点右上角「退出全屏」，或按 Esc（焦点在主界面时）；焦点在预览 iframe 里时用按钮更稳。全屏只改外层容器定位，不重挂 iframe，滚动位置和评论标记都保留。
- **全屏后顶部一堆文字叠在一起**：旧代码用了不存在的 `--bg` 变量，全屏面板实际是全透明的，底层侧边栏、项目标题、页面列表和按钮全透上来。现在面板改成不透明的 `var(--surface)` 并提到最高层，全屏条、版本条、工具栏也显式给了不透明背景；这是纯前端改动，重新构建后**刷新页面**即可，不用重启服务。
- **全屏下点「评论」没有弹出抽屉**：抽屉原本是 `z-index: 50` 的浮层，被 `z-index: 2000` 的不透明全屏面板整块盖住——其实 DOM 已经渲染了，只是看不见。现在全屏时抽屉提到全屏层之上、从全屏条下方开始（不遮「退出全屏」），评论输入框也会避开抽屉右侧；退出全屏后抽屉仍保持展开、层级回到普通浮层。这是纯前端改动，刷新页面即可。
- **「截取画面」提示截图失败**：需要本机 Playwright Chromium；没装时按钮会给出可读提示，也可以用「添加素材 → 截图」或手动拖图进正文。
- **截图风格提取不准**：截图只自动取主色，字号/圆角/间距给默认值，可在风格卡里手动修改，或直接编辑 `dom-tokens.json`。
- **导出的文档图片丢失**：含本地图片的文档会导出为 zip（Markdown + assets 目录），解压后图片正常显示。
- **升级后想回到旧版**：设置 → 数据与迁移 → 「回滚到升级前」。注意回滚会丢弃升级后新产生的改动（回滚前的状态仍会留一份自动备份）。
- **点「导出设计包」提示失败 / 接口 404**：导出是服务端新增路由，**只刷新页面不够**，需要停掉界面服务再双击 `启动原型工作台.command` 重启一次；重启后刷新页面即可。导出还需要本机 Playwright Chromium（和「截取画面」同一个依赖）。
- **导出的文件能直接被 Figma / Axure 打开吗**：不能。`design-bundle` 是中间格式，`.fig` / `.rp` 是私有格式且没有公开写入 API；Figma 需要本地插件读 `tree.json`，Axure 只能用 `page.svg` / `page.png` 做图片元件，交互要重做。
- **导出后外链图片不见了**：纯本地原则下不联网下载外域资源，被拦下的地址都记在 `tree.json` 的 `externalResources` 与 `manifest.json` 的警告里。把图片改成 `./assets/...` 这样的本地相对路径再导出即可。
- **PRD 模板能用 Word 文件吗 / 文档格式怎么选**：能。设置 → PRD 模板 → 导入 `.doc` / `.docx`，本机服务端读 `word/document.xml` 还原标题、列表、表格、粗斜体与超链接，转成 Markdown 存进模板表；文档页工具栏的「导出格式」下拉可选 `.md` / `.docx`，偏好存本机，刷新/重启都保持。全程不联网、不调用 Word / LibreOffice，也不改文档正文的 `.md` 真源。
- **Word 导入/导出会丢什么**：老 `.doc` 是二进制格式，只能用 macOS 自带 `textutil` 降级成纯文本，标题/表格/图片格式会丢（界面会明确提示，建议另存为 `.docx`）；`.docx` 里的图片无法还原成本地相对路径，导入时变成 `[图片]` 占位并给警告。反向导出 `.docx` 时，`../assets/` 下的截图会真正嵌进 `word/media`，只有图片文件缺失才给警告；CSS 动画、JS 交互本来就不属于 Word 文档范畴。

## 版本控制与公开仓库

本仓库托管在 GitHub（公开）：`https://github.com/sherrycreamy/prototype-workbench`。仓库里只有设计文档、源码与测试，**没有任何运行时用户数据**；根目录另有 `README.md`、`CONTRIBUTING.md`、`CHANGELOG.md` 作为总入口。

- **不入库**：`node_modules/`、`dist/`、`test-results/`、`playwright-report/`、`*.log`、数据库文件、`.env*`、`.DS_Store`、`.workbuddy/`（本地会话状态，仅保留在本机磁盘）。规则见根目录 `.gitignore` / `.gitattributes`。
- **用户数据不入仓库**：默认数据目录 `~/SpaceDesignLocal/` 在仓库之外；原型 HTML、文档、评论、导出包都属于运行时数据，不会被提交。文档与测试里的 `/absolute/path/...`、`/Users/me/...` 都是占位符，不是真实路径。
- **发布前脱敏**：仓库不含真实工作区绝对路径、账号邮箱、会话标识、密钥或本机用户名；提交使用 GitHub 提供的 noreply 邮箱。
- **提交约定**：每完成一个可独立验证的改动（功能 / 修复 / 文档同步）提交一次；纯检查、临时调试、验证未通过的改动不提交。提交前至少确认 typecheck、lint 与相关测试通过。

## 技术栈

Node 22 + TypeScript + Fastify 5 + SQLite（better-sqlite3，WAL，`user_version` 管 SQL 迁移）+ FTS5 trigram；React 19 + Vite 6 + TanStack Query 5 + Zustand 5 + Radix + 原生 CSS（`web/src/styles/tokens.css` 统一设计令牌）；本地 stdio MCP + Playwright Chromium；Vitest + Playwright 测试。视觉遵循 `visual-spec.md`（achromatic-ledger 方向）。
