export type ProjectStatus = 'active' | 'archived'

export const PROJECT_TYPES = [
  'iOS', 'iPadOS', 'Apple Watch',
  '安卓 APP', '鸿蒙 APP', '微信小程序',
  'Mac 桌面端', 'Windows 桌面端', 'Linux', '安卓桌面端',
  'Web', 'Skills', 'SDK',
] as const
export type ProjectType = (typeof PROJECT_TYPES)[number]

/** 项目绑定的 git 仓库（一个项目可多仓） */
export interface ProjectRepo {
  /** 本地仓库根目录 / 设计文件绝对路径 / 文件夹路径（机器相关，不进同步的 project.json） */
  path: string
  /** manual = 用户手动添加；auto = 目录自动发现 */
  source: 'manual' | 'auto'
  /** git = Git 仓库（默认）；dbml = 数据库设计文件（.dbml）；openapi = 接口设计文件（openapi.yaml）；folder = 文件夹（一对多绑定的「一」） */
  kind?: 'git' | 'dbml' | 'openapi' | 'folder'
  /** 所属文件夹路径（一对多绑定）：仓库都归属某个 folder 条目；为空 = 兼容旧数据的无分组条目 */
  parent?: string
}

/** 项目资料：普通项是字符串，分组项是字段名到字符串值的映射。 */
export type ProjectMeta = Record<string, string | Record<string, string>>

export interface Project {
  id: string
  name: string
  description: string
  /** 项目分类；空字符串或缺省表示未分类 */
  category?: string
  /**
   * 项目图标：`fishbone-icon://` URL（正常形态，由主进程协议供字节，Chromium 缓存）
   * 或 `data:` URL（旧数据 / 表单里刚选的图）。
   * 用 `isProjectIconUrl()` 判断，不要直接比较 `data:` 前缀。
   */
  icon?: string
  directory?: string
  /** Obsidian Vault 根目录（绑定后持久化到数据库） */
  vaultRoot?: string
  /** Git 统计绑定的本地仓库列表（多仓；路径机器相关，不进同步的 project.json） */
  gitRepos?: ProjectRepo[]
  types?: ProjectType[]
  /** App Store 本地化支持语言（Apple locale shortcode，如 zh-Hans / en-US）；空或缺失 = 未设置 */
  languages?: string[]
  /**
   * 项目资料：高频查阅的常量（官网、Bundle ID、包名、仓库……）。
   * 字符串值是普通资料，对象值是一组资料字段；空值不保存，整对象替换。
   */
  meta?: ProjectMeta
  /** 项目记忆：给 AI 的项目级 Markdown 约定（代码规范、知识库索引等） */
  memory?: string
  status: ProjectStatus
  createdAt: string
  updatedAt: string
}

/** 项目记忆允许保存的最大字符数（UI 与 MCP 同源）。 */
export const PROJECT_MEMORY_MAX_CHARS = 20000

/** 图标是否是可渲染的图片地址（fishbone-icon: 协议或 data: URL） */
export function isProjectIconUrl(icon: string | undefined | null): boolean {
  return Boolean(icon && (icon.startsWith('data:') || icon.startsWith('fishbone-icon:')))
}

export interface VaultBinding {
  projectId: string
  rootPath: string
  connectedAt: string
}

/** 任务附件（截图 / 录屏 / 文档） */
export interface TaskAttachment {
  id: string
  name: string
  /** image / video / file */
  kind: 'image' | 'video' | 'file'
  size: number
  /** 相对 userData/attachments 的路径 */
  path: string
}

export interface Requirement {
  id: string
  projectId: string
  title: string
  source?: string
  /** 联系方式（对应来源平台的账号/邮箱等） */
  contact?: string
  /** 详细描述（Markdown） */
  description?: string
  priority: 'P0' | 'P1' | 'P2' | 'P3'
  /** 与 TaskEditor 的 REQUIREMENT_STATUS 一致（前端为准） */
  status: 'inbox' | 'evaluating' | 'planned' | 'doing' | 'verifying' | 'done' | 'dropped'
  /** 分类（功能/优化/体验/技术债…） */
  category?: string
  /** 标签（自由输入，JSON 数组） */
  tags?: string[]
  /** 目标版本（可选，指向 db_versions.version） */
  version?: string
  /** 适用项目类型（PROJECT_TYPES 子集） */
  projectTypes?: string[]
  /** 验收标准 */
  acceptance?: string
  attachments?: TaskAttachment[]
  versionId?: string
  /** 关联的具体发布记录（测试包 id）；空 = 仅归属版本未分配到测试包 */
  buildId?: string
  createdAt: string
  updatedAt: string
}

export interface Bug {
  id: string
  projectId: string
  title: string
  source?: string
  /** 联系方式（对应来源平台的账号/邮箱等） */
  contact?: string
  /** 详细描述（Markdown，可含复现步骤模板） */
  description?: string
  severity: 'blocker' | 'critical' | 'major' | 'minor'
  /** 与 TaskEditor 的 BUG_STATUS 一致（前端为准） */
  status: 'open' | 'in_progress' | 'pending_verify' | 'verified' | 'cannot_repro' | 'wontfix'
  /** 缺陷类型（崩溃/功能/UI/性能/兼容性/数据…） */
  category?: string
  tags?: string[]
  /** 发现版本 */
  version?: string
  /** 修复版本 */
  fixVersion?: string
  /** 复现概率：必现 / 偶现 / 极少 */
  reproRate?: string
  /** 运行环境（机型/系统/浏览器） */
  environment?: string
  /** 复现步骤 */
  reproSteps?: string
  /** 期望结果 */
  expected?: string
  /** 实际结果 */
  actual?: string
  /** 验收标准（修复完成判定） */
  acceptance?: string
  /** 关闭原因 */
  closeReason?: string
  projectTypes?: string[]
  attachments?: TaskAttachment[]
  /** 所属版本容器（db_versions.id）；为空即在未分配池 */
  versionId?: string
  /** 关联的具体发布记录（测试包 id）；空 = 仅归属版本未分配到测试包 */
  buildId?: string
  createdAt: string
  updatedAt: string
}

/* ── 灵感：全局想法收集池（跨项目），评估后可关联项目转成需求 ── */

export type InspirationStatus = 'storage' | 'adopted' | 'dropped'

export interface Inspiration {
  id: string
  /** 关联项目 id；空串 = 未关联（全局池中待分配） */
  projectId: string
  /** 灵感内容（随手记正文） */
  content: string
  /** 归属时间（YYYY-MM-DDTHH:mm:ss；选中日历日期补充记录时传入），缺省为现在 */
  /** 来源（随手记 / 用户反馈 / 竞品观察…） */
  source?: string
  status: InspirationStatus
  tags?: string[]
  /** 「转为需求」后生成的需求 id，保留溯源 */
  requirementId?: string
  /** 拖入/选择的图片与媒体附件（落盘于 userData/attachments/inspirations/<id>/） */
  attachments?: TaskAttachment[]
  /** 卡片顶部图标（tabler 图标名，缺省 lightbulb） */
  icon?: string
  createdAt: string
  updatedAt: string
}

/** 与 TaskEditor 的状态对一致（前端为准，渲染层展示用） */
export const INSPIRATION_STATUS: ReadonlyArray<readonly [InspirationStatus, string]> = [
  ['storage', '存储中'],
  ['adopted', '已采纳'],
  ['dropped', '已放弃'],
]

export const INSPIRATION_STATUS_LABELS: Record<InspirationStatus, string> =
  Object.fromEntries(INSPIRATION_STATUS) as Record<InspirationStatus, string>

/** 素材类型：按扩展名归类，决定网格里用图片 / 视频播放器还是通用文件卡 */
export type MaterialKind = 'image' | 'video' | 'audio' | 'pdf' | 'other'

/** 素材状态规范值（存入 db_materials.status；历史自由文本已统一成这三项） */
export const MATERIAL_STATUS_TODO = '待整理'
export const MATERIAL_STATUS_SELECTED = '已选用'
export const MATERIAL_STATUS_ARCHIVED = '已归档'
export const MATERIAL_STATUS_VALUES = [MATERIAL_STATUS_TODO, MATERIAL_STATUS_SELECTED, MATERIAL_STATUS_ARCHIVED] as const
export const MATERIAL_STATUS_DEFAULT = MATERIAL_STATUS_TODO

/** 收藏素材：文件本体存项目文件夹下的素材库，库里只存元数据与相对路径 */
export interface Material {
  id: string
  /** 所属项目 id */
  projectId: string
  /** 所属素材文件夹 id；null = 未分组（直接在素材库根） */
  folderId?: string | null
  /** 相对素材库根目录的路径（含文件名；素材库根 = 项目文件夹/素材库） */
  relPath: string
  /** 文件名（含扩展名） */
  name: string
  kind: MaterialKind
  /** 字节数 */
  size: number
  /** 导入时的文件修改时间（毫秒），展示「收集于」用 */
  mtimeMs?: number
  /** 备注（一句话说明这张素材是什么） */
  note?: string
  /** 标签（多标签；本期手动打，Agent 自动标签后续接） */
  tags: string[]
  /** 1-5 星评分（0/undefined = 未评分） */
  rating?: number
  /** 状态文本（待整理 / 已选用…自由填写） */
  status?: string
  /** manual = 手动导入；agent = Agent 写入 */
  source?: 'manual' | 'agent'
  createdAt: string
  updatedAt: string
}

/** 素材元数据（抽屉「元数据」区）：按文件类型取得到哪些字段就显示哪些 */
export interface MaterialMetadata {
  /** 展示用文件格式，如 PNG / MP4 / MP3 */
  format?: string
  width?: number
  height?: number
  /** 最简整数比，如 195:422 */
  aspectRatio?: string
  /** 画面动态范围：SDR / HDR */
  dynamicRange?: string
  hasAlpha?: boolean
  durationSec?: number
  /** bps */
  overallBitrate?: number
  videoCodec?: string
  audioCodec?: string
  frameRate?: number
  colorSpace?: string
  videoProfile?: string
  videoLevel?: string
  displayAspectRatio?: string
  chromaSubsampling?: string
  colorRange?: string
  videoBitDepth?: number
  videoBitrate?: number
  frameCount?: number
  /** 是否 fast start（moov 在 mdat 之前） */
  streamable?: boolean
  audioProfile?: string
  sampleRate?: number
  channels?: number
  audioBitDepth?: number
  sampleFormat?: string
  compressionMode?: 'lossy' | 'lossless'
  audioBitrate?: number
  totalSamples?: number
}

/** 抽屉附加信息：元数据 + 图片主色（主进程按需探测） */
export interface MaterialDetails {
  metadata: MaterialMetadata
  /** 图片主色，最多 8 个 hex；非图片或取不到时为空 */
  palette: string[]
}

export interface MaterialInput {
  projectId: string
  relPath: string
  name: string
  kind?: MaterialKind
  size?: number
  mtimeMs?: number
  note?: string
  tags?: string[]
  rating?: number
  status?: string
  folderId?: string | null
  source?: 'manual' | 'agent'
}

/** 素材文件夹（树形逻辑分组，不建磁盘目录；parentId 空 = 根级） */
export interface MaterialFolder {
  id: string
  projectId: string
  name: string
  /** 父文件夹 id；null = 根级 */
  parentId?: string | null
  /** 文件夹内素材数 */
  count?: number
  /** 封面素材 id（取夹内最新一张图） */
  coverMediaId?: string | null
  createdAt: string
}

/* ── 版本迭代：两层模型（容器 + 发布记录），契约见 04-development/版本迭代-数据字典.md ── */

export type ReleaseVersionStatus = 'planning' | 'developing' | 'testing' | 'released' | 'deprecated'

/** 版本容器：一个正式版本号一条记录，承载范围（需求/BUG）与生命周期 */
export interface ReleaseVersion {
  id: string
  projectId: string
  /** 正式版本号，三段数字（0.2.0），存库不带 v 前缀 */
  version: string
  status: ReleaseVersionStatus
  /** 计划发布日期（ISO 8601，可空） */
  plannedAt?: string
  /** 实际发布时间：首个面向真实用户的发布记录产生时写入 */
  releaseAt?: string
  /** 汇总更新内容（面向用户 changelog，自动生成后可手动修改） */
  notes?: string
  /** 正式发布下载地址（App Store / 直装包 URL 等） */
  downloadUrl?: string
  /** 分发渠道，例如 App Store、TestFlight、官网直装 */
  channelType?: string
  /** 适用的设备类型（多选，取值来自项目「支持设备」） */
  deviceTypes?: ProjectType[]
  createdAt: string
  updatedAt: string
}

export type VersionBuildKind = 'internal' | 'beta' | 'production'

/** 发布记录：版本容器下的每一次出包，记录存在即已发布 */
export interface VersionBuild {
  id: string
  projectId: string
  /** 所属版本容器（db_versions.id） */
  versionId: string
  kind: VersionBuildKind
  /** 该包的分发渠道 */
  channelType?: string
  /** 该包适用的设备类型（多选；内测跟随正式版本） */
  deviceTypes?: ProjectType[]
  /** Build 号：字符串（各终端版号规则不同，如 Android versionCode / iOS build / 自定义） */
  buildNumber: string
  /** 下载地址：App Store 链接 / 直装包 URL / 本地文件路径 */
  downloadUrl?: string
  /** 该包内容介绍（版本信息） */
  notes?: string
  /** 该包的版本状态（与正式版同一套状态枚举） */
  status?: ReleaseVersionStatus
  /** 该包发布时间 */
  releasedAt: string
  createdAt: string
  updatedAt: string
}

/** 版本容器 + 内嵌发布记录与范围统计（列表接口返回） */
export interface ReleaseVersionWithBuilds extends ReleaseVersion {
  builds: VersionBuild[]
  requirementCount: number
  bugCount: number
}

export const VERSION_STATUS_LABELS: Record<ReleaseVersionStatus, string> = {
  planning: '规划中',
  developing: '开发中',
  testing: '测试中',
  released: '已发布',
  deprecated: '已废弃',
}

export const VERSION_BUILD_KIND_LABELS: Record<VersionBuildKind, string> = {
  internal: '内测',
  beta: '公测',
  production: '正式',
}

/** 发布记录展示名：内测/公测 = v0.2.0-1d（版本号-Build 号）；正式 = v0.2.0（仅版本号） */
export const buildDisplayName = (version: string, kind: VersionBuildKind, buildNumber: string): string =>
  kind === 'production' ? `v${version}` : `v${version}-${buildNumber}`

export interface VaultDocument {
  path: string
  title: string
  content: string
  updatedAt: string
  /** 文件字节数 */
  size?: number
  /** 内容指纹（sha256 前 12 位）：写回时作为 expectedRevision 校验，避免并发覆盖 */
  revision?: string
}

/** 树节点类型：Markdown 文档 / 可预览纯文本 / 图片 / 视频 / 其他文件 */
export type VaultFileKind = 'doc' | 'text' | 'image' | 'video' | 'other'

/** 文档列表项（不含正文，避免整库读文件） */
export interface VaultDocEntry {
  path: string
  title: string
  /** 所在目录（相对 Vault，根目录为空串） */
  dir: string
  size: number
  updatedAt: string
  /** 文件类型（旧数据可能缺失，按 .md 处理） */
  kind?: VaultFileKind
  /** 小写扩展名，含点 */
  ext?: string
}

/** 知识库访问限制的粒度：文件 / 文件夹（文件夹对子项继承） */
export type VaultPermissionKind = 'file' | 'dir'

/**
 * 知识库文件对 MCP 的访问限制。
 * 只存显式配置；两把锁独立，继承结果由 resolveVaultAccess 在读取时计算。
 */
export interface VaultPermission {
  projectId: string
  /** 相对 Vault 根目录的 POSIX 路径（无前导 /，无尾 /） */
  path: string
  kind: VaultPermissionKind
  denyRead: boolean
  denyWrite: boolean
  /** 记录创建时的 Vault 根快照；与项目当前根不同即视为失效 */
  vaultRoot: string
  updateTime: string
}

export interface AgentChangePreview {
  id: string
  agentName: string
  summary: string
  operations: Array<{ entity: string; action: 'create' | 'update' | 'delete'; label: string }>
  status: 'pending' | 'approved' | 'rejected'
}
