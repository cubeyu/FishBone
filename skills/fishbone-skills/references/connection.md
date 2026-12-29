# 连接、能力与安全安装

FishBone 在运行且「设置 → 集成 → MCP」已开启时，通过本地 HTTP 端点（默认 http://127.0.0.1:47821/mcp，Bearer 令牌）提供项目数据。本文工具用裸名，宿主自行添加前缀：PI-Desktop 为 mcp_fishbone_，DSH 为 mcp__fishbone__；看不到工具不要假装调用。

## CLI 连接

在「设置 → 集成 → MCP 与技能 → 概览」安装 `fishbone`，选择现有凭证并确认绑定。快捷别名 `fb` 共用同一配置；若已被其他程序占用，只使用 `fishbone`。旧版仅有 `fb` 时，可在原位置补装全名，保留已有绑定。`fishbone --version` 与 `fishbone source --help` 可离线运行；项目命令需要本机 HTTP 服务。

`fishbone capabilities --json` 每次读取当前档位，无需为新增业务命令重装 CLI。执行 `fishbone <分组> schema --json` 读取参数，遇到没有短命令的新工具可用 `fishbone call <工具名> --args - --json` 从标准输入传 JSON。写入需显式 `--yes`，仍受全局与单凭证限制。配置变动或令牌轮换后，由用户在设置里重新绑定，不读取配置文件或打印凭证。

## 排障

先核对客户端运行、MCP 开关、设置页复制的 URL 与令牌；改端口或重置令牌后重连。401 表示令牌错误或已重置；403 表示非本机回环；413 表示请求体超过 2 MiB；连接拒绝通常是端点未启动。
Claude Code 用 `claude mcp add --transport http …`；Cursor / Claude Desktop 用 mcpServers JSON；Codex 用 mcp_servers.fishbone 的 url + http_headers；DSH 用 @deepseek-ai/dsh-mcp-client 配置。

工具列表是会话开始时的快照。升级 App 或切到全部档后需重连；切回核心档，被收走的工具调用会返回档位提示。无状态端点不会主动推送工具列表变更。核心档以入口列表为准，包含 `get_project_context` 和回执查询；批量更新和附件移除仅全部档支持。工具可见不等于有写权限。

## 自检与安装

写入需要 FishBone「设置 → 集成 → MCP」开启允许写入，并且当前凭证允许写入；凭证级权限不能越过全局开关。权限拒绝时说明设置位置，不重试、不换工具或直接落库绕过。

已知 App 与技能版本且能力一致时，不反复自检。未知版本、升级后或工具不匹配时调用 `get_skill_manifest`，比较同名技能的 version 与 sha256；App 低于入口 minApp 时停止写入并提示升级。旧资源 fishbone://skills/fishbone-skills 返回入口全文；只安装入口即可，专题从 MCP 按需读取，不强制下载 references。

已有本地技能不能自动改动。显式更新也须写前复核：仅当侧车存在且指纹匹配时，才可用 fishbone://skills/<name> 覆盖本地副本；无侧车、归属不符、被手改时保留文件并提示用户。来源未知的副本不能通过补写侧车冒充托管。资源读不到时说明过期和能力缺口，不照旧文案直接覆盖。

侧车仍名为 `.fishbone-skill.json`，与 SKILL.md 同目录，字段保持 skill、version、sha256、installedAt、appVersion。sha256 只计算 SKILL.md 全文；版本、指纹、App 版本取清单真实值，installedAt 用 ISO 8601 时间。更新入口后回读核验并同步重写侧车，不把参考资料纳入旧侧车语义。
