# 状态证据、整理与验收

## 6. 状态推进（维护闭环）

状态值以源码为准：

- 需求：`inbox` 收集箱 / `evaluating` 待评估 / `planned` 待排期 / `doing` 进行中 / `verifying` 待验证 / `done` 已完成 / `dropped` 已放弃
- BUG：`open` 待修复 / `in_progress` 修复中 / `pending_verify` 待验证 / `verified` 已验证关闭 / `cannot_repro` 无法复现 / `wontfix` 不修复

两边都有一个叫「待验证」的状态，但按 `kind` 解析到不同枚举值——**不要跨 kind 复制状态名**，需求传 `verifying`、BUG 传 `pending_verify`。

用户确认已录任务完成时优先 `propose_close`，带 taskId 并保存 proposalId，按 tasks.md 查询回执。显式维护其他状态用 `update_task`，先 `get_task` 取当前状态并传 `expectedStatus`；冲突重新读取，不靠工具是否允许跳转替代业务证据。

### 三档权限

| 档 | 迁移 | 条件 |
|---|---|---|
| 自主做 | `inbox→evaluating`、`open→in_progress` | 用户说「开始弄 / 安排一下」，方向唯一 |
| 要证据 | `doing→verifying`、`open/in_progress→pending_verify`、`verifying→done`、`pending_verify→verified` | 满足下方证据清单 |
| 先问 | `→dropped`、`→wontfix`、`→cannot_repro`；已完成/已验证关闭的回退；批量推进；单次超过 3 条 | 见下方 |

### 证据清单（按强弱）

1. 用户明确说「验收通过了 / 这个好了 / 确认没问题」。
2. 构建已发布：`list_versions` → `get_version` 查到 `releaseAt`，且该条目已 `link_build_items`。
3. 测试实际跑过并给出结果。

**不算证据**：代码写完、已提交、已打包但没发。没有证据就停在当前状态，说明「缺哪一项所以没动」，不要先标了再说。

### 必须问的四类

- 放弃 / 不修 / 无法复现——除非用户原话就是「不做了 / 不修 / 复现不了」，那是传达，不是判断。
- 已完成、已验证关闭的回退（`done→verifying`、`verified→pending_verify`）。
- 批量推进：发版后把版本内 BUG 从 `pending_verify` 推到 `verified`，先出清单让用户点确认，不自动刷。
- 一次要改超过 3 条状态。

### 批量推进的做法

全部档 `batch_update_tasks` 仅限同一项目的 1–20 条任务，使用项目 ID 和不重复的任务 ID。发版场景先查 `list_versions` → `get_version`（核对 `releaseAt`）→ `list_version_scope`。不能仅凭版本发布就推断全部任务已验收。

1. 预览：`{"project":"项目ID","items":[{"id":"需求ID","expectedStatus":"doing","status":"verifying","priority":"P1"},{"id":"BUG ID","expectedStatus":"open","severity":"critical","category":"功能"}]}`。也可显式传 `mode: "preview"`。只读凭证也能预览。没有差异时 `unchanged`，无需提交。
2. 按 `results` 列出逐项前后值和证据，等用户确认。确认后用同一有写权限的凭证、相同项目及原顺序原条目，指定 `mode: "commit"` 和返回的 `previewToken`。一次性预览最多有效 10 分钟，重启或被淘汰后失效。
3. 核对 `updatedCount` 和每项 `updated` / `unchanged`，用 `get_task` 回读。遇 `invalid` / `conflict` 时整批未改，其余为 `skipped`。重新核对和预览，不能绕过冲突逐条补写；提交超时先回读，不盲重试。

## 7. 知识库去重与对齐

先 `get_organization_rules`，再按三类判定：

| 类型 | 判定 | 动作 |
|---|---|---|
| 同名不同路径 | 标题一致、路径不同 | `move_document` 归位，不合并 |
| 同主题多篇 | 标题相近且正文重合 | 合并：读 A+B → 写合并稿 → 删或移另一篇 |
| 空壳 / 模板残留 | 只有标题或占位文字 | `delete_document`（进 `.trash`，Finder 可恢复） |

MCP **没有 merge 工具**，合并只能是「读两篇 → 写一篇 → 处理另一篇」三步入。

固定三步：**审计 → 出清单 → 用户逐条确认 → 执行 → 回读**。审计直接调 `audit_documents`（只读）：一次拿到缺元信息、缺表格、空壳、过期、重复标题/开头、wiki 断链，并给出 `skipped`（按权限隐藏、按 limit 截断、读失败）三个计数。清单格式：

`动作 | 目标路径 | 保留哪篇 | 理由 | 断链风险`

### 断链

文档被 `[[双链]]` 引用时，移动或删除会断链（`fishbone-repo-docs-import` 导入的文档尤其密）。先看 `audit_documents` 的 `brokenLinks` 基线，执行后再跑一次对比——断链数变多就是这次操作引入的。

### 不做的事

- 不改正文里的观点冲突——那是内容决策，交用户。
- 不跨分组直接合并——先移动再合并。
- 不在一次操作里删超过 5 篇。

## 8. 项目体检（只读）

```
get_project_context（明确项目，先看状态总数和版本概览；活跃及最近发布各最多 3 条）
 → list_tasks（doing / verifying / pending_verify 全拉出来）
 → list_versions + get_version（哪些已发、哪些没挂条目）
 → list_documents（重名、路径异常、空壳）
 → 报告五行：该推进的 / 该验收的 / 该合并的 / 该发布的 / 该补的
```

体检本身不动数据，可以定时跑；报告里的每个动作仍按第 6、7 节的档位逐条确认。

## 9. 验收

- 任务：`get_task` 回读 `kind` / `status` / `description` / `acceptance` 与草拟一致。
- 文档：`read_document` 回读正文；移动后 `list_documents` 确认新路径。
- 版本：`get_version` 回读状态、Build 号与关联条目数。
- 状态：`get_task` 回读确认只改了目标字段，其余字段未变。
