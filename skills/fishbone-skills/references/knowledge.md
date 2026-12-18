# 知识库、DBML 与 OpenAPI

### 知识库
`get_organization_rules` `get_document_guide` `audit_documents` `list_documents` `search_knowledge` `knowledge_index_status` `outline_document` `read_document` `search_documents` `create_folder` `create_document` `write_document` `append_to_document` `move_document` `delete_document` `sync_database_design` `sync_api_design`

- 按主题用 `search_knowledge`，按连续字面串用 `search_documents`。`knowledge_index_status` 给出当前项目在 MCP 可读范围内的索引统计。
- 项目记忆（`get_project_context.memory`）里可以放一份知识库索引（文档路径 + 主题）：先按索引定位 `read_document` / `search_knowledge`；索引只是导航、可能过时，找不到就回 `list_documents` 重新查。
- `search_knowledge` 返回标题链和原文行区间 `lineRange`。例如命中第 12 至 16 行，调用 `read_document` 时沿用相同项目和路径，传 `offset=12`、`limit=5` 和 `expectedRevision=命中的 revision`。遇到 `revision_conflict` 就重新检索或用 `outline_document` 获取当前标题行号。
- **「复制给 Agent」的一行引用**：客户端右键「复制给 Agent」得到 `先读这篇 FishBone 知识库文档再继续（read_document）：project=<ID> path=<路径>`，照着填 `read_document` 即可，不要先 `list_projects` / `list_documents`。`dir=<路径>/` 是目录，`list_documents` 后只看该前缀（凭证没有它就用 `search_knowledge`）。给的是本机绝对路径说明是二进制文件或读锁文档，MCP 读不到，直接读本机文件；要挂到需求 / BUG / 灵感上用 `add_attachment` 的 `filePath`。

- **分工**：`get_organization_rules` 管「放哪里」，`get_document_guide` 管「怎么写」。写任何文档前先取规范：`type=general` 通用 10 条，`database` 数据库设计模板，`api` 接口文档模板。
- 文档开头固定两行：一行「适用范围」，一行「适用版本 · 最后核验 YYYY-MM-DD」；事实带证据，未核实的写「待确认」。
- 数据库设计用 **DBML 单文件**（`schema.dbml`），结构调整方都在里面，不再写 Markdown 字段表；知识库点开按扩展名渲染表结构 / ER 图。字段语义写字段 note、引用行为写 Ref 的 delete/update、单表职责与取舍写 Table Note；字段 note 里的 `→ 表.列` 与 JSON 结构在视图里分别是可点跳转链接和可展开字段表（写法见下）。**跨表**的身份 / 时间 / 级联约定另写 `设计原则.md`（DBML 视图不渲染 `Project` Note）。
- 接口文档优先 **OpenAPI 文件**（`openapi.yaml`）：请求参数、响应结构、状态码都写在 OpenAPI 里，知识库接口视图会自己渲染成三列表格，不要再手抄一遍 Markdown。嵌套 object / array<object> 字段在视图里是可逐级展开的层级（OpenAPI schema 嵌套 properties 自动展开；endpoints 方式用 fields[].children 传子字段）。
- 一个接口该说清的仍是四件事——请求参数、响应字段 + 脱敏示例、错误码、副作用与幂等——只是它们落在 OpenAPI 的 `parameters` / `requestBody` / `responses` / `description` 里，不是 Markdown 表格。只有鉴权、错误格式、分页这类**跨接口**约定写 `接口约定.md`。
- 默认七类分组：产品规划 / 用户研究 / 需求说明 / 技术方案 / 设计文档 / 发布记录 / 复盘总结；Vault 里已有的分组优先。
- `path` 必须是**相对知识库根目录**的路径；`create_document` 未带 `.md` 会自动补。
- 读锁文件按「不存在」处理（返回找不到），不要猜路径反复重试；`writable=false` 就是当前不可写。
- `write_document` 是整篇覆盖，保留原文追加用 `append_to_document`。
- 并发写：`read_document` 会返回 12 位 `revision`，`write_document` **默认带上 `expectedRevision`**；返回 `revision_conflict` 时说明别人刚改过，重读再写，不要用旧内容硬覆盖。`append_to_document` 内部做比较交换，同样可能冲突。
- 删除是移入 Vault 的 `.trash`，可在 Finder 恢复。
- 批量收拢多篇时，先输出「源路径 → 目标路径」计划再逐条 `move_document`。

### 设计文件（.dbml / openapi.yaml）

`sync_database_design` `sync_api_design`，加上通用的 `read_document` / `write_document` / `delete_document`。

**原则**：结构真相只有一份——数据库结构存 `<分组>/schema.dbml`，接口存 `<分组>/openapi.yaml`，都是知识库里的普通文件，Obsidian 可读、git 跟版本、受权限锁约束。不再生成 Markdown 字段表或接口表格。

#### 数据库（DBML）

- `sync_database_design` 两种传法：① `tables` 数组（Agent 从迁移脚本 / ORM / 建表 SQL 整理，字段 `name/type/primaryKey/notNull/unique/default/note`，外键 `foreignKeys: [{ column, refTable, refColumn, onDelete }]`），FishBone 序列化成 DBML；② `dbml` 全文——**已有 .dbml 时优先这种**：先 `read_document` 读原文，改 Table / Ref 后整份传回，手写 Note 不会丢。用 `tables` 推送时，`foreignKeys` 声明过的字段会自动在 note 补 `→ 表.列`（note 里已有 `→` 的不补），省掉手写映射。
- **默认一个项目一个 `.dbml`**：自己产品的所有端、所有库全放这个文件，**用表名前缀当平台 / 库标识**——`Table backend.users`、`Table admin.users`、`Table ios.profiles`、`Table cache.parsed_txt`。同名表各占一个前缀；知识库顶部切库就能只看某一个端，各端独立成 ER 图；真实跨库引用照常画带前缀的 Ref。按端推送（tables 全在同一 schema）到已有文件是**合并**不是覆盖，可以分几次同步。
- **竞品 / 第三方收集来的数据库单独一个文件**：`竞品-得到.dbml`、`竞品对比.dbml`。这是别人的结构、不是本项目真相，混进来会分不清哪些是自己要实现的表；绝不把自己的表和竞品的表放同一文件。
- `@dbml/parse` 不支持 `Schema { }` 块语法，只认前缀；单库文件不用前缀。拿不准就问「这是咱们自己的表，还是从别处收集来的」。
- **中文名写 alias**：`Table db_books as 书架表`，表头显示为「表名 + 中文名标签」，左侧清单只显示真实表名；`Note` 只写简介，不要当名字用。
- **表简介（Table Note）要一眼看懂**：第一句直说「这张表存什么」（「书架主记录：身份、资料、低频个人状态、封面意图」，不是「图书信息表」）；第二句起写取舍与边界（刻意不拆表的理由、与其他表的分工）；1–3 句，字段级规则不进这里。
- **字段 note 要能直接照着写代码**：枚举列出全部取值 + 非法值处理；外键写指向哪张表 + 删父怎么办；`NULL` 的含义（不是「无」）与默认值含义；格式（UTC 毫秒 / BCP-47 / 六位色值 / JSON 校验）；回退链。主键唯一可空用 `[pk]` `[unique]` `[not null]`，别在 note 里重复。
- **字段里存 JSON 就把结构写进 note**（视图会展开成小表）：`text` / `jsonb` 字段存对象、而 note 只写「JSON 对象」时，读的人还得回代码翻键名。三种写法都认——`- 键: 类型 // 说明` 列表（推荐，带说明）、`{cfi, chapter, offset}` 短键清单、note 里的 json 围栏代码块（允许 `//` 注释）。视图在字段说明后给「JSON n 项 展开」，点开是「键 / 类型 / 说明」三列小表；展开时原文里那段结构不再重复显示。**遇到 object / map / 结构化 JSON 就把子键按缩进逐层写全，不要停在第一层**：嵌套子键写在父键下面、缩进更深一层即可，视图里点键名前的箭头逐级展开（body 下缩进写 font，font 下再缩进写 kind；层级建议不超过四层，共用同一结构的键写一遍即可）。只写真实存储的键；`#` 只有前后都是空白才认作注释分隔，`sRGB #RRGGBB` 这类颜色字面量不会被拆断。
- **字段映射 / 外键用 `→ 表.列` 写进 note**：`→ books.id；每书一条` 里的 `→ books.id` 在视图里是可点链接，点了跳到被引用表；三段 `→ main.users.id` 按「库.表.列」解析，两段优先按「库.表」、解析不到再按「表.列」。目标表不存在时不做成链接（避免死链）。**键列只显示 PK / UK / NN / AI，没有 FK**——外键关系由 note 里的 `→` 与表下方「关联」区块（读 Ref）表达，两处都可点。
- **note 的 `→` 与 Ref 的级联要一致**：`→ books.id；书删了跟着删` 必须对应 `Ref: books.id < reading_progress.book_id [delete: cascade]`；改级联行为时两边一起改，否则视图上一条说级联、一条说 restrict。
- **跨表说明不进 DBML**：DBML 视图只渲染结构，`Project` 的 Note 不显示；设计原则 / 身份约定 / 级联取舍另写一篇 `设计原则.md` 与 `[[schema.dbml]]` 互链。
- **DBML 语法硬约束**（解析器实测）：表名 / 别名 / 表组名含空格或连字符时必须双引号 `Table "db_books 书架表"`（纯中文不用）；多行 note 用 `'''...'''`；字段之间必须换行；TableGroup 成员一行一个；同一对端点只能有一条 Ref。写错会返回「DBML 无效：…」并带行号，按提示改。
- **迁移检查**：用户说「检查一下知识库有没有旧的数据库文档」或项目里已有含字段表的 Markdown 时按 `get_document_guide(type=database)` 的「迁移检查」执行：读字段表 → 转 DBML → `sync_database_design` 落盘 → 原文档只含字段表的 `delete_document`（进 .trash），含跨表原则的删掉字段表后保留为「数据库设计原则.md」→ `list_documents` 复查同一张表没有两份。

#### 接口（OpenAPI）

- `sync_api_design` 二选一：`openapi` 全文（JSON 或 YAML 原样落盘）；或 `endpoints` 数组（method / path / summary / tags / params / body / responses），FishBone 转成 OpenAPI 3.0。body.fields / responses[].fields 每项 `{ name, type?, required?, description?, children? }`，复杂结构优先用 openapi 全文。
- **接口分类：一个业务模块一个组，组里直接就是接口**。`tags: ['账号']` + `summary: '添加账号'`。知识库接口视图按 tag 渲染成可折叠的树（只取第一个 tag，无 tag 归「默认」）。
  - **tag 只写业务模块名（一层）**：账号 / 书架 / 阅读 / 同步，按产品功能分，不按技术层次（不要 `v1` / `internal` / `controller`）
  - **操作名写 `summary`**，动词+对象（`添加账号` / `删除账号` / `编辑账号`）；不要只写 `添加`、`删除`，否则列表里分不清删的是什么；同模块下 summary 不要重名
  - **默认不要分第二层**：`tags: ['账号/添加账号']` 会让树多出一层「点开只有一个接口」的中间节点
  - 例外：模块接口超过 6 个且能自然分类时，才用两层 `tags: ['阅读/书签']`，每个子类至少 2 个接口
  - 一个接口一个 tag 就够，不要为了分类塞多个
- 请求参数、响应字段、错误码、副作用与幂等都在 OpenAPI 里表达（`parameters` / `responses.schema` / response `description` / operation `description`）；只有鉴权、错误格式、分页这类**跨接口**约定才写 `接口约定.md`。

#### 通用

- 路径：省略 `path` 时先找知识库里已有的同名文件（更新它，避免两份），没有就按 get_organization_rules 的分组新建。`name` 是文件名（不含扩展名）：本项目用默认 `schema.dbml` 即可，竞品 / 多服务才传不同 `name`。
- 同步后返回 `path` 和表数 / 接口数，向用户报「已写入 知识库/<path>，在知识库里点开可看表结构和 ER 图」。
- 本地 `.sqlite` / OpenAPI 文件也可以在桌面端知识库「+ → 导入数据库 / 接口文件」直接导入；MCP 不接收本机路径。
