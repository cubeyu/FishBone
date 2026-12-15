# 任务、提议与附件

## 提议协议

用户明确要求登记时走查重 → create_task → get_task，不再同时提交 propose_capture。讨论结论需要确认时，查重后提交 propose_capture；已录任务完成时先 get_task 核验，再用 propose_close 并带 taskId。多项目写逐条明确项目 ID；名称只有唯一时可用，冲突返回错误要求补 ID，不能默认第一条。新提议按 ID 绑定，不能用后续新增的同名或同关键词任务替换目标。

保存返回的 proposalId，用 `get_proposal_status({proposalId})` 查询同一提议。不要为了获取结果再提交一次；未拿到 proposalId 时报告不确定，不能以重提来试探是否成功。

| status | 处理 |
|---|---|
| pending | 等待确认，报告「待确认」，后续按同一 proposalId 查询；不声称已保存 |
| approved | 成功含 taskId、kind、title、taskStatus。需求和 BUG 用 get_task 回读；文档的 taskId 为相对路径，用 read_document；灵感的 taskId 为灵感 ID，全部档用 get_inspiration，核心档注明未回读 |
| dismissed | 用户忽略或取消，不落库，不重新提议 |
| failed | 报告错误，不重复提议。若上次写入中断，实际结果未知，即使已忽略卡片也要先核对业务记录 |

回执按本机凭证隔离；别的凭证查询失败不代表提议没提交，不能换凭证重提。冲突错误要求补 ID；读取最新状态后再决定后续动作，禁止把标题当作稳定身份。

### 灵感
`list_inspirations` `get_inspiration` `create_inspiration` `update_inspiration` `link_inspiration` `unlink_inspiration` `adopt_inspiration` `delete_inspiration`

- 灵感是「还没决定做」的东西，默认**不要**直接转成需求；用户说「采纳 / 转需求」才 `adopt_inspiration`，采纳会标记并关联需求。
- 用户给了截图 / 设计稿 / 参考链接：先 `create_inspiration` 拿 id，再 `add_attachment`（`kind=inspiration`，本机文件传 `filePath`）；来源写 `source`，灵感没有联系人字段。
- `icon` 传 Tabler 图标名（如 `bulb`）。

### 需求 / BUG
`get_task_field_guide` `list_tasks` `get_task` `create_task` `update_task` `delete_task` `add_attachment` `remove_attachment`

- 先读字段指南再动笔：现象进 description、步骤进 reproSteps、环境进 environment、期望/实际各归位，不要全塞 description。
- 来源与联系方式一起收：`source` 写渠道（小红书 / App Store 评论 / 用户访谈 / 自测），`contact` 写能直接联系到的账号（QQ 号、邮箱，有昵称写「昵称+账号」）。用户没提就先问一次；拿不到就省略，**不要编**。公开渠道的匿名反馈留空即可。
- **定档用两把尺**：需求看业务价值（P0 = 阻塞核心链路 / 资损 / 阻塞发版 / 合规风险），BUG 看技术后果（崩溃、数据丢失、隐私越界、支付错误 → blocker；主流程不可用且**无绕行** → critical；有绕行 → major）。用户催得急不等于 blocker，severity 高也不等于本版本必须修。
- **概率不参与降档**：偶现的崩溃仍是 blocker，把 `reproRate` 填准就行。BUG 没有 priority 字段，排期写进 `tags`（`#紧急` / `#下版本`）。
- 中文枚举自动映射（收集箱 / 紧急 / 必现 100% / 待验证 等）。写库时用枚举值（`blocker`、`P1`），不要照抄界面标签（「致命」「P1 本版本」只是显示文案）。
- 需求默认 inbox，BUG 默认 open；用户没提就**不传** status。
- `acceptance` 写可独立验证的条件，不写「体验良好」这类空话。
- `update_task` 只改传入字段，省略的保持原值。
- 全部档 `batch_update_tasks` 只改状态、优先级或严重程度、分类。先读 maintenance.md 的批量流程，确认预览后才能提交；不要拆成单条绕过冲突或权限。
- 图片 / 录屏 / 日志：**用户提供了就要存进去** —— 先 `create_task` 拿 id，再 `add_attachment`（`kind` 传 requirement 或 bug；本机文件传 `filePath`，剪贴板内容才真实读取后编码 `dataBase64`，别凭空写）。单文件 ≤20 MiB，拿不到路径且超过几百 KB 就请用户把文件拖进客户端。返回里带 `attachment.id` 说明已挂上，需要复核再 `get_task`。`remove_attachment` 在「全部」档，只解除引用，磁盘文件保留。
- 并发改状态：先 `get_task` 拿当前状态，改时带 `expectedStatus`；被 `status_conflict` 拒绝就重新读取，不要盲改。
