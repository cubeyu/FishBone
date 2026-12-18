# 版本级 App Store 文案（iOS · 多语言）

版本勾选了 iOS 且写了中文「内容介绍（notes）」之后，FishBone 会为这版维护 App Store 的「版本新增内容（What's New）」译文。**目标语言 = 项目「支持语言」(`Project.languages`，Apple App Store locale shortcode) 去掉中文原文 `zh-Hans`**；项目没配置支持语言时兜底 `en-US`。首期只做 `field = whatsNew` 一个字段。规则沿用 app-store-copy skill：中文是源、翻译要自然、逐语言控字数、不虚构、不发布到 App Store Connect。

## 什么时候做

- `create_version` / `update_version` 的返回带 `appStoreCopy`：
  - `appStoreCopy.locales`：目标语言列表（来自项目支持语言，去掉 `zh-Hans`）。
  - `appStoreCopy.translations[]`：每个 `{ locale, state, copy }`。`state` 为 `pending`（有中文、这个语言还没有译文）、`needs-update`（中文变了、旧译文过期）、`ready`（已同步）、`empty`（还没写中文）。
  - 要给 **每个 `pending` / `needs-update` 的 locale 分别翻译、分别交稿**。
- 用户直接在桌面端保存了中文说明：用 `list_version_copy_tasks` 看任务。任务是 **版本 × 语言** 一条：`{ versionId, version, locale, state, sourceText, sourceHash, limit, auto }`。`locales` 字段汇总了当前有任务的目标语言。
- 项目支持语言可在桌面端「编辑项目 → 设备与语言 → 支持语言」改，MCP 用 `update_project({ languages: ['zh-Hans','en-US','ja'] })`；`get_project_context` / `list_projects` 的 `languages` 能读。语言 shortcode 用 Apple App Store 的（如 `zh-Hans`、`zh-Hant`、`en-US`、`ja`、`ko`、`fr-FR`、`de-DE`、`es-MX`…）。
- **中文 notes 保存即视为用户批准的源稿**。尚未保存的草稿、`generate_version_changelog` 生成的草稿不要翻。

## 流程（照做）

1. `list_version_copy_tasks` 或写入返回里的 `appStoreCopy.translations` 拿要翻的 `locale`；单版细节用 `get_version_copy` 看 `appStoreCopy.translations`。
2. **以中文 `sourceText` 为源**，按目标 locale 的自然表达翻译（不要从另一种语言的译文转译）。
3. 调 `save_version_copy({ project, versionId, locale, text, sourceHash })`：
   - `locale` 必填，必须是这个 `version × locale` 任务里的那个 shortcode、且属于项目支持语言；不要传 `zh-Hans`（中文就是源笔记）。
   - `sourceHash` 用刚读取到的 `appStoreCopy.sourceHash`；不要自己算、不要改。
4. 回读返回：`saved` 为真，且 `appStoreCopy.translations` 里对应 `locale` 的 `state` 应为 `ready`、`copy.chars ≤ limit`；不满足就重新读源再交，不要盲重试。

**不要**用 `update_version` 改 `notes` 来放译文，也不要改状态、日期、设备等字段。译文只通过 `save_version_copy` 存。

## 翻译规则

- 一个 target locale 一份；按该语言的 App Store 习惯自然表达；保持功能事实、数字、专有名词一致，不逐字硬译。
- 只依据中文 notes + 已知产品事实；**不新增功能、兼容性、隐私承诺或夸张营销**。不确定就照实写。
- 输出是**可以直接粘贴 App Store Connect 的纯文本**：不要 `###`、Markdown 加粗/链接、HTML、代码块；段落和项目符号保留。
- 不长于 `limit`（4000 字符，按 Unicode 码点计）。超限就改写精简，**不要机械截断或为凑字数灌水**；`save_version_copy` 会拒绝超限。
- 源里的内部工程口径（知识库双链、提交号、测试矩阵）不要带进译文；中文原文里没有的内容不要补。
- 其它字段（描述 / 关键词 / 名称 / 副标题）还没接入，不要自行创建。关键词属于关键词研究，不是翻译。
- 项目支持语言里没有的语言不要创建；项目只选了中文（没有其它语言）时没有可翻语言，提示用户先到「编辑项目 → 设备与语言」加语言。

## 人工改过的译文

- `list_version_copy_tasks` 某条任务的 `auto = false`：**这个语言**的译文被人工改过，不要自动覆盖；只在用户明确要求「按新中文重新翻译」时再交新稿。
- 用户在界面里直接改译文会记成 `origin = user`；Agent 只是把用户手改的文案原样交回时，`save_version_copy` 传 `edited: true`。正常翻译不要传 `edited`。
- 用户要求重新翻译 = 用当前中文源重新翻、重新交稿，不需再问一次「是否确认译文」。

## 边界

- 不发布到 App Store Connect、不改应用内 `Localizable.xcstrings`、不碰截图 / 预览视频。
- 不改其它版本 / 不批量回填历史文案，除非用户明确要求。
- 首期字段只有 `whatsNew`；其它字段（描述、关键词、名称、副标题）留给后续版本。
