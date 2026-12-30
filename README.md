<p align="center">
  <b>简体中文</b> · <a href="README.en.md">English</a> ·
  <a href="https://github.com/taokoplay/fishbone-rust" title="FishBone Rust 原生版"><b>Rust 版</b></a>
</p>

> [!IMPORTANT]
> **这是 FishBone 的最后一个 Electron 版本。** 后续更新将迁移至 [FishBone Rust 版](https://github.com/taokoplay/fishbone-rust)。

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/banner-dark.png">
      <img alt="FishBone — 个人开发者的项目管理桌面工作台" src="docs/screenshots/banner-light.png" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest"><img alt="最新版本" src="https://img.shields.io/github/v/release/taokoplay/FishBone?label=&amp;sort=semver&amp;color=2563eb"></a>
  <a href="#下载安装"><img alt="支持 macOS、Windows 和 Linux" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-475569"></a>
  <a href="LICENSE"><img alt="MIT 许可证" src="https://img.shields.io/badge/license-MIT-16836b"></a>
</p>

<p align="center">
  <a href="https://github.com/taokoplay/FishBone/releases/latest"><b>下载</b></a> ·
  <a href="#下载安装">安装</a> ·
  <a href="#界面预览">预览</a> ·
  <a href="#mcp-与-agent">MCP</a> ·
  <a href="#开发与构建">构建</a> ·
  <a href="#联系我们">联系</a>
</p>

**FishBone 是为独立开发者设计的多项目管理工具，按 [MIT 许可证](LICENSE) 免费开源，允许商用。** 在一处查看各个项目的待办和 Git 提交，把灵感转成需求，跟踪 Bug，再用已完成的任务生成版本说明。

项目数据保存在本机，笔记直接读写你的 Obsidian 知识库。日常任务管理可离线使用，也可以通过 [MCP](#mcp-与-agent) 让 AI 助手参与整理。

> 项目开发不易。如果 FishBone 对你有用，请在 [GitHub](https://github.com/taokoplay/FishBone) 上点个 **Star**。感谢你的支持！

<p align="center">
  <a href="docs/screenshots/overview.png">
    <img alt="FishBone 项目概况" src="docs/screenshots/overview.png" width="100%">
  </a>
</p>

## 下载安装

前往 **[GitHub Releases](https://github.com/taokoplay/FishBone/releases/latest)**，在 **Assets** 中选择安装包。安装包已包含 Electron 和 SQLite，无需另装 Node.js 或数据库。

| 系统 | 选择哪个文件 |
| --- | --- |
| **macOS** | Apple 芯片选 `-arm64.dmg`，Intel 选不带 `arm64` 的 `.dmg`。打开后将 FishBone 拖入「应用程序」。 |
| **Windows** | x64 安装版选 `-setup.exe`。免安装可直接运行 `-portable.exe`，或解压 `-win.zip`。 |
| **Linux** | 下载 `.AppImage`，在文件属性中允许作为程序执行后打开。 |

首次启动时界面跟随系统语言。在 **设置 → 常规 → 应用语言** 切换简体中文或英文，无需重启，也不会更改笔记和文件名。

## 第一个项目

以给记账应用增加「导出账单」功能为例：

1. **新建项目**：填入名称，选择目标设备和项目目录。已有代码时，在「项目概况 → 代码」绑定本地 Git 仓库。
2. **记录想法**：在「灵感」记下“导出本月账单”。决定做时，将它转成需求，原始想法仍可追溯。
3. **安排版本**：在「任务清单」设置优先级、添加参考图，把需求和相关 Bug 关联到目标版本。
4. **整理发布记录**：在「版本迭代」查看本次完成的任务，生成更新说明。内测和公测包可以归到同一正式版本下。

## 功能特性

- **多项目排期**：按分类管理项目，在首页看今天的任务，用甘特图检查排期和版本进度。
- **内容发现与收藏**：浏览 App Store 榜单和小红书内容，收藏参考应用，按目录整理设计素材。
- **知识库与搜索**：在[已有的 Obsidian 库](docs/knowledge-base.md)里编辑 Markdown、跟随双链、预览图片和文档。用全局搜索查找笔记、需求、Bug 和版本。
- **[Git 与调用记录](#git-与调用记录)**：比较不同仓库的提交趋势，查看尚未提交的改动，追踪桌面端和 Agent 的操作。
- **[AI 助手](#mcp-与-agent)**：先用只读权限查询项目，按需开放写入。可单独限制知识库中文件和目录的访问权限。

## 界面预览

点击截图查看原图。界面支持浅色和深色主题，项目侧栏可以折叠或调整宽度。

| 任务清单 | 版本迭代 |
|---|---|
| [![按状态、优先级和版本筛选任务](docs/screenshots/tasks.png)](docs/screenshots/tasks.png) | [![查看版本和测试包](docs/screenshots/versions.png)](docs/screenshots/versions.png) |

<details>
<summary>更多界面：灵感、知识库、搜索、甘特图、控制舱与深色主题</summary>

| 灵感 | 知识库 |
|---|---|
| [![按日期和标签查看灵感](docs/screenshots/inspiration.png)](docs/screenshots/inspiration.png) | [![Obsidian 知识库和文档预览](docs/screenshots/knowledge.png)](docs/screenshots/knowledge.png) |

| 全局搜索（⌘K） | 甘特图 |
|---|---|
| [![全局搜索](docs/screenshots/search.png)](docs/screenshots/search.png) | [![甘特图](docs/screenshots/gantt.png)](docs/screenshots/gantt.png) |

| 控制舱 | 深色主题 |
|---|---|
| [![控制舱](docs/screenshots/cockpit.png)](docs/screenshots/cockpit.png) | [![深色主题](docs/screenshots/dark.png)](docs/screenshots/dark.png) |

</details>

### Git 与调用记录

在「首页 → 代码」找出哪些仓库还有改动未提交，在「首页 → 调用」核对哪些操作来自桌面端或 MCP 客户端。

<details>
<summary>查看跨项目统计、提交热力图和调用明细</summary>

| 首页 → 代码 | 项目概况 → 代码 |
|---|---|
| 对比各项目的提交和增删行数，找出还有未提交改动的仓库。 | 绑定或管理当前项目的仓库，查看代码趋势和 90 天或一年的提交热力图。 |
| [![跨项目 Git 统计、提交热力图和仓库明细](docs/screenshots/code-overview.png)](docs/screenshots/code-overview.png) | [![FishBone 项目的代码趋势和提交热力图](docs/screenshots/project-code.png)](docs/screenshots/project-code.png) |

**首页 → 调用**：按时间和凭证查看调用次数、成功率和平均耗时。切到「明细」，可以按项目和动作查找具体操作。清理明细不会删除汇总统计。

[![调用记录概况：按领域、动作和项目查看桌面端与 MCP 的操作](docs/screenshots/call-records.png)](docs/screenshots/call-records.png)

</details>

## MCP 与 Agent

可以先让助手回答一个具体问题：“下个版本还有哪些高优先级 Bug 没修复？按项目列出来，先不要改动任务。”

1. 打开 **设置 → 集成 → MCP 与技能**，启用本地服务，为每个客户端生成独立凭证。建议先选核心档和只读权限。
2. 在 Claude Code、Codex、Cursor 或 DSH 中填入设置页显示的地址和令牌。服务只监听 `127.0.0.1`，请勿将令牌放进截图、Issue 或代码仓库。
3. 需要修改数据时，同时开启全局和凭证的写入权限。还可以在「知识库权限」中限制 MCP 能读写的文件和目录。

<details>
<summary>工具范围、收录确认与批量修改</summary>

- `get_project_context` 按项目 ID 或唯一名称概览任务状态、活跃和最近发布的版本（各最多 3 条）及知识库可见文件数。知识库工具用「项目 + 相对路径」定位；文档删除移入 Vault 的 `.trash`。
- 全部档 `batch_update_tasks` 默认预览同项目最多 20 条任务的状态、分类、优先级或严重程度。Agent 应先展示差异，等用户确认后再以原凭证、原条目、`mode: "commit"` 和一次性 `previewToken` 提交。预览不等于授权，服务端复核权限与快照，冲突整批取消。详见[批量操作](skills/fishbone-skills/references/maintenance.md)。
- `propose_capture` 送到确认浮窗，可按设置自动确认；`propose_close` 需要手动确认。用原凭证和 `proposalId` 调用 `get_proposal_status` 查询结果，只有 `approved` 表示已写入。

| 工具分组 | 能力 |
|---|---|
| 基础 | 查询和创建项目，获取业务操作所需的项目 ID |
| 知识库 | 获取整理规则，查找、读取、写入、移动和删除文档，新建空文件夹 |
| 灵感 | 记录和筛选灵感，维护状态、项目归属及关联需求 |
| 需求 / BUG | 查询、创建、编辑、删除任务，维护专属字段和版本归属 |
| 版本迭代 | 管理版本、发布记录和测试包，调整需求与 BUG 范围，生成更新说明 |
| 收录确认 | `propose_capture` / `propose_close` 提交需求、BUG、灵感或知识库结论到确认浮窗 |

</details>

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

</details>

<details>
<summary>升级、技能兼容性与本地诊断</summary>

- 升级 FishBone 并重启后，MCP 随客户端更新。地址和凭证未变时，不必重新配置。首次启动或客户端版本、内置入口变化时，FishBone 只读核对默认目录下的同名技能；有落后副本或可修复记录时，设置入口会提示。
- 在「概览 → 检查兼容性」复查本机服务与安装副本。选「全部更新」后，按成功名单重连 MCP 并开启新会话。手改或来源不明的副本不参与批量更新，确认「覆盖」前先保留自定义内容。检查结果不代表外部 Agent 已经连接或加载新工具。
- 随 App 打包的技能通过 MCP resources 暴露为 `fishbone://skills/<name>`，专题按需读取。「全部更新」只处理安装记录的技能名、版本和 SHA-256 均与本地入口匹配的落后副本。页面打开后入口有变化会跳过；记录不符须逐项确认。
- 「修复记录」只适用于正文与内置入口完全一致、已有可解析的同名 `.fishbone-skill.json` 且记录不符的副本。逐份确认后仅更新安装记录，不改 `SKILL.md`，无需因修复重连。确认期间正文或记录变化会拒绝写入。无记录的手装副本不会被自动接管；无法核对的链接、共享文件或目录会单独提示。

开发者可在桌面端源码目录运行 `pnpm doctor:agent`（Python 3.11+，仅标准库）。诊断只读本机文件，不访问服务，不输出凭证、路径或私有角色名。`models.source` 指明使用的角色说明表来自工作区、Codex 用户目录还是指定文件；`fields` 仅标记模型名或推理档位差异。可用 `--agents-doc` 在临时说明副本上复验，不必修改实际角色配置。

检查运行中的能力时，提供脱敏的 `tools/list`、`get_skill_manifest` JSON 结果及对应档位：`pnpm doctor:agent --tools-list tools.json --manifest manifest.json --profile full`（核心档用 `core`）。不要提供客户端配置、令牌或请求头。

- `workspaceVersion` 是开发版，`snapshotVersion` 来自提供的客户端清单。无清单时仅对照开发版；坏快照不会回退到开发版。缺少工具快照时能力为 `unknown`，注册状态不代表在线。
- `state` 对比技能正文和所选基准；`receipt` 单独对比本地安装记录和正文。`current` 与 `mismatch` 可以同时出现，不代表正文需要升级。不要擅自补写安装记录以获得自动覆盖权限。
- `aliases` 是同一文件的额外入口，`variants` 是同名独立副本的不同正文数量。多宿主独立安装可能是有意的，不按名称删除。`partial` 表示扫描不完整。

`pnpm verify:agent` 在临时目录验证诊断和脱敏。构建后用 `pnpm verify:mcp-native` 在隔离的 Electron 配置中验证安装记录、批量更新和撤权。

</details>

## 开发与构建

使用 Node.js 22 和 pnpm 12.8.1。先按[桌面构建流程](.github/workflows/build-desktop.yml)中的「准备 SDK 依赖」，将匹配的 `@taokoplay/sdk-node` 分发包放在仓库同级的 `../TaokoPlay-SDK/TaokoPlay-Node-SDK`，再在仓库根目录运行：

```bash
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 默认使用独立数据目录。用 `FISHBONE_DEV_PROFILE` 指定测试目录，或用 `FISHBONE_SHARED_PROFILE=1` 共享正式数据。提交前运行 `pnpm typecheck` 和 `pnpm build`，构建后用 `pnpm start` 启动。

[系统架构](docs/architecture.md) · [任务与附件](docs/task-fields.md) · [知识库](docs/knowledge-base.md) · [构建流程](.github/workflows/build-desktop.yml)

<details>
<summary>打包分发</summary>

已内置 [electron-builder](https://www.electron.build/) 配置，产物在 `release/`：

```bash
pnpm run pack:mac        # macOS 磁盘映像和 zip
pnpm run pack:win:zip    # Windows 便携 zip（可交叉构建）
pnpm run pack:win        # Windows NSIS 安装包（需 Windows 或 Rosetta）
pnpm run pack:linux      # Linux AppImage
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

<details>
<summary>技术栈与目录结构</summary>

| 层 | 选型 |
|---|---|
| 桌面容器 | Electron 39 |
| 渲染层 | React 19 + TypeScript + Vite 6 |
| 数据存储 | SQLite（better-sqlite3），失败时自动回退内存存储 |
| 进程通信 | contextBridge 白名单 IPC |
| 资源加载 | 自定义 `app://` / `fishbone-media://` / `fishbone-preview://` 协议 |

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

</details>

## 数据与备份

在 **设置 → 存储** 确认数据库位置。退出 FishBone 后，备份应用数据目录（数据库、附件和偏好设置）、各项目文件夹，以及单独存放的 Obsidian 库。只复制项目目录不能恢复全部任务。

<details>
<summary>默认存储位置与迁移说明</summary>

| 内容 | 位置 |
|---|---|
| 应用数据库 | macOS `~/Library/Application Support/FishBone/fishbone.sqlite`；Windows `%APPDATA%\FishBone\fishbone.sqlite` |
| 开发模式数据库 | `~/Library/Application Support/FishBone Dev/fishbone.sqlite`（可用 `FISHBONE_DEV_PROFILE` 改） |
| 项目文件夹 | 创建项目时指定，默认在系统「文档」目录；`<项目文件夹>/.fishbone/project.json` 是项目标识 |
| 任务 / 灵感附件 | `<userData>/attachments/` |
| 知识库 | 项目文件夹下的 Vault，或任意已有 Obsidian 库 |

FishBone 直接编辑原文件，不会另外保存一份 Vault。旧开发版数据目录 `fishbone-desktop-client` 会在首次启动时自动复制到新目录，不删除旧文件。

</details>

## 常见问题

<details>
<summary>项目目录、Obsidian 和附件存储</summary>

**为什么项目文件夹里有一个 `.fishbone` 目录？**
它存放项目标识文件（`project.json`）与项目图标，用来判断文件夹是否完整、是否属于本项目；以点开头，访达默认隐藏（`⌘⇧.` 可显示）。

**点「在 Obsidian 打开」提示未检测到 Obsidian？**
需要先安装 [Obsidian](https://obsidian.md/download)。安装后 Vault 目录无需迁移，直接可用。

**刚创建的 Vault 打开时提示需要重启 Obsidian？**
Obsidian 只在启动时读取库列表；FishBone 会把新库写入其配置，重启一次 Obsidian 即可。

**拖进去的图片 / 视频存在哪？**
自动存到当前 Vault 的 `assets/` 目录，同名文件自动加序号；预览通过受限自定义协议读取，只有已登记 Vault 与项目文件夹内的文件可访问。

**换机时需要复制什么？**
请按[数据与备份](#数据与备份)中的清单迁移，别漏掉单独存放的知识库。

</details>

## 贡献

欢迎在 [GitHub Issues](https://github.com/taokoplay/FishBone/issues) 反馈问题或讨论需求。报告 Bug 时请说明系统、FishBone 版本、复现步骤和预期结果，并隐藏令牌与私人数据。提交代码前请先开 Issue 讨论方案。

<details>
<summary>路线图</summary>

- [x] 需求 / BUG 的增删改与字段编辑
- [x] 版本与需求、BUG 的关联发布
- [x] 灵感池、项目归属与转需求溯源
- [x] MCP / Agent 操作的确认浮窗
- [ ] 知识库文档与需求的双向关联（溯源）
- [ ] 标签与 Frontmatter 筛选
- [ ] 项目数据导出为 Markdown
- [ ] Excalidraw 画布集成

</details>

## 许可证与商用

本仓库采用 [MIT 许可证](LICENSE)，允许免费使用、修改、分发和商用。分发本软件的副本或实质性部分时，请保留版权声明和许可声明。软件按原样提供，不附带任何担保。

第三方依赖和素材按各自许可使用，参见 [models.dev 版权声明](NOTICE-models-dev.md)。

## 联系我们

如需洽谈商业合作、反馈问题或提出建议，欢迎通过以下方式联系我们。

<table>
  <tr>
    <td align="center" valign="top" width="245">
      <a href="https://xhslink.com/o/2Ndj7ntL98l" title="访问小红书主页">
        <img src="docs/contact/xiaohongshu.png" width="36" height="36" alt=""><br>
        小红书
      </a>
    </td>
    <td align="center" valign="top" width="155">
      <a href="mailto:83125654@qq.com" title="83125654@qq.com">
        <img src="docs/contact/email.png" width="36" height="36" alt=""><br>
        邮箱
      </a>
    </td>
    <td align="center" valign="top" width="200">
      <a href="https://t.me/fishboneapp" title="加入 FishBone 官方交流群">
        <img src="docs/contact/telegram.png" width="36" height="36" alt=""><br>
        Telegram
      </a>
    </td>
  </tr>
</table>

**关注 Rust 版后续更新**：[taokoplay/fishbone-rust](https://github.com/taokoplay/fishbone-rust)
