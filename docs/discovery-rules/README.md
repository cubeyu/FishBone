# FishBone 数据源（FBS）

新安装只内置 App Store。其他来源是安装包之外的独立文件，按需导入：[小红书](../../sources/xiaohongshu.fbs)、[X](../../sources/x.fbs)、[GitHub](../../sources/github.fbs)、[Google Play](../../sources/google-play.fbs)。各文件内嵌来源图标，无需附带图片目录。升级不删除现有收藏、账号或已保存的完整来源规则；原来只使用默认值、没有独立规则的来源需要重新导入。旧版 X 文件若没有浏览器提取配置，仍可作为链接来源使用，导入新版 X 文件后可恢复登录分类。

## 先试一个新来源

1. 将一份或多份 `.fbs` 文件拖到 FishBone 首页、发现页或「设置 → 发现规则」，松开后预览。也可点击「导入」多选 FBS 和旧版 JSON 文件，或粘贴一份规则或规则包的完整内容。
2. 核对来源标识、域名、登录方式、栏目和启停状态。预览使用文件内的样例，不会请求站点。确认后，已启用的来源出现在「发现」侧栏。
3. 在侧栏打开来源，按需登录或确认站点访问授权。例如 X 默认打开本地收藏，登录后可选择书签、点赞等分类；Google Play 无需登录，可切换地区和语言，浏览榜单或搜索应用。
4. 在规则列表中点击对应行的「⋯ → 导出 FBS」。导出的是一份来源定义，含图标、样例、字段映射、页面布局和显式开关，不含本机账号、登录会话、收藏、备注、缓存路径或运行记录。分享前请自行检查写在样例或参数里的业务内容。

每条规则是一个 UTF-8 JSON 对象，上限 2 MiB，支持 BOM。再次导入同一标识、站点和对象类型时会提示覆盖；可从行菜单回退上一版。普通来源不能重复绑定同一站点（忽略 `www.`）。通过相同官方协议校验的 App Store、Google Play 或小红书规则允许使用不同标识并存。移除自定义来源前先移除其账号；移除规则不删除收藏。内置来源移除的是本地覆盖。

## 批量导入与导出

在「发现 → 规则管理」或「设置 → 发现规则」点击「批量导出」，勾选来源或全选。仅选一条时仍导出单条 FBS；选中多条时生成一个 `fishbone-sources.fbs` 规则包。每批最多 64 条，文件合计不超过 16 MiB。规则包可与单条文件一起拖入，包含内嵌图标和启停状态，不包含本机账号、登录会话或收藏。

批量预览默认仅勾选新增来源，展开每行可查看目标域、登录方式和模块。重复标识保留首条有效规则；无效、重复或冲突的条目会标明原因，不影响勾选其他来源。勾选已有来源后需要确认覆盖。已选规则一起保存，若有一条未通过最终校验，本次选择均不会写入。

规则包的顶层为 `{"format":"fishbone-sources","schemaVersion":1,"rules":[…]}`，`rules` 里的每一项都是下文的 `rule` 对象。单条编辑器和 CLI 制作命令仍使用单条格式。

## 文件与图标

单条 FBS v1 的顶层固定为 `format`、`schemaVersion` 和 `rule`，其中 `rule` 就是编辑器「JSON」页的内容。文件名不决定来源身份，`rule.id` 才是与旧收藏关联的标识。示例：

```json
{
  "format": "fishbone-source",
  "schemaVersion": 1,
  "rule": {
    "id": "reading-list",
    "name": "阅读清单",
    "icon": "https://images.example.org/reading.png",
    "type": "article",
    "domain": "example.org",
    "linkPatterns": ["/read/{id}"],
    "localLink": { "titlePrefix": "阅读 ·" },
    "map": { "title": "title" },
    "sample": { "id": "42", "title": "阅读 · 42" },
    "tabs": [{ "label": "概览", "kind": "overview" }]
  }
}
```

`rule.icon` 可省略。可在「编辑规则 → 基础信息」输入公网 HTTPS 图片直链、粘贴原始 Base64 或 `data:image/png;base64,...`，也可选择或拖入图片。支持 PNG、JPEG、GIF、WebP 和受限静态 SVG，图片上限 512 KiB。Base64 自动补齐为带 MIME 的数据地址，适合离线分享。远程图标在确认安装后按需匿名获取，不跟随跳转，导出保留原地址。无法加载时使用回退图标。

## 如何选模板

| 方式 | 示例 | 适用范围 |
| --- | --- | --- |
| 本地链接 | 上方的「阅读清单」 | 按网址提取条目标识并去重，不请求页面 |
| 仓库 | [GitHub](../../sources/github.fbs) | 公开仓库搜索、Star、README、版本和议题 |
| 公开 JSON 接口 | [Hacker News](hacker-news.json) | 查询公开 HTTPS GET 接口、映射字段和列表 |
| 网页提取 | [Books to Scrape](books.json) | 从已渲染网页的列表、标题、描述和链接生成快照 |
| 浏览器登录 + 网页提取 | [X](../../sources/x.fbs) | 登录账号、按账号显示分类、子列表和滚动分页 |
| 应用商店 | [App Store 预置](../../src/shared/discovery-rules/app-store.json) | 地区、榜单、应用搜索、多国对比、评价与版本 |
| Android 应用商店 | [Google Play](../../sources/google-play.fbs) | 地区与语言、分类榜单、应用搜索、详情、截图、评价与版本 |
| 笔记社区 | [小红书](../../sources/xiaohongshu.fbs) | 推荐频道、搜索、登录分类、图文视频、评论与作者 |

改写通用模板时，把 `domain` 和路径换成目标站点，使用新的 `id`。可在编辑器的「JSON」页直接验证、保存。样例只用于离线校验，不能证明真实站点一定有访问权限或字段匹配。

## 使用和升级 Google Play

导入 [Google Play 2.0.0](../../sources/google-play.fbs)。已有 `play` 来源时，保留 `id: "play"` 并确认覆盖，应用仍按包名识别，原收藏、备注和标签不变。**没有 `provider` 的旧版 `play` 文件仍只保存链接**，不会因客户端升级自动联网。不要仅给旧文件补 `provider`，新版还包含在线请求、字段映射和页面布局。

- **切换市场和语言**：`country` 决定商店地区（默认 `us`），`lang` 决定内容语言（默认 `en`），两者分别记住选择。例如可选日本市场和简体中文，商店未提供译文时可能仍显示原文。
- **浏览与搜索**：免费榜、付费榜和畅销榜按商店顺序展示，每榜最多 50 项。未选分类时使用 `APPLICATION`；在搜索框提交关键词后，只按当前地区和语言搜索应用，不限定榜单或分类。清空搜索可返回榜单。
- **查看详情**：可从列表打开应用，也可粘贴 `https://play.google.com/store/apps/details?id=org.example.notes` 这类链接（包名为示例）。概览、截图、评价和版本以该市场实际公开的内容为准；版本页不保证包含完整历史记录。

规则维护者可在 `params[].options` 调整地区和语言，在 `charts` 调整榜单，在 `categories` 调整分类。未指定 `chart` 的分类由全部榜单共用，按榜单展开后合计不能超过 60 项。分类的 `value` 和 `param` 使用相同的 Google Play 分类代码，如 `GAME`、`PRODUCTIVITY`。`provider: "google-play"` 仅接受 `play.google.com` 上指定的匿名 GET 模板。客户端负责只读访问并将结果整理为榜单 `items`、概览对象、截图 `screens`、评价 `reviews` 和版本 `versions`，再按规则映射字段。不要在文件中填写内部请求、请求头、请求体或凭据。

## 同站点使用多份规则

在规则列表导出一份 FBS，修改 `rule.id` 和 `rule.name` 后再导入。以下字段均位于 `rule` 内。`id` 区分来源，`provider` 声明客户端需要提供的站点协议。保留 `provider`、`type`、官方域名和登录配置。新 `id` 对应「新增数据源」，原 `id` 对应「确认覆盖」。不要只改显示名称。旧文件若仍用 `apple`、`red`，可先按原标识导入，再导出新版文件制作副本。

- **只看日本区应用**：将 App Store 规则的 `id` 改为 `store-jp`，`name` 改为 `日本商店`。把 `params` 中 `name` 为 `country` 的选项仅保留 `jp`，并把 `default` 设为 `jp`。`provider: "app-store"` 支持 175 个地区、免费 / 付费 / 畅销榜，允许裁剪榜单及其对应的 `categories`。每份规则分别保存地区、榜单偏好和请求缓存；所有商店共用按 Apple ID 去重的 App 收藏、备注、标签和多国快照。删除某个 App 会从共享收藏中移除它。
- **只看旅行频道**：将小红书规则的 `id` 改为 `red-travel`，`name` 改为 `旅行笔记`，可同步修改 `nameEn`。在 `categories` 只保留「旅行」，保留其父栏目「推荐」。`provider: "xiaohongshu"` 下，`guest: "explore"` 开放匿名推荐和公开搜索；`requiresAccount: true` 的栏目需要在新来源重新登录。不同来源的账号、私有列表缓存和收藏分开。`card: "note"` 使用笔记卡片；改成 `standard` 使用普通卡片。推荐请求的 `{category}` 使用频道 `value`，未选时使用 `defaultCategory`。
- `charts[].label` 是界面名称和分类归属键，改名要同步修改相应的 `categories[].chart`、`page.blocks` 中的 `allLabel`。`chartKey` 是条件筛选的稳定键；保留原值，或同步更新 `when.chartKeys`。修改页签顺序时保留 `kind`，尤其是评价、版本和笔记内容。

这些协议只允许访问各自的官方只读接口，不能用来给第三方域名增加权限。JSON 可以调整请求模板、解析、分页、分类和页面布局，但不能携带签名脚本、账号或密钥。普通站点仍应选用公开 JSON 接口、浏览器页面或本地链接规则。

## 通用字段

- `id`：2 到 31 位，小写字母开头，其余为小写字母、数字或短横线。`type` 取 `article`、`post`、`note`、`app`、`repo`。收藏身份由来源、类型和原始 ID 共同决定，长 ID 建议使用字符串。
- `linkPatterns`：最多 16 条。相对路径属于 `domain`，可额外声明完整 HTTPS 链接。用 `{id}` 标出条目标识，例如 `/item?id={id}`。将规范链接放在最前面，分享参数不会被写入收藏。`localLink` 支持 `titlePrefix`、`idFormat`（`number` 或 `package`）、`handleMaxLength`、`ignoreHandles` 和精确的 `stripSuffixes`。
- `request` 和 `apiDomain`：基础请求和接口域名；不填写时采用链接路径和站点域名。`map.title` 或基础 `parser` 必须能从 `sample` 读出非空标题。`searchRequest` 用于可选的接口搜索。通用接口不执行任意 POST、请求头、请求体或签名脚本。
- `charts`：每项为一个分类（`label`、可选 `labelEn`、`chartKey`、`path` 或 `request.path`）。接口型分类配置 `mode`、`limit`、`parser.root`、`parser.fields` 和 `parser.sample`，至少映射 `id`、`title`。可选 `author`、`metric`、`description` 等。对象路径如 `data.items`、`owner.name`、`results[0].id`，不执行表达式。
- `tabs`：至少一个详情页签。网页快照适合 `overview`。`page` 控制页面布局；从空白模板改写时可省略 `page`，按新来源的能力生成默认工具栏。

## 网页规则 v1

`browser.version` 固定为 `1`。基础链接离线解析；点分类才加载对应网页。`browser.item` 是重复条目选择器，`link` 是条目内链接或其子元素。链接必须同源且匹配 `linkPatterns`。可选 `root`、`title`、`author`、`description`、`date`、`image`（只读图片说明）、`exclude`、`loading`、`empty` 和 `error`。未指定标题时取正文前 110 字符或来源和 ID。正文只取页面中可见的片段，不展开长文或下载媒体。

- 选择器支持标签、类、ID、空格后代关系和逗号分隔的备选项，以及 `data-*`、`role`、`href`、`itemprop`、`aria-label` 等有限属性条件，如 `article.card`、`h3 a`、`[data-testid="title"]`。不支持任意脚本、伪类或读取表单值。
- 分类 `path` 只接受同域路径，不接受完整 URL、查询串、锚点或跳转目录。`charts[].browser` 可覆盖条目选择器，也可使用 `tabIndex` 选择页面上的 ARIA 标签，序号从 0 开始。分类默认使用 `items` 的标准映射，显式 `parser` 可重新映射标题、作者、描述和日期，不能修改对象 ID。
- `pagination` 取 `none` 或 `scroll`，滚动模式 `pageSize` 为 1 到 60，默认 12；`charts[].limit` 限制本次浏览总数。分页只在当前来源、账号、分类和页面有效，空闲 3 分钟后需要刷新。
- 登录来源声明 `auth.type: "browser"`、同域 HTTPS 的 `auth.loginUrl` 和 `browser.profile`。`profile.selector` 指向已登录个人主页链接，`profile.path` 如 `/people/{account}`；可通过 `loginPaths` 和 `signedOut` 识别失效。需要账号的分类设置 `requiresAccount: true`，可在路径中使用完整的 `{account}` 段。公开分类不用账号会话。
- `charts[].browser.collection` 用 `selector` 选目录链接，`paths` 以 `{id}` 匹配同站子路径；`numeric` 要求数字 ID，`indexOnly` 表示父页仅列出目录。`label` 和 `labelEn` 是下拉菜单的默认选项。

只导入可信来源的规则，并在登录前核对实际域名。网站结构、访问限制或跨域登录可能影响网页规则。App Store 的多地区能力、GitHub 的专用接口和小红书签名等仍由客户端提供；FBS 只包含声明式数据，不包含可执行代码。
