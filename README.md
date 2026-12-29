<p align="center">
  <b>简体中文</b> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/banner-dark.png">
      <img alt="FishBone — 个人开发者的项目管理桌面工作台" src="docs/screenshots/banner-light.png" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest"><b>下载安装</b></a> ·
  <a href="#联系我们">联系我们</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#功能特性">功能特性</a> ·
  <a href="#git-与调用记录">Git 与调用记录</a> ·
  <a href="#mcp-与-agent">MCP</a> ·
  <a href="docs/architecture.md">架构</a> ·
  <a href="#许可证与商用">许可</a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest">
    <img alt="最新版本" src="https://img.shields.io/github/v/release/taokoplay/FishBone?label=release&sort=semver"></a>
  <img alt="支持平台" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-6e6e73">
  <a href="https://www.electronjs.org/">
    <img alt="Electron 39" src="https://img.shields.io/badge/Electron-39-47848F?logo=electron&logoColor=white"></a>
  <a href="https://react.dev/">
    <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black"></a>
  <a href="https://github.com/WiseLibs/better-sqlite3">
    <img alt="SQLite" src="https://img.shields.io/badge/SQLite-better--sqlite3-003B57?logo=sqlite&logoColor=white"></a>
  <a href="LICENSE">
    <img alt="源码可见、非商业许可" src="https://img.shields.io/badge/license-source--available-orange"></a>
</p>

FishBone 是面向**个人开发者**的桌面工作台。你可以把灵感转成需求，跟踪 BUG，查看各项目的 Git 提交，再把已完成的任务整理成版本说明。项目数据保存在本机，笔记留在自己的 Obsidian Vault 里，也可以通过 MCP 让 Agent 协助整理。

<p align="center">
  <a href="docs/screenshots/overview.png">
    <img alt="FishBone 项目概况" src="docs/screenshots/overview.png" width="100%">
  </a>
</p>

## 功能特性

- 🗂 **多项目工作台**：项目按分类归档，图标、简介、支持设备（iOS / 安卓 / Web / macOS…）都可以配置；项目文件夹带 `.fishbone/project.json` 标识，丢失或不完整时能检测并修复。
- 💡 **灵感**：随手记 + 月历 + 标签筛选；状态分「存储中 / 已采纳 / 已放弃」，未归属的灵感留在全局池，一键收进当前项目，也能转成需求并保留溯源。
- ✅ **需求 / BUG**：同一套表格与右侧抽屉，字段覆盖来源、优先级 / 严重程度、状态、分类、标签、版本、关联灵感与附件；分页、排序、筛选都在数据层完成。
- 🚀 **版本迭代**：正式版 / 内测 / 公测双通道，测试包按正式版分组、可拖拽排序；发布记录能关联需求与 BUG 并生成三段式更新说明。
- 📚 **知识库**：直接绑定 Obsidian Vault，原地预览和编辑 Markdown，支持 `[[双链]]`、标题导航、图片与视频放大，以及 HTML / PDF / Office 只读预览。详见[知识库说明](docs/knowledge-base.md)。
- **[Git 统计与调用记录](#git-与调用记录)**：查看所有仓库或单个项目的代码趋势，也能按凭证核对 Agent 和桌面端的操作。
- 🤖 **MCP / Agent**：本地 HTTP 端点 + Bearer 令牌；Agent 可以查询、写入、整理知识库与任务；写操作可关，收录提议先进右上角确认浮窗（可自动确认、编辑或忽略）。
- 🔍 **全局搜索**：`⌘K` 覆盖知识库文档、需求、BUG 与版本，按类型分组、支持分类筛选后直接跳转。
- 🎨 **界面**：三栏布局 + 玻璃质感材质；浅色 / 深色跟随系统，Windows 11 支持 Mica / 亚克力；侧栏可收缩，项目栏可拖宽。
- 💾 **本地优先**：数据落在本地 SQLite，知识库读写直接在你的 Vault 目录里完成，不经过任何服务端。
- 🪶 **零环境安装**：安装包自带 Electron 运行时，终端用户不需要 Node / 数据库 / 联网。

## 界面预览

| 灵感（项目概况 · 灵感） | 任务清单 |
|---|---|
| [![灵感](docs/screenshots/inspiration.png)](docs/screenshots/inspiration.png) | [![任务清单](docs/screenshots/tasks.png)](docs/screenshots/tasks.png) |

| 版本迭代 | 知识库（Obsidian Vault） |
|---|---|
| [![版本迭代](docs/screenshots/versions.png)](docs/screenshots/versions.png) | [![知识库](docs/screenshots/knowledge.png)](docs/screenshots/knowledge.png) |

| 全局搜索（⌘K） | 甘特图 |
|---|---|
| [![全局搜索](docs/screenshots/search.png)](docs/screenshots/search.png) | [![甘特图](docs/screenshots/gantt.png)](docs/screenshots/gantt.png) |

| 控制舱 | 深色主题 |
|---|---|
| [![控制舱](docs/screenshots/cockpit.png)](docs/screenshots/cockpit.png) | [![深色主题](docs/screenshots/dark.png)](docs/screenshots/dark.png) |

### Git 与调用记录

| 首页 → 代码 | 项目概况 → 代码 |
|---|---|
| 对比各项目的提交和增删行数，找出还有未提交改动的仓库。 | 绑定或管理当前项目的仓库，查看代码趋势和 90 天或一年的提交热力图。 |
| [![跨项目 Git 统计、提交热力图和仓库明细](docs/screenshots/code-overview.png)](docs/screenshots/code-overview.png) | [![FishBone 项目的代码趋势和提交热力图](docs/screenshots/project-code.png)](docs/screenshots/project-code.png) |

**首页 → 调用**：按时间和凭证查看调用次数、成功率和平均耗时。切到「明细」，可以按项目和动作查找具体操作。清理明细不会删除汇总统计。

[![调用记录概况：按领域、动作和项目查看桌面端与 MCP 的操作](docs/screenshots/call-records.png)](docs/screenshots/call-records.png)

## 下载安装

同一安装包支持简体中文和英文。首次启动默认跟随系统，中文环境显示简体中文，其他环境显示英文。在 **设置 → 常规 → 应用语言** 即时切换；从英文切回中文，选择 **Settings → General → App language → 简体中文**。语言偏好保存在本机，不改变已有记录、标签、文件名和目录。

从 [最新 Release](https://github.com/taokoplay/FishBone/releases/latest) 下载对应安装包：

| 平台 | 文件 | 说明 |
|---|---|---|
| macOS（Apple Silicon） | `FishBone-<版本>-arm64.dmg` | 打开磁盘映像，将 FishBone 拖入「应用程序」 |
| macOS（Intel） | `FishBone-<版本>.dmg` | 同上 |
| Windows | `FishBone-<版本>-x64-setup.exe` | NSIS 安装包，可选安装目录，创建桌面 / 开始菜单快捷方式 |
| Windows（便携） | `FishBone-<版本>-x64-portable.exe` / `FishBone-<版本>-win.zip` | 解压即用 |
| Linux | `.AppImage` | 在文件属性中允许作为程序执行，再打开文件 |

安装包内自带 Electron 运行时与 SQLite 二进制，不需要安装 Node、数据库或任何服务。

## 第一个项目

1. 点「新建项目」，填写名称，至少选择一种支持的设备，再选择项目目录。
2. 在「任务清单」记录需求或 BUG，在「版本迭代」把任务关联到计划发布的版本。
3. 在「知识库」绑定已有的 Obsidian Vault。暂时没决定要做的事可以先记在「灵感」里。
4. 打开「项目概况 → 代码」，点「去绑定仓库」选择本地 Git 仓库。回到「首页 → 代码」就能对比各项目的提交情况。

## MCP 与 Agent

FishBone 在本地开一个 MCP HTTP 端点（Streamable HTTP，只监听 `127.0.0.1`，需要 Bearer 令牌），Claude Code、Codex、Cursor、DSH 等客户端用同一个 URL 接入，不再各自拉起进程。

- 在「设置 → 集成 → MCP 与技能」开启服务、生成凭证。核心档面向日常查询与收录，全部档包含批量维护。全局和凭证都允许写入时才能修改数据。
- 升级 FishBone 并重启后，MCP 随客户端更新。地址和凭证未变时，不必重新配置。首次启动或客户端版本、内置入口变化时，FishBone 只读核对默认目录下的同名技能；有落后副本或可修复记录时，设置入口会提示。
- 在「概览 → 检查兼容性」复查本机服务与安装副本。选「全部更新」后，按成功名单重连 MCP 并开启新会话。手改或来源不明的副本不参与批量更新，确认「覆盖」前先保留自定义内容。检查结果不代表外部 Agent 已经连接或加载新工具。
- `get_project_context` 按项目 ID 或唯一名称概览任务状态、活跃和最近发布的版本（各最多 3 条）及知识库可见文件数。知识库工具用「项目 + 相对路径」定位；文档删除移入 Vault 的 `.trash`。
- 全部档 `batch_update_tasks` 默认预览同项目最多 20 条任务的状态、分类、优先级或严重程度。Agent 应先展示差异，等用户确认后再以原凭证、原条目、`mode: "commit"` 和一次性 `previewToken` 提交。预览不等于授权，服务端复核权限与快照，冲突整批取消。详见[批量操作](skills/fishbone-skills/references/maintenance.md)。
- `propose_capture` 送到确认浮窗，可按设置自动确认；`propose_close` 需要手动确认。用原凭证和 `proposalId` 调用 `get_proposal_status` 查询结果，只有 `approved` 表示已写入。
- 「设置 → 集成 → 知识库权限」可以按文件 / 文件夹加「禁止读取」「禁止写入」两把锁，文件夹锁对子项继承，只约束 MCP。

| 工具分组 | 能力 |
|---|---|
| 基础 | 查询和创建项目，获取业务操作所需的项目 ID |
| 知识库 | 获取整理规则，查找、读取、写入、移动和删除文档，新建空文件夹 |
| 灵感 | 记录和筛选灵感，维护状态、项目归属及关联需求 |
| 需求 / BUG | 查询、创建、编辑、删除任务，维护专属字段和版本归属 |
| 版本迭代 | 管理版本、发布记录和测试包，调整需求与 BUG 范围，生成更新说明 |
| 收录确认 | `propose_capture` / `propose_close` 提交需求、BUG、灵感或知识库结论到确认浮窗 |

<details>
<summary>接入配置与安全限制</summary>

客户端配置（`~/Library/Application Support/FishBone/mcp.json` 保存开关、端口与令牌）：

```json
{
  "mcpServers": {
    "fishbone": {
      "type": "http",
      "url": "http://127.0.0.1:47821/mcp",
      "headers": { "Authorization": "Bearer <设置页生成的令牌>" }
    }
  }
}
```

Claude Code：

```bash
claude mcp add --transport http fishbone http://127.0.0.1:47821/mcp \
  --header "Authorization: Bearer <令牌>"
```

- 端点只绑定 `127.0.0.1`，不接受局域网连接；请求必须带 Bearer 令牌，非本机 `Origin` / `Host` 直接拒绝。
- 单次请求体上限 2 MiB，超出返回 413；请求 30s、请求头 10s 超时，最多 32 个并发会话。
- 改端口或点「重置」换令牌后端点会自动重建，旧客户端需要更新配置。
- 随 App 打包的技能通过 MCP resources 暴露为 `fishbone://skills/<name>`，专题按需读取。「全部更新」只处理安装记录的技能名、版本和 SHA-256 均与本地入口匹配的落后副本。页面打开后入口有变化会跳过；记录不符须逐项确认。
- 「修复记录」只适用于正文与内置入口完全一致、已有可解析的同名 `.fishbone-skill.json` 且记录不符的副本。逐份确认后仅更新安装记录，不改 `SKILL.md`，无需因修复重连。确认期间正文或记录变化会拒绝写入。无记录的手装副本不会被自动接管；无法核对的链接、共享文件或目录会单独提示。

开发者可在桌面端源码目录运行 `pnpm doctor:agent`（Python 3.11+，仅标准库）。诊断只读本机文件，不访问服务，不输出凭证、路径或私有角色名。`models.source` 指明使用的角色说明表来自工作区、Codex 用户目录还是指定文件；`fields` 仅标记模型名或推理档位差异。可用 `--agents-doc` 在临时说明副本上复验，不必修改实际角色配置。

检查运行中的能力时，提供脱敏的 `tools/list`、`get_skill_manifest` JSON 结果及对应档位：`pnpm doctor:agent --tools-list tools.json --manifest manifest.json --profile full`（核心档用 `core`）。不要提供客户端配置、令牌或请求头。

- `workspaceVersion` 是开发版，`snapshotVersion` 来自提供的客户端清单。无清单时仅对照开发版；坏快照不会回退到开发版。缺少工具快照时能力为 `unknown`，注册状态不代表在线。
- `state` 对比技能正文和所选基准；`receipt` 单独对比本地安装记录和正文。`current` 与 `mismatch` 可以同时出现，不代表正文需要升级。不要擅自补写安装记录以获得自动覆盖权限。
- `aliases` 是同一文件的额外入口，`variants` 是同名独立副本的不同正文数量。多宿主独立安装可能是有意的，不按名称删除。`partial` 表示扫描不完整。

`pnpm verify:agent` 在临时目录验证诊断和脱敏。构建后用 `pnpm verify:mcp-native` 在隔离的 Electron 配置中验证安装记录、批量更新和撤权。

</details>

## 快速开始

**开发环境**：参照[构建流程](.github/workflows/build-desktop.yml)使用 Node.js 22 和 pnpm 12.8.1。先按其中「准备 SDK 依赖」步骤，将匹配的 `@taokoplay/sdk-node` 放在仓库同级的 `../TaokoPlay-SDK/TaokoPlay-Node-SDK`，再在仓库根目录执行：

```bash
pnpm install

# 开发模式（Vite + Electron 热更新）
pnpm run dev

# 构建后直接运行
pnpm run build
pnpm start
```

`pnpm dev` 默认使用独立数据目录（macOS 为 `~/Library/Application Support/FishBone Dev`），不会读写正式版数据，两者可以同时开着。需要连正式数据时加 `FISHBONE_SHARED_PROFILE=1`，或临时指定目录：`FISHBONE_DEV_PROFILE=/tmp/fishbone-dev pnpm dev`。

<details>
<summary>打包分发</summary>

已内置 [electron-builder](https://www.electron.build/) 配置，产物在 `release/`：

```bash
pnpm run pack:mac        # macOS dmg（arm64）
pnpm run pack:win:zip    # Windows 便携 zip（可交叉构建）
pnpm run pack:win        # Windows NSIS 安装包（需 Windows 或 Rosetta）
pnpm run pack:dir        # 只冒烟验证打包结果
```

- 推 `v*` tag 会触发 GitHub Actions 构建三端产物并创建 Release；workflow 定义在 `.github/workflows/build-desktop.yml`。
- `better-sqlite3` 使用 N-API prebuild，经 `asarUnpack` 解包到 `app.asar.unpacked`，目标机器不需要重新编译。
- 国内网络可加镜像：`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 与 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。
- 品牌图标：源是 `src/renderer/public/branding/fishbone.svg`（20×20 像素网格）与 `fishbone-small.svg`；先 `python3 scripts/render-branding-png.py`，再 `pnpm run icons` 生成 `build/icon.png` / `icon.icns` / `icon.ico`，`node scripts/check-icons.mjs` 校验形状。

</details>

<details>
<summary>应用更新（按分发渠道）</summary>

| 渠道 | 判定 | 行为 |
|---|---|---|
| 直发（Windows / Linux / 已签名 macOS） | 已打包且非商店版 | `electron-updater` 自动检查并下载；用户点「立即更新」后才重启安装 |
| 直发 macOS（未签名） | `darwin` 且未签名构建 | 只查 GitHub 最新 Release，引导去发布页下载（Squirrel.Mac 要求签名才允许替换） |
| Mac App Store | `process.mas` | 隐藏更新模块，更新由 App Store 负责 |
| Microsoft Store | `process.windowsStore` | 同上 |

- 更新源是 GitHub Releases（`build.publish` 指向 `taokoplay/FishBone`），三端都会生成 `latest*.yml` 与 blockmap。
- 启动后 8 秒与进入「设置 → 更新」时都会检查；设置页按版本历史列出全部已发布版本，并读取对应更新日志。
- Mac App Store 版不允许自带更新机制（Guideline 2.4.5(vii)），MAS 渠道保持关闭。

</details>

<details>
<summary>原生模块与快捷键</summary>

`better-sqlite3` 必须按 Electron 的 ABI 重新编译，否则主进程会回退到内存存储：

```bash
SQLDIR=node_modules/.pnpm/better-sqlite3@13*/node_modules/better-sqlite3
cd "$SQLDIR" && npm_config_runtime=electron npm_config_target=39.8.10 \
  npm_config_disturl=https://npmmirror.com/mirrors/electron/ \
  node-gyp rebuild --release
```

若环境变量里有 `ELECTRON_RUN_AS_NODE=1`（某些 IDE / Agent 环境会注入），启动时需剔除：`env -u ELECTRON_RUN_AS_NODE electron .`；`pnpm dev` / `pnpm start` 已内置处理。

| 快捷键 | 功能 |
|---|---|
| `⌘N` | 新建项目 |
| `⌘K` | 全局搜索 |
| `⌘S` | 立即保存当前编辑的文档 |
| `⌘Z` | 撤销编辑（编辑态） |
| `Esc` | 关闭当前弹层 |

技能同步：`pnpm skills:sync` 只补缺少的 `SKILL.md`，已有副本不覆盖，遇到目录链接、入口链接或共享入口会报出并跳过。开发验收时将 `FISHBONE_SKILLS_DIR` 指向同一个临时目录，依次执行 `pnpm skills:sync` 和 `pnpm verify:skills`，避免把开发版装进日常使用的宿主。

</details>

## 技术栈

| 层 | 选型 |
|---|---|
| 桌面容器 | Electron 39 |
| 渲染层 | React 19 + TypeScript + Vite 6 |
| 数据存储 | SQLite（better-sqlite3），失败时自动回退内存存储 |
| 进程通信 | contextBridge 白名单 IPC |
| 资源加载 | 自定义 `app://` / `fishbone-media://` / `fishbone-preview://` 协议 |

架构说明见 [docs/architecture.md](docs/architecture.md)，任务字段与附件见 [docs/task-fields.md](docs/task-fields.md)。

## 目录结构

```text
desktop-client/
├── src/
│   ├── main/                  Electron 主进程
│   │   ├── main.ts            窗口、协议、IPC 通道
│   │   ├── db/                SQLite 存储层
│   │   ├── vault/             Obsidian Vault 服务
│   │   ├── capture/           Agent 收录确认（浮窗 / 收件箱）
│   │   └── mcp/               MCP 服务、工具与权限
│   ├── preload/               contextBridge 暴露面
│   ├── shared/                主进程与渲染层共用的模型与 API 类型
│   └── renderer/              React 界面
│       ├── main.tsx           应用外壳与各模块页面
│       ├── styles.css         设计令牌与全部样式
│       └── components/        公共组件
├── docs/                      架构、字段与预览说明
├── package.json
└── vite.config.ts
```

## 数据与备份

| 内容 | 位置 |
|---|---|
| 应用数据库 | macOS `~/Library/Application Support/FishBone/fishbone.sqlite`；Windows `%APPDATA%\FishBone\fishbone.sqlite` |
| 开发模式数据库 | `~/Library/Application Support/FishBone Dev/fishbone.sqlite`（可用 `FISHBONE_DEV_PROFILE` 改） |
| 项目文件夹 | 创建项目时指定，默认在系统「文档」目录；`<项目文件夹>/.fishbone/project.json` 是项目标识 |
| 任务 / 灵感附件 | `<userData>/attachments/` |
| 知识库 | 项目文件夹下的 Vault，或任意已有 Obsidian 库 |

在「设置 → 存储」确认当前数据库位置，退出 FishBone 后，备份应用数据目录（含 `fishbone.sqlite`、附件与偏好设置）、各项目文件夹和单独存放的 Vault。FishBone 直接编辑原文件，不会另外保存一份 Vault。旧开发版数据目录 `fishbone-desktop-client` 会在首次启动时自动复制到新目录（不删除旧文件）。

## 常见问题

**为什么项目文件夹里有一个 `.fishbone` 目录？**
它存放项目标识文件（`project.json`）与项目图标，用来判断文件夹是否完整、是否属于本项目；以点开头，访达默认隐藏（`⌘⇧.` 可显示）。

**点「在 Obsidian 打开」提示未检测到 Obsidian？**
需要先安装 [Obsidian](https://obsidian.md/download)。安装后 Vault 目录无需迁移，直接可用。

**刚创建的 Vault 打开时提示需要重启 Obsidian？**
Obsidian 只在启动时读取库列表；FishBone 会把新库写入其配置，重启一次 Obsidian 即可。

**拖进去的图片 / 视频存在哪？**
自动存到当前 Vault 的 `assets/` 目录，同名文件自动加序号；预览通过受限自定义协议读取，只有已登记 Vault 与项目文件夹内的文件可访问。

**数据可以备份 / 迁移吗？**
可以。数据库、附件与项目文件夹都在本地，见上一节；换机时整份拷贝过去即可。

## 路线图

- [x] 需求 / BUG 的增删改与字段编辑
- [x] 版本与需求、BUG 的关联发布
- [x] 灵感池、项目归属与转需求溯源
- [x] MCP / Agent 操作的确认浮窗
- [ ] 知识库文档与需求的双向关联（溯源）
- [ ] 标签与 Frontmatter 筛选
- [ ] 项目数据导出为 Markdown
- [ ] Excalidraw 画布集成

## 贡献

欢迎提交 Issue 反馈问题或讨论需求。提交代码前请先开 Issue 说明意图，避免无效劳动。
由于本项目采用非商业许可，贡献的代码默认视为同意以同一许可发布。

## 许可证与商用

本项目采用**自定义非商业许可**（见 [LICENSE](LICENSE)）：

- ✅ 个人学习、研究、教学可免费使用、修改、分发
- ✅ 非商业项目可自由使用与二次开发
- ⚠️ **任何商业用途必须事先联系作者获得书面授权**

> 该许可**不是** OSI 定义的开源许可，属于「源码可见（source-available）」。

## 联系我们

<table>
  <tr>
    <td align="center" valign="top" width="200">
      <a href="https://xhslink.com/o/2Ndj7ntL98l">
        <img src="docs/contact/xiaohongshu.png" width="36" height="36" alt=""><br>
        <b>小红书</b><br><sub>访问主页</sub>
      </a>
    </td>
    <td align="center" valign="top" width="200">
      <a href="https://t.me/fishboneapp">
        <img src="docs/contact/telegram.png" width="36" height="36" alt=""><br>
        <b>Telegram</b><br><sub>官方交流群</sub>
      </a>
    </td>
    <td align="center" valign="top" width="200">
      <a href="mailto:83125654@qq.com" title="商业授权与合作">
        <img src="docs/contact/email.png" width="36" height="36" alt=""><br>
        <b>商务邮箱</b><br><sub>83125654<wbr>@qq.com</sub>
      </a>
    </td>
  </tr>
</table>

**FishBone Rust 原生版（开发中）**：[taokoplay/fishbone-rust](https://github.com/taokoplay/fishbone-rust)
