# 版本与发布记录

> 版本勾选了 iOS 并写了中文 `notes` 后，App Store「版本新增内容」的多语言译文规则见 `fishbone://skills/fishbone-skills/references/appstore-copy.md`（目标语言 = 项目「支持语言」去掉中文；`list_version_copy_tasks` → `save_version_copy` 带 locale）。译文不要写进 notes。

### 版本迭代
`list_versions` `get_version` `create_version` `update_version` `delete_version` `add_version_build` `update_version_build` `delete_version_build` `list_version_scope` `link_build_items` `transfer_version_items` `generate_version_changelog` `get_version_copy` `list_version_copy_tasks` `save_version_copy`

- 两层结构：版本容器（`versionId`）与发布记录（`buildId`）；测试包是 build，类型 internal / beta / production。
- **先查后建，版本号不要自己编**：
  - 版本号的真相在项目自己身上。FishBone 自己的版本 = MCP 连接说明第一行的「当前 FishBone x.y.z」，等于 `desktop-client/package.json` 的 `version` 与 git tag；其他项目读它们自己的 `package.json` / 构建脚本里的 version。
  - 写任何版本相关内容（关联条目、加测试包、写更新说明）**之前先 `list_versions`**：
    - **已有这个版本号 → 复用**：`update_version` 追加 notes、`link_build_items` 关联需求与 BUG、`add_version_build` 加发布记录
    - **没有 → `create_version` 建一次**，把 `notes` 一起带上（支持创建时即写说明），之后一直往同一个版本里加
  - **只有 `package.json` 的 version 真的升了（开新一版）才 `create_version`**。同一次开发里反复创建会把改动散到多个版本，之后对不上发版。
  - `create_version` 报「该项目已有版本 vX」是在提醒复用，不是让你换个版本号再建。
- **状态按事实推进，发布时间别漏**：
  - 状态五档：`planning` 规划中（还没开工）→ `developing` 开发中 → `testing` 测试中（已出测试包）→ `released` 已发布（对外可用）→ `deprecated` 废弃。
  - **只有用户说「发了 / 上线了 / 已经发布了」，或存在对应正式包时，才传 `status: released`**。不要因为代码写完就标已发布。
  - `plannedAt` 是**排期**（会变），`releaseAt` 是**实际发布**。用户说已经发布时，把 `releaseAt` 与 `status: released` **一起**传；不传 `releaseAt` 会自动填当前时间，已有值不会被覆盖——要补历史时间就显式传。
  - 发正式包时 `add_version_build` 的 `releasedAt` 也要填；只改状态不填时间，版本列表会缺发布时间。
  - 回填历史版本（补 `releaseAt`）用 `git tag` 的创建时间或 Release 页的发布时刻，不要用今天。
- **版本要挂条目才算数**——建版本、发版、写发版说明之前都先查一遍：
  1. `list_tasks` 看有哪些条目该属于这版：`status` 筛已完成 / 已修复；`versionId: null` 看未分配池；`versionId: <某版本>` 看已挂的。
  2. 挑出「这一次改动带来的」已完成需求与已修 BUG，用 `link_build_items` 挂到对应发布记录；只挂版本容器时先 `list_versions` 拿 `buildId`（build 与版本会一起生效）。
  3. 复查：`get_version` 看 `requirementCount` / `bugCount` 是否非零。**空版本发出去，之后没人知道这一版到底改了什么**。
  - 挂错版本的用 `link_build_items` 换 buildId，跨版本整体挪动用 `transfer_version_items`。
  - 历史版本补条目前先问一句：这些需求是不是本来就该挂在那版，避免把不同版本的工作混到一起。
- 挂需求或 BUG 到发版用 `link_build_items`；跨版本挪动用 `transfer_version_items`；只传 `buildId` 时会自动归属对应版本。
- 测试包挂错正式版：`update_version_build` 传 `versionId` 换到目标版本（Build 号按目标版本判重；正式包不能换）。
- 版本顺序：`list_versions` 默认按版本号从大到小；`sort` 传 created_desc / created_asc 才按创建时间排。桌面端的拖拽排序已下线（`reorder_versions` 工具随之删除），不要再承诺能调整顺序。
- `delete_version` 会把关联的需求和 BUG 退回未分配池，删前先说清楚。

#### 版本内容（notes）怎么写

`notes` 是**给人看的版本说明**，不是 Obsidian 原文和工程日志的搬运处。客户端会按 Markdown 渲染预览，列表只显示第一段摘要——所以排版直接决定能不能看。

固定结构（能省则省，正式版建议 ≤ 12 行 / 600 字）：

```md
一句话概述这版主要做了什么（≤ 40 字，不用标题符号）

### 新增
- 用户能感知的变化，每条一句话（≤ 60 字）

### 优化
- 体验 / 性能 / 稳定性上的变化

### 修复
- 修掉的 BUG，写用户看到的症状
```

- 只写**用户可感知**的变化；`Bundle ID`、Build 号、Git 提交范围、审核核对过程、测试矩阵属于工程记录，放知识库文档，需要时在结尾留一行：`详见 [[版本管理/版本号 2.6.x]]`。
- **不要粘贴**：Obsidian frontmatter、`## 主 App 工程记录` / `## App Store 发布核对` 这类原文章节、Markdown 表格、HTML 标签、代码块、报错堆栈、`[[双链]]` 原文。
- 测试包（build）的 `notes` 只写一句话：这包验证什么，例如「验证上下滑翻页与字体设置」；不要复制正式版的整段说明。
- 从旧笔记迁移版本记录时，先人工压缩成「概述 + 3–6 条要点」再写入；核不实的信息标「待确认」，不要把整段 md 丢进 `notes`。
- 用户要写发版说明时优先用 `generate_version_changelog` 生成三段式草稿（已是上述结构），确认后再用 `update_version` 的 `notes` 保存。

#### 历史版本内容整理（可交给 agent 执行）

用户说「把版本内容整理一下」「Obsidian 原文压成版本说明」「版本 notes 太乱」时，按这个流程执行，不要直接批量覆盖：

1. **盘现状（只读）**：`list_versions` 拉全量（含 builds），逐条标记「需要整理」：
   - 含 Markdown 表格（`| ... |`）、frontmatter（文件头 `---`）、HTML 标签、代码块；
   - 出现 `## 主 App 工程记录` / `## App Store 发布核对` 这类原文章节标题；
   - 正文超过 15 行，或含 `[[双链]]` 原文。
2. **先出计划再动手**：给用户一张表（版本号 / 原文行数 / 改写后行数 / 保留哪些工程链接 / 待确认项），让用户确认范围（全部或挑几条）。不要未经确认就整批改写。
3. **逐条改写**：按上面的固定结构生成 notes：概述 ≤ 40 字 + 新增/优化/修复各 1–5 条；工程细节压成一行知识库链接；原笔记里的关键事实（上线时间、Build、审核状态）最多保留一句「核对」；核不实的写「待确认」。
4. **写入口径**：只用 `update_version` 的 `notes` 字段（测试包用 `update_version_build`）；**不要顺手改** status、日期、版本号、下载地址、关联项，也不要新建/删除版本。
5. **回读核验**：改完用 `get_version` 抽查：首行是概述、无表格/HTML/原文章节、链接可点、行数 ≤ 12；全部跑完再汇报「改了哪些、删了哪些信息、哪些标了待确认」。
6. **失败处理**：单条报错就停在该条，重试一次仍失败则跳过并列入结果，不要继续覆盖后续版本；一批建议 ≤ 20 条，分批确认。
7. **边界**：正式版和测试包分开处理；测试包 notes 只压成一句话（这包验证什么），不要搬运正式版内容。

验收口径：每条 notes 无表格 / HTML / 原文章节；列表摘要能读（取首段正文）；客户端「内容介绍」默认 Markdown 预览可直接看懂。
