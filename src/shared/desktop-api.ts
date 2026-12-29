import type { DetectedProjectFolder } from './project-detect'
import type { DiscoveryApi, DiscoveryParamValues } from './discovery'
import type { LanguagePreference, LanguageState } from './i18n/locale'
import type { DataChangedEvent } from './data-change'
import type {
  Project,
  ProjectType,
  Requirement,
  Bug,
  Inspiration,
  ReleaseVersion,
  ReleaseVersionStatus,
  ReleaseVersionWithBuilds,
  VersionBuild,
  VersionBuildKind,
  VaultBinding,
  VaultDocEntry,
  VaultDocument,
  VaultPermission,
  VaultPermissionKind,
  AgentChangePreview,
  TaskAttachment,
  Material,
  MaterialKind,
  MaterialFolder,
  MaterialDetails,
} from './models'
import type { VaultPermissionPatch } from './vault-permissions'
import type { InstalledSkillInfo, SkillInstallRootInfo } from './skills'
import type { KnowledgeSearchResult } from './knowledge-search'
import type { ReleaseNoteEntry } from './release-notes'
import type { ActivitySnapshot, CallRecord, CallRecordQuery,
  CallStats,
  CallStatsQuery } from './activity'
import type { CaptureAutoConfirm } from './capture'
import type {
  AiConfigResult,
  AiUsageResult,
  DeleteAiEntryInput,
  SaveMediaProfileInput,
  SaveModelChannelInput,
  SetMediaDefaultsInput,
} from './ai-config'
import type { VersionFilterOptions, VersionPageQuery, VersionPageResult } from './version-page'
import type { TaskFilterOptions, TaskKind, TaskPageQuery, TaskPageResult } from './task-page'
import type { SaveVersionAppStoreCopyInput, VersionAppStoreCopyView } from './appstore-copy'
import type {
  SavedApp, SavedAppChartResult, SavedAppChartType, SavedAppDetail, SavedAppImportItem,
  SavedAppImportResult, SavedAppLinkPreview, SavedAppReviewSort, SavedAppReviewsResult,
  SavedAppSearchResult, SavedAppSummary, SavedAppVersionsResult,
} from './saved-apps'

/** MCP 凭证可见的工具范围与写权限独立。 */
export type McpToolProfile = 'core' | 'full'

/** 只返回安装路径和凭证状态，不把 CLI 配置或令牌交给渲染进程。 */
export interface CliStatus {
  supported: boolean
  installed: boolean
  conflict: boolean
  path: string
  aliasPath: string
  aliasInstalled: boolean
  aliasConflict: boolean
  binDir: string
  /** 托管配置存在但凭证已失效时仍允许卸载。 */
  hasBinding?: boolean
  boundKeyId?: string
  reason?: 'mas' | 'appimage' | 'missing-bundle' | 'entry-conflict' | 'config-conflict'
    | 'stale-binding' | 'missing-key' | 'mcp-offline' | 'not-installed' | 'io-error'
}

export interface MaterialImportResult {
  ok: true
  added: Material[]
  folders?: number
  skipped: Array<{ name: string; reason: string }>
}

/** File 留在 preload；只有主进程无法使用路径时才按本次拖放的序号请求数据。 */
export type MaterialDropEntry = { name: string; path: string | null }
export type MaterialDropMessage =
  | { type: 'read'; index: number; offset: number; length: number }
  | { type: 'done'; result: MaterialImportResult }
  | { type: 'error'; reason: string }

/** 新建/编辑需求与 BUG 的输入（字段按类型可选） */
export interface TaskInput {
  title: string
  source?: string
  contact?: string
  description?: string
  priority?: string
  severity?: string
  status?: string
  category?: string
  tags?: string[]
  /** 目标版本：版本容器 id（关联即确定） */
  versionId?: string
  /** 版本文本快照（由主进程按容器回填，渲染层不需要传） */
  version?: string
  fixVersion?: string
  projectTypes?: string[]
  acceptance?: string
  reproRate?: string
  environment?: string
  reproSteps?: string
  expected?: string
  actual?: string
  closeReason?: string
  attachments?: TaskAttachment[]
}

/** 新建/编辑灵感的输入 */
export interface InspirationInput {
  content: string
  /** 归属时间（YYYY-MM-DDTHH:mm:ss；选中日历日期补充记录时传入），缺省为现在 */
  occurredAt?: string
  source?: string
  /** INSPIRATION_STATUS 枚举值，缺省 new */
  status?: string
  tags?: string[]
  /** 关联项目 id（空串 = 未关联，留在全局池） */
  projectId?: string
  /** 转为需求后回填的需求 id */
  requirementId?: string
  /** 卡片图标（tabler 图标名，缺省 lightbulb） */
  icon?: string
  /** 拖入/选择的图片与媒体附件 */
  attachments?: TaskAttachment[]
}

export interface ProjectManifest {
  app?: 'FishBone'
  schemaVersion?: number
  id: string
  name: string
  types?: string[]
}

export type ProjectFolderSize =
  | { status: 'ok' | 'partial'; bytes: number }
  | { status: 'missing' | 'unavailable'; bytes: null }

export type ProjectDraft = Partial<Pick<Project, 'name' | 'description' | 'category' | 'icon' | 'directory' | 'types' | 'languages' | 'meta' | 'memory' | 'gitRepos'>>

/** 拖入文件夹识别结果 */
export type ProjectFolderInspection =
  | { ok: true; directory: string; detected: DetectedProjectFolder; alreadyRegistered: { id: string; name: string } | null; idTaken: { id: string; name: string } | null }
  | { ok: false; error: string }

/** 应用级收藏目录快照；默认路径会跟随默认项目目录，显式迁移后固定。 */
export interface CollectionPathInfo {
  materials: string
  discovery: string
  materialsDefault: string
  discoveryDefault: string
  materialsCustom: boolean
  discoveryCustom: boolean
}

export interface ProjectImportInput {
  directory: string
  name?: string
  category?: string
  types?: ProjectType[]
  bindVault?: boolean
}

export type ProjectImportResult =
  | { ok: true; result: { project: Project; manifestWritten: boolean; vaultBound: boolean } }
  | { ok: false; error: string }

/** 新建/编辑版本容器的输入 */
export interface VersionContainerInput {
  /** 三段数字版本号（0.2.0），输入容忍 v 前缀，存库归一化 */
  version: string
  /** 版本说明：建版本时就带上，免得建完再补一次 update */
  notes?: string
  plannedAt?: string
  /** 下载地址（正式版也可填写） */
  downloadUrl?: string
  /** 分发渠道，空字符串清空 */
  channelType?: string
  /** 当前项目「支持设备」的子集（多选），传 [] 清空 */
  deviceTypes?: ProjectType[]
}

/** 新增发布记录的输入 */
export interface VersionBuildInput {
  versionId: string
  kind: VersionBuildKind
  /** Build 号（字符串，缺省自动生成 "1"、"2"…） */
  buildNumber?: string
  downloadUrl?: string
  /** 分发渠道，空字符串清空 */
  channelType?: string
  /** 当前项目「支持设备」的子集（多选），传 [] 清空 */
  deviceTypes?: ProjectType[]
  /** 内容介绍（版本信息） */
  notes?: string
  /** 版本状态（缺省：内测/公测=测试中，正式=已发布） */
  status?: ReleaseVersionStatus
  /** 缺省为当前时间 */
  releasedAt?: string
}

/** 三段式 changelog 草稿 */
export interface VersionChangelog {
  added: string[]
  improved: string[]
  fixed: string[]
}

/* ── 应用更新 ─────────────────────────────────── */

/** 更新渠道：直发（自动）/ 直发但只能手动下载 / 商店分发 */
export type UpdateChannel = 'auto' | 'manual' | 'app-store' | 'microsoft-store' | 'development'

export type UpdateStatus =
  | 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'downloaded' | 'error'

export interface UpdateChangelog {
  entries: ReleaseNoteEntry[]
  sourceUrl: string
}

export interface UpdateState {
  channel: UpdateChannel
  currentVersion: string
  status: UpdateStatus
  /** 新版本号 */
  version?: string
  /** 下载进度 0–100 */
  progress?: number
  /** 给用户看的说明或错误 */
  message?: string
  /** 手动更新时的发布页地址 */
  releaseUrl?: string
}

export type WindowMaterial = 'none' | 'mica' | 'acrylic' | 'tabbed'

export interface DesktopApi {
  /** 仅主窗口可修改偏好；返回已保存的快照。 */
  setLanguage(preference: LanguagePreference): Promise<LanguageState>
  /** 运行平台（process.platform）：渲染层据此调整窗口 chrome（如 Windows 自绘标题栏留白） */
  platform: string
  /** Windows 11 窗口材质：当前值 + 是否支持（Win11 22H2+；其他平台 available=false） */
  windowMaterial: { value: WindowMaterial; available: boolean; platform?: string; build?: number }
  /** 渲染性能信息：hardwareAcceleration=false 时界面降级毛玻璃 */
  perf: { hardwareAcceleration: boolean }
  updater: {
    get(): Promise<UpdateState>
    check(): Promise<UpdateState>
    /** 距上次检查超过 10 分钟才真的查，否则直接回现有状态（首页进入时用） */
    checkIfStale(): Promise<UpdateState>
    download(): Promise<UpdateState>
    install(): Promise<void>
    /** 打开发布页（手动更新渠道） */
    openRelease(): Promise<void>
    /** 最近的版本更新日志（GitHub Releases Atom，无需 API 限流） */
    changelog(): Promise<UpdateChangelog>
    /** 订阅状态变化，返回取消订阅函数 */
    onState(callback: (state: UpdateState) => void): () => void
  }
  taokoplay: {
    articles(page?: number): Promise<import('@taokoplay/sdk-node').ArticlePage>
    article(slug: string): Promise<import('@taokoplay/sdk-node').ArticleDetail>
    recommendations(): Promise<import('@taokoplay/sdk-node').OtherProduct[]>
    feedback(input: { content: string; authorName: string; authorEmail?: string }): Promise<void>
  }
  activity: {
    get(): Promise<ActivitySnapshot>
    /** 调用记录：按项目、凭证与起始时间筛选，分页返回（items 当前页 + total 同条件总数），附带出现过的凭证名 */
    list(query?: CallRecordQuery): Promise<{ items: CallRecord[]; total: number; clients: string[] }>
    /** 调用统计：读预聚合日统计，明细被清理后仍保留 */
    stats(query?: CallStatsQuery): Promise<{ stats: CallStats | null; clients: string[] }>
    clear(): Promise<{ removed: number }>
    onChanged(callback: (snapshot: ActivitySnapshot) => void): () => void
    onOpenPanel(callback: () => void): () => void
  }
  pet: {
    get(): Promise<boolean>
    set(enabled: boolean): Promise<boolean>
  }
  /**
   * 后台写入（MCP / 脚本）成功后主进程广播的数据变更。
   * 宿主已按 300ms 合并同域调用，回调里拿到的是一次去重后的结果。
   */
  dataChange: {
    onChanged(callback: (event: DataChangedEvent) => void): () => void
  }
  projectCategories: {
    list(): Promise<string[]>
    create(name: string): Promise<string[]>
    rename(oldName: string, newName: string): Promise<string[]>
    remove(name: string): Promise<string[]>
  }
  projects: {
    list(): Promise<Project[]>
    /** 原始图标 data URL（Project.icon 对外是 fishbone-icon:// URL，编辑表单要用原图） */
    iconData(id: string): Promise<string | undefined>
    folderSize(id: string): Promise<ProjectFolderSize>
    create(input: ProjectDraft): Promise<Project>
    update(id: string, input: ProjectDraft): Promise<Project | null>
    /** 把项目文件夹整体移动到目标父目录；目标已有同名文件夹时返回错误 */
    moveFolder(id: string, targetBase: string): Promise<{ project: Project } | { error: string }>
    remove(id: string): Promise<void>
    checkDirectory(directory: string, excludeId?: string): Promise<{ ok: true } | { ok: false; name: string; id: string }>
    inspectFolder(directory: string): Promise<ProjectFolderInspection>
    importFolder(input: ProjectImportInput): Promise<ProjectImportResult>
  }
  requirements: {
    list(projectId: string): Promise<Requirement[]>
    create(projectId: string, input: TaskInput): Promise<Requirement>
    update(id: string, input: TaskInput): Promise<Requirement | null>
    remove(id: string): Promise<void>
  }
  bugs: {
    list(projectId: string): Promise<Bug[]>
    create(projectId: string, input: TaskInput): Promise<Bug>
    update(id: string, input: TaskInput): Promise<Bug | null>
    remove(id: string): Promise<void>
  }
  inspirations: {
    /** 全局灵感池：不传 projectId 返回全部，传入则按项目过滤；分页可选 */
    list(projectId?: string, paging?: { limit?: number; offset?: number }): Promise<Inspiration[]>
    /** 新建灵感：projectId 在 input 中（空串 = 未关联） */
    create(input: InspirationInput): Promise<Inspiration>
    update(id: string, input: InspirationInput): Promise<Inspiration | null>
    remove(id: string): Promise<void>
    /** 附件落盘（userData/attachments/inspirations/<id>/），返回附件元数据 */
    addAttachment(payload: { inspirationId: string; fileName: string; dataBase64: string }):
      Promise<{ ok: true; attachment: TaskAttachment } | { ok: false; error: string }>
    /** 打开系统文件选择器（多选，图片/媒体/文件），读取为 base64；>20MB 跳过并在 skipped 报告 */
    pickFiles(): Promise<{ ok: true; files: Array<{ name: string; dataBase64: string; mime: string }>; skipped: string[] }>
  }
  materials: {
    /** 全局素材文件夹列表（含计数与封面素材 id，按创建序） */
    folders(): Promise<MaterialFolder[]>
    foldersCreate(name: string, parentId?: string | null): Promise<{ id: string; name: string }>
    foldersRename(id: string, name: string): Promise<boolean>
    /** 把文件夹（连同子树）移到另一个文件夹下；parentId 为 null 表示移到根级。目标在自己子树内时返回 false。 */
    foldersMove(id: string, parentId: string | null): Promise<boolean>
    /** 删除目录时素材移到库根，剩余目录结构移入 .trash。 */
    foldersDelete(id: string): Promise<void>
    /** 在系统文件管理器中选中真实目录。 */
    foldersReveal(id: string): Promise<void>
    /** 全局素材列表：folderId null=仅未分组 / undefined=全部；筛选在数据层完成 */
    list(query?: { tag?: string; kind?: MaterialKind; query?: string; folderId?: string | null }): Promise<Material[]>
    /** 扫描素材收藏目录，登记外部放入的文件并同步真实目录树 */
    sync(): Promise<{ added: Material[]; folders: number }>
    /** 订阅素材库的外部变动；离开素材页时取消。 */
    onLibraryChanged(callback: () => void): () => void
    /** 全局标签云：按次数降序 */
    tags(): Promise<Array<{ tag: string; count: number }>>
    update(id: string, input: { tags?: string[]; note?: string; rating?: number; status?: string; folderId?: string | null }): Promise<Material | null>
    /** 批量移动到同一目录；整体一个回滚，一次提交索引 */
    moveMany(ids: string[], folderId: string | null): Promise<{ moved: number }>
    /** 删除素材记录；文件移入素材库/.trash 可恢复 */
    remove(id: string): Promise<{ ok: true }>
    /** 素材库根目录；应用启动后可按需创建 */
    libraryRoot(): Promise<{ root: string; exists: boolean }>
    /** 素材库设置页信息：当前路径、默认路径与是否显式迁移过 */
    libraryInfo(): Promise<{ root: string; exists: boolean; defaultRoot: string; custom: boolean }>
    /** 将素材库迁移到所选父目录下的 FishboneLib，并同步更新应用设置 */
    migrateLibrary(selectedBase: string): Promise<{ ok: true; root: string; moved: number } | { ok: false; error: string }>
    /** 在 Finder 打开素材库根目录 */
    revealRoot(): Promise<{ ok: boolean; error?: string }>
    /** 文件选择器导入（多选）：拷贝进素材库后登记元数据 */
    pickImport(tags?: string[], folderId?: string | null): Promise<MaterialImportResult>
    /** 侧栏树上传：pickFolder=true 选文件夹递归导入；否则文件多选 */
    pickImportInto(pickFolder: boolean, folderId?: string | null): Promise<MaterialImportResult>
    /** 拖入的文件和文件夹，优先走系统路径。 */
    importDrop(files: File[], folderId: string | null): Promise<MaterialImportResult>
    /** 在 Finder 中显示素材文件 */
    reveal(id: string): Promise<{ ok: boolean; error?: string }>
    /** 素材文件的 fishbone-media URL（HEIC 由协议内转 JPEG）；missing = 文件已不在磁盘 */
    mediaUrl(id: string): Promise<{ url: string | null; missing: boolean }>
    /** 批量取媒体 URL：一次往返返回 id → URL（null = 文件已不在磁盘） */
    mediaUrls(ids: string[]): Promise<Record<string, string | null>>
    /** 抽屉元数据：按文件格式解析（ffprobe），附图片主色、创建人与文件时间 */
    details(id: string): Promise<MaterialDetails | null>
  }
  collections: {
    /** 读取素材收藏和发现收藏的当前目录及默认目录。 */
    paths(): Promise<CollectionPathInfo>
    /** 修改一个收藏目录；现有素材或发现收藏内容会由主进程迁移。 */
    setPath(kind: 'materials' | 'discovery', directory: string): Promise<{ ok: true; paths: CollectionPathInfo } | { ok: false; error: string }>
  }
  discovery: DiscoveryApi
  /** 项目收藏：App Store 排行、收藏与多国商店信息（全局收藏数据） */
  savedApps: {
    /** 收藏摘要列表（含已抓取国家、当前排名与抓取中状态） */
    list(): Promise<SavedAppSummary[]>
    /** 单个 App 的完整快照（含未上架国家） */
    detail(id: string): Promise<SavedAppDetail | null>
    /** 未收藏 App 的临时预览：按 appleId + country 做一次 lookup，不写库；返回只有该国快照的 detail 形态 */
    previewApp(appleId: string, country: string, params?: DiscoveryParamValues, sourceId?: string): Promise<SavedAppDetail | null>
    /** 读取 / 抓取某国某榜（15 分钟缓存；force 强制刷新） */
    chart(country: string, chart: SavedAppChartType, options?: { force?: boolean }): Promise<SavedAppChartResult>
    /** 某国 App Store 用户评价（分页，每页 20 条；sort 默认 recent；force 跳过 30 分钟缓存） */
    reviews(appleId: string, country: string, options?: { sort?: SavedAppReviewSort; offset?: number; force?: boolean; tab?: string; params?: DiscoveryParamValues; sourceId?: string }): Promise<SavedAppReviewsResult>
    /** 版本历史（通常最近 25 条左右；force 跳过 30 分钟缓存） */
    versions(appleId: string, country: string, options?: { force?: boolean; tab?: string; params?: DiscoveryParamValues; sourceId?: string }): Promise<SavedAppVersionsResult>
    /** 批量翻译纯文本（简介 / 更新日志 / 评价）；目标语言 zh-CN 或 en；原文即目标语言的条目 skipped=true */
    translateTexts(texts: string[], target: 'zh-CN' | 'en'): Promise<Array<{ text: string; translated: string; skipped: boolean }>>
    /** 按名称 / 开发者 / App ID 搜索 App Store */
    search(term: string, country: string): Promise<SavedAppSearchResult[]>
    /** 解析并校验链接 / App ID（批量 lookup，不写库） */
    previewLinks(text: string, defaultCountry: string, sourceId?: string, params?: DiscoveryParamValues): Promise<SavedAppLinkPreview[]>
    /** 写入收藏并后台抓取来源国 + 常用市场 */
    addMany(items: SavedAppImportItem[]): Promise<SavedAppImportResult>
    /** 修改标签 / 备注 */
    update(id: string, input: { note?: string; tags?: string[] }): Promise<SavedApp | null>
    /** 移除收藏及其快照 */
    remove(id: string): Promise<{ ok: true }>
    /** 刷新已抓取国家（或指定国家）并等待完成 */
    refresh(id: string, countries?: string[], sourceId?: string, params?: DiscoveryParamValues): Promise<SavedAppDetail | null>
    /** 收藏数据或抓取状态变化时推送（主窗口） */
    onChanged(callback: () => void): () => void
  }
  tasks: {
    /** 任务清单（需求 / BUG）分页：排序、筛选、分页由数据层完成 */
    page(projectId: string, query: TaskPageQuery): Promise<TaskPageResult>
    /** 任务筛选项（标签 / 版本 / 分类）：只在数据变化时取一次 */
    filters(projectId: string, kind: TaskKind): Promise<TaskFilterOptions>
    addAttachment(payload: { projectId: string; taskId: string; fileName: string; dataBase64: string }):
      Promise<{ ok: true; attachment: TaskAttachment } | { ok: false; error: string }>
  }
  versions: {
    /** 版本容器列表（内嵌发布记录与范围统计） */
    list(projectId: string): Promise<ReleaseVersionWithBuilds[]>
    /** 版本列表分页：排序 / 筛选 / 分页 / 状态页计数由数据层完成（版本行 + 测试包子行扁平分页） */
    page(projectId: string, query: VersionPageQuery): Promise<VersionPageResult>
    /** 筛选候选项与设备列宽聚合：界面初始化不必读全量容器 */
    options(projectId: string): Promise<VersionFilterOptions>
    /** 按 id 取单个版本容器（含发布记录），抽屉与聚焦用 */
    get(id: string): Promise<ReleaseVersionWithBuilds | null>
    createContainer(projectId: string, input: VersionContainerInput): Promise<ReleaseVersion>
    updateContainer(id: string, input: Partial<VersionContainerInput> & { status?: ReleaseVersionStatus; releaseAt?: string; notes?: string; downloadUrl?: string }): Promise<ReleaseVersion | null>
    removeContainer(id: string): Promise<void>
    addBuild(input: VersionBuildInput): Promise<VersionBuild>
    /** 内测/公测包可修正类型、Build 号、发布时间与所属正式版（versionId）；正式包不可改 */
    updateBuild(id: string, input: Partial<VersionBuildInput & { buildNumber: string }>): Promise<VersionBuild | null>
    removeBuild(id: string): Promise<void>
    /** 把需求/BUG 关联到具体发布记录（测试包）；buildId 为空则取消关联（同时断开版本归属） */
    linkBuildItems(payload: { buildId: string | null; requirementIds: string[]; bugIds: string[] }): Promise<void>
    /** 结转：把选中需求/BUG 的版本关联改到目标容器（null = 退回未分配池） */
    transferItems(payload: { requirementIds: string[]; bugIds: string[]; targetVersionId: string | null }): Promise<void>
    /** 按容器关联项生成三段式 changelog 草稿 */
    generateChangelog(versionId: string): Promise<VersionChangelog>
    /** 版本级 App Store 文案视图：只返回勾了 iOS 的版本 */
    appStoreCopy(projectId: string): Promise<VersionAppStoreCopyView[]>
    /** 交英文译文（人工编辑时 edited=true）：校验中文源哈希与 4000 字符上限 */
    saveAppStoreCopy(input: SaveVersionAppStoreCopyInput): Promise<VersionAppStoreCopyView>
  }
  vault: {
    bind(projectId: string, rootPath: string): Promise<VaultBinding>
    /** 读盘前确认目录授权（MAS 沙箱按需恢复 bookmark）；返回是否可访问 */
    ensureAccess(rootPath: string): Promise<boolean>
    unbind(projectId: string): Promise<void>
    listKnown(projectId?: string): Promise<Array<{ name: string; path: string }>>
    inspect(rootPath: string): Promise<{ hasConfig: boolean; mdCount: number; name: string }>
    initConfig(rootPath: string): Promise<void>
    createInProject(projectId: string): Promise<VaultBinding>
    listDocs(projectId: string): Promise<VaultDocEntry[]>
    searchContent(projectId: string, query: string): Promise<KnowledgeSearchResult>
    listFolders(projectId: string): Promise<string[]>
    stats(projectId: string): Promise<{ docs: number; folders: number }>
    read(projectId: string, path: string): Promise<VaultDocument>
    /** 生成 HTML 网页预览 URL（fishbone-preview://）；相对资源按 Vault 目录解析 */
    previewUrl(projectId: string, path: string): Promise<string>
    createDoc(projectId: string, path: string, content?: string): Promise<VaultDocEntry>
    createFolder(projectId: string, path: string): Promise<string>
    /** 导入本机 .sqlite / OpenAPI 文件，落成知识库里的 .dbml / openapi.yaml */
    importDesignFile(projectId: string): Promise<{ ok: true; path: string; tables?: number; endpoints?: number; merged?: boolean } | { ok: false; canceled?: boolean; error?: string }>
    trash(projectId: string, path: string): Promise<{ movedTo: string }>
    writeDoc(projectId: string, path: string, content: string): Promise<VaultDocEntry>
    /** 知识库 MCP 访问限制：项目当前的 Vault 根 + 全部记录（含失效记录） */
    permissions(projectId: string): Promise<{ rootPath: string | null; items: VaultPermission[] }>
    setPermission(
      projectId: string,
      path: string,
      kind: VaultPermissionKind,
      patch: VaultPermissionPatch,
    ): Promise<VaultPermission | null>
    clearPermission(projectId: string, path: string): Promise<void>
    importAsset(projectId: string, input: { fileName: string; dataBase64: string; subdir?: string }): Promise<{ path: string; kind: 'image' | 'video' | 'other' }>
    reveal(projectId: string, path?: string): Promise<void>
    /** 库内相对路径 → 本机完整路径（按平台拼接分隔符，不触盘） */
    absolutePath(projectId: string, path: string): Promise<string>
    openInObsidian(projectId: string, path?: string): Promise<{ url: string; needsRestart: boolean; needsInstall: boolean }>
    obsidianStatus(): Promise<{ installed: boolean; appPath?: string }>
  }
  cli: {
    status(): Promise<CliStatus>
    install(): Promise<CliStatus>
    bind(keyId: string): Promise<CliStatus>
    uninstall(): Promise<CliStatus>
  }
  mcp: {
    preview(change: AgentChangePreview): Promise<AgentChangePreview>
    approve(changeId: string): Promise<void>
    status(): Promise<{
      enabled: boolean
      allowWrite: boolean
      http: {
        enabled: boolean
        port: number
        keys: ReadonlyArray<{ id: string; name: string; profile: McpToolProfile; allowWrite: boolean; createdAt: string; lastUsedAt: string | null; preview: string }>
        url: string | null
        running: boolean
        error: string | null
      }
      configPath: string
      /** 内容指纹用于识别版本号相同、但内置入口发生变化的构建。 */
      skills: ReadonlyArray<{ name: string; description: string; version: number; sha256: string }>
      tools: ReadonlyArray<{ name: string; description: string; write: boolean; group: string; params?: ReadonlyArray<{ name: string; description: string; required?: boolean }> }>
      groups: ReadonlyArray<{ id: string; label: string }>
      /** 核心档包含的工具名：界面与接入话术据此说明档位范围 */
      coreToolNames: ReadonlyArray<string>
    }>
    setConfig(patch: { enabled?: boolean; allowWrite?: boolean; http?: { enabled?: boolean; port?: number } }): Promise<{ enabled: boolean; allowWrite: boolean }>
    addKey(name: string, profile?: McpToolProfile, allowWrite?: boolean): Promise<{ id: string; name: string; token: string }>
    /** false 固定只读，true 跟随总开关。 */
    setKeyWrite(id: string, allowWrite: boolean): Promise<{ ok?: true; error?: string }>
    /** 切换凭证的工具档位：core 只看高频工具，full 看全部 */
    setKeyProfile(id: string, profile: McpToolProfile): Promise<{ ok?: true; profile?: McpToolProfile; error?: string }>
    renameKey(id: string, name: string): Promise<{ ok?: true; error?: string }>
    rotateKey(id: string): Promise<{ token?: string; error?: string }>
    deleteKey(id: string): Promise<{ ok?: true; error?: string }>
    copyKey(id: string): Promise<{ token: string }>
    /** 本机已安装的技能副本：默认扫 ~/.claude、~/.codex、~/.agents、~/.cursor 四个技能目录 */
    installedSkills(bundledOnly?: boolean): Promise<{
      roots: ReadonlyArray<SkillInstallRootInfo>
      items: ReadonlyArray<InstalledSkillInfo>
      /** 存在无法安全读取的目录或副本时显示对应的宿主名称。 */
      skipped: ReadonlyArray<string>
    }>
    /** 批量和单份都带列表快照指纹；force 只用于用户逐项确认覆盖。 */
    updateInstalledSkill(rootId: string, name: string, force: boolean, expectedSha256: string): Promise<
      { ok: true; item?: InstalledSkillInfo } | { error: string }
    >
    /** 用户逐份确认后只修复既有安装记录，禁止用修复授权替换正文。 */
    repairSkillReceipt(rootId: string, name: string, expectedSha256: string, expectedReceiptSha256: string): Promise<
      { ok: true; item?: InstalledSkillInfo } | { error: string }
    >
  }
  copyText(text: string): Promise<{ ok: true }>
  storageMode(): Promise<'sqlite' | 'memory'>
  localUser(): Promise<{ name: string; initial: string }>
  fs: {
    /** 新建项目默认保存根目录；默认 文档/FishBoneLib */
    defaultDir(): Promise<string>
    setDefaultDir(dir: string): Promise<{ path: string } | { error: string }>
    ensureProjectFolder(baseDir: string, projectName: string, mode?: 'create-default' | 'create-explicit'): Promise<
      { path: string; created: boolean; selectedBase?: string } | { canceled: true } | { error: string }
    >
    saveProjectIcon(directory: string, dataUrl: string): Promise<{ path: string } | { error: string }>
    removeProjectIcon(directory: string): Promise<{ ok: true } | { error: string }>
    pathExists(target: string): Promise<boolean>
    /** 文件元信息：不存在返回 null */
    statFile(target: string): Promise<{ size: number; mtimeMs: number } | null>
    openPath(target: string): Promise<{ ok: true } | { error: string }>
    writeProjectManifest(directory: string, manifest: ProjectManifest): Promise<{ path: string } | { error: string }>
    inspectProjectFolder(directory: string): Promise<
      | { status: 'none' }
      | { status: 'missing' }
      | { status: 'incomplete' }
      /** 存在但读不到（磁盘未挂载 / 无权限 / 网络断开），不能当成「已删除」 */
      | { status: 'unreadable'; message: string }
      | { status: 'ok'; manifest: unknown }
    >
  }
  /** 拖入窗口的 File → 系统路径（Electron webUtils） */
  file: {
    pathFor(file: File): string | null
  }
  dialog: {
    pickDirectory(defaultPath?: string): Promise<string | null>
    pickImage(): Promise<{ dataUrl: string; error?: undefined } | { error: string; dataUrl?: undefined } | null>
    /** 选一个设计文件（dbml / openapi），返回绝对路径；取消返回 null */
    pickDesignFile(kind: 'dbml' | 'openapi'): Promise<string | null>
  }
  /** Git 统计：探测/发现本地仓库与多仓聚合统计 */
  git: {
    probeRepo(directory: string): Promise<{
      ok: boolean
      info?: { root: string; remoteUrl: string | null; branch: string | null }
      error?: string
    }>
    /** 所选目录下自动发现 git 仓库（限深 4 层、跳过 node_modules 等） */
    discover(directory: string): Promise<string[]>
    stats(repoPaths: string[]): Promise<{
      ok: boolean
      stats?: {
        today: { commits: number; additions: number; deletions: number }
        days: Array<{ day: string; commits: number; additions: number; deletions: number }>
        commits30d: number
        uncommitted: { additions: number; deletions: number; files: number }
        lastCommitAt: number | null
        repos: Array<{
          path: string
          name: string
          branch: string | null
          ahead: number | null
          behind: number | null
          today: { commits: number; additions: number; deletions: number }
          commits30d: number
          lastCommitAt: number | null
          uncommitted: { additions: number; deletions: number; files: number }
        }>
        errors: Array<{ path: string; error: string }>
      }
      error?: string
    }>
    /** 历史曲线：快照优先不足回退 git log；days=1 小时点，7/30 天日点 */
    history(repoPaths: string[], days: 1 | 7 | 30): Promise<{
      ok: boolean
      error?: string
      granularity: 'hour' | 'day'
      points: Array<{ key: string; label: string; weekday?: string; commits: number; additions: number; deletions: number }>
      lastSnapshotHour: string | null
    }>
    /** 热力图：多仓按日提交数（90/365 天窗口） */
    heatmap(repoPaths: string[], days: 90 | 365): Promise<{
      ok: boolean
      error?: string
      total: number
      days: 90 | 365
      /** snapshot = 快照差值（毫秒级）；git = git log 直算兜底 */
      source: 'snapshot' | 'git'
      daily: Array<{ day: string; commits: number; additions: number; deletions: number }>
      /** 每仓每日提交数（与 daily 同轴同序），hover 按仓库拆分显示用 */
      repos: Array<{ path: string; name: string; daily: number[] }>
      /** true = 库里数据不全，已开始后台补算；daily 是已有部分，轮询等补齐 */
      pending?: boolean
    }>
    /** 立即扎账一轮：等这一轮跑完再返回（并发触发时与在跑的轮次合并）。传 repoPaths 只扎这些仓库（项目页同步）；省略 = 全部项目仓库 */
    snapshotNow(repoPaths?: string[]): Promise<{ hour: string }>
    /** 扎账进度：每仓完成推一次；返回取消订阅函数 */
    onSnapshotProgress(callback: (progress: { done: number; total: number; current: string | null }) => void): () => void
    /** 快照汇总（毫秒级，纯读库）：各仓最近快照含完整页面数据；后台自动补本小时的账 */
    summary(repoPaths: string[]): Promise<{
      summary: {
        hour: string
        repos: Array<{
          path: string; name: string; branch: string | null
          ahead: number | null; behind: number | null
          todayCommits: number; todayAdditions: number; todayDeletions: number
          commits30d: number
          uncommittedFiles: number; uncommittedAdditions: number; uncommittedDeletions: number
          lastCommitAt: number | null
          /** 该行快照的扎账时刻（毫秒）——数据更新时间 */
          updatedAt: number
          days7: Array<{ day: string; commits: number; additions: number; deletions: number }>
        }>
      } | null
      snapshotHour: string | null
      currentHour: string
    }>
  }
  capture: {
    getSettings(): Promise<CaptureAutoConfirm>
    setSettings(patch: Partial<CaptureAutoConfirm>): Promise<CaptureAutoConfirm>
  }
  /** 设置 → 模型渠道：AI 模型渠道与媒体服务配置。凭据只写不读，快照仅含是否已设置。 */
  ai: {
    get(): Promise<AiConfigResult>
    saveModelChannel(input: SaveModelChannelInput): Promise<AiConfigResult>
    deleteModelChannel(input: DeleteAiEntryInput): Promise<AiConfigResult>
    saveMediaProfile(input: SaveMediaProfileInput): Promise<AiConfigResult>
    deleteMediaProfile(input: DeleteAiEntryInput): Promise<AiConfigResult>
    setMediaDefaults(input: SetMediaDefaultsInput): Promise<AiConfigResult>
    queryModelUsage(channelId: string): Promise<AiUsageResult>
  }
  app: {
    /** 切换 Windows 11 窗口材质（mica / acrylic / none），返回实际生效值 */
    setWindowMaterial(value: WindowMaterial): Promise<{ value: WindowMaterial; available: boolean }>
    openUrl(url: string): Promise<{ ok: true } | { error: string }>
    info(): Promise<{ storage: 'sqlite' | 'memory'; dbPath: string; version: string; testBuildNumber?: string; electron: string }>
    openDataFolder(): Promise<void>
    revealDataFile(): Promise<void>
    resetData(): Promise<void>
    setAppearance(mode: 'system' | 'light' | 'dark'): Promise<boolean>
  }
}

declare global {
  interface Window {
    desktopApi: DesktopApi
  }
}
