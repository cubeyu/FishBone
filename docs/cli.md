# FishBone CLI

`fishbone` 是正式命令，`fb` 是快捷别名。两者共用程序、配置和凭证，例如 `fishbone project list` 与 `fb project list` 等价。项目、需求、BUG、知识库、版本等操作交给本机 FishBone 服务执行，不直接打开数据库。数据源开发工具使用随包提供的离线规则引擎。

## 首次使用

1. 安装 Node.js 18.3 或更高版本（建议使用当前 LTS）。在「设置 → 集成 → MCP 与技能 → 概览」点击「安装 fishbone」。普通 macOS 和稳定目录的 Linux 版本在 `~/.local/bin` 中创建 `fishbone`、`fb` 软链接；Windows 在用户目录下的 `.local/bin` 中创建 `fishbone.cmd`、`fb.cmd`。Mac App Store 和临时挂载的 AppImage 不支持该安装方式。
2. 安装不修改 PATH。若终端找不到 `fishbone`，使用面板中的安装路径，或把面板中的 PATH 目录加入用户 PATH。若 `fb` 已被其他程序占用，会保留它并只安装 `fishbone`。旧版只有 `fb` 的用户可点击「安装 fishbone」补齐全名，无需卸载或重新绑定。应用升级时保持安装位置不变，移动前请先卸载命令。
3. 只有访问业务数据才需要启用本机 MCP 服务并绑定凭证。建议为 Agent 单独建立核心档只读凭证。绑定需要手动选择并确认；本机地址与令牌以明文保存在 `~/.config/fishbone/cli.json`，Unix 目录权限 0700、文件权限 0600。不要共享此文件。重置令牌或修改端口后需重新绑定。卸载仅清理托管命令和绑定，不撤销服务端凭证。

## 发现能力

```sh
fishbone --version
fishbone --help
fishbone capabilities --json
fishbone task --help
fishbone task schema --json
fishbone task list --help
fishbone schema list_tasks --json
```

业务命令每次从本机端点重新读取 `tools/list`，按凭证档位返回工具、参数、别名和读写提示。服务新增工具、别名或参数，旧 CLI 即可发现，无需重新安装。若新工具没有短命令或短名冲突，可用 `fishbone call <工具名> --args '<JSON>' --json`。命令行协议、解析器或离线引擎本身的更改随应用更新。

```sh
fishbone project list --json
fishbone project context --project "$PROJECT_ID" --json
fishbone task list --project "$PROJECT_ID" --limit 10 --json
fishbone bug list --project "$PROJECT_ID" --severity major --json
fishbone doc search '登录' --project "$PROJECT_ID" --json
fishbone version list --project "$PROJECT_ID" --json
fishbone call list_tasks --args '{"project":"示例项目","limit":5}' --json
```

`task list` 只查需求，`bug list` 只查 BUG，未限定 `kind` 的 `call list_tasks` 可查询两者。只读命令优先使用显式 `--project`、环境变量 `FISHBONE_PROJECT`，其次查找当前目录或父目录中 `.fishbone/project.json` 的项目 ID。无匹配时不会猜项目。单条任务通过任务 ID 寻址。

## 写入、错误与自动化

只在用户授权并核对目标后使用 `--yes`。接受项目参数的写操作不从当前工作目录推断项目；请显式指定项目或设置 `FISHBONE_PROJECT`。CLI 不会提高服务端权限。只读凭证可以预览批量调整，但不能提交。写入成功后回读；超时先核对状态，不自动重试。`capture` 提交的是提议，不代表已写入。

```sh
fishbone task add '支持深色模式' --project "$PROJECT_ID" --yes --json
fishbone bug add '切换项目后白屏' --severity major --project "$PROJECT_ID" --yes --json
fishbone task show "$TASK_ID" --json
fishbone doc read '需求说明.md' --project "$PROJECT_ID" --json
fishbone doc update '需求说明.md' --file ./draft.md --expected-revision "$REVISION" --project "$PROJECT_ID" --yes --json
```

`--args -` 从标准输入读取 JSON 对象；正文参数可用 `--file -`。普通参数接受原字段名或短横线形式，例如 `--expectedStatus` 与 `--expected-status`。布尔值显式传 `true` 或 `false`，数组和对象使用 JSON。请求总大小上限 2 MiB。`--json` 成功输出到 stdout，失败向 stderr 输出包含 `error.code` 和 `error.message` 的 JSON 并返回非零退出码。

自动化可由密钥管理器注入 `FISHBONE_MCP_TOKEN` 和可选的 `FISHBONE_MCP_URL`，默认 `http://127.0.0.1:47821/mcp`。二者不与本地绑定混用，不支持外部服务器或 HTTP 跳转。不要把令牌放进命令参数、仓库或日志。

## 离线制作数据源

```sh
fishbone source schema --json
fishbone source init demo.json --template api --id demo --domain example.org
fishbone source validate demo.json --json
fishbone source test demo.json --url https://example.org/item/demo --json
fishbone source pack demo.json -o demo.fbs
fishbone source inspect demo.fbs --json
fishbone source unpack demo.fbs -o editable.json
```

可选模板为 `api`、`browser`、`link`。这些命令不使用账户，输出只新建文件，不覆盖。`test` 只校验示例、链接和请求计划，不验证真实站点。完成后通过「发现 → 规则管理 → 导入」预览并安装。详见 [FBS 规则说明](discovery-rules/README.md)。
