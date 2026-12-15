import type { Locale } from './locale'

/** 单条示例任务的文案元组，依次为标题、来源、描述；业务值由存储层保留。 */
type SampleTaskCopy = readonly [string, string, string]

/** 两种存储共用的示例文案结构；内存模式保留其原有简化示例。 */
interface ProjectSampleCopy {
  /** SQLite 的三条需求文案，顺序对应原有优先级。 */
  requirements: readonly [SampleTaskCopy, SampleTaskCopy, SampleTaskCopy]
  /** SQLite 的两条 BUG 文案，顺序对应原有严重程度。 */
  bugs: readonly [SampleTaskCopy, SampleTaskCopy]
  /** SQLite 已发布版本说明。 */
  releasedNotes: string
  /** 内存模式的简化需求描述。 */
  memoryRequirementDescription: string
  /** 内存模式的简化 BUG 标题。 */
  memoryBugTitle: string
  /** 内存模式的简化 BUG 描述。 */
  memoryBugDescription: string
  /** 内存模式的已发布版本说明。 */
  memoryReleasedNotes: string
  /** 内存模式的规划版本说明。 */
  memoryPlannedNotes: string
  /** 全局灵感正文；仅空池首次生成时使用。 */
  inspirationContent: string
  /** 全局灵感来源。 */
  inspirationSource: string
  /** 全局灵感的展示标签。 */
  inspirationTags: readonly string[]
}

/** 只包含新建示例的自然语言；不包含状态、优先级、设备、目录或协议字段。 */
const sampleCopy: Record<Locale, ProjectSampleCopy> = {
  'zh-CN': {
    requirements: [
      ['接入 Obsidian 知识库', '用户访谈', '绑定项目 Vault 目录后自动索引 Markdown 文档，并在知识库页展示。'],
      ['需求溯源字段', '渠道反馈', '记录需求来自哪个渠道、哪位用户，支持可选填写与图片附件。'],
      ['版本发布清单', '个人规划', '发布前自动核对关联需求与未解决 BUG，生成发布说明。'],
    ],
    bugs: [
      ['新建项目后列表偶发不刷新', '自测', '创建项目后左侧列表未立即出现新条目，重启后恢复。'],
      ['Vault 路径越界提示不明确', '用户反馈', '选择项目目录之外的路径时报错文案不友好，应提示具体原因。'],
    ],
    releasedNotes: '首个版本：项目创建与知识库索引。',
    memoryRequirementDescription: '示例需求：绑定 Vault 目录并索引文档。',
    memoryBugTitle: '示例 BUG：列表偶发不刷新',
    memoryBugDescription: '内存存储示例数据。',
    memoryReleasedNotes: '示例版本。',
    memoryPlannedNotes: '计划版本。',
    inspirationContent: '随手记下产品与功能的点子，评估后关联项目转成需求，避免好想法丢失。',
    inspirationSource: '随手记',
    inspirationTags: ['想法管理'],
  },
  en: {
    requirements: [
      ['Connect an Obsidian knowledge base', 'User interview', 'Link the project Vault folder to index Markdown documents automatically and show them on the knowledge base page.'],
      ['Track requirement sources', 'Channel feedback', 'Record the channel and user behind each requirement, with optional details and image attachments.'],
      ['Release checklist', 'Personal planning', 'Check linked requirements and unresolved bugs before release, then generate release notes.'],
    ],
    bugs: [
      ['Project list sometimes fails to refresh after creation', 'Self-testing', 'A new project sometimes does not appear in the sidebar until the app restarts.'],
      ['Unclear error for a Vault path outside the project', 'User feedback', 'Selecting a path outside the project folder shows an unhelpful error. Explain the specific reason.'],
    ],
    releasedNotes: 'First release: project creation and knowledge base indexing.',
    memoryRequirementDescription: 'Sample requirement: link a Vault folder and index its documents.',
    memoryBugTitle: 'Sample bug: list sometimes fails to refresh',
    memoryBugDescription: 'Sample data for in-memory storage.',
    memoryReleasedNotes: 'Sample release.',
    memoryPlannedNotes: 'Planned release.',
    inspirationContent: 'Capture product and feature ideas, then review them and link them to a project as requirements so good ideas are not lost.',
    inspirationSource: 'Quick note',
    inspirationTags: ['Idea management'],
  },
}

/** 按创建时的语言返回只读示例文案；未传语言时沿用中文，兼容旧调用与一次性补例。 */
export function projectSampleCopy(locale: Locale = 'zh-CN'): Readonly<ProjectSampleCopy> {
  return sampleCopy[locale]
}
