# 意图、盘点与能力边界

### 0.3 先看该不该用别的技能

FishBone 相关技能不止这一个。按意图选，**专项技能优先于本技能**：

| 用户想要 | 用这个技能 | 别用错 |
|---|---|---|
| 记一条反馈 / 提需求 / 提 BUG | `fishbone-requirement-recording` | 它负责字段归位与查重；本技能只给通用链 |
| 核对已录需求是否真做完 | `fishbone-requirement-completion-audit` | 要代码与商店说明取证，不能凭印象改状态 |
| 从零给仓库建项目 + 绑知识库 | `fishbone-project-vault-bootstrap` | 先有仓库再建档，别在已有项目上重跑 |
| 仓库 Markdown 批量导入 | `fishbone-repo-docs-import` | 单篇日常写入用本技能 §5，不要为 1 篇起导入脚本 |
| 设/换项目图标 | 本技能 `update_project` | 只有 MCP 不可用时才用 `fishbone-project-icon-cdp` / `-direct-write` |
| 口头产品方向要归档 | `fishbone-direction-archive` | 它管方向与工程接入状态，具体需求仍走 recording |
| XD 设计稿文案提取归档 | `xd-design-extract-fishbone-archive` | 不是仓库 md，别用 repo-docs-import |
| 按 App Store 版本历史校正「版本迭代」 | `appstore-version-history-fishbone-sync` | 不要手改版本记录糊过去 |
| 其他日常读写（灵感、版本、文档整理…） | 本技能 | — |

专项技能只接管「这件事怎么做」；**先查后写、写完回读、乐观锁、能力边界**这几条始终以本技能为准。

## 1. 先判断用户要的产物和写入位置

以用户请求的动作和目标为准。「需求」可以是任务也可以是文档主题。「整理」「列出」「汇总」「开发进度」本身只要求产出结果，不授权写入。仅调用 FishBone MCP 或加载本技能，也不代表授权存档。

| 用户这样说 | 走哪条链 | 第一步 |
|---|---|---|
| 写入需求 / 提个需求 / 加到需求池 / 把这些功能逐条登记成需求 | list_projects → get_task_field_guide → list_tasks 查重 → create_task（kind=requirement）→ get_task 回读 | 定项目 |
| 这个 BUG / 闪退 / 报错了 / 帮我提个 bug | 同上，kind=bug；复现步骤、环境、期望、实际各有专属字段 | 定项目 |
| 有个想法 / 灵感 / 先记下来别丢 | list_projects → create_inspiration | 定项目 |
| 用户给了截图 / 报错图 / 设计稿 / 录屏 | 先建记录（create_task 或 create_inspiration）拿 id → add_attachment：本机文件传 filePath，剪贴板内容才传 dataBase64（返回里带 attachment.id 即已挂上） | 别用 description 记「见附件」了事 |
| 整理开发进度，把当前 App 的需求模块全部列出来 | list_tasks 等只读查询，按需结合项目资料，直接在对话回复 | 按项目、模块或版本查现有记录 |
| 放进知识库 / 保存成知识库文档 / 更新指定文档 | get_organization_rules → list_documents → get_document_guide → 定位并写入对应文档 → read_document 回读 | 先看现有分组 |
| 知识库里之前写过什么 | search_knowledge 找段落 → 按命中行号与 revision 用 read_document 回读。浏览标题用 outline_document | 先定项目 |
| 粘贴「先读这篇 FishBone 知识库文档再继续（read_document）：project=… path=…」 | read_document(project, path) 直接读，再处理后面的要求 | 客户端「复制给 Agent」的一行引用：project 已是 ID，不查项目不列目录；`dir=` 用 list_documents 按前缀过滤；本机绝对路径 = 二进制或读锁文件，直接读文件 |
| 同步表结构 / 数据库设计 / 把 schema 放进知识库 | list_documents 找已有 .dbml → 读代码整理 → sync_database_design（已有文件先 read_document 再传 dbml 全文；自有端并进同一文件用表前缀分端，竞品另开文件）→ read_document 回读 | 先定项目；项目未绑知识库时说明要先绑 |
| 同步接口 / 把 API 文档放进知识库 | 有 openapi.yaml 直接 sync_api_design 传全文；没有就读路由整理成 endpoints 推送（tag 写业务模块名、summary 写操作名） | 同上 |
| 有哪些表 / 字段什么意思 / 这个接口怎么调 | list_documents 找 .dbml / openapi.yaml → read_document 直接读源码回答 | 没有时说明需要先同步，不擅自重跑 |
| 版本 / 发版 / 上线 / 测试包 / 这个版本发了什么 | list_versions → get_version → list_version_scope | 无 |
| 把这条需求挂到 0.9.2 | list_tasks → list_versions → link_build_items | 先拿到两边的 ID |
| 改项目名称 / 介绍 / 分类 / 图标 / 项目资料 | update_project（只改传入字段；icon 传 data URL，空串清除，同时写库与 `.fishbone/icon.png`；meta 传键值对整体替换项目资料，空值键自动忽略，传 {} 清空） | 先 list_projects 确认项目 |
| 这个做完了 / 验收通过了 / 这个 BUG 修好了 | list_tasks 定位任务 ID → 按 maintenance.md 核验依据 → propose_close → 按 proposalId 查询回执 → get_task 回读 | 先拿到当前状态 |
| 知识库有点乱 / 是不是重复了 / 对一下 | maintenance.md：审计 → 出清单 → 确认 → 执行 | 只读审计 |
| 项目整体怎么样 / 有什么该处理的 | maintenance.md 的项目体检 | 只读 |
| 项目都有哪些 / 某某项目是做什么的 | list_projects | 无 |
| 新建项目或在新项目下建知识库 | `list_projects` 查重 → `create_project` → 在客户端知识库页创建并绑定 | 仅在用户指定项目存放位置时传 `directory` |

- 「整理后帮我写入需求」按需求任务处理。批量登记时按可独立跟踪的功能拆分，优先匹配已有条目，仅新建确认未登记且用户要求登记的需求。进度核验与状态更新仍按 maintenance.md。
- 「需求说明」是知识库中的文档分组。确定用户要保存文档后才选分组。用户只说「保存 / 归档」，目标不明确且无法从上下文确定时，先问要登记任务还是保存为文档。任务工具不可用、写入失败或被拒绝时，说明原因，不以文档代替任务。

### 1.1 复合请求与上下文

逐项识别动作、项目、对象和产物，先做能确定的查询，再按依赖执行获准的写入。例如「盘点全模块，把漏登的功能记成需求，再把进度表存到知识库」有三个交付物。分别报告清单、已核验的任务 ID 和文档路径，部分失败时说明哪些已成功。

否定和条件只约束对应动作。「不要存知识库，把书签记成需求」只登记任务。「先列缺项，等我选完再录」先返回候选，后续「继续整理」仍只读。「这个」「其余的」「都补上」先按上文定位项目和条目，仍有多个可能时列出候选标题，只追问影响写入的那一项。用户描述现象、引用别人说的需求或询问写法时，按当前问题回答。

### 1.2 盘点并补全项目模块

1. **确定覆盖范围。** 沿用上下文中的项目、平台和版本。按需分页读取需求和 BUG，结合可访问的项目资料、版本范围、真实入口或代码核对。用项目自己的模块名称归并同义分类，保留未分类条目。只能访问任务池时，结论注明「覆盖已登记任务」，列出尚缺的资料。
2. **分别核对登记与实现。** 为每项能力记录模块、关联任务 ID、实现证据和待核验项。例如只看到书签按钮，就写「入口存在，添加、定位和删除待核验」。任务池未查到记录，只能说明当前检索范围内未找到。资料、版本或代码相互矛盾时并列来源。状态更新另按maintenance.md。
3. **主动给出可验收的建议。** 围绕该模块实际的用户操作，检查主流程和适用的边界场景，例如导入重复文件、阅读中断后恢复。每个值得补的点写明依据、用户影响和可观察的验收条件。区分资料已明确的要求与推测性的产品建议，按影响和依赖排序。跨模块能力只列一个主需求，例如阅读进度同步关联书架和阅读器。已有任务缺字段时标出原条目及建议补充的字段。
4. **按请求交付。** 「把各模块补充完善」先在对话交付模块清单和补全建议。「把确认的缺项登记为需求」才按目标、平台、验收范围查重后建任务。「完善这条已登记需求的验收条件」读原条目、保留已有条件，用 `update_task` 补 `acceptance` 并回读。已实现但漏登的能力单列，按用户是否要求补档处理。

## 2. 什么时候不用

- 纯文案润色、代码问题、与用户本机项目无关的通用任务。
- 只是复述既有会话或报告里的数字（读历史，不重新取数）。
- 用户说「先别记 / 别写库 / 只讨论」时，按约定范围暂停写入，仍可完成用户要求的只读查询和讨论。
- 删项目、绑定知识库、一次传大附件 —— MCP 没有对应工具或做不了，见本文能力边界；项目名称/介绍/图标现在可以改（`update_project`）。

## 4. 能力边界（做不到就说，别编工具名）

- **项目图标**：`update_project` 的 `icon` 接受 `data:image/...;base64,...`，传空串清除；会同时写数据库与 `<项目目录>/.fishbone/icon.png`，不需要再走 CDP 或直接落库。灵感另有 `icon` 字段（Tabler 图标名），两者不是一回事，别混。
- **项目资料**（`meta`）：官网、Bundle ID、包名、仓库这类项目常量，键值对存在项目上，项目概况页有「项目资料」卡可编辑。`list_projects` 直接返回 `meta`，用户问「这个项目的 Bundle ID 是多少」先读它，有就不用问；要补就用 `update_project` 传 `meta`，注意是**整体替换**——先 `list_projects` 拿到现有值再合并，否则会把别的键冲掉。空键 / 空值自动忽略。
- **删项目**：没有 `delete_project`；改名 / 改介绍 / 改分类 / 改类型用 `update_project`，删除只能去客户端。
- **项目与知识库目录**：建项目时省略 `directory`，由 FishBone 使用当前「设置 → 常规 → 默认存储目录」。用户明确指定项目目录时才传 `directory`，例如要求沿用某个仓库目录。若旧版回执的 `directory` 为空，在客户端选择「创建默认文件夹」。进入目标项目的知识库页，选择「新建 Vault」，库创建在该项目目录的 `知识库/` 下。已有 Vault 沿用当前绑定，建库后用 `list_documents` 按项目名称或 ID 回读。
- **附件怎么传**：`add_attachment` 二选一——本机已有文件传 `filePath`（绝对路径，FishBone 主进程自己读取，**不必把文件读进上下文**，几十 MB 录屏也只花一个参数）；剪贴板 / 内存内容才读取后编码 `dataBase64`。单文件 ≤20 MiB，拿不到路径且超几百 KB 让用户在客户端拖拽。
- 只有 MCP 不支持的操作才转客户端并给入口；已有工具能力按实际档位使用。

写操作优先使用项目 ID；名称必须唯一，多项目逐项明确。名称冲突返回错误时补 ID。明确登记与确认提议二选一；提议按 proposalId 查询，不把 pending 当成已落库。
