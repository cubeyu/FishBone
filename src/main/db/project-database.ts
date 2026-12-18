import { randomUUID } from 'node:crypto'
import { copyFileSync } from 'node:fs'
import { projectIconUrl } from '../project-icon'
import type { Locale } from '../../shared/i18n/locale'
import { projectSampleCopy } from '../../shared/i18n/samples'
import type {
  Project, ProjectType, ProjectRepo, Requirement, Bug, Inspiration,
  ReleaseVersion, ReleaseVersionStatus, ReleaseVersionWithBuilds,
  VersionBuild, VersionBuildKind, TaskAttachment, VaultPermission,
  Material, MaterialInput, MaterialKind,
} from '../../shared/models'
import type { VersionBuildInput, VersionContainerInput, InspirationInput, ProjectDraft } from '../../shared/desktop-api'
import { MATERIAL_STATUS_DEFAULT } from '../../shared/models'
import { compareVersionNumbers, versionSortKey } from '../../shared/version-order'
import {
  pageTaskRows,
  taskFilterOptionsOf,
  taskRankOfValue,
  type TaskFilterOptions,
  type TaskKind,
  type TaskPageQuery,
  type TaskPageResult,
  type TaskPageRow,
} from '../../shared/task-page'
import {
  containerChannelValues,
  containerDeviceValues,
  pageVersionRows,
  type VersionFilterOptions,
  type VersionPageQuery,
  type VersionPageResult,
} from '../../shared/version-page'
import type { VersionAppStoreCopy } from '../../shared/appstore-copy'

/**
 * 存储抽象：优先使用 SQLite 持久化。
 * better-sqlite3 是原生模块，需要用 Electron ABI 重新编译（npx electron-rebuild）。
 * 若原生模块不可用（ABI 不匹配或尚未编译），回退到内存存储，
 * 保证客户端窗口和界面仍可正常运行，并在日志中明确提示。
 */
export type ProjectInput = ProjectDraft
/** 拖入文件夹恢复：允许沿用 .fishbone/project.json 里的 id（换机 / 重装后找回原项目） */
export type ProjectImportInput = ProjectDraft & { id?: string }

/** 新建项目时可关闭示例数据（MCP 建项目默认不写入示例需求/BUG/版本） */
export interface CreateProjectOptions {
  seedSampleData?: boolean
  /** 仅控制本次新建示例的文案语言；不传沿用中文，不影响补例与既有内容。 */
  sampleLocale?: Locale
}
export type AttachmentOwnerKind = 'inspiration' | 'requirement' | 'bug'
/** 批量维护只碰这四个字段，不能覆盖正文、附件、版本或灵感关联。 */
export interface TaskBatchChange {
  id: string
  kind: TaskKind
  fields: { status?: string; category?: string; priority?: string; severity?: string }
}
/** 原始行仅用于服务端冲突快照，不将正文或附件投影到预览结果。 */
export type TaskBatchRow = Pick<Requirement | Bug, 'id' | 'title' | 'status' | 'category'> & { priority?: string; severity?: string }
/** 每个原始状态的行数，交由调用方处理历史别名和未知值。 */
type TaskStatusCount = { status: string; count: number }
type AttachmentMutation = (current: readonly TaskAttachment[]) => TaskAttachment[]

const attachmentTables: Record<AttachmentOwnerKind, string> = {
  inspiration: 'db_inspirations',
  requirement: 'db_requirements',
  bug: 'db_bugs',
}

/** 设备类型多选：去重后逐项校验，必须都在项目「支持设备」里 */
function resolveVersionDeviceTypes(input: ProjectType[] | undefined, current: ProjectType[] | undefined, project: Project | null): ProjectType[] | undefined {
  if (input === undefined) return current
  if (input.length === 0) return undefined
  const allowed = project?.types ?? []
  const unique = [...new Set(input)]
  const invalid = unique.filter((type) => !allowed.includes(type))
  if (invalid.length) throw new Error(`设备类型必须是当前项目已配置的类型：${invalid.join('、')}`)
  return unique
}

/** 旧数据是单个字符串，新数据存 JSON 数组；两种都能读 */
function parseDeviceTypes(raw: unknown): ProjectType[] | undefined {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!text) return undefined
  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (!Array.isArray(parsed)) return undefined
      const list = parsed.filter((item): item is ProjectType => typeof item === 'string' && item.trim() !== '')
      return list.length ? [...new Set(list)] : undefined
    } catch {
      return undefined
    }
  }
  return [text as ProjectType]
}

/** 写入数据库：空列表写 NULL，否则存 JSON 数组 */
function serializeDeviceTypes(list: ProjectType[] | undefined): string | null {
  return list && list.length ? JSON.stringify(list) : null
}

function inheritBuildMetadata(build: VersionBuild, parent: Pick<ReleaseVersion, 'channelType' | 'deviceTypes'> | null): VersionBuild {
  if (build.kind !== 'internal') return build
  return { ...build, channelType: parent?.channelType, deviceTypes: parent?.deviceTypes }
}

const reservedCategoryNames = new Set(['全部项目', '未分类'])

function categoryName(value: string, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('分类名称必须为文字')
  const name = value.trim()
  if (!name && !allowEmpty) throw new Error('请输入分类名称')
  if (reservedCategoryNames.has(name)) throw new Error('此名称为系统保留分类')
  return name
}

interface Storage {
  listProjectCategories(): string[]
  insertCategory(name: string): void
  replaceCategory(oldName: string, newName: string): void
  mutateAttachments(kind: AttachmentOwnerKind, projectId: string, id: string, mutate: AttachmentMutation): TaskAttachment[] | null
  readonly kind: 'sqlite' | 'memory'
  listProjects(): Project[]
  /** 原始图标 data URL（编辑项目时要给表单预览用；对外一律用 Project.icon 的 URL 形态） */
  projectIconData(id: string): string | undefined
  createProject(input: ProjectInput, options?: CreateProjectOptions, forcedId?: string): Project
  /** 沿用 manifest id 导入；id 已被占用时抛错 */
  importProject(input: ProjectImportInput): Project
  listRequirements(projectId: string): Requirement[]
  /** 任务清单（需求 / BUG）分页：排序、筛选、分页由数据层完成 */
  pageTasks(projectId: string, query: TaskPageQuery): TaskPageResult
  taskStatusCounts(projectId: string, kind: TaskKind): TaskStatusCount[]
  /** 任务筛选项（标签 / 版本 / 分类）：只在数据变化时取一次，不必每翻一页重算 */
  taskFilterOptions(kind: TaskKind, projectId: string): TaskFilterOptions
  withTaskWrite<T>(callback: () => T): T
  taskBatchRows(projectId: string, ids: string[]): TaskBatchRow[]
  applyTaskBatch(projectId: string, changes: TaskBatchChange[]): void
  createRequirement(projectId: string, input: RequirementInput): Requirement
  updateRequirement(id: string, input: RequirementInput): Requirement | null
  deleteRequirement(id: string): void
  listBugs(projectId: string): Bug[]
  createBug(projectId: string, input: BugInput): Bug
  updateBug(id: string, input: BugInput): Bug | null
  deleteBug(id: string): void
  /** 灵感：全局想法收集池（projectId 空串 = 未关联项目） */
  listInspirations(projectId?: string, paging?: { limit?: number; offset?: number }): Inspiration[]
  createInspiration(input: InspirationInput): Inspiration
  updateInspiration(id: string, input: InspirationInput): Inspiration | null
  deleteInspiration(id: string): void
  /** 素材收藏：文件本体在项目文件夹/素材库，库里只存元数据；标签精确筛选在数据层做；folderId null=未分组，undefined=全部 */
  listMaterialFolders(projectId: string): Array<{ id: string; name: string; parentId: string | null; createdAt: string; count: number; coverMediaId: string | null }>
  createMaterialFolder(projectId: string, name: string, parentId?: string | null): { id: string; name: string }
  renameMaterialFolder(id: string, name: string): boolean
  deleteMaterialFolder(id: string): void
  listMaterials(projectId: string, query?: { tag?: string; kind?: MaterialKind; query?: string; folderId?: string | null }): Material[]
  listMaterialTags(projectId: string): Array<{ tag: string; count: number }>
  createMaterial(input: MaterialInput): Material
  getMaterial(id: string): Material | null
  updateMaterial(id: string, input: Partial<Pick<MaterialInput, 'tags' | 'note' | 'rating' | 'status' | 'folderId'>>): Material | null
  deleteMaterial(id: string): void
  listVersions(projectId: string): ReleaseVersionWithBuilds[]
  /** 版本列表分页：排序、筛选、分页与状态页计数全部在数据层完成 */
  pageVersions(projectId: string, query: VersionPageQuery): VersionPageResult
  /** 筛选候选项与设备列宽的聚合值（避免为了候选值读全量容器） */
  versionFilterOptions(projectId: string): VersionFilterOptions
  /** 按 id 取单个版本容器（含发布记录），抽屉与聚焦用 */
  getVersionContainer(id: string): ReleaseVersionWithBuilds | null
  getReleaseVersion(id: string): ReleaseVersion | null
  createVersionContainer(projectId: string, input: VersionContainerInput): ReleaseVersion
  updateVersionContainer(id: string, input: Partial<VersionContainerInput> & { status?: ReleaseVersionStatus; releaseAt?: string; notes?: string; downloadUrl?: string }): ReleaseVersion | null
  removeVersionContainer(id: string): void
  addVersionBuild(input: VersionBuildInput): VersionBuild
  updateVersionBuild(id: string, input: Partial<VersionBuildInput & { buildNumber: string }>): VersionBuild | null
  removeVersionBuild(id: string): void
  /** 关联发布记录及其所属版本；buildId 为空时退回未分配池。 */
  linkBuildItems(payload: { buildId: string | null; requirementIds: string[]; bugIds: string[] }): void
  transferVersionItems(payload: { requirementIds: string[]; bugIds: string[]; targetVersionId: string | null }): void
  generateVersionChangelog(versionId: string): { added: string[]; improved: string[]; fixed: string[] }
  /** 版本级 App Store 文案（译文） */
  listVersionCopies(versionId: string): VersionAppStoreCopy[]
  putVersionCopy(copy: VersionAppStoreCopy): void
  deleteVersionCopies(versionId: string): void
  updateProject(id: string, input: ProjectInput): Project | null
  /** 项目文件夹整体移动后，同时更新目录与 Vault 根（Vault 在项目内时） */
  updateProjectPath(id: string, directory: string, vaultRoot: string | null): Project | null
  deleteProject(id: string): void
  findProjectByDirectory(directory: string, excludeId?: string): Project | null
  /** 按 Vault 根目录反查项目：一个 Vault 只属于一个项目 */
  findProjectByVaultRoot(vaultRoot: string, excludeId?: string): Project | null
  getProject(id: string): Project | null
  setVaultRoot(projectId: string, rootPath: string | null): void
  /** 知识库 MCP 访问限制（只存显式配置，继承在读取时计算） */
  listVaultPermissions(projectId: string): VaultPermission[]
  upsertVaultPermission(permission: VaultPermission): VaultPermission
  deleteVaultPermission(projectId: string, path: string): void
  deleteVaultPermissionsForProject(projectId: string): void
  resetAll(): void
}

export interface RequirementInput {
  title: string
  source?: string
  contact?: string
  description?: string
  priority?: string
  status?: string
  category?: string
  tags?: string[]
  /** 所属版本容器 id；为空即未分配 */
  versionId?: string
  /** null 显式清空；省略时保留同版本的现有关联。 */
  buildId?: string | null
  /** 版本文本快照（主进程按容器回填，忽略外部传入） */
  version?: string
  projectTypes?: string[]
  acceptance?: string
  attachments?: TaskAttachment[]
}

export interface BugInput extends RequirementInput {
  severity?: string
  fixVersion?: string
  reproRate?: string
  environment?: string
  reproSteps?: string
  expected?: string
  actual?: string
  closeReason?: string
}

/** 把 JSON 列解析成数组，兼容旧数据里的空值 */
function parseArray(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || !value) return undefined
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as string[]) : undefined
  } catch {
    return undefined
  }
}

function parseAttachments(value: unknown): TaskAttachment[] | undefined {
  if (typeof value !== 'string' || !value) return undefined
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? (parsed as TaskAttachment[]) : undefined
  } catch {
    return undefined
  }
}

const jsonOrNull = (value?: unknown[] | string[] | null) =>
  value && value.length > 0 ? JSON.stringify(value) : null

/** 旧状态值（中英并存）映射到容器状态枚举 */
function mapLegacyVersionStatus(raw: string): ReleaseVersionStatus {
  const value = (raw ?? '').trim().toLowerCase()
  if (value === 'released' || raw === '已发布') return 'released'
  if (value === 'developing' || raw === '开发中') return 'developing'
  if (value === 'testing' || raw === '测试中') return 'testing'
  return 'planning'
}

/** 归一化版本号：去掉 v 前缀，校验三段数字；非法时抛可读错误 */
function normalizeVersionInput(raw: string): string {
  const version = (raw ?? '').trim().replace(/^v/i, '')
  if (!version) throw new Error('请填写版本号，例如 0.2.0')
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('版本号格式应为三段数字，例如 0.2.0（可带 v 前缀）')
  return version
}

type SqliteModule = {
  default: new (path: string) => {
    exec(sql: string): void
    pragma(source: string): unknown
    transaction<T>(callback: () => T): { (): T; immediate(): T }
    /** 注册自定义 SQL 函数（版本号排序键用，见 version_sort） */
    function(name: string, options: { deterministic?: boolean }, callback: (...args: unknown[]) => unknown): void
    prepare(sql: string): {
      all(...args: unknown[]): unknown[]
      get(...args: unknown[]): unknown
      run(...args: unknown[]): { changes: number }
    }
  }
}

function loadSqlite(): SqliteModule['default'] | null {
  try {
    const mod = require('better-sqlite3') as SqliteModule
    return mod.default ?? (mod as unknown as SqliteModule['default'])
  } catch (error) {
    console.warn('[db] better-sqlite3 不可用，使用内存存储:', (error as Error).message)
    return null
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS db_projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    icon TEXT,
    directory TEXT,
    types TEXT,
    languages TEXT,
    meta TEXT,
    memory TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS db_requirements (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    title TEXT NOT NULL,
    source TEXT,
    contact TEXT,
    description TEXT,
    priority TEXT NOT NULL,
    /* 重要程度排序键：写入时算好，0=P0 … 3=P3，识别不了兜底 9 */
    priorityRank INTEGER NOT NULL DEFAULT 9,
    status TEXT NOT NULL,
    versionId TEXT,
    category TEXT,
    tags TEXT,
    version TEXT,
    projectTypes TEXT,
    acceptance TEXT,
    attachments TEXT,
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS db_bugs (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    title TEXT NOT NULL,
    source TEXT,
    contact TEXT,
    description TEXT,
    severity TEXT NOT NULL,
    priorityRank INTEGER NOT NULL DEFAULT 9,
    status TEXT NOT NULL,
    versionId TEXT,
    category TEXT,
    tags TEXT,
    version TEXT,
    fixVersion TEXT,
    reproRate TEXT,
    environment TEXT,
    reproSteps TEXT,
    expected TEXT,
    actual TEXT,
    closeReason TEXT,
    acceptance TEXT,
    projectTypes TEXT,
    attachments TEXT,
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS db_inspirations (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    content TEXT,
    source TEXT,
    status TEXT NOT NULL DEFAULT 'storage',
    tags TEXT,
    requirementId TEXT,
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS db_materials (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    folderId TEXT,
    relPath TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other',
    size INTEGER NOT NULL DEFAULT 0,
    mtimeMs INTEGER,
    note TEXT,
    tags TEXT,
    rating INTEGER,
    status TEXT,
    source TEXT,
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS db_materials_uniq ON db_materials(projectId, relPath);
  CREATE INDEX IF NOT EXISTS db_materials_project ON db_materials(projectId, updateTime);
  CREATE TABLE IF NOT EXISTS db_material_folders (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    name TEXT NOT NULL,
    parentId TEXT,
    createTime TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS db_material_folders_project ON db_material_folders(projectId);
  CREATE TABLE IF NOT EXISTS db_versions (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planning',
    plannedAt TEXT,
    releaseAt TEXT,
    notes TEXT,
    downloadUrl TEXT,
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS db_version_builds (
    id TEXT PRIMARY KEY,
    projectId TEXT NOT NULL,
    versionId TEXT NOT NULL,
    kind TEXT NOT NULL,
    buildNumber INTEGER NOT NULL,
    downloadUrl TEXT,
    notes TEXT,
    status TEXT,
    releasedAt TEXT NOT NULL,
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_builds_version ON db_version_builds(versionId, buildNumber);
  CREATE TABLE IF NOT EXISTS db_version_copy (
    versionId TEXT NOT NULL,
    projectId TEXT NOT NULL,
    locale TEXT NOT NULL,
    field TEXT NOT NULL,
    text TEXT NOT NULL,
    sourceHash TEXT NOT NULL,
    origin TEXT NOT NULL,
    createTime TEXT NOT NULL,
    updateTime TEXT NOT NULL,
    PRIMARY KEY (versionId, locale, field)
  );
  CREATE INDEX IF NOT EXISTS idx_version_copy_project ON db_version_copy(projectId);
  /* 版本行的「需求 / BUG 计数」是相关子查询，按 versionId 走索引比全表扫便宜得多；
     projectId 索引不建：它会把这几个子查询的计划带偏成「索引扫 + 回表」 */
  CREATE INDEX IF NOT EXISTS idx_requirements_version ON db_requirements(versionId);
  CREATE INDEX IF NOT EXISTS idx_bugs_version ON db_bugs(versionId);
  CREATE TABLE IF NOT EXISTS db_meta (
    key TEXT NOT NULL PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS db_vault_permissions (
    projectId TEXT NOT NULL,
    path TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'file',
    denyRead INTEGER NOT NULL DEFAULT 0,
    denyWrite INTEGER NOT NULL DEFAULT 0,
    vaultRoot TEXT NOT NULL,
    updateTime TEXT NOT NULL,
    PRIMARY KEY (projectId, path)
  );
  CREATE TABLE IF NOT EXISTS db_project_repos (
    projectId TEXT NOT NULL,
    path TEXT NOT NULL,
    /* 用户手动添加的标 manual，目录自动发现的标 auto；删除策略不同 */
    source TEXT NOT NULL DEFAULT 'manual',
    /* 条目类型：git = Git 仓库（默认），dbml = 数据库设计文件，openapi = 接口设计文件 */
    kind TEXT NOT NULL DEFAULT 'git',
    updateTime TEXT NOT NULL,
    PRIMARY KEY (projectId, path)
  );
`

class SqliteStorage implements Storage {
  readonly kind = 'sqlite' as const
  private readonly db: InstanceType<SqliteModule['default']>

  constructor(DatabaseCtor: SqliteModule['default'], databasePath: string) {
    this.db = new DatabaseCtor(databasePath)
    /* 版本号排序键交给 SQL：SQL 没有逐段数值比较，这里复用 shared/version-order 的同一套解析 */
    this.db.function('version_sort', { deterministic: true }, (value: unknown) => versionSortKey(String(value ?? '')))
    /* 重要程度归一化：历史中文值 / BUG 严重程度 → 0–3，供排序与「未填沉底」 */
    this.db.function('task_rank', { deterministic: true }, (value: unknown) => taskRankOfValue(value === null || value === undefined ? null : String(value)))
    this.db.exec(SCHEMA)
    this.ensureColumns()
    this.migratePriorityRank()
    this.backfillPriorityRank()
    this.migrateProjectCategories()
    this.migrateVersionsV2(databasePath)
    this.db.transaction(() => {
      this.addColumnIfMissing('db_versions', 'channelType', 'TEXT')
      this.addColumnIfMissing('db_versions', 'deviceType', 'TEXT')
      this.addColumnIfMissing('db_version_builds', 'channelType', 'TEXT')
      this.addColumnIfMissing('db_version_builds', 'deviceType', 'TEXT')
    }).immediate()
    this.dropVersionSortOrderColumn()
    this.trimBuildColumns()
    this.migrateTaskStatuses()
    this.createVersionIndexes()
    this.dedupeDirectories()
    this.backfillSampleData()
    /* 素材表旧库补列：文件夹归属 / 评分 / 状态是后加的；folderId 索引必须在补列之后建（旧库无列时 CREATE INDEX 会整库初始化失败） */
    this.addColumnIfMissing('db_materials', 'folderId', 'TEXT')
    this.addColumnIfMissing('db_materials', 'rating', 'INTEGER')
    this.addColumnIfMissing('db_materials', 'status', 'TEXT')
    /* 素材状态默认「待整理」：旧库里没填状态的素材一并回填 */
    this.db.prepare("UPDATE db_materials SET status = ? WHERE status IS NULL OR TRIM(status) = ''").run(MATERIAL_STATUS_DEFAULT)
    this.addColumnIfMissing('db_material_folders', 'parentId', 'TEXT')
    this.db.exec('CREATE INDEX IF NOT EXISTS db_materials_folder ON db_materials(folderId)')
    // MCP stdio 是独立进程，与 GUI 主进程共写同一数据库文件。
    // WAL 让读写不再互斥（配合 better-sqlite3 默认 5s busy timeout）。
    // 放在迁移之后：migrateVersionsV2 的 copyFileSync 备份仍工作在原有的回滚日志模式下。
    this.db.pragma('journal_mode = WAL')
  }


  /** 表列缺失时补列（SQLite 的 ADD COLUMN 无 IF NOT EXISTS） */
  private addColumnIfMissing(table: string, column: string, type: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    if (cols.some((col) => col.name === column)) return
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  private migrateProjectCategories(): void {
    this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'db_project_categories'").get()) return
      this.db.exec('CREATE TABLE db_project_categories (name TEXT NOT NULL PRIMARY KEY)')
      const rows = this.db.prepare("SELECT DISTINCT category FROM db_projects WHERE category <> ''").all() as { category: string }[]
      for (const { category } of rows) {
        const trimmed = category.trim()
        const name = reservedCategoryNames.has(trimmed) ? '' : trimmed
        if (name) this.insertCategory(name)
        if (name !== category) this.db.prepare('UPDATE db_projects SET category = ? WHERE category = ?').run(name, category)
      }
    }).immediate()
  }

  listProjectCategories(): string[] {
    const rows = this.db.prepare('SELECT name FROM db_project_categories ORDER BY rowid').all() as { name: string }[]
    return rows.map(row => row.name)
  }

  insertCategory(name: string): void {
    this.db.prepare('INSERT INTO db_project_categories(name) VALUES (?) ON CONFLICT(name) DO NOTHING').run(name)
  }

  replaceCategory(oldName: string, newName: string): void {
    if (newName) this.db.prepare('UPDATE db_project_categories SET name = ? WHERE name = ?').run(newName, oldName)
    else this.db.prepare('DELETE FROM db_project_categories WHERE name = ?').run(oldName)
    this.db.prepare('UPDATE db_projects SET category = ?, updateTime = ? WHERE category = ?').run(newName, new Date().toISOString(), oldName)
  }

  /** 老库补齐新增列 */
  /** 重要程度排序键：一次性补列并回填；之后由写入路径自己维护 */
  private migratePriorityRank(): void {
    const addRank = (table: 'db_requirements' | 'db_bugs', column: 'priority' | 'severity') => {
      const cols = new Set((this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((col) => col.name))
      if (cols.has('priorityRank')) return
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN priorityRank INTEGER NOT NULL DEFAULT 9`)
      this.db.exec(`UPDATE ${table} SET priorityRank = COALESCE(task_rank(${column}), 9)`)
    }
    addRank('db_requirements', 'priority')
    addRank('db_bugs', 'severity')
  }

  /**
   * 老库补算排序键：中文严重度/优先级曾被 task_rank 认不出，存成兜底值 9（永远沉底）。
   * 只命中「当前是 9 但按新规则能算出档位」的行，幂等、可每次启动跑。
   */
  private backfillPriorityRank(): void {
    const targets = [
      ['db_requirements', 'priority'],
      ['db_bugs', 'severity'],
    ] as const
    const statement = (table: string, column: string) => this.db.prepare(
      `UPDATE ${table} SET priorityRank = COALESCE(task_rank(${column}), 9)
       WHERE priorityRank = 9 AND ${column} IS NOT NULL AND ${column} <> ''
         AND COALESCE(task_rank(${column}), 9) <> 9`,
    )
    this.db.transaction(() => {
      for (const [table, column] of targets) statement(table, column).run()
    }).immediate()
  }

  /** 写入后刷新排序键：按主键命中一行，成本可忽略 */
  private refreshPriorityRank(table: 'db_requirements' | 'db_bugs', id: string): void {
    const column = table === 'db_requirements' ? 'priority' : 'severity'
    this.db.prepare(`UPDATE ${table} SET priorityRank = COALESCE(task_rank(${column}), 9) WHERE id = ?`).run(id)
  }

  private ensureColumns(): void {
    const cols = this.db.prepare('PRAGMA table_info(db_projects)').all() as Array<{ name: string }>
    const names = new Set(cols.map((c) => c.name))
    if (!names.has('category')) this.db.exec("ALTER TABLE db_projects ADD COLUMN category TEXT NOT NULL DEFAULT ''")
    if (!names.has('directory')) this.db.exec('ALTER TABLE db_projects ADD COLUMN directory TEXT')
    if (!names.has('types')) this.db.exec('ALTER TABLE db_projects ADD COLUMN types TEXT')
    if (!names.has('languages')) this.db.exec('ALTER TABLE db_projects ADD COLUMN languages TEXT')
    if (!names.has('vaultRoot')) this.db.exec('ALTER TABLE db_projects ADD COLUMN vaultRoot TEXT')
    if (!names.has('meta')) this.db.exec('ALTER TABLE db_projects ADD COLUMN meta TEXT')
    if (!names.has('memory')) this.db.exec('ALTER TABLE db_projects ADD COLUMN memory TEXT')
    /* Git 统计绑定的本地仓库路径（机器相关，不进 project.json） */
    if (!names.has('gitRepoPath')) this.db.exec('ALTER TABLE db_projects ADD COLUMN gitRepoPath TEXT')
    /* 仓库/设计文件条目类型（git / dbml / openapi / folder），旧数据全部视为 git */
    this.addColumnIfMissing('db_project_repos', 'kind', `TEXT NOT NULL DEFAULT 'git'`)
    /* 仓库所属文件夹（父子关系）：添加文件夹时发现到的仓库指向该文件夹路径 */
    this.addColumnIfMissing('db_project_repos', 'parent', 'TEXT')
    /* 老数据迁移：单列 gitRepoPath 升级为多仓表（一个项目多仓库很常见）。
     * 迁完清空旧列，只迁一次——否则用户删掉的仓库会在下次启动又被加回来。 */
    this.db.exec(`INSERT OR IGNORE INTO db_project_repos (projectId, path, source, updateTime)
      SELECT id, gitRepoPath, 'manual', updateTime FROM db_projects WHERE gitRepoPath IS NOT NULL AND gitRepoPath <> ''`)
    this.db.exec('UPDATE db_projects SET gitRepoPath = NULL WHERE gitRepoPath IS NOT NULL')
    // 任务清单扩展字段（需求）
    this.addColumnIfMissing('db_version_builds', 'notes', 'TEXT')
    /* 正式版下载地址 */
    this.addColumnIfMissing('db_versions', 'downloadUrl', 'TEXT')
    /* 测试包（发布记录）的版本状态 */
    this.addColumnIfMissing('db_version_builds', 'status', 'TEXT')
    /* 需求/BUG 关联到具体发布记录（测试包） */
    this.addColumnIfMissing('db_requirements', 'buildId', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'buildId', 'TEXT')
    this.addColumnIfMissing('db_requirements', 'contact', 'TEXT')
    this.addColumnIfMissing('db_requirements', 'category', 'TEXT')
    this.addColumnIfMissing('db_requirements', 'tags', 'TEXT')
    this.addColumnIfMissing('db_requirements', 'version', 'TEXT')
    this.addColumnIfMissing('db_requirements', 'projectTypes', 'TEXT')
    this.addColumnIfMissing('db_requirements', 'acceptance', 'TEXT')
    this.addColumnIfMissing('db_requirements', 'attachments', 'TEXT')
    // 任务清单扩展字段（BUG）
    this.addColumnIfMissing('db_bugs', 'contact', 'TEXT')
    // 灵感附件（拖入/选择的图片与媒体）
    this.addColumnIfMissing('db_inspirations', 'attachments', 'TEXT')
    // 灵感卡片图标（tabler 图标名）
    this.addColumnIfMissing('db_inspirations', 'icon', 'TEXT')
    this.migrateInspirationStatuses()
    this.removeColumnIfPresent("db_inspirations", "title")
    this.addColumnIfMissing('db_bugs', 'acceptance', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'category', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'tags', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'version', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'fixVersion', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'reproRate', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'environment', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'reproSteps', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'expected', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'actual', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'closeReason', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'projectTypes', 'TEXT')
    this.addColumnIfMissing('db_bugs', 'attachments', 'TEXT')
  }

  /** v2.0 → v2.1：发布记录裁剪 notes/knownIssues/packageSize/fileHash（幂等） */
  private trimBuildColumns(): void {
    const cols = this.db.prepare('PRAGMA table_info(db_version_builds)').all() as Array<{ name: string }>
    const names = new Set(cols.map((col) => col.name))
    /* notes 为后续新增的「内容介绍」字段，保留不裁剪 */
    for (const col of ['packageSize', 'fileHash', 'knownIssues']) {
      if (names.has(col)) this.db.exec(`ALTER TABLE db_version_builds DROP COLUMN ${col}`)
    }
    const bugCols = this.db.prepare('PRAGMA table_info(db_bugs)').all() as Array<{ name: string }>
    if (bugCols.some((col) => col.name === 'fixBuildId')) {
      this.db.exec('ALTER TABLE db_bugs DROP COLUMN fixBuildId')
    }
  }

  /** 需求/BUG 状态对齐前端枚举（TaskEditor）：旧英文物料与中文种子归一化（幂等） */
  private migrateTaskStatuses(): void {
    const REQ_MAP: Record<string, string> = {
      backlog: 'inbox',
      in_progress: 'doing',
      resolved: 'done',
      '待处理': 'planned',
      '处理中': 'doing',
      '进行中': 'doing',
      '待评估': 'evaluating',
      '待验证': 'verifying',
      '已完成': 'done',
      '已放弃': 'dropped',
      '已解决': 'done',
    }
    const BUG_MAP: Record<string, string> = {
      resolved: 'pending_verify',
      '待修复': 'open',
      '修复中': 'in_progress',
      '处理中': 'in_progress',
      '待验证': 'pending_verify',
      '已验证': 'verified',
      '已验证关闭': 'verified',
      '无法复现': 'cannot_repro',
      '不修复': 'wontfix',
      '已解决': 'pending_verify',
    }
    const normalize = (table: 'db_requirements' | 'db_bugs', map: Record<string, string>): void => {
      const rows = this.db.prepare(`SELECT id, status FROM ${table}`).all() as Array<{ id: string; status: string }>
      const update = this.db.prepare(`UPDATE ${table} SET status = ? WHERE id = ?`)
    let changed = 0
      for (const row of rows) {
        const mapped = map[row.status]
        if (mapped && mapped !== row.status) {
          update.run(mapped, row.id)
          changed += 1
        }
      }
      if (changed > 0) console.log(`[db] ${table} 状态归一化 ${changed} 行`)
    }
    normalize('db_requirements', REQ_MAP)
    normalize('db_bugs', BUG_MAP)
  }

  /** 唯一索引在迁移合并之后建立，避免旧数据同名版本冲突 */
  private createVersionIndexes(): void {
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_versions_project_version ON db_versions(projectId, version)')
  }

  /** `sortOrder` 字段已退休（列表固定按版本号排序）：老库一次性删列，新库建表时就没有该列 */
  private dropVersionSortOrderColumn(): void {
    const cols = this.db.prepare('PRAGMA table_info(db_versions)').all() as Array<{ name: string }>
    if (!cols.some((col) => col.name === 'sortOrder')) return
    this.db.exec('ALTER TABLE db_versions DROP COLUMN sortOrder')
  }

  /**
   * v1 → v2 迁移：把单层 test/production 版本行合并为「版本容器 + 发布记录」两层模型。
   * 幂等：db_versions 仍存在 channel 列时才执行；事务包裹；迁移前复制数据库文件备份。
   * 规则见 04-development/版本迭代-数据字典.md §7。
   */
  private migrateVersionsV2(databasePath: string): void {
    const cols = this.db.prepare('PRAGMA table_info(db_versions)').all() as Array<{ name: string }>
    if (!cols.some((col) => col.name === 'channel')) return
    try {
      copyFileSync(databasePath, `${databasePath}.bak-migrate-v2`)
    } catch (error) {
      console.warn('[db] 迁移前备份失败（继续迁移，事务仍可回滚）:', (error as Error).message)
    }

    interface LegacyRow {
      id: string; projectId: string; version: string; channel: string
      status: string; releaseAt: string | null; notes: string | null
      createTime: string; updateTime: string
    }
    const legacy = this.db
      .prepare('SELECT id, projectId, version, channel, status, releaseAt, notes, createTime, updateTime FROM db_versions')
      .all() as LegacyRow[]

    const normalize = (raw: string) => raw.trim().replace(/^v/i, '')
    const rank = (status: string): number => {
      const mapped = mapLegacyVersionStatus(status)
    return mapped === 'released' ? 3 : mapped === 'testing' ? 2 : 1
    }

    // 分组：同项目同（归一化）版本号的旧行合并为一个容器
    const groups = new Map<string, LegacyRow[]>()
    for (const row of legacy) {
      const key = `${row.projectId}|${normalize(row.version).toLowerCase()}`
      const list = groups.get(key)
    if (list) list.push(row)
      else groups.set(key, [row])
    }

    const oldToContainer = new Map<string, string>()
    const containers: Array<Required<Pick<ReleaseVersion, 'id' | 'projectId' | 'version' | 'status'>> & {
      plannedAt: null; releaseAt: string | null; notes: string | null; createTime: string; updateTime: string;
    }> = []
    const builds: Array<{
      id: string; projectId: string; versionId: string; kind: VersionBuildKind; buildNumber: string
      downloadUrl: null; releasedAt: string
      createTime: string; updateTime: string
    }> = []

    for (const rows of groups.values()) {
      rows.sort((a, b) => rank(b.status) - rank(a.status) || a.createTime.localeCompare(b.createTime) || a.id.localeCompare(b.id))
    const head = rows[0]
      const version = normalize(head.version)
    const status = mapLegacyVersionStatus(head.status)
    const releaseAt = rows
        .map((row) => (rank(row.status) === 3 ? row.releaseAt ?? row.updateTime : null))
        .filter((value): value is string => Boolean(value))
        .sort()[0] ?? null
      const productionNotes = rows.find((row) => row.channel === 'production' && row.notes)?.notes
      const notes = productionNotes ?? rows.find((row) => row.notes)?.notes ?? null
      const containerId = head.id
      containers.push({
        id: containerId, projectId: head.projectId, version, status,
        plannedAt: null, releaseAt, notes,
        createTime: rows.map((row) => row.createTime).sort()[0],
        updateTime: rows.map((row) => row.updateTime).sort().at(-1) as string,
      })
    for (const row of rows) oldToContainer.set(row.id, containerId)
      // 有发布痕迹的旧行生成发布记录；草稿行只并入容器
      const published = rows
        .filter((row) => rank(row.status) === 3 || row.releaseAt)
      published.forEach((row, index) => {
        builds.push({
          id: randomUUID(), projectId: row.projectId, versionId: containerId,
          kind: row.channel === 'production' ? 'production' : 'internal',
          buildNumber: String(index + 1), downloadUrl: null,
          releasedAt: row.releaseAt ?? row.updateTime,
          createTime: row.createTime, updateTime: row.updateTime,
        })
      })
    }

    this.db.exec('BEGIN')
    try {
      // 重建 db_versions（移除 channel，新增 plannedAt）
      this.db.exec(`CREATE TABLE db_versions_v2 (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        version TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'planning',
        plannedAt TEXT,
        releaseAt TEXT,
        notes TEXT,
        downloadUrl TEXT,
        createTime TEXT NOT NULL,
        updateTime TEXT NOT NULL
      );`)
    const insertContainer = this.db.prepare(
        'INSERT INTO db_versions_v2 (id, projectId, version, status, plannedAt, releaseAt, notes, createTime, updateTime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
    for (const item of containers) {
        insertContainer.run(item.id, item.projectId, item.version, item.status, item.plannedAt, item.releaseAt, item.notes, item.createTime, item.updateTime)
      }
      this.db.exec('DROP TABLE db_versions;')
    this.db.exec('ALTER TABLE db_versions_v2 RENAME TO db_versions;')
    const insertBuild = this.db.prepare(
        `INSERT INTO db_version_builds
          (id, projectId, versionId, kind, buildNumber, downloadUrl, releasedAt, createTime, updateTime)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
    for (const item of builds) {
        insertBuild.run(item.id, item.projectId, item.versionId, item.kind, item.buildNumber, item.downloadUrl, item.releasedAt, item.createTime, item.updateTime)
      }

      // 需求/BUG 的 versionId 重映射：旧 id → 容器 id，失配时按 version 文本回退匹配
      const versionIdColumn = (table: string) => this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
      const remap = (table: 'db_requirements' | 'db_bugs') => {
        if (!versionIdColumn(table).some((col) => col.name === 'versionId')) return
        const rows = this.db.prepare(`SELECT id, projectId, versionId, version FROM ${table}`).all() as Array<{ id: string; projectId: string; versionId: string | null; version: string | null }>
        const update = this.db.prepare(`UPDATE ${table} SET versionId = ?, version = ? WHERE id = ?`)
    for (const row of rows) {
          let targetId: string | null = null
          let targetVersion: string | null = null
          if (row.versionId) {
            const mapped = oldToContainer.get(row.versionId)
    if (mapped) {
              targetId = mapped
            } else {
              const normalized = normalize(row.version ?? '')
    const fallback = containers.find((item) => item.projectId === row.projectId && item.version.toLowerCase() === normalized.toLowerCase())
    if (fallback) targetId = fallback.id
            }
          }
          if (targetId) targetVersion = containers.find((item) => item.id === targetId)?.version ?? null
          update.run(targetId, targetVersion, row.id)
        }
      }
      remap('db_requirements')
      remap('db_bugs')
    this.db.exec('COMMIT')
      console.log(`[db] 版本两层模型迁移完成：${legacy.length} 行 → ${containers.length} 个容器 / ${builds.length} 条发布记录`)
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  /** 灵感状态旧枚举 → 三态（存储中/已采纳/已放弃），幂等 */
  private migrateInspirationStatuses(): void {
    const map: Record<string, string> = {
      new: 'storage',
      evaluating: 'storage',
      parked: 'storage',
      storage: 'storage',
      adopted: 'adopted',
      dropped: 'dropped',
    }
    const rows = this.db.prepare('SELECT id, status FROM db_inspirations').all() as Array<{ id: string; status: string }>
    const upd = this.db.prepare('UPDATE db_inspirations SET status = ? WHERE id = ?')
    let changed = 0
    for (const r of rows) {
      const target = map[r.status]
      if (target && target !== r.status) {
        upd.run(target, r.id)
        changed += 1
      }
    }
    if (changed > 0) console.log(`[db] db_inspirations 状态归一化 ${changed} 行`)
  }

  /** 表存在指定列时删除（SQLite 3.35+ DROP COLUMN） */
  private removeColumnIfPresent(table: string, column: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
    if (cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
      console.log(`[db] ${table}.${column} 列已移除`)
    }
  }

  /** 同一目录只保留最近更新的项目，其余清空目录记录 */
  private dedupeDirectories(): void {
    const dups = this.db
      .prepare(`SELECT directory FROM db_projects
                WHERE directory IS NOT NULL AND directory <> ''
                GROUP BY directory HAVING COUNT(*) > 1`)
      .all() as Array<{ directory: string }>
    if (dups.length === 0) return
    let cleared = 0
    for (const { directory } of dups) {
      const rows = this.db
        .prepare('SELECT id FROM db_projects WHERE directory = ? ORDER BY updateTime DESC, rowid DESC')
        .all(directory) as Array<{ id: string }>
      for (const row of rows.slice(1)) {
        this.db.prepare('UPDATE db_projects SET directory = NULL WHERE id = ?').run(row.id)
        cleared += 1
      }
    }
    console.log(`[db] 检测到 ${dups.length} 个重复目录，已清理 ${cleared} 条重复记录`)
  }

  /** 设置/清除项目的 Vault 根目录 */
  setVaultRoot(projectId: string, rootPath: string | null): void {
    this.db.prepare('UPDATE db_projects SET vaultRoot = ?, updateTime = ? WHERE id = ?')
      .run(rootPath, new Date().toISOString(), projectId)
  }

  listVaultPermissions(projectId: string): VaultPermission[] {
    const rows = this.db
      .prepare('SELECT projectId, path, kind, denyRead, denyWrite, vaultRoot, updateTime FROM db_vault_permissions WHERE projectId = ? ORDER BY path')
      .all(projectId) as Array<{
        projectId: string; path: string; kind: string; denyRead: number; denyWrite: number; vaultRoot: string; updateTime: string
      }>
    return rows.map((row) => ({
      projectId: row.projectId,
      path: row.path,
      kind: row.kind === 'dir' ? 'dir' as const : 'file' as const,
      denyRead: row.denyRead === 1,
      denyWrite: row.denyWrite === 1,
      vaultRoot: row.vaultRoot,
      updateTime: row.updateTime,
    }))
  }

  upsertVaultPermission(permission: VaultPermission): VaultPermission {
    this.db.prepare(`INSERT INTO db_vault_permissions (projectId, path, kind, denyRead, denyWrite, vaultRoot, updateTime)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(projectId, path) DO UPDATE SET
        kind = excluded.kind, denyRead = excluded.denyRead, denyWrite = excluded.denyWrite,
        vaultRoot = excluded.vaultRoot, updateTime = excluded.updateTime`)
      .run(
        permission.projectId, permission.path, permission.kind,
        permission.denyRead ? 1 : 0, permission.denyWrite ? 1 : 0,
        permission.vaultRoot, permission.updateTime,
      )
    return { ...permission }
  }

  deleteVaultPermission(projectId: string, path: string): void {
    this.db.prepare('DELETE FROM db_vault_permissions WHERE projectId = ? AND path = ?').run(projectId, path)
  }

  deleteVaultPermissionsForProject(projectId: string): void {
    this.db.prepare('DELETE FROM db_vault_permissions WHERE projectId = ?').run(projectId)
  }

  getProject(id: string): Project | null {
    const row = this.db
      .prepare('SELECT id, name, description, category, icon, directory, vaultRoot, types, languages, meta, memory, status, createTime, updateTime FROM db_projects WHERE id = ?')
      .get(id) as Record<string, string | null> | undefined
    return row ? this.mapProject(row) : null
  }

  /** 项目的 git 仓库 / 设计文件 / 文件夹列表（多仓）；路径按添加顺序 */
  listProjectRepos(projectId: string): ProjectRepo[] {
    return this.db
      .prepare('SELECT path, source, kind, parent FROM db_project_repos WHERE projectId = ? ORDER BY rowid')
      .all(projectId) as ProjectRepo[]
  }

  /** 整组替换项目的仓库列表（删除 + 重建，条数很少无所谓） */
  setProjectRepos(projectId: string, repos: ProjectRepo[]): void {
    const now = new Date().toISOString()
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM db_project_repos WHERE projectId = ?').run(projectId)
      const insert = this.db.prepare('INSERT OR IGNORE INTO db_project_repos (projectId, path, source, kind, parent, updateTime) VALUES (?, ?, ?, ?, ?, ?)')
      for (const repo of repos) insert.run(projectId, repo.path, repo.source ?? 'manual', repo.kind ?? 'git', repo.parent ?? null, now)
    })()
  }

  /** 按目录查找已占用该文件夹的项目 */
  findProjectByDirectory(directory: string, excludeId?: string): Project | null {
    if (!directory) return null
    const row = this.db
      .prepare('SELECT id, name, description, category, icon, directory, vaultRoot, types, languages, meta, memory, status, createTime, updateTime FROM db_projects WHERE directory = ? AND id <> ? LIMIT 1')
      .get(directory, excludeId ?? '') as Record<string, string | null> | undefined
    return row ? this.mapProject(row) : null
  }

  findProjectByVaultRoot(vaultRoot: string, excludeId?: string): Project | null {
    if (!vaultRoot) return null
    const row = this.db
      .prepare('SELECT id, name, description, category, icon, directory, vaultRoot, types, languages, meta, memory, status, createTime, updateTime FROM db_projects WHERE vaultRoot = ? AND id <> ? LIMIT 1')
      .get(vaultRoot, excludeId ?? '') as Record<string, string | null> | undefined
    return row ? this.mapProject(row) : null
  }

  /** 校验目录唯一性，冲突时抛出可读错误 */
  private assertDirectoryFree(directory: string | undefined, excludeId?: string): void {
    if (!directory) return
    const existing = this.findProjectByDirectory(directory, excludeId)
    if (existing) {
      throw new Error(`该文件夹已被项目「${existing.name}」使用，请为该文件夹单独创建项目，或直接打开已有项目`)
    }
  }

  /**
   * 为没有任何需求记录的存量项目补充示例数据。
   * 只执行一次（db_meta 标记），否则删空任务的项目会在每次启动时被重新塞入示例数据，
   * 也会把 MCP 新建的干净项目污染掉。
   */
  private backfillSampleData(): void {
    const done = this.db.prepare("SELECT 1 FROM db_meta WHERE key = 'sample_backfill_done'").get()
    if (done) return
    const rows = this.db
      .prepare('SELECT id FROM db_projects p WHERE NOT EXISTS (SELECT 1 FROM db_requirements r WHERE r.projectId = p.id)')
      .all() as Array<{ id: string }>
    const now = new Date().toISOString()
    for (const row of rows) this.seedSampleData(row.id, now)
    if (rows.length > 0) console.log(`[db] 已为 ${rows.length} 个存量项目补充示例数据`)
    this.db.prepare("INSERT INTO db_meta (key, value) VALUES ('sample_backfill_done', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(now)
  }

  private mapProject(row: Record<string, string | null>): Project {
    let types: Project['types']
    if (row.types) {
      try { types = JSON.parse(row.types) as Project['types'] } catch { types = undefined }
    }
    let languages: Project['languages']
    if (row.languages) {
      try { languages = JSON.parse(row.languages) as Project['languages'] } catch { languages = undefined }
    }
    return {
      id: row.id as string,
      name: row.name as string,
      description: (row.description ?? '') as string,
      category: row.category ?? '',
      /* 出口换成图标 URL：data URL 有 650KB，列表每次全量返回就是 2MB */
      icon: projectIconUrl(row.id as string, (row.icon ?? undefined) as string | undefined),
      directory: (row.directory || undefined) as string | undefined,
      vaultRoot: (row.vaultRoot || undefined) as string | undefined,
      types,
      languages,
      meta: parseProjectMeta(row.meta),
      memory: (row.memory || undefined) as string | undefined,
      gitRepos: this.listProjectRepos(row.id as string),
      status: row.status as Project['status'],
      createdAt: row.createTime as string,
      updatedAt: row.updateTime as string,
    }
  }

  listProjects(): Project[] {
    const rows = this.db
      .prepare('SELECT id, name, description, category, icon, directory, vaultRoot, types, languages, meta, memory, status, createTime, updateTime FROM db_projects ORDER BY updateTime DESC')
      .all() as Array<Record<string, string | null>>
    return rows.map((row) => this.mapProject(row))
  }

  projectIconData(id: string): string | undefined {
    const row = this.db.prepare('SELECT icon FROM db_projects WHERE id = ?').get(id) as { icon?: string | null } | undefined
    return row?.icon || undefined
  }

  importProject(input: ProjectImportInput): Project {
    if (input.id && this.getProject(input.id)) throw new Error('该 project.json 的 id 已被另一个项目占用，无法沿用')
    const { id, ...draft } = input
    return this.createProject(draft, { seedSampleData: false }, id)
  }

  createProject(input: ProjectInput, options?: CreateProjectOptions, forcedId?: string): Project {
    this.assertDirectoryFree(input.directory)
    const now = new Date().toISOString()
    const project: Project = {
      id: forcedId ?? randomUUID(),
      name: input.name ?? '',
      description: input.description ?? '',
      category: input.category?.trim() ?? '',
      icon: input.icon,
      directory: input.directory,
      types: input.types,
      languages: input.languages,
      meta: cleanProjectMeta(input.meta),
      memory: cleanProjectMemory(input.memory),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    this.db
      .prepare('INSERT INTO db_projects (id, name, description, category, icon, directory, types, languages, meta, memory, status, createTime, updateTime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        project.id, project.name, project.description, project.category, project.icon ?? null,
        project.directory ?? null, project.types ? JSON.stringify(project.types) : null,
        project.languages ? JSON.stringify(project.languages) : null,
        serializeProjectMeta(project.meta), project.memory ?? null, project.status, now, now,
      )
    if (options?.seedSampleData !== false) this.seedSampleData(project.id, now, options?.sampleLocale)
    /* 新建时带了仓库列表（开发配置 tab 里选的）则一并写入 */
    if (input.gitRepos !== undefined && input.gitRepos.length > 0) this.setProjectRepos(project.id, input.gitRepos)
    return toWireProject(project)
  }

  updateProject(id: string, input: ProjectInput): Project | null {
    if (typeof input.directory === 'string' && input.directory) {
      this.assertDirectoryFree(input.directory, id)
    }
    const now = new Date().toISOString()
    /* meta 用 CASE 而不是 COALESCE：传 {} 要清成 NULL，与「没传」区分开 */
    this.db
      .prepare(`UPDATE db_projects SET name = COALESCE(?, name), description = COALESCE(?, description), category = COALESCE(?, category), icon = COALESCE(?, icon), directory = COALESCE(?, directory), types = COALESCE(?, types), languages = COALESCE(?, languages),
        meta = CASE WHEN ? THEN ? ELSE meta END,
        memory = CASE WHEN ? THEN ? ELSE memory END,
        updateTime = ? WHERE id = ?`)
      .run(
        input.name ?? null, input.description ?? null, input.category?.trim() ?? null, input.icon ?? null,
        input.directory ?? null, input.types ? JSON.stringify(input.types) : null, input.languages ? JSON.stringify(input.languages) : null,
        input.meta !== undefined ? 1 : 0, input.meta !== undefined ? serializeProjectMeta(input.meta) : null,
        input.memory !== undefined ? 1 : 0, input.memory !== undefined ? cleanProjectMemory(input.memory) ?? null : null,
        now, id,
      )
    /* 多仓整组替换：传了才动（与 meta 同语义），不传保持原列表 */
    if (input.gitRepos !== undefined) this.setProjectRepos(id, input.gitRepos)
    return this.getProject(id)
  }

  updateProjectPath(id: string, directory: string, vaultRoot: string | null): Project | null {
    this.assertDirectoryFree(directory, id)
    this.db.prepare('UPDATE db_projects SET directory = ?, vaultRoot = ?, updateTime = ? WHERE id = ?')
      .run(directory, vaultRoot, new Date().toISOString(), id)
    return this.getProject(id)
  }

  deleteProject(id: string): void {
    // 灵感是全局资产：项目删除后保留，退回未关联状态
    this.db.prepare("UPDATE db_inspirations SET projectId = '' WHERE projectId = ?").run(id)
    for (const table of ['db_requirements', 'db_bugs', 'db_version_builds', 'db_version_copy', 'db_versions', 'db_vault_permissions']) {
      this.db.prepare(`DELETE FROM ${table} WHERE projectId = ?`).run(id)
    }
    this.db.prepare('DELETE FROM db_projects WHERE id = ?').run(id)
  }

  /** 新项目写入一组示例数据，便于立即查看各模块的展示效果 */
  private seedSampleData(projectId: string, now: string, locale?: Locale): void {
    /** 本次项目及空池灵感使用同一份文案；省略语言的历史补例继续生成中文。 */
    const copy = projectSampleCopy(locale)
    const reqStmt = this.db.prepare(
      'INSERT INTO db_requirements (id, projectId, title, source, description, priority, status, versionId, createTime, updateTime) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)',
    )
    const sampleReqs: Array<[string, string, string, string]> = [
      [...copy.requirements[0], '高'],
      [...copy.requirements[1], '中'],
      [...copy.requirements[2], '低'],
    ]
    for (const [title, source, description, priority] of sampleReqs) {
      reqStmt.run(randomUUID(), projectId, title, source, description, priority, 'planned', now, now)
    }

    const bugStmt = this.db.prepare(
      'INSERT INTO db_bugs (id, projectId, title, source, description, severity, status, versionId, createTime, updateTime) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)',
    )
    const sampleBugs: Array<[string, string, string, string]> = [
      [...copy.bugs[0], '中'],
      [...copy.bugs[1], '低'],
    ]
    for (const [title, source, description, severity] of sampleBugs) {
      bugStmt.run(randomUUID(), projectId, title, source, description, severity, 'in_progress', now, now)
    }

    const verStmt = this.db.prepare(
      'INSERT INTO db_versions (id, projectId, version, status, plannedAt, releaseAt, notes, createTime, updateTime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
    const v1Id = randomUUID()
    verStmt.run(v1Id, projectId, '0.1.0', 'released', null, weekAgo, copy.releasedNotes, weekAgo, weekAgo)
    this.db.prepare(
      `INSERT INTO db_version_builds
        (id, projectId, versionId, kind, buildNumber, downloadUrl, releasedAt, createTime, updateTime)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(randomUUID(), projectId, v1Id, 'internal', 1, null, weekAgo, weekAgo, weekAgo)

    // 灵感是全局池：仅当全库还没有任何灵感时补一条示例（一次性）
    const hasInspiration = (this.db.prepare('SELECT 1 FROM db_inspirations LIMIT 1').get()) != null
    if (!hasInspiration) {
      this.db.prepare(
        'INSERT INTO db_inspirations (id, projectId, content, source, status, tags, requirementId, createTime, updateTime) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)',
      ).run(
        randomUUID(), '',
        copy.inspirationContent,
        copy.inspirationSource, 'storage', JSON.stringify(copy.inspirationTags), now, now,
      )
    }
  }

  mutateAttachments(kind: AttachmentOwnerKind, projectId: string, id: string, mutate: AttachmentMutation): TaskAttachment[] | null {
    const table = attachmentTables[kind]
    return this.db.transaction(() => {
      if (projectId && !this.getProject(projectId)) return null
      const row = this.db.prepare(`SELECT attachments FROM ${table} WHERE projectId = ? AND id = ?`)
        .get(projectId, id) as { attachments: unknown } | undefined
      if (!row) return null
      const next = mutate(parseAttachments(row.attachments) ?? [])
      this.db.prepare(`UPDATE ${table} SET attachments = ?, updateTime = ? WHERE projectId = ? AND id = ?`)
        .run(jsonOrNull(next), new Date().toISOString(), projectId, id)
      return next
    }).immediate()
  }

  /** 项目摘要只需状态与数量；每类任务分组一次，不读正文、不对列表排序。 */
  taskStatusCounts(projectId: string, kind: TaskKind): TaskStatusCount[] {
    const table = kind === 'requirements' ? 'db_requirements' : 'db_bugs'
    return this.db.prepare(`SELECT status, COUNT(*) AS count FROM ${table} WHERE projectId = ? GROUP BY status`)
      .all(projectId) as TaskStatusCount[]
  }

  /** 任务清单分页：排序 / 筛选 / 分页 / 筛选项都在数据层，语义与 shared/task-page.ts 对齐 */
  pageTasks(projectId: string, query: TaskPageQuery): TaskPageResult {
    const table = query.kind === 'requirements' ? 'db_requirements' : 'db_bugs'
    const versionClause = query.kind === 'bugs'
      ? '(t.version = @version OR t.fixVersion = @version)'
      : 't.version = @version'
    const timeColumn = query.sortKey === 'created'
      ? 't.createTime'
      : "COALESCE(NULLIF(t.updateTime, ''), t.createTime)"
    const conditions = [
      't.projectId = @projectId',
      "(@keyword = '' OR instr(lower(t.title), @keyword) > 0)",
      "(@status = '' OR t.status = @status)",
      "(@version = '' OR " + versionClause + ')',
      "(@category = '' OR t.category = @category)",
      "(@tag = '' OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(t.tags) THEN t.tags ELSE '[]' END) j WHERE j.value = @tag))",
      "(@inspiration = '' OR (@inspiration = 'linked' AND EXISTS (SELECT 1 FROM db_inspirations i WHERE i.requirementId = t.id))" +
        " OR (@inspiration = 'unlinked' AND NOT EXISTS (SELECT 1 FROM db_inspirations i WHERE i.requirementId = t.id)))",
    ].join(' AND ')
    /* 方向直接拼进 SQL：CASE 表达式会让 ORDER BY 变成不透明表达式，索引和计划优化都用不上 */
    const descending = query.sortDir === 'desc'
    const orderBy = query.sortKey === 'priority'
      /* 档位 0=P0：降序（P0 优先）就是档位升序 */
      ? `t.priorityRank ${descending ? 'ASC' : 'DESC'}`
      : `${timeColumn} ${descending ? 'DESC' : 'ASC'}`
    const params = {
      projectId,
      keyword: (query.search ?? '').trim().toLowerCase(),
      status: query.status || '',
      version: query.version || '',
      category: query.category || '',
      tag: query.tag || '',
      inspiration: query.inspiration || '',
      limit: Math.max(0, Math.floor(query.limit) || 0),
      offset: Math.max(0, Math.floor(query.offset) || 0),
    }
    /* 窗口函数顺手把总数带回来：省掉一次全表 COUNT（分页越界时行数为 0，再补一次计数） */
    const pageRows = this.db.prepare(`SELECT t.id, COUNT(*) OVER () AS total FROM ${table} t WHERE ${conditions}
      ORDER BY ${orderBy}, t.updateTime DESC, t.id ASC LIMIT @limit OFFSET @offset`).all(params) as Array<{ id: string; total: number }>
    const total = pageRows.length > 0
      ? pageRows[0].total
      : (this.db.prepare(`SELECT COUNT(*) AS total FROM ${table} t WHERE ${conditions}`).get(params) as { total: number }).total
    const rows = this.taskRowsByIds(query.kind, pageRows.map((row) => row.id))
    return { rows, total }
  }

  /** 按 id 批量取任务（保持传入顺序），复用与列表一致的字段映射 */
  private taskRowsByIds(kind: TaskKind, ids: string[]): TaskPageRow[] {
    if (ids.length === 0) return []
    const table = kind === 'requirements' ? 'db_requirements' : 'db_bugs'
    const rows = this.db.prepare(`SELECT * FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as Array<Record<string, unknown>>
    const mapped: TaskPageRow[] = rows.map((row) => ({
      ...(row as unknown as TaskPageRow),
      tags: parseArray(row.tags),
      projectTypes: parseArray(row.projectTypes),
      attachments: parseAttachments(row.attachments),
    }))
    const byId = new Map(mapped.map((row) => [row.id, row]))
    return ids.flatMap((id) => {
      const row = byId.get(id)
      return row ? [row] : []
    })
  }

  /** 筛选项：标签 / 版本 / 分类（去重排序） */
  taskFilterOptions(kind: TaskKind, projectId: string): TaskFilterOptions {
    const table = kind === 'requirements' ? 'db_requirements' : 'db_bugs'
    const rows = this.db.prepare(`SELECT tags, version, category${kind === 'bugs' ? ', fixVersion' : ''} FROM ${table} WHERE projectId = ?`)
      .all(projectId) as Array<Record<string, unknown>>
    const tags = new Set<string>()
    const versions = new Set<string>()
    const categories = new Set<string>()
    for (const row of rows) {
      for (const tag of parseArray(row.tags) ?? []) if (tag) tags.add(tag)
      if (row.version) versions.add(String(row.version))
      if (row.fixVersion) versions.add(String(row.fixVersion))
      if (row.category) categories.add(String(row.category))
    }
    return { tags: [...tags].sort(), versions: [...versions].sort(), categories: [...categories].sort() }
  }

  listRequirements(projectId: string): Requirement[] {
    const rows = this.db.prepare('SELECT * FROM db_requirements WHERE projectId = ? ORDER BY updateTime DESC').all(projectId) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      ...(row as unknown as Requirement),
      tags: parseArray(row.tags),
      projectTypes: parseArray(row.projectTypes),
      attachments: parseAttachments(row.attachments),
    }))
  }

  /** 版本容器版本号文本（快照用） */
  private containerVersionText(versionId: string | null | undefined): string | null {
    if (!versionId) return null
    const row = this.db.prepare('SELECT version FROM db_versions WHERE id = ?').get(versionId) as { version: string } | undefined
    return row?.version ?? null
  }

  withTaskWrite<T>(callback: () => T): T {
    return this.db.transaction(callback).immediate()
  }

  /** 只按主键取目标行；保留数据库原始列供指纹比对，不解析全项目的附件或标签。 */
  taskBatchRows(projectId: string, ids: string[]): TaskBatchRow[] {
    if (!ids.length) return []
    const slots = ids.map(() => '?').join(',')
    return ['db_requirements', 'db_bugs'].flatMap(table => this.db.prepare(
      `SELECT * FROM ${table} WHERE projectId = ? AND id IN (${slots})`,
    ).all(projectId, ...ids) as TaskBatchRow[])
  }

  /** 与提交前的快照复核共用写事务。列名来自固定映射，缺一条就抛错回滚。 */
  applyTaskBatch(projectId: string, changes: TaskBatchChange[]): void {
    const now = new Date().toISOString()
    for (const { id, kind, fields } of changes) {
      const table = kind === 'requirements' ? 'db_requirements' : 'db_bugs'
      const rankField = kind === 'requirements' ? 'priority' : 'severity'
      const result = this.db.prepare(`UPDATE ${table} SET status = COALESCE(?, status),
        category = COALESCE(?, category), ${rankField} = COALESCE(?, ${rankField}), updateTime = ?
        WHERE projectId = ? AND id = ?`).run(fields.status ?? null, fields.category ?? null,
          fields[rankField] ?? null, now, projectId, id)
      if (result.changes !== 1) throw new Error('批量维护的任务已变更')
      if (fields[rankField] !== undefined) this.refreshPriorityRank(table, id)
    }
  }

  createRequirement(projectId: string, input: RequirementInput): Requirement {
    const now = new Date().toISOString()
    const id = randomUUID()
    const snapshot = this.containerVersionText(input.versionId)
    this.db.prepare(`INSERT INTO db_requirements
      (id, projectId, title, source, contact, description, priority, status, versionId, buildId, version, category, tags, projectTypes, acceptance, attachments, createTime, updateTime)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, projectId, input.title, input.source ?? null, input.contact ?? null, input.description ?? null,
      input.priority ?? 'P2', input.status ?? 'inbox', input.versionId ?? null, input.buildId ?? null, snapshot,
      input.category ?? null,
      jsonOrNull(input.tags), jsonOrNull(input.projectTypes),
      input.acceptance ?? null, jsonOrNull(input.attachments), now, now,
    )
    this.refreshPriorityRank('db_requirements', id)
    return this.listRequirements(projectId).find((item) => item.id === id) as Requirement
  }

  updateRequirement(id: string, input: RequirementInput): Requirement | null {
    const now = new Date().toISOString()
    const snapshot = this.containerVersionText(input.versionId)
    this.db.prepare(`UPDATE db_requirements SET
      title = ?, source = ?, contact = ?, description = ?, priority = ?, status = ?, versionId = ?,
      buildId = CASE WHEN ? THEN ? WHEN versionId IS ? THEN buildId ELSE NULL END, version = ?, category = ?,
      tags = ?, projectTypes = ?, acceptance = ?, attachments = ?, updateTime = ?
      WHERE id = ?`).run(
      input.title, input.source ?? null, input.contact ?? null, input.description ?? null,
      input.priority ?? 'P2', input.status ?? 'inbox', input.versionId ?? null,
      input.buildId !== undefined ? 1 : 0, input.buildId ?? null, input.versionId ?? null, snapshot,
      input.category ?? null,
      jsonOrNull(input.tags), jsonOrNull(input.projectTypes),
      input.acceptance ?? null, jsonOrNull(input.attachments), now, id,
    )
    this.refreshPriorityRank('db_requirements', id)
    const row = this.db.prepare('SELECT projectId FROM db_requirements WHERE id = ?').get(id) as { projectId: string } | undefined
    return row ? this.listRequirements(row.projectId).find((item) => item.id === id) ?? null : null
  }

  deleteRequirement(id: string): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE db_inspirations SET requirementId = NULL, updateTime = ? WHERE requirementId = ?')
        .run(new Date().toISOString(), id)
      this.db.prepare('DELETE FROM db_requirements WHERE id = ?').run(id)
    })()
  }

  /* ── 灵感：全局想法收集池（projectId 空串 = 未关联项目） ── */

  listInspirations(projectId?: string, paging?: { limit?: number; offset?: number }): Inspiration[] {
    const limit = paging?.limit ?? -1
    const offset = paging?.offset ?? 0
    const rows = projectId
      ? (this.db.prepare('SELECT * FROM db_inspirations WHERE projectId = ? ORDER BY updateTime DESC LIMIT ? OFFSET ?').all(projectId, limit, offset) as Array<Record<string, unknown>>)
      : (this.db.prepare('SELECT * FROM db_inspirations ORDER BY updateTime DESC LIMIT ? OFFSET ?').all(limit, offset) as Array<Record<string, unknown>>)
    return rows.map((row) => ({
      ...(row as unknown as Inspiration),
      tags: parseArray(row.tags),
      attachments: parseAttachments(row.attachments),
      createdAt: (row.createTime as string) ?? '',
      updatedAt: (row.updateTime as string) ?? '',
    }))
  }

  createInspiration(input: InspirationInput): Inspiration {
    const now = new Date().toISOString()
    const id = randomUUID()
    this.db.prepare(
      `INSERT INTO db_inspirations (id, projectId, content, source, status, tags, attachments, requirementId, icon, createTime, updateTime)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, input.projectId ?? '', input.content ?? null, input.source ?? null,
      input.status ?? 'storage', jsonOrNull(input.tags), jsonOrNull(input.attachments), input.requirementId ?? null,
      input.icon ?? null, input.occurredAt ?? now, input.occurredAt ?? now,
    )
    return this.listInspirations().find((item) => item.id === id) as Inspiration
  }

  updateInspiration(id: string, input: InspirationInput): Inspiration | null {
    const now = new Date().toISOString()
    this.db.prepare(
      `UPDATE db_inspirations SET
        content = ?, source = ?, status = ?, tags = ?, projectId = ?, attachments = ?, requirementId = ?, icon = ?, updateTime = ?
       WHERE id = ?`,
    ).run(
      input.content ?? null, input.source ?? null,
      input.status ?? 'storage', jsonOrNull(input.tags), input.projectId ?? '', jsonOrNull(input.attachments), input.requirementId ?? null,
      input.icon ?? null, now, id,
    )
    return this.listInspirations().find((item) => item.id === id) ?? null
  }

  deleteInspiration(id: string): void {
    this.db.prepare('DELETE FROM db_inspirations WHERE id = ?').run(id)
  }

  /** 素材元数据行 → Wire 对象（tags JSON 拆数组，驼峰时间字段） */
  private mapMaterial(row: Record<string, unknown>): Material {
    return {
      ...(row as unknown as Material),
      tags: parseArray(row.tags) ?? [],
      createdAt: (row.createTime as string) ?? '',
      updatedAt: (row.updateTime as string) ?? '',
    }
  }

  listMaterialFolders(projectId: string): Array<{ id: string; name: string; parentId: string | null; createdAt: string; count: number; coverMediaId: string | null }> {
    const rows = this.db
      .prepare('SELECT id, name, parentId, createTime FROM db_material_folders WHERE projectId = ? ORDER BY createTime')
      .all(projectId) as Array<{ id: string; name: string; parentId: string | null; createTime: string }>
    /* 每夹计数与封面（最新一张图）在数据层聚合，避免渲染层查全量 */
    const stats = this.db.prepare(`
      SELECT folderId, COUNT(*) AS count,
        MAX(CASE WHEN kind = 'image' THEN id END) AS coverMediaId
      FROM db_materials WHERE projectId = ? AND folderId IS NOT NULL GROUP BY folderId
    `).all(projectId) as Array<{ folderId: string; count: number; coverMediaId: string | null }>
    const byFolder = new Map(stats.map((s) => [s.folderId, s]))
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      parentId: row.parentId,
      createdAt: row.createTime,
      count: byFolder.get(row.id)?.count ?? 0,
      coverMediaId: byFolder.get(row.id)?.coverMediaId ?? null,
    }))
  }

  createMaterialFolder(projectId: string, name: string, parentId?: string | null): { id: string; name: string } {
    const row = { id: randomUUID(), projectId, name: name.trim(), parentId: parentId ?? null, createTime: new Date().toISOString() }
    this.db.prepare('INSERT INTO db_material_folders (id, projectId, name, parentId, createTime) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.projectId, row.name, row.parentId, row.createTime)
    return { id: row.id, name: row.name }
  }

  renameMaterialFolder(id: string, name: string): boolean {
    const result = this.db.prepare('UPDATE db_material_folders SET name = ? WHERE id = ?').run(name.trim(), id) as { changes: number }
    return result.changes > 0
  }

  deleteMaterialFolder(id: string): void {
    /* 文件夹删除后其下素材退回未分组（文件本体不动） */
    this.db.transaction(() => {
      this.db.prepare('UPDATE db_materials SET folderId = NULL WHERE folderId = ?').run(id)
      this.db.prepare('DELETE FROM db_material_folders WHERE id = ?').run(id)
    })()
  }

  listMaterials(projectId: string, query?: { tag?: string; kind?: MaterialKind; query?: string; folderId?: string | null }): Material[] {
    const rows = this.db
      .prepare('SELECT * FROM db_materials WHERE projectId = ? ORDER BY updateTime DESC')
      .all(projectId) as Array<Record<string, unknown>>
    let items = rows.map((row) => this.mapMaterial(row))
    /* folderId: undefined = 全部；null = 仅未分组；字符串 = 指定文件夹 */
    if (query && 'folderId' in query) items = items.filter((item) => (item.folderId ?? null) === query.folderId!)
    if (query?.tag) items = items.filter((item) => item.tags.includes(query.tag!))
    if (query?.kind) items = items.filter((item) => item.kind === query.kind)
    if (query?.query) {
      const kw = query.query.toLowerCase()
      items = items.filter((item) =>
        item.name.toLowerCase().includes(kw) || (item.note ?? '').toLowerCase().includes(kw)
        || item.tags.some((tag) => tag.toLowerCase().includes(kw)))
    }
    return items
  }

  listMaterialTags(projectId: string): Array<{ tag: string; count: number }> {
    const counts = new Map<string, number>()
    for (const item of this.listMaterials(projectId)) {
      for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'))
  }

  createMaterial(input: MaterialInput): Material {
    const now = new Date().toISOString()
    const id = randomUUID()
    this.db.prepare(
      `INSERT INTO db_materials (id, projectId, folderId, relPath, name, kind, size, mtimeMs, note, tags, rating, status, source, createTime, updateTime)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, input.projectId, input.folderId ?? null, input.relPath, input.name,
      input.kind ?? 'other', input.size ?? 0, input.mtimeMs ?? null,
      input.note ?? null, jsonOrNull(input.tags ?? []), input.rating ?? null, input.status ?? MATERIAL_STATUS_DEFAULT,
      input.source ?? 'manual', now, now,
    )
    const row = this.db.prepare('SELECT * FROM db_materials WHERE id = ?').get(id) as Record<string, unknown>
    return this.mapMaterial(row)
  }

  getMaterial(id: string): Material | null {
    const row = this.db.prepare('SELECT * FROM db_materials WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? this.mapMaterial(row) : null
  }

  updateMaterial(id: string, input: Partial<Pick<MaterialInput, 'tags' | 'note' | 'rating' | 'status' | 'folderId'>>): Material | null {
    const existing = this.db.prepare('SELECT * FROM db_materials WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!existing) return null
    this.db.prepare('UPDATE db_materials SET note = ?, tags = ?, rating = ?, status = ?, folderId = ?, updateTime = ? WHERE id = ?').run(
      input.note ?? (existing.note as string | null),
      jsonOrNull(input.tags ?? parseArray(existing.tags) ?? []),
      input.rating ?? (existing.rating as number | null),
      input.status !== undefined ? input.status : (existing.status as string | null),
      input.folderId !== undefined ? input.folderId : (existing.folderId as string | null),
      new Date().toISOString(), id,
    )
    const row = this.db.prepare('SELECT * FROM db_materials WHERE id = ?').get(id) as Record<string, unknown>
    return this.mapMaterial(row)
  }

  deleteMaterial(id: string): void {
    this.db.prepare('DELETE FROM db_materials WHERE id = ?').run(id)
  }

  listBugs(projectId: string): Bug[] {
    const rows = this.db.prepare('SELECT * FROM db_bugs WHERE projectId = ? ORDER BY updateTime DESC').all(projectId) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      ...(row as unknown as Bug),
      tags: parseArray(row.tags),
      projectTypes: parseArray(row.projectTypes),
      attachments: parseAttachments(row.attachments),
    }))
  }

  createBug(projectId: string, input: BugInput): Bug {
    const now = new Date().toISOString()
    const id = randomUUID()
    const snapshot = this.containerVersionText(input.versionId)
    this.db.prepare(`INSERT INTO db_bugs
      (id, projectId, title, source, contact, description, severity, status, versionId, buildId, version, category, tags, fixVersion,
       reproRate, environment, reproSteps, expected, actual, closeReason, acceptance, projectTypes, attachments, createTime, updateTime)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, projectId, input.title, input.source ?? null, input.contact ?? null, input.description ?? null,
      input.severity ?? 'major', input.status ?? 'open', input.versionId ?? null, input.buildId ?? null, snapshot,
      input.category ?? null, jsonOrNull(input.tags), input.fixVersion ?? null,
      input.reproRate ?? null, input.environment ?? null, input.reproSteps ?? null,
      input.expected ?? null, input.actual ?? null, input.closeReason ?? null, input.acceptance ?? null,
      jsonOrNull(input.projectTypes), jsonOrNull(input.attachments), now, now,
    )
    this.refreshPriorityRank('db_bugs', id)
    return this.listBugs(projectId).find((item) => item.id === id) as Bug
  }

  updateBug(id: string, input: BugInput): Bug | null {
    const now = new Date().toISOString()
    const snapshot = this.containerVersionText(input.versionId)
    this.db.prepare(`UPDATE db_bugs SET
      title = ?, source = ?, contact = ?, description = ?, severity = ?, status = ?, versionId = ?,
      buildId = CASE WHEN ? THEN ? WHEN versionId IS ? THEN buildId ELSE NULL END, version = ?, category = ?, tags = ?, fixVersion = ?,
      reproRate = ?, environment = ?, reproSteps = ?,
      expected = ?, actual = ?, closeReason = ?, acceptance = ?, projectTypes = ?, attachments = ?, updateTime = ?
      WHERE id = ?`).run(
      input.title, input.source ?? null, input.contact ?? null, input.description ?? null,
      input.severity ?? 'major', input.status ?? 'open', input.versionId ?? null,
      input.buildId !== undefined ? 1 : 0, input.buildId ?? null, input.versionId ?? null, snapshot,
      input.category ?? null, jsonOrNull(input.tags), input.fixVersion ?? null,
      input.reproRate ?? null, input.environment ?? null, input.reproSteps ?? null,
      input.expected ?? null, input.actual ?? null, input.closeReason ?? null, input.acceptance ?? null,
      jsonOrNull(input.projectTypes), jsonOrNull(input.attachments), now, id,
    )
    this.refreshPriorityRank('db_bugs', id)
    const row = this.db.prepare('SELECT projectId FROM db_bugs WHERE id = ?').get(id) as { projectId: string } | undefined
    return row ? this.listBugs(row.projectId).find((item) => item.id === id) ?? null : null
  }

  deleteBug(id: string): void {
    this.db.prepare('DELETE FROM db_bugs WHERE id = ?').run(id)
  }

  /* ── 版本迭代：两层模型（容器 + 发布记录） ── */

  /** 发布记录行 → 模型：Build 号统一为字符串，时间列映射到 createdAt/updatedAt */
  private mapVersionBuild(row: Record<string, unknown>): VersionBuild {
    return {
      ...(row as unknown as VersionBuild),
      channelType: (row.channelType as string | null) ?? undefined,
      deviceTypes: parseDeviceTypes(row.deviceType),
      buildNumber: String(row.buildNumber),
      createdAt: (row.createTime as string) ?? (row.createdAt as string) ?? '',
      updatedAt: (row.updateTime as string) ?? (row.updatedAt as string) ?? '',
    }
  }

  /**
   * 版本列表固定按版本号排序（主/次/修订逐段比较，越大越靠前），
   * 同版本号再按创建时间倒序；不再有可编辑的排序位次。
   */
  /** 版本容器（内嵌发布记录与统计）；传 ids 时只取这些容器，供分页只加载当前页的对象 */
  private versionContainers(projectId: string, ids?: string[]): ReleaseVersionWithBuilds[] {
    const idList = ids && ids.length > 0 ? ids : undefined
    const idFilter = idList ? ` AND v.id IN (${idList.map(() => '?').join(',')})` : ''
    const rows = this.db
      .prepare(`SELECT v.*,
          (SELECT COUNT(*) FROM db_requirements r WHERE r.versionId = v.id AND r.projectId = v.projectId) AS requirementCount,
          (SELECT COUNT(*) FROM db_bugs b WHERE b.versionId = v.id AND b.projectId = v.projectId) AS bugCount
        FROM db_versions v WHERE v.projectId = ?${idFilter}`)
      .all(projectId, ...(idList ?? [])) as Array<Record<string, unknown>>
    const ordered = [...rows].sort((a, b) => (
      compareVersionNumbers(String(b.version ?? ''), String(a.version ?? ''))
      || String(b.createTime ?? '').localeCompare(String(a.createTime ?? ''))
    ))
    const buildFilter = idList ? ` AND versionId IN (${idList.map(() => '?').join(',')})` : ''
    const buildRows = this.db
      .prepare(`SELECT * FROM db_version_builds WHERE projectId = ?${buildFilter} ORDER BY createTime DESC, rowid DESC`)
      .all(projectId, ...(idList ?? [])) as Array<Record<string, unknown>>
    // 列名 createTime/updateTime → 模型字段 createdAt/updatedAt（显式映射，不做盲转型）
    const builds: VersionBuild[] = buildRows.map((row) => this.mapVersionBuild(row))
    return ordered.map((row) => ({
      ...(row as unknown as ReleaseVersionWithBuilds),
      channelType: (row.channelType as string | null) ?? undefined,
      deviceTypes: parseDeviceTypes(row.deviceType),
      createdAt: (row.createTime as string) ?? (row.createdAt as string) ?? '',
      updatedAt: (row.updateTime as string) ?? (row.updatedAt as string) ?? '',
      builds: builds.filter((build) => build.versionId === row.id).map((build) => inheritBuildMetadata(build, {
        channelType: (row.channelType as string | null) ?? undefined,
        deviceTypes: parseDeviceTypes(row.deviceType),
      })),
    }))
  }

  listVersions(projectId: string): ReleaseVersionWithBuilds[] {
    return this.versionContainers(projectId)
  }

  /**
   * 版本列表分页（B 方案：版本行 + 测试包子行拍平后统一排序、统一分页）。
   *
   * 排序和筛选全部在 SQL 里完成，语义与 shared/version-page.ts 的纯函数逐条对齐：
   * 版本号用 version_sort()（零填充键），空值永远沉底，同值按创建时间倒序，
   * 再用 rowOrder（版本行 0 / 子行 1）保证父子相邻、可跨页。
   */
  pageVersions(projectId: string, query: VersionPageQuery): VersionPageResult {
    const keyword = (query.search ?? '').trim().toLowerCase()
    const params = {
      projectId,
      tab: query.tab,
      sortKey: query.sortKey,
      sortDir: query.sortDir,
      type: query.type ?? '',
      keyword: keyword || null,
      requirementId: query.requirementId || null,
      bugId: query.bugId || null,
      device: query.device || null,
      channel: query.channel || null,
      limit: Math.max(0, Math.floor(query.limit) || 0),
      offset: Math.max(0, Math.floor(query.offset) || 0),
    }
    const tabMatch = `(@tab = 'all'
      OR (@tab = 'open' AND rowStatus IN ('planning', 'developing', 'testing'))
      OR (@tab = 'released' AND rowStatus = 'released')
      OR (@tab = 'deprecated' AND rowStatus = 'deprecated'))`
    /* 子行搜索文本，与 shared/version-page.ts 的 buildSearchText 同构 */
    const buildSearch = (alias: string) => `lower('v' || ${alias}.version || '-' || b.buildNumber || ' ' || COALESCE(b.notes, '') || ' ' ||
      CASE b.kind WHEN 'internal' THEN '内测' WHEN 'beta' THEN '公测' ELSE '正式' END || ' ' || COALESCE(b.downloadUrl, ''))`
    const base = `
      WITH scoped AS (
        SELECT v.id, v.version, v.status, v.notes, v.channelType, v.deviceType, v.createTime,
          (SELECT COUNT(*) FROM db_requirements r WHERE r.versionId = v.id AND r.projectId = v.projectId) AS requirementCount,
          (SELECT COUNT(*) FROM db_bugs b WHERE b.versionId = v.id AND b.projectId = v.projectId) AS bugCount,
          COALESCE((
            SELECT b.releasedAt FROM db_version_builds b
            WHERE b.versionId = v.id AND b.kind = 'production' AND COALESCE(b.releasedAt, '') <> ''
            ORDER BY b.createTime DESC, b.rowid DESC LIMIT 1
          ), v.releaseAt, '') AS releaseIso,
          lower('v' || v.version || ' ' || COALESCE(v.notes, '')) AS searchText
        FROM db_versions v
        WHERE v.projectId = @projectId
          AND (@requirementId IS NULL OR v.id = (
            SELECT COALESCE(r.versionId, (SELECT vb.versionId FROM db_version_builds vb WHERE vb.id = r.buildId))
            FROM db_requirements r WHERE r.id = @requirementId))
          AND (@bugId IS NULL OR v.id = (
            SELECT COALESCE(bg.versionId, (SELECT vb.versionId FROM db_version_builds vb WHERE vb.id = bg.buildId))
            FROM db_bugs bg WHERE bg.id = @bugId))
          AND (@type = '' OR @type = 'formal'
            OR (@type = 'internal' AND EXISTS (SELECT 1 FROM db_version_builds b WHERE b.versionId = v.id AND b.kind = 'internal'))
            OR (@type = 'beta' AND EXISTS (SELECT 1 FROM db_version_builds b WHERE b.versionId = v.id AND b.kind = 'beta')))
          AND (@channel IS NULL
            OR v.channelType = @channel
            OR EXISTS (SELECT 1 FROM db_version_builds b WHERE b.versionId = v.id AND b.kind <> 'internal' AND b.channelType = @channel))
          AND (@device IS NULL
            OR (@device = '__empty__'
              AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(v.deviceType) THEN v.deviceType ELSE '[]' END))
              AND NOT EXISTS (
                SELECT 1 FROM db_version_builds b,
                  json_each(CASE WHEN json_valid(b.deviceType) THEN b.deviceType ELSE '[]' END) j
                WHERE b.versionId = v.id AND b.kind <> 'internal'))
            OR (@device <> '__empty__'
              AND (EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(v.deviceType) THEN v.deviceType ELSE '[]' END) jv WHERE jv.value = @device)
                OR EXISTS (
                  SELECT 1 FROM db_version_builds b,
                    json_each(CASE WHEN json_valid(b.deviceType) THEN b.deviceType ELSE '[]' END) j
                  WHERE b.versionId = v.id AND b.kind <> 'internal' AND j.value = @device))))
          AND (@keyword IS NULL
            OR instr(searchText, @keyword) > 0
            OR EXISTS (
              SELECT 1 FROM db_version_builds b
              WHERE b.versionId = v.id AND b.kind <> 'production'
                AND (@type = '' OR (@type = 'internal' AND b.kind = 'internal') OR (@type = 'beta' AND b.kind = 'beta'))
                AND (instr(searchText, @keyword) > 0 OR instr(${buildSearch('v')}, @keyword) > 0)))
      ),
      rowset AS (
        SELECT s.id AS versionId, NULL AS buildId, 0 AS rowOrder, s.status AS rowStatus,
          s.createTime AS containerCreateTime, s.createTime AS rowCreateTime, s.id AS rowId,
          version_sort(s.version) AS containerVersion,
          CASE @sortKey WHEN 'version' THEN version_sort(s.version) WHEN 'created' THEN s.createTime ELSE s.releaseIso END AS sortValue
        FROM scoped s
        UNION ALL
        SELECT s.id, b.id, 1, b.status, s.createTime, b.createTime, b.rowid,
          version_sort(s.version),
          CASE @sortKey WHEN 'version' THEN version_sort(s.version) WHEN 'created' THEN s.createTime ELSE s.releaseIso END
        FROM scoped s
        JOIN db_version_builds b ON b.versionId = s.id
        WHERE b.kind <> 'production'
          AND (@type = '' OR (@type = 'internal' AND b.kind = 'internal') OR (@type = 'beta' AND b.kind = 'beta'))
          AND (@keyword IS NULL
            OR instr(s.searchText, @keyword) > 0
            OR instr(${buildSearch('s')}, @keyword) > 0)
      )
    `
    const pageRows = this.db.prepare(`${base}
      SELECT versionId, buildId FROM rowset
      WHERE ${tabMatch}
      ORDER BY (sortValue = '') ASC,
        CASE WHEN @sortDir = 'desc' THEN sortValue END DESC,
        CASE WHEN @sortDir = 'asc' THEN sortValue END ASC,
        containerCreateTime DESC, containerVersion DESC, versionId ASC,
        rowOrder ASC, rowCreateTime DESC, rowId DESC
      LIMIT @limit OFFSET @offset`).all(params) as Array<{ versionId: string; buildId: string | null }>

    /* total 就是当前状态页的计数，不再单独跑一次 COUNT（省掉一遍 CTE） */
    const countsRow = this.db.prepare(`${base}
      SELECT COUNT(*) AS allCount,
        COALESCE(SUM(CASE WHEN rowStatus IN ('planning', 'developing', 'testing') THEN 1 ELSE 0 END), 0) AS openCount,
        COALESCE(SUM(CASE WHEN rowStatus = 'released' THEN 1 ELSE 0 END), 0) AS releasedCount,
        COALESCE(SUM(CASE WHEN rowStatus = 'deprecated' THEN 1 ELSE 0 END), 0) AS deprecatedCount
      FROM rowset`).get(params) as { allCount: number; openCount: number; releasedCount: number; deprecatedCount: number }

    const ids = [...new Set(pageRows.map((row) => row.versionId))]
    const byId = new Map((ids.length > 0 ? this.versionContainers(projectId, ids) : []).map((container) => [container.id, container]))
    const rows: VersionPageResult['rows'] = []
    for (const row of pageRows) {
      const container = byId.get(row.versionId)
      if (!container) continue
      if (!row.buildId) {
        rows.push({ key: `${container.id}::version`, kind: 'version', container })
        continue
      }
      const build = container.builds.find((item) => item.id === row.buildId)
      if (build) rows.push({ key: build.id, kind: 'build', container, build })
    }
    const counts = {
      all: countsRow.allCount,
      open: countsRow.openCount,
      released: countsRow.releasedCount,
      deprecated: countsRow.deprecatedCount,
    }
    return { rows, total: counts[(query.tab ?? 'all') as keyof typeof counts] ?? 0, counts }
  }

  /** 筛选候选项与设备列宽聚合：一次查询拿到，界面初始化不再读全量容器 */
  versionFilterOptions(projectId: string): VersionFilterOptions {
    const params = { projectId }
    const devices = this.db.prepare(`
      SELECT DISTINCT value FROM (
        SELECT j.value AS value FROM db_versions v,
          json_each(CASE WHEN json_valid(v.deviceType) THEN v.deviceType ELSE '[]' END) j
        WHERE v.projectId = @projectId
        UNION ALL
        SELECT j.value AS value FROM db_version_builds b,
          json_each(CASE WHEN json_valid(b.deviceType) THEN b.deviceType ELSE '[]' END) j
        WHERE b.projectId = @projectId AND b.kind <> 'internal'
      ) WHERE value <> '' ORDER BY value
    `).all(params) as Array<{ value: string }>
    const channels = this.db.prepare(`
      SELECT DISTINCT value FROM (
        SELECT v.channelType AS value FROM db_versions v WHERE v.projectId = @projectId
        UNION ALL
        SELECT b.channelType AS value FROM db_version_builds b
        WHERE b.projectId = @projectId AND b.kind <> 'internal'
      ) WHERE value IS NOT NULL AND value <> '' ORDER BY value
    `).all(params) as Array<{ value: string }>
    const versionRows = this.db.prepare(`
      SELECT id, version, json_array_length(CASE WHEN json_valid(deviceType) THEN deviceType ELSE '[]' END) AS deviceCount
      FROM db_versions WHERE projectId = @projectId
    `).all(params) as Array<{ id: string; version: string; deviceCount: number | null }>
    return {
      devices: devices.map((row) => row.value),
      channels: channels.map((row) => row.value),
      maxDeviceCount: versionRows.reduce((max, row) => Math.max(max, row.deviceCount ?? 0), 0),
      hasEmptyDevice: versionRows.some((row) => (row.deviceCount ?? 0) === 0),
      versions: versionRows.map((row) => ({ id: row.id, version: row.version })),
    }
  }

  getVersionContainer(id: string): ReleaseVersionWithBuilds | null {
    const row = this.db.prepare('SELECT projectId FROM db_versions WHERE id = ?').get(id) as { projectId: string } | undefined
    if (!row) return null
    return this.versionContainers(row.projectId, [id])[0] ?? null
  }

  getReleaseVersion(id: string): ReleaseVersion | null {
    const row = this.db.prepare('SELECT * FROM db_versions WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!row) return null
    return {
      ...(row as unknown as ReleaseVersion),
      channelType: (row.channelType as string | null) ?? undefined,
      deviceTypes: parseDeviceTypes(row.deviceType),
      createdAt: (row.createTime as string) ?? '',
      updatedAt: (row.updateTime as string) ?? '',
    }
  }

  private assertVersionUniqueness(projectId: string, version: string, excludeId?: string): void {
    const row = this.db
      .prepare('SELECT id FROM db_versions WHERE projectId = ? AND version = ? COLLATE NOCASE AND id <> ?')
      .get(projectId, version, excludeId ?? '') as { id: string } | undefined
    if (row) {
      /* 这句报错是 Agent 最常撞到的地方：说清「复用哪个」，别让它换个号再建一次 */
      throw new Error(`该项目已有版本 v${version}（versionId=${row.id}），直接复用它：追加说明用 update_version、关联需求与 BUG 用 link_build_items、加测试包用 add_version_build；不要换版本号新建`)
    }
  }

  createVersionContainer(projectId: string, input: VersionContainerInput): ReleaseVersion {
    const version = normalizeVersionInput(input.version)
    this.assertVersionUniqueness(projectId, version)
    const now = new Date().toISOString()
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO db_versions (id, projectId, version, status, plannedAt, releaseAt, notes, downloadUrl, channelType, deviceType, createTime, updateTime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, projectId, version, 'planning', input.plannedAt ?? null, null, input.notes?.trim() || null, input.downloadUrl ?? null, input.channelType?.trim() || null, serializeDeviceTypes(resolveVersionDeviceTypes(input.deviceTypes, undefined, this.getProject(projectId))), now, now)
    return this.getReleaseVersion(id) as ReleaseVersion
  }

  updateVersionContainer(id: string, input: Partial<VersionContainerInput> & { status?: ReleaseVersionStatus; releaseAt?: string; notes?: string; downloadUrl?: string }): ReleaseVersion | null {
    const current = this.getReleaseVersion(id)
    if (!current) return null
    const version = input.version !== undefined ? normalizeVersionInput(input.version) : current.version
    if (version !== current.version) this.assertVersionUniqueness(current.projectId, version, id)
    const now = new Date().toISOString()
    this.db
      .prepare(`UPDATE db_versions SET
        version = ?, status = ?, plannedAt = ?, releaseAt = ?, notes = ?, downloadUrl = ?, channelType = ?, deviceType = ?, updateTime = ? WHERE id = ?`)
      .run(
        version,
        input.status ?? current.status,
        input.plannedAt !== undefined ? input.plannedAt ?? null : current.plannedAt ?? null,
        resolveReleaseAt(input, current, now),
        input.notes !== undefined ? input.notes ?? null : current.notes ?? null,
        input.downloadUrl !== undefined ? input.downloadUrl ?? null : current.downloadUrl ?? null,
        input.channelType !== undefined ? input.channelType.trim() || null : current.channelType ?? null,
        serializeDeviceTypes(resolveVersionDeviceTypes(input.deviceTypes, current.deviceTypes, this.getProject(current.projectId))),
        now, id,
      )
    // 版本号变化时同步需求/BUG 的文本快照
    if (version !== current.version) {
      this.db.prepare('UPDATE db_requirements SET version = ? WHERE versionId = ?').run(version, id)
      this.db.prepare('UPDATE db_bugs SET version = ? WHERE versionId = ?').run(version, id)
    }
    return this.getReleaseVersion(id)
  }

  removeVersionContainer(id: string): void {
    this.withVersionTransaction(() => {
      for (const table of ['db_requirements', 'db_bugs']) {
        this.db.prepare(`UPDATE ${table} SET buildId = NULL, versionId = NULL, version = NULL WHERE versionId = ?`).run(id)
        this.db.prepare(`UPDATE ${table} SET buildId = NULL WHERE buildId IN (SELECT id FROM db_version_builds WHERE versionId = ?)`).run(id)
      }
      this.db.prepare('DELETE FROM db_version_builds WHERE versionId = ?').run(id)
      this.db.prepare('DELETE FROM db_version_copy WHERE versionId = ?').run(id)
      this.db.prepare('DELETE FROM db_versions WHERE id = ?').run(id)
    })
  }

  addVersionBuild(input: VersionBuildInput): VersionBuild {
    const container = this.getReleaseVersion(input.versionId)
    if (!container) throw new Error('版本不存在或已被删除')
    const now = new Date().toISOString()
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM db_version_builds WHERE versionId = ?')
      .get(container.id) as { cnt: number }
    const buildNumber = String(input.buildNumber ?? '').trim() || String((row.cnt ?? 0) + 1)
    const clash = this.db
      .prepare('SELECT id FROM db_version_builds WHERE versionId = ? AND buildNumber = ?')
      .get(container.id, buildNumber) as { id: string } | undefined
    if (clash) throw new Error(`该版本已有 Build ${buildNumber}，请改用其他序号`)
    const id = randomUUID()
    const status = input.status ?? (input.kind === 'production' ? 'released' : 'testing')
    this.db.prepare(
      `INSERT INTO db_version_builds
        (id, projectId, versionId, kind, buildNumber, downloadUrl, notes, status, releasedAt, channelType, deviceType, createTime, updateTime)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, container.projectId, container.id, input.kind, buildNumber,
      input.downloadUrl ?? null, input.notes ?? null, status, input.releasedAt ?? now,
      input.kind === 'internal' ? null : input.channelType?.trim() || null,
      input.kind === 'internal' ? null : serializeDeviceTypes(resolveVersionDeviceTypes(input.deviceTypes, undefined, this.getProject(container.projectId))),
      now, now,
    )
    // 状态自动推进：首条内测/公测 → testing；正式包 → released（releaseAt 取该包发布时间）。
    // 正式包带设备类型时补齐空缺的容器：列表/筛选/继承都以容器为准，只写在包上会显得「正式版本没选设备类型」
    if (input.kind === 'production') {
      this.db
        .prepare('UPDATE db_versions SET status = ?, releaseAt = COALESCE(releaseAt, ?), deviceType = COALESCE(NULLIF(deviceType, \'\'), ?), updateTime = ? WHERE id = ?')
        .run(
          'released',
          input.releasedAt ?? now,
          serializeDeviceTypes(resolveVersionDeviceTypes(input.deviceTypes, undefined, this.getProject(container.projectId))),
          now,
          container.id,
        )
    } else if (container.status === 'planning' || container.status === 'developing') {
      this.db.prepare('UPDATE db_versions SET status = ?, updateTime = ? WHERE id = ?').run('testing', now, container.id)
    }
    const created = this.db.prepare('SELECT * FROM db_version_builds WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!created) throw new Error('发布记录写入失败')
    return inheritBuildMetadata(this.mapVersionBuild(created), container)
  }

  updateVersionBuild(id: string, input: Partial<VersionBuildInput & { buildNumber: string }>): VersionBuild | null {
    const current = this.db.prepare('SELECT * FROM db_version_builds WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!current) return null
    const kind = input.kind ?? current.kind
    /* 归属正式版：测试包可换到另一个版本容器（正式包即版本本身，不允许挪动） */
    const targetVersionId = input.versionId ? String(input.versionId) : String(current.versionId)
    const moving = targetVersionId !== String(current.versionId)
    let target: ReleaseVersion | null = null
    if (moving) {
      if (current.kind === 'production') throw new Error('正式包代表该版本已发布，不能换到其他版本')
      target = this.getReleaseVersion(targetVersionId)
      if (!target) throw new Error('目标版本不存在或已被删除')
      if (target.projectId !== current.projectId) throw new Error('不能跨项目移动发布记录')
    }
    const nextBuildNumber = input.buildNumber === undefined ? undefined : String(input.buildNumber).trim()
    const effectiveBuildNumber = nextBuildNumber !== undefined ? nextBuildNumber : String(current.buildNumber)
    if (nextBuildNumber !== undefined && nextBuildNumber !== String(current.buildNumber) && !nextBuildNumber) throw new Error('Build 号不能为空')
    if (effectiveBuildNumber !== String(current.buildNumber) || moving) {
      const clash = this.db
        .prepare('SELECT id FROM db_version_builds WHERE versionId = ? AND buildNumber = ? AND id <> ?')
        .get(targetVersionId, effectiveBuildNumber, id) as { id: string } | undefined
      if (clash) throw new Error(`${moving && target ? `目标版本 v${target.version}` : '该版本'}已有 Build ${effectiveBuildNumber}，请改用其他序号`)
    }
    const now = new Date().toISOString()
    this.db
      .prepare('UPDATE db_version_builds SET versionId = ?, kind = ?, buildNumber = ?, releasedAt = ?, downloadUrl = ?, channelType = ?, deviceType = ?, notes = ?, status = ?, updateTime = ? WHERE id = ?')
      .run(
        targetVersionId,
        kind,
        effectiveBuildNumber,
        input.releasedAt !== undefined ? input.releasedAt ?? current.releasedAt : current.releasedAt,
        input.downloadUrl !== undefined ? input.downloadUrl ?? null : current.downloadUrl ?? null,
        kind !== 'internal' && input.channelType !== undefined ? input.channelType.trim() || null : current.channelType ?? null,
        kind === 'internal' ? current.deviceType ?? null : serializeDeviceTypes(resolveVersionDeviceTypes(input.deviceTypes, parseDeviceTypes(current.deviceType), this.getProject(current.projectId as string))),
        input.notes !== undefined ? input.notes ?? null : current.notes ?? null,
        input.status !== undefined ? input.status ?? null : current.status ?? null,
        now, id,
      )
    /* 测试包换版本时，挂在它上面的需求/BUG 一起跟过去，避免出现「包在 A、条目在 B」 */
    if (moving && target) {
      this.db.prepare('UPDATE db_requirements SET versionId = ?, version = ?, updateTime = ? WHERE buildId = ?').run(target.id, target.version, now, id)
      this.db.prepare('UPDATE db_bugs SET versionId = ?, version = ?, updateTime = ? WHERE buildId = ?').run(target.id, target.version, now, id)
    }
    const updated = this.mapVersionBuild(this.db.prepare('SELECT * FROM db_version_builds WHERE id = ?').get(id) as Record<string, unknown>)
    return inheritBuildMetadata(updated, updated.kind === 'internal' ? this.getReleaseVersion(updated.versionId) : null)
  }

  removeVersionBuild(id: string): void {
    this.withVersionTransaction(() => {
      this.db.prepare('UPDATE db_requirements SET buildId = NULL WHERE buildId = ?').run(id)
      this.db.prepare('UPDATE db_bugs SET buildId = NULL WHERE buildId = ?').run(id)
      this.db.prepare('DELETE FROM db_version_builds WHERE id = ?').run(id)
    })
  }

  private withVersionTransaction(action: () => void): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      action()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private updateVersionScope(
    payload: { requirementIds: string[]; bugIds: string[] },
    target: ReleaseVersion | null,
    buildId: string | null,
    preserveBuildInTarget: boolean,
  ): void {
    let projectId = target?.projectId
    const now = new Date().toISOString()
    const groups = [
      { table: 'db_requirements', ids: payload.requirementIds, label: '需求' },
      { table: 'db_bugs', ids: payload.bugIds, label: 'BUG' },
    ]
    for (const { table, ids, label } of groups) {
      if (ids.length === 0) continue
      const lookup = this.db.prepare(`SELECT projectId FROM ${table} WHERE id = ?`)
      const update = this.db.prepare(`UPDATE ${table} SET buildId = CASE
          WHEN ? AND buildId IN (SELECT id FROM db_version_builds WHERE versionId = ? AND projectId = ?) THEN buildId
          ELSE ? END, versionId = ?, version = ?, updateTime = ? WHERE id = ? AND projectId = ?`)
      for (const id of ids) {
        const row = lookup.get(id) as { projectId: string } | undefined
        if (!row) throw new Error(`${label}不存在或已被删除`)
        projectId ??= row.projectId
        if (row.projectId !== projectId) throw new Error('不能跨项目修改版本范围')
        update.run(Number(preserveBuildInTarget), target?.id ?? null, projectId, buildId, target?.id ?? null, target?.version ?? null, now, id, projectId)
      }
    }
  }

  /** 结转任务；仅在原发布记录仍属于目标版本时保留其关联。 */
  transferVersionItems(payload: { requirementIds: string[]; bugIds: string[]; targetVersionId: string | null }): void {
    this.withVersionTransaction(() => {
      const target = payload.targetVersionId ? this.getReleaseVersion(payload.targetVersionId) : null
      if (payload.targetVersionId && !target) throw new Error('目标版本不存在或已被删除')
      this.updateVersionScope(payload, target, null, true)
    })
  }

  /** 关联发布记录及其版本，或同时清除两者。 */
  linkBuildItems(payload: { buildId: string | null; requirementIds: string[]; bugIds: string[] }): void {
    this.withVersionTransaction(() => {
      const build = payload.buildId ? this.db.prepare('SELECT projectId, versionId FROM db_version_builds WHERE id = ?').get(payload.buildId) as Pick<VersionBuild, 'projectId' | 'versionId'> | undefined : undefined
      const target = build ? this.getReleaseVersion(build.versionId) : null
      if (payload.buildId && (!build || !target || target.projectId !== build.projectId)) throw new Error('发布记录不存在或已被删除')
      this.updateVersionScope(payload, target, payload.buildId, false)
    })
  }

  /** 按容器关联项生成三段式 changelog：需求分类含优化/技术债 → 优化，其余 → 新增；BUG → 修复 */
  generateVersionChangelog(versionId: string): { added: string[]; improved: string[]; fixed: string[] } {
    const container = this.getReleaseVersion(versionId)
    if (!container) throw new Error('版本不存在或已被删除')
    const reqs = this.db
      .prepare('SELECT title, category FROM db_requirements WHERE versionId = ? AND projectId = ? ORDER BY updateTime DESC')
      .all(versionId, container.projectId) as Array<{ title: string; category: string | null }>
    const bugs = this.db
      .prepare('SELECT title FROM db_bugs WHERE versionId = ? AND projectId = ? ORDER BY updateTime DESC')
      .all(versionId, container.projectId) as Array<{ title: string }>
    const added: string[] = []
    const improved: string[] = []
    for (const item of reqs) {
      const category = item.category ?? ''
      ;(/优化|技术债|性能/.test(category) ? improved : added).push(item.title)
    }
    return { added, improved, fixed: bugs.map((item) => item.title) }
  }

  listVersionCopies(versionId: string): VersionAppStoreCopy[] {
    const rows = this.db
      .prepare('SELECT * FROM db_version_copy WHERE versionId = ? ORDER BY locale, field')
      .all(versionId) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      versionId: String(row.versionId),
      projectId: String(row.projectId),
      locale: String(row.locale),
      field: String(row.field),
      text: String(row.text),
      sourceHash: String(row.sourceHash),
      origin: row.origin as VersionAppStoreCopy['origin'],
      createdAt: String(row.createTime ?? ''),
      updatedAt: String(row.updateTime ?? ''),
    }))
  }

  putVersionCopy(copy: VersionAppStoreCopy): void {
    this.db
      .prepare(`INSERT INTO db_version_copy (versionId, projectId, locale, field, text, sourceHash, origin, createTime, updateTime)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(versionId, locale, field) DO UPDATE SET
          text = excluded.text, sourceHash = excluded.sourceHash, origin = excluded.origin, updateTime = excluded.updateTime`)
      .run(copy.versionId, copy.projectId, copy.locale, copy.field, copy.text, copy.sourceHash, copy.origin, copy.createdAt, copy.updatedAt)
  }

  deleteVersionCopies(versionId: string): void {
    this.db.prepare('DELETE FROM db_version_copy WHERE versionId = ?').run(versionId)
  }

  resetAll(): void {
    this.db.exec('DELETE FROM db_requirements; DELETE FROM db_bugs; DELETE FROM db_inspirations; DELETE FROM db_version_builds; DELETE FROM db_version_copy; DELETE FROM db_versions; DELETE FROM db_projects; DELETE FROM db_project_categories; DELETE FROM db_vault_permissions;')
  }
}

class MemoryStorage implements Storage {
  readonly kind = 'memory' as const
  private readonly categories: string[] = []
  private readonly projects: Project[] = []
  private readonly vaultPermissions: VaultPermission[] = []

  listProjectCategories(): string[] { return [...this.categories] }

  insertCategory(name: string): void {
    if (!this.categories.includes(name)) this.categories.push(name)
  }

  replaceCategory(oldName: string, newName: string): void {
    const index = this.categories.indexOf(oldName)
    if (newName) this.categories[index] = newName
    else this.categories.splice(index, 1)
    const now = new Date().toISOString()
    for (const project of this.projects) {
      if (project.category === oldName) {
        project.category = newName
        project.updatedAt = now
      }
    }
  }

  private readonly reqs: Requirement[] = []
  private readonly bugs: Bug[] = []
  private readonly insps: Inspiration[] = []
  private readonly vers: ReleaseVersion[] = []
  private readonly builds: VersionBuild[] = []
  private readonly copies: VersionAppStoreCopy[] = []

  /** 版本容器版本号文本（快照用） */
  private containerVersionText(versionId: string | null | undefined): string | null {
    if (!versionId) return null
    return this.vers.find((item) => item.id === versionId)?.version ?? null
  }

  listProjects(): Project[] {
    return [...this.projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(toWireProject)
  }

  projectIconData(id: string): string | undefined {
    return this.projects.find((p) => p.id === id)?.icon || undefined
  }

  importProject(input: ProjectImportInput): Project {
    if (input.id && this.getProject(input.id)) throw new Error('该 project.json 的 id 已被另一个项目占用，无法沿用')
    const { id, ...draft } = input
    return this.createProject(draft, { seedSampleData: false }, id)
  }

  createProject(input: ProjectInput, options?: CreateProjectOptions, forcedId?: string): Project {
    const clash = this.findProjectByDirectory(input.directory ?? '')
    if (clash) throw new Error(`该文件夹已被项目「${clash.name}」使用`)
    const now = new Date().toISOString()
    const project: Project = {
      id: forcedId ?? randomUUID(),
      name: input.name ?? '',
      description: input.description ?? '',
      category: input.category?.trim() ?? '',
      icon: input.icon,
      directory: input.directory,
      types: input.types,
      languages: input.languages,
      meta: cleanProjectMeta(input.meta),
      memory: cleanProjectMemory(input.memory),
      status: 'active',
      createdAt: now,
      updatedAt: now,
    }
    this.projects.push(project)
    if (options?.seedSampleData !== false) {
      /** 内存回退只替换原有简化示例的文案，不改变其数量和业务字段。 */
      const copy = projectSampleCopy(options?.sampleLocale)
      this.reqs.push({ id: randomUUID(), projectId: project.id, title: copy.requirements[0][0], source: copy.requirements[0][1], description: copy.memoryRequirementDescription, priority: 'P1' as Requirement['priority'], status: 'planned' as Requirement['status'], versionId: undefined, createdAt: now, updatedAt: now })
      this.bugs.push({ id: randomUUID(), projectId: project.id, title: copy.memoryBugTitle, source: copy.bugs[0][1], description: copy.memoryBugDescription, severity: 'major' as Bug['severity'], status: 'open' as Bug['status'], versionId: undefined, createdAt: now, updatedAt: now })
      const v1Id = randomUUID()
      const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
      this.vers.push({ id: v1Id, projectId: project.id, version: '0.1.0', status: 'released', releaseAt: weekAgo, notes: copy.memoryReleasedNotes, createdAt: weekAgo, updatedAt: weekAgo })
      this.builds.push({ id: randomUUID(), projectId: project.id, versionId: v1Id, kind: 'internal', buildNumber: '1', releasedAt: weekAgo, createdAt: weekAgo, updatedAt: weekAgo })
      if (this.insps.length === 0) {
        this.insps.push({
          id: randomUUID(), projectId: '',
          content: copy.inspirationContent,
          source: copy.inspirationSource, status: 'storage', tags: [...copy.inspirationTags],
          createdAt: now, updatedAt: now,
        })
      }
      this.vers.push({ id: randomUUID(), projectId: project.id, version: '0.2.0', status: 'planning', notes: copy.memoryPlannedNotes, createdAt: now, updatedAt: now })
    }
    return toWireProject(project)
  }

  updateProject(id: string, input: ProjectInput): Project | null {
    const p = this.projects.find((x) => x.id === id)
    if (!p) return null
    if (input.directory) {
      const clash = this.findProjectByDirectory(input.directory, id)
    if (clash) throw new Error(`该文件夹已被项目「${clash.name}」使用`)
    }
    if (input.name !== undefined) p.name = input.name
    if (input.description !== undefined) p.description = input.description
    if (input.category != null) p.category = input.category.trim()
    if (input.icon !== undefined) p.icon = input.icon
    if (input.directory !== undefined) p.directory = input.directory
    if (input.types !== undefined) p.types = input.types
    if (input.languages !== undefined) p.languages = input.languages
    if (input.meta !== undefined) p.meta = cleanProjectMeta(input.meta)
    if (input.memory !== undefined) p.memory = cleanProjectMemory(input.memory)
    p.updatedAt = new Date().toISOString()
    return toWireProject(p)
  }

  updateProjectPath(id: string, directory: string, vaultRoot: string | null): Project | null {
    const p = this.projects.find((x) => x.id === id)
    if (!p) return null
    const clash = this.findProjectByDirectory(directory, id)
    if (clash) throw new Error(`该文件夹已被项目「${clash.name}」使用`)
    p.directory = directory
    p.vaultRoot = vaultRoot ?? undefined
    p.updatedAt = new Date().toISOString()
    return p
  }

  findProjectByDirectory(directory: string, excludeId?: string): Project | null {
    if (!directory) return null
    return this.projects.find((p) => p.directory === directory && p.id !== excludeId) ?? null
  }

  getProject(id: string): Project | null {
    const found = this.projects.find((p) => p.id === id)
    return found ? toWireProject(found) : null
  }

  findProjectByVaultRoot(vaultRoot: string, excludeId?: string): Project | null {
    if (!vaultRoot) return null
    return this.projects.find((item) => item.vaultRoot === vaultRoot && item.id !== excludeId) ?? null
  }

  setVaultRoot(projectId: string, rootPath: string | null): void {
    const target = this.projects.find((p) => p.id === projectId)
    if (!target) return
    target.vaultRoot = rootPath ?? undefined
    target.updatedAt = new Date().toISOString()
  }

  listVaultPermissions(projectId: string): VaultPermission[] {
    return this.vaultPermissions.filter((row) => row.projectId === projectId).map((row) => ({ ...row }))
  }

  upsertVaultPermission(permission: VaultPermission): VaultPermission {
    const index = this.vaultPermissions.findIndex(
      (row) => row.projectId === permission.projectId && row.path === permission.path,
    )
    const next = { ...permission }
    if (index >= 0) this.vaultPermissions[index] = next
    else this.vaultPermissions.push(next)
    return { ...next }
  }

  deleteVaultPermission(projectId: string, path: string): void {
    const index = this.vaultPermissions.findIndex((row) => row.projectId === projectId && row.path === path)
    if (index >= 0) this.vaultPermissions.splice(index, 1)
  }

  deleteVaultPermissionsForProject(projectId: string): void {
    for (let i = this.vaultPermissions.length - 1; i >= 0; i -= 1) {
      if (this.vaultPermissions[i].projectId === projectId) this.vaultPermissions.splice(i, 1)
    }
  }

  deleteProject(id: string): void {
    // 灵感是全局资产：项目删除后退回未关联状态
    for (const row of this.insps) if (row.projectId === id) row.projectId = ''
    const drop = <T extends { projectId?: string }>(arr: T[]) => {
      for (let i = arr.length - 1; i >= 0; i--) if (arr[i].projectId === id) arr.splice(i, 1)
    }
    drop(this.reqs); drop(this.bugs); drop(this.builds); drop(this.copies); drop(this.vers)
    drop(this.vaultPermissions)
    const i = this.projects.findIndex((x) => x.id === id)
    if (i >= 0) this.projects.splice(i, 1)
  }

  mutateAttachments(kind: AttachmentOwnerKind, projectId: string, id: string, mutate: AttachmentMutation): TaskAttachment[] | null {
    if (projectId && !this.getProject(projectId)) return null
    const rows = kind === 'inspiration' ? this.insps : kind === 'requirement' ? this.reqs : this.bugs
    const row = rows.find((item) => item.projectId === projectId && item.id === id)
    if (!row) return null
    const next = mutate(row.attachments ?? [])
    row.attachments = next
    row.updatedAt = new Date().toISOString()
    return next
  }

  pageTasks(projectId: string, query: TaskPageQuery): TaskPageResult {
    const source = query.kind === 'requirements' ? this.listRequirements(projectId) : this.listBugs(projectId)
    return pageTaskRows(source as unknown as TaskPageRow[], query)
  }

  taskFilterOptions(kind: TaskKind, projectId: string): TaskFilterOptions {
    const rows = kind === 'requirements' ? this.listRequirements(projectId) : this.listBugs(projectId)
    return taskFilterOptionsOf(rows as unknown as TaskPageRow[])
  }

  listRequirements(projectId: string): Requirement[] {
    return this.reqs.filter((r) => r.projectId === projectId)
  }

  withTaskWrite<T>(callback: () => T): T {
    return callback()
  }

  /** 内存回退与 SQLite 使用相同的状态分组语义。 */
  taskStatusCounts(projectId: string, kind: TaskKind): TaskStatusCount[] {
    const counts = new Map<string, number>()
    for (const row of kind === 'requirements' ? this.reqs : this.bugs) {
      if (row.projectId === projectId) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
    }
    return Array.from(counts, ([status, count]) => ({ status, count }))
  }

  /** 内存回退时每个集合只扫一遍，且排除其他项目。 */
  taskBatchRows(projectId: string, ids: string[]): TaskBatchRow[] {
    const selected = new Set(ids)
    const matches = (row: Requirement | Bug) => row.projectId === projectId && selected.has(row.id)
    return [...this.reqs.filter(matches), ...this.bugs.filter(matches)]
  }

  /** 内存库没有 SQL 回滚：先校验并构造全部替换行，成功后同步交换，期间不执行外部回调。 */
  applyTaskBatch(projectId: string, changes: TaskBatchChange[]): void {
    const updatedAt = new Date().toISOString()
    const pending = changes.map(({ id, kind, fields }) => {
      const rows: (Requirement | Bug)[] = kind === 'requirements' ? this.reqs : this.bugs
      const index = rows.findIndex(row => row.id === id && row.projectId === projectId)
      if (index < 0) throw new Error('批量维护的任务已变更')
      const next = { ...rows[index], ...fields, updatedAt } as Requirement | Bug
      return { rows, index, next }
    })
    for (const { rows, index, next } of pending) rows[index] = next
  }

  createRequirement(projectId: string, input: RequirementInput): Requirement {
    const now = new Date().toISOString()
    const row: Requirement = {
      id: randomUUID(),
      projectId,
      title: input.title,
      source: input.source,
      contact: input.contact,
      description: input.description,
      priority: (input.priority ?? 'P2') as Requirement['priority'],
      status: (input.status ?? 'backlog') as Requirement['status'],
      category: input.category,
      tags: input.tags,
      versionId: input.versionId,
      buildId: input.buildId ?? undefined,
      version: this.containerVersionText(input.versionId) ?? undefined,
      projectTypes: input.projectTypes,
      acceptance: input.acceptance,
      attachments: input.attachments,
      createdAt: now,
      updatedAt: now,
    }
    this.reqs.push(row)
    return row
  }

  updateRequirement(id: string, input: RequirementInput): Requirement | null {
    const index = this.reqs.findIndex((item) => item.id === id)
    if (index < 0) return null
    const next: Requirement = {
      ...this.reqs[index],
      title: input.title,
      source: input.source,
      contact: input.contact,
      description: input.description,
      priority: (input.priority ?? this.reqs[index].priority) as Requirement['priority'],
      status: (input.status ?? this.reqs[index].status) as Requirement['status'],
      category: input.category,
      tags: input.tags,
      versionId: input.versionId,
      buildId: input.buildId !== undefined ? input.buildId ?? undefined :
        (input.versionId === this.reqs[index].versionId ? this.reqs[index].buildId : undefined),
      version: this.containerVersionText(input.versionId) ?? undefined,
      projectTypes: input.projectTypes,
      acceptance: input.acceptance,
      attachments: input.attachments,
      updatedAt: new Date().toISOString(),
    }
    this.reqs[index] = next
    return next
  }

  deleteRequirement(id: string): void {
    const index = this.reqs.findIndex((item) => item.id === id)
    if (index < 0) return
    this.reqs.splice(index, 1)
    const now = new Date().toISOString()
    for (let index = 0; index < this.insps.length; index += 1) {
      const inspiration = this.insps[index]
      if (inspiration.requirementId === id) this.insps[index] = { ...inspiration, requirementId: undefined, updatedAt: now }
    }
  }

  listBugs(projectId: string): Bug[] {
    return this.bugs.filter((b) => b.projectId === projectId)
  }

  createBug(projectId: string, input: BugInput): Bug {
    const now = new Date().toISOString()
    const row: Bug = {
      id: randomUUID(),
      projectId,
      title: input.title,
      source: input.source,
      contact: input.contact,
      description: input.description,
      severity: (input.severity ?? 'major') as Bug['severity'],
      status: (input.status ?? 'open') as Bug['status'],
      category: input.category,
      tags: input.tags,
      versionId: input.versionId,
      buildId: input.buildId ?? undefined,
      version: this.containerVersionText(input.versionId) ?? undefined,
      fixVersion: input.fixVersion,
      reproRate: input.reproRate,
      environment: input.environment,
      reproSteps: input.reproSteps,
      expected: input.expected,
      actual: input.actual,
      closeReason: input.closeReason,
      projectTypes: input.projectTypes,
      attachments: input.attachments,
      createdAt: now,
      updatedAt: now,
    }
    this.bugs.push(row)
    return row
  }

  updateBug(id: string, input: BugInput): Bug | null {
    const index = this.bugs.findIndex((item) => item.id === id)
    if (index < 0) return null
    const next: Bug = {
      ...this.bugs[index],
      title: input.title,
      source: input.source,
      contact: input.contact,
      description: input.description,
      severity: (input.severity ?? this.bugs[index].severity) as Bug['severity'],
      status: (input.status ?? this.bugs[index].status) as Bug['status'],
      category: input.category,
      tags: input.tags,
      versionId: input.versionId,
      buildId: input.buildId !== undefined ? input.buildId ?? undefined :
        (input.versionId === this.bugs[index].versionId ? this.bugs[index].buildId : undefined),
      version: this.containerVersionText(input.versionId) ?? undefined,
      fixVersion: input.fixVersion,
      reproRate: input.reproRate,
      environment: input.environment,
      reproSteps: input.reproSteps,
      expected: input.expected,
      actual: input.actual,
      closeReason: input.closeReason,
      projectTypes: input.projectTypes,
      attachments: input.attachments,
      updatedAt: new Date().toISOString(),
    }
    this.bugs[index] = next
    return next
  }

  deleteBug(id: string): void {
    const index = this.bugs.findIndex((item) => item.id === id)
    if (index >= 0) this.bugs.splice(index, 1)
  }

  listInspirations(projectId?: string, paging?: { limit?: number; offset?: number }): Inspiration[] {
    const all = projectId
      ? this.insps.filter((item) => item.projectId === projectId)
      : [...this.insps].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const offset = paging?.offset ?? 0
    const limit = paging?.limit ?? -1
    return limit >= 0 ? all.slice(offset, offset + limit) : all.slice(offset)
  }

  createInspiration(input: InspirationInput): Inspiration {
    const now = input.occurredAt ?? new Date().toISOString()
    const row: Inspiration = {
      id: randomUUID(),
      projectId: input.projectId ?? '',
      content: input.content,
      source: input.source,
      status: (input.status ?? 'storage') as Inspiration['status'],
      tags: input.tags,
      requirementId: input.requirementId,
      createdAt: now,
      updatedAt: now,
    }
    this.insps.push(row)
    return row
  }

  updateInspiration(id: string, input: InspirationInput): Inspiration | null {
    const index = this.insps.findIndex((item) => item.id === id)
    if (index < 0) return null
    const next: Inspiration = {
      ...this.insps[index],
      content: input.content,
      source: input.source,
      status: (input.status ?? this.insps[index].status) as Inspiration['status'],
      tags: input.tags,
      projectId: input.projectId ?? '',
      requirementId: input.requirementId,
      updatedAt: new Date().toISOString(),
    }
    this.insps[index] = next
    return next
  }

  deleteInspiration(id: string): void {
    const index = this.insps.findIndex((item) => item.id === id)
    if (index >= 0) this.insps.splice(index, 1)
  }

  private readonly materials: Material[] = []
  private readonly materialFolders = new Map<string, { id: string; projectId: string; name: string; parentId: string | null; createTime: string }>()

  listMaterialFolders(projectId: string): Array<{ id: string; name: string; parentId: string | null; createdAt: string; count: number; coverMediaId: string | null }> {
    const stats = new Map<string, { count: number; coverMediaId: string | null }>()
    for (const item of this.materials) {
      if (!item.folderId) continue
      const entry = stats.get(item.folderId) ?? { count: 0, coverMediaId: null }
      entry.count += 1
      if (item.kind === 'image' && !entry.coverMediaId) entry.coverMediaId = item.id
      stats.set(item.folderId, entry)
    }
    return [...this.materialFolders.values()]
      .filter((f) => f.projectId === projectId)
      .map((f) => ({ id: f.id, name: f.name, parentId: f.parentId ?? null, createdAt: f.createTime, count: stats.get(f.id)?.count ?? 0, coverMediaId: stats.get(f.id)?.coverMediaId ?? null }))
  }

  createMaterialFolder(projectId: string, name: string, parentId?: string | null): { id: string; name: string } {
    const row = { id: randomUUID(), projectId, name: name.trim(), parentId: parentId ?? null, createTime: new Date().toISOString() }
    this.materialFolders.set(row.id, row)
    return { id: row.id, name: row.name }
  }

  renameMaterialFolder(id: string, name: string): boolean {
    const row = this.materialFolders.get(id)
    if (!row) return false
    row.name = name.trim()
    return true
  }

  deleteMaterialFolder(id: string): void {
    this.materialFolders.delete(id)
    for (const item of this.materials) if (item.folderId === id) item.folderId = null
  }

  listMaterials(projectId: string, query?: { tag?: string; kind?: MaterialKind; query?: string; folderId?: string | null }): Material[] {
    let items = this.materials.filter((item) => item.projectId === projectId)
    if (query && 'folderId' in query) items = items.filter((item) => (item.folderId ?? null) === query.folderId!)
    if (query?.tag) items = items.filter((item) => item.tags.includes(query.tag!))
    if (query?.kind) items = items.filter((item) => item.kind === query.kind)
    if (query?.query) {
      const kw = query.query.toLowerCase()
      items = items.filter((item) =>
        item.name.toLowerCase().includes(kw) || (item.note ?? '').toLowerCase().includes(kw)
        || item.tags.some((tag) => tag.toLowerCase().includes(kw)))
    }
    return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  listMaterialTags(projectId: string): Array<{ tag: string; count: number }> {
    const counts = new Map<string, number>()
    for (const item of this.listMaterials(projectId)) {
      for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'))
  }

  createMaterial(input: MaterialInput): Material {
    const now = new Date().toISOString()
    const row: Material = {
      id: randomUUID(),
      projectId: input.projectId,
      relPath: input.relPath,
      name: input.name,
      kind: input.kind ?? 'other',
      size: input.size ?? 0,
      mtimeMs: input.mtimeMs,
      folderId: input.folderId ?? null,
      note: input.note,
      tags: input.tags ?? [],
      rating: input.rating,
      status: input.status,
      source: input.source ?? 'manual',
      createdAt: now,
      updatedAt: now,
    }
    this.materials.push(row)
    return row
  }

  getMaterial(id: string): Material | null {
    return this.materials.find((item) => item.id === id) ?? null
  }

  updateMaterial(id: string, input: Partial<Pick<MaterialInput, 'tags' | 'note' | 'rating' | 'status' | 'folderId'>>): Material | null {
    const row = this.materials.find((item) => item.id === id)
    if (!row) return null
    if (input.note !== undefined) row.note = input.note
    if (input.tags !== undefined) row.tags = input.tags
    if (input.rating !== undefined) row.rating = input.rating
    if (input.status !== undefined) row.status = input.status
    if (input.folderId !== undefined) row.folderId = input.folderId
    row.updatedAt = new Date().toISOString()
    return row
  }

  deleteMaterial(id: string): void {
    const index = this.materials.findIndex((item) => item.id === id)
    if (index >= 0) this.materials.splice(index, 1)
  }

  listVersions(projectId: string): ReleaseVersionWithBuilds[] {
    return this.vers
      .filter((v) => v.projectId === projectId)
      /* 固定按版本号排序（逐段比较，越大越靠前），同版本号按创建时间倒序 */
      .sort((a, b) => compareVersionNumbers(b.version, a.version) || b.createdAt.localeCompare(a.createdAt))
      .map((container) => ({
        ...container,
        builds: this.builds
          .filter((build) => build.versionId === container.id)
          .sort((a, b) => b.buildNumber.localeCompare(a.buildNumber))
          .map((build) => inheritBuildMetadata(build, container)),
        requirementCount: this.reqs.filter((r) => r.versionId === container.id && r.projectId === projectId).length,
        bugCount: this.bugs.filter((b) => b.versionId === container.id && b.projectId === projectId).length,
      }))
  }

  /** 内存兜底：直接复用 shared 的纯函数实现，与 SQLite 侧语义一一对应 */
  pageVersions(projectId: string, query: VersionPageQuery): VersionPageResult {
    return pageVersionRows(this.listVersions(projectId), query, {
      containerIdOfRequirement: (id) => this.containerIdOfTask(this.reqs, id),
      containerIdOfBug: (id) => this.containerIdOfTask(this.bugs, id),
    })
  }

  /** 需求 / BUG → 所属版本容器：优先 versionId，其次经 buildId 反查 */
  private containerIdOfTask(rows: Array<{ id: string; versionId?: string; buildId?: string }>, id: string): string | undefined {
    const row = rows.find((item) => item.id === id)
    if (!row) return undefined
    if (row.versionId) return row.versionId
    if (!row.buildId) return undefined
    return this.builds.find((build) => build.id === row.buildId)?.versionId
  }

  versionFilterOptions(projectId: string): VersionFilterOptions {
    const devices = new Set<string>()
    const channels = new Set<string>()
    let maxDeviceCount = 0
    let hasEmptyDevice = false
    const versions: Array<{ id: string; version: string }> = []
    for (const container of this.listVersions(projectId)) {
      const deviceCount = container.deviceTypes?.length ?? 0
      maxDeviceCount = Math.max(maxDeviceCount, deviceCount)
      if (deviceCount === 0) hasEmptyDevice = true
      versions.push({ id: container.id, version: container.version })
      for (const value of containerDeviceValues(container)) devices.add(value)
      for (const value of containerChannelValues(container)) channels.add(value)
    }
    return { devices: [...devices].sort(), channels: [...channels].sort(), maxDeviceCount, hasEmptyDevice, versions }
  }

  getVersionContainer(id: string): ReleaseVersionWithBuilds | null {
    const row = this.vers.find((item) => item.id === id)
    if (!row) return null
    return this.listVersions(row.projectId).find((item) => item.id === id) ?? null
  }

  getReleaseVersion(id: string): ReleaseVersion | null {
    return this.vers.find((v) => v.id === id) ?? null
  }

  createVersionContainer(projectId: string, input: VersionContainerInput): ReleaseVersion {
    const version = normalizeVersionInput(input.version)
    const clash = this.vers.find((v) => v.projectId === projectId && v.version.toLowerCase() === version.toLowerCase())
    if (clash) {
      throw new Error(`该项目已有版本 v${version}（versionId=${clash.id}），直接复用它：追加说明用 update_version、关联需求与 BUG 用 link_build_items、加测试包用 add_version_build；不要换版本号新建`)
    }
    const now = new Date().toISOString()
    const container: ReleaseVersion = { id: randomUUID(), projectId, version, status: 'planning', plannedAt: input.plannedAt, notes: input.notes?.trim() || undefined, downloadUrl: input.downloadUrl, channelType: input.channelType?.trim() || undefined,
      deviceTypes: resolveVersionDeviceTypes(input.deviceTypes, undefined, this.getProject(projectId)), createdAt: now, updatedAt: now }
    this.vers.push(container)
    return container
  }

  updateVersionContainer(id: string, input: Partial<VersionContainerInput> & { status?: ReleaseVersionStatus; releaseAt?: string; notes?: string; downloadUrl?: string }): ReleaseVersion | null {
    const index = this.vers.findIndex((v) => v.id === id)
    if (index < 0) return null
    const current = this.vers[index]
    const version = input.version !== undefined ? normalizeVersionInput(input.version) : current.version
    const renamedClash = version !== current.version
      ? this.vers.find((v) => v.projectId === current.projectId && v.id !== id && v.version.toLowerCase() === version.toLowerCase())
      : undefined
    if (renamedClash) {
      throw new Error(`该项目已有版本 v${version}（versionId=${renamedClash.id}），不要改成重复版本号`)
    }
    const next: ReleaseVersion = {
      ...current,
      version,
      status: input.status ?? current.status,
      plannedAt: input.plannedAt !== undefined ? input.plannedAt : current.plannedAt,
      releaseAt: resolveReleaseAt(input, current, new Date().toISOString()) ?? undefined,
      notes: input.notes !== undefined ? input.notes : current.notes,
      downloadUrl: input.downloadUrl !== undefined ? input.downloadUrl : current.downloadUrl,
      channelType: input.channelType !== undefined ? input.channelType.trim() || undefined : current.channelType,
      deviceTypes: resolveVersionDeviceTypes(input.deviceTypes, current.deviceTypes, this.getProject(current.projectId)),
      updatedAt: new Date().toISOString(),
    }
    this.vers[index] = next
    if (version !== current.version) {
      const sync = <T extends { versionId?: string; version?: string }>(rows: T[]) => {
        for (const row of rows) if (row.versionId === id) row.version = version
      }
      sync(this.reqs); sync(this.bugs)
    }
    return next
  }

  removeVersionContainer(id: string): void {
    const index = this.vers.findIndex((v) => v.id === id)
    if (index < 0) return
    const buildIds = new Set(this.builds.filter((build) => build.versionId === id).map((build) => build.id))
    for (const row of [...this.reqs, ...this.bugs]) {
      if (row.versionId === id) {
        row.versionId = undefined
        row.version = undefined
        row.buildId = undefined
      } else if (row.buildId && buildIds.has(row.buildId)) {
        row.buildId = undefined
      }
    }
    for (let i = this.builds.length - 1; i >= 0; i--) {
      if (buildIds.has(this.builds[i].id)) this.builds.splice(i, 1)
    }
    for (let i = this.copies.length - 1; i >= 0; i--) {
      if (this.copies[i].versionId === id) this.copies.splice(i, 1)
    }
    this.vers.splice(index, 1)
  }

  addVersionBuild(input: VersionBuildInput): VersionBuild {
    const container = this.getReleaseVersion(input.versionId)
    if (!container) throw new Error('版本不存在或已被删除')
    const now = new Date().toISOString()
    const buildNumber = input.buildNumber?.trim() || String(this.builds.filter((build) => build.versionId === container.id).length + 1)
    if (this.builds.some((build) => build.versionId === container.id && build.buildNumber === buildNumber)) {
      throw new Error(`该版本已有 Build ${buildNumber}，请改用其他序号`)
    }
    const build: VersionBuild = {
      id: randomUUID(), projectId: container.projectId, versionId: container.id,
      kind: input.kind, buildNumber, downloadUrl: input.downloadUrl, notes: input.notes,
      channelType: input.kind === 'internal' ? undefined : input.channelType?.trim() || undefined,
      deviceTypes: input.kind === 'internal' ? undefined : resolveVersionDeviceTypes(input.deviceTypes, undefined, this.getProject(container.projectId)),
      status: input.status ?? (input.kind === 'production' ? 'released' : 'testing'),
      releasedAt: input.releasedAt ?? now,
      createdAt: now, updatedAt: now,
    }
    this.builds.push(build)
    if (input.kind === 'production') {
      container.status = 'released'
      container.releaseAt = container.releaseAt ?? build.releasedAt
      const synced = resolveVersionDeviceTypes(input.deviceTypes, undefined, this.getProject(container.projectId))
      if (synced?.length && !container.deviceTypes?.length) container.deviceTypes = synced
    } else if (container.status === 'planning' || container.status === 'developing') {
      container.status = 'testing'
    }
    container.updatedAt = now
    return inheritBuildMetadata(build, container)
  }

  updateVersionBuild(id: string, input: Partial<VersionBuildInput & { buildNumber: string }>): VersionBuild | null {
    const index = this.builds.findIndex((build) => build.id === id)
    if (index < 0) return null
    const current = this.builds[index]
    const kind = input.kind !== undefined ? input.kind : current.kind
    const moveTarget = input.versionId ? String(input.versionId) : current.versionId
    const moving = moveTarget !== current.versionId
    let target: ReleaseVersion | null = null
    if (moving) {
      if (current.kind === 'production') throw new Error('正式包代表该版本已发布，不能换到其他版本')
      target = this.getReleaseVersion(moveTarget)
      if (!target) throw new Error('目标版本不存在或已被删除')
      if (target.projectId !== current.projectId) throw new Error('不能跨项目移动发布记录')
    }
    const buildNumber = input.buildNumber !== undefined ? input.buildNumber : current.buildNumber
    const releasedAt = input.releasedAt !== undefined ? input.releasedAt ?? current.releasedAt : current.releasedAt
    if (!buildNumber.trim()) throw new Error('Build 号不能为空')
    if ((buildNumber !== current.buildNumber || moving)
      && this.builds.some((build) => build.versionId === moveTarget && build.id !== id && build.buildNumber === buildNumber)) {
      throw new Error(`${moving && target ? `目标版本 v${target.version}` : '该版本'}已有 Build ${buildNumber}，请改用其他序号`)
    }
    const now = new Date().toISOString()
    this.builds[index] = {
      ...current,
      versionId: moveTarget,
      kind, buildNumber, releasedAt,
      downloadUrl: input.downloadUrl !== undefined ? input.downloadUrl : current.downloadUrl,
      channelType: kind !== 'internal' && input.channelType !== undefined ? input.channelType.trim() || undefined : current.channelType,
      deviceTypes: kind === 'internal' ? current.deviceTypes : resolveVersionDeviceTypes(input.deviceTypes, current.deviceTypes, this.getProject(current.projectId)),
      notes: input.notes !== undefined ? input.notes : current.notes,
      status: input.status !== undefined ? input.status : current.status,
      updatedAt: now,
    }
    if (moving && target) {
      for (const row of [...this.reqs, ...this.bugs]) {
        if (row.buildId !== id) continue
        row.versionId = target.id
        row.version = target.version
        row.updatedAt = now
      }
    }
    return inheritBuildMetadata(this.builds[index], this.getReleaseVersion(moveTarget))
  }

  removeVersionBuild(id: string): void {
    for (const row of [...this.reqs, ...this.bugs]) {
      if (row.buildId === id) row.buildId = undefined
    }
    const index = this.builds.findIndex((item) => item.id === id)
    if (index >= 0) this.builds.splice(index, 1)
  }

  private updateVersionScope(
    payload: { requirementIds: string[]; bugIds: string[] },
    target: ReleaseVersion | null,
    buildId: string | undefined,
    preserveBuildInTarget: boolean,
  ): void {
    const lookup = (rows: Array<Requirement | Bug>, ids: string[], label: string) => ids.map((id) => {
      const row = rows.find((entry) => entry.id === id)
      if (!row) throw new Error(`${label}不存在或已被删除`)
      return row
    })
    const rows = [
      ...lookup(this.reqs, payload.requirementIds, '需求'),
      ...lookup(this.bugs, payload.bugIds, 'BUG'),
    ]
    const projectId = target?.projectId ?? rows[0]?.projectId
    if (rows.some((row) => row.projectId !== projectId)) throw new Error('不能跨项目修改版本范围')
    const retainedBuilds = preserveBuildInTarget && target
      ? new Set(this.builds.filter((build) => build.versionId === target.id && build.projectId === projectId).map((build) => build.id))
      : new Set<string>()
    const now = new Date().toISOString()
    for (const row of rows) {
      if (!row.buildId || !retainedBuilds.has(row.buildId)) row.buildId = buildId
      row.versionId = target?.id
      row.version = target?.version
      row.updatedAt = now
    }
  }

  transferVersionItems(payload: { requirementIds: string[]; bugIds: string[]; targetVersionId: string | null }): void {
    const target = payload.targetVersionId ? this.getReleaseVersion(payload.targetVersionId) : null
    if (payload.targetVersionId && !target) throw new Error('目标版本不存在或已被删除')
    this.updateVersionScope(payload, target, undefined, true)
  }

  linkBuildItems(payload: { buildId: string | null; requirementIds: string[]; bugIds: string[] }): void {
    const build = payload.buildId ? this.builds.find((item) => item.id === payload.buildId) : undefined
    const target = build ? this.getReleaseVersion(build.versionId) : null
    if (payload.buildId && (!build || !target || target.projectId !== build.projectId)) throw new Error('发布记录不存在或已被删除')
    this.updateVersionScope(payload, target, build?.id, false)
  }
  generateVersionChangelog(versionId: string): { added: string[]; improved: string[]; fixed: string[] } {
    const container = this.getReleaseVersion(versionId)
    if (!container) throw new Error('版本不存在或已被删除')
    const reqs = this.reqs.filter((row) => row.versionId === versionId && row.projectId === container.projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const bugs = this.bugs.filter((row) => row.versionId === versionId && row.projectId === container.projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const added: string[] = []
    const improved: string[] = []
    for (const item of reqs) {
      ;(/优化|技术债|性能/.test(item.category ?? '') ? improved : added).push(item.title)
    }
    return { added, improved, fixed: bugs.map((item) => item.title) }
  }

  listVersionCopies(versionId: string): VersionAppStoreCopy[] {
    return this.copies.filter((copy) => copy.versionId === versionId).map((copy) => ({ ...copy }))
  }

  putVersionCopy(copy: VersionAppStoreCopy): void {
    const index = this.copies.findIndex((row) => row.versionId === copy.versionId && row.locale === copy.locale && row.field === copy.field)
    if (index >= 0) this.copies[index] = { ...copy }
    else this.copies.push({ ...copy })
  }

  deleteVersionCopies(versionId: string): void {
    for (let i = this.copies.length - 1; i >= 0; i--) {
      if (this.copies[i].versionId === versionId) this.copies.splice(i, 1)
    }
  }

  resetAll(): void {
    this.categories.length = 0
    this.projects.length = 0
    this.reqs.length = 0
    this.bugs.length = 0
    this.insps.length = 0
    this.vers.length = 0
    this.builds.length = 0
    this.copies.length = 0
    this.vaultPermissions.length = 0
  }
}

/**
 * 内部 Project（icon 存 data URL）→ 对外形态（icon 换成 URL）。
 * 只改出口，内部存储不动，所以读写路径都不需要额外判断。
 */
/** 项目资料入库：去掉空键 / 空值，空对象存 NULL */
function serializeProjectMeta(meta: Project['meta']): string | null {
  const cleaned = cleanProjectMeta(meta)
  return cleaned && Object.keys(cleaned).length > 0 ? JSON.stringify(cleaned) : null
}

/** 去掉空键与空值；分组里的字段同样清理，空分组与空对象不保留。 */
function cleanProjectMeta(meta: unknown): Project['meta'] {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined
  const out: NonNullable<Project['meta']> = {}
  for (const [key, value] of Object.entries(meta as Record<string, unknown>)) {
    const name = key.trim()
    if (!name) continue
    if (typeof value === 'string') {
      const text = value.trim()
      if (text) out[name] = text
      continue
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const fields: Record<string, string> = {}
    for (const [fieldKey, fieldValue] of Object.entries(value as Record<string, unknown>)) {
      if (typeof fieldValue !== 'string') continue
      const fieldName = fieldKey.trim()
      const text = fieldValue.trim()
      if (fieldName && text) fields[fieldName] = text
    }
    if (Object.keys(fields).length > 0) out[name] = fields
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** 读回时容错：坏 JSON 当没有资料，不让整个项目列表打不开 */
function parseProjectMeta(raw: string | null): Project['meta'] {
  if (!raw) return undefined
  try { return cleanProjectMeta(JSON.parse(raw)) } catch { return undefined }
}

/** 项目记忆是 Markdown 原文（保留格式）；只有空白时视为清空。 */
function cleanProjectMemory(value: unknown): Project['memory'] {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function toWireProject(project: Project): Project {
  return { ...project, icon: projectIconUrl(project.id, project.icon) }
}

/**
 * 实际发布时间：标 released 却没给时间时自动补当前时间，已有值不覆盖。
 *
 * 放在数据层而不是调用方：桌面端「标记已发布」与 MCP update_version
 * 原来各写一遍，漏一处就会出现「状态已发布但没有发布时间」的记录。
 */
function resolveReleaseAt(
  input: { status?: ReleaseVersionStatus; releaseAt?: string },
  current: { releaseAt?: string | null },
  now: string,
): string | null {
  if (input.releaseAt !== undefined) return input.releaseAt ?? null
  if (current.releaseAt) return current.releaseAt
  if (input.status === 'released') return now
  return null
}

export class ProjectDatabase {
  private readonly storage: Storage

  constructor(databasePath: string) {
    const DatabaseCtor = loadSqlite()
    let storage: Storage | null = null
    if (DatabaseCtor) {
      try {
        storage = new SqliteStorage(DatabaseCtor, databasePath)
      } catch (error) {
        console.warn('[db] SQLite 初始化失败，回退内存存储:', (error as Error).message)
      }
    }
    this.storage = storage ?? new MemoryStorage()
    console.log(`[db] 存储模式: ${this.storage.kind}`)
  }

  get kind(): 'sqlite' | 'memory' { return this.storage.kind }

  listProjects(): Project[] { return this.storage.listProjects() }
  projectIconData(id: string): string | undefined { return this.storage.projectIconData(id) }
  listProjectCategories(): string[] { return this.storage.listProjectCategories() }

  createProjectCategory(value: string): string[] {
    const name = categoryName(value)
    return this.storage.withTaskWrite(() => {
      if (this.listProjectCategories().includes(name)) throw new Error('分类名称已存在')
      this.storage.insertCategory(name)
      return this.listProjectCategories()
    })
  }

  private changeCategory(oldName: string, newName: string): string[] {
    return this.storage.withTaskWrite(() => {
      const names = this.listProjectCategories()
      if (!names.includes(oldName)) throw new Error('分类不存在')
      if (newName !== oldName && names.includes(newName)) throw new Error('分类名称已存在')
      if (oldName !== newName) this.storage.replaceCategory(oldName, newName)
      return this.listProjectCategories()
    })
  }

  renameProjectCategory(oldName: string, newName: string): string[] {
    return this.changeCategory(categoryName(oldName), categoryName(newName))
  }

  removeProjectCategory(name: string): string[] {
    return this.changeCategory(categoryName(name), '')
  }

  createProject(input: ProjectInput, options?: CreateProjectOptions): Project {
    const category = categoryName(input.category ?? '', true)
    return this.storage.withTaskWrite(() => {
      const project = this.storage.createProject({ ...input, category }, options)
      if (category) this.storage.insertCategory(category)
      return project
    })
  }
  importProject(input: ProjectImportInput): Project {
    const category = categoryName(input.category ?? '', true)
    return this.storage.withTaskWrite(() => {
      const project = this.storage.importProject({ ...input, category })
      if (category) this.storage.insertCategory(category)
      return project
    })
  }
  mutateAttachments(kind: AttachmentOwnerKind, projectId: string, id: string, mutate: AttachmentMutation): TaskAttachment[] | null {
    return this.storage.mutateAttachments(kind, projectId, id, mutate)
  }
  listRequirements(projectId: string): Requirement[] { return this.storage.listRequirements(projectId) }
  pageTasks(projectId: string, query: TaskPageQuery): TaskPageResult { return this.storage.pageTasks(projectId, query) }
  /** 汇总指定项目的需求或 BUG 状态，不返回任务明细。 */
  taskStatusCounts(projectId: string, kind: TaskKind): TaskStatusCount[] { return this.storage.taskStatusCounts(projectId, kind) }
  taskFilterOptions(kind: TaskKind, projectId: string): TaskFilterOptions { return this.storage.taskFilterOptions(kind, projectId) }
  withTaskWrite<T>(callback: () => T): T { return this.storage.withTaskWrite(callback) }
  /** 查询批量任务快照，调用者按 ID 匹配，不能依赖返回顺序。 */
  taskBatchRows(projectId: string, ids: string[]): TaskBatchRow[] { return this.storage.taskBatchRows(projectId, ids) }
  /** 独立调用也保证原子性；嵌套写入沿用外层事务。 */
  applyTaskBatch(projectId: string, changes: TaskBatchChange[]): void {
    this.storage.withTaskWrite(() => this.storage.applyTaskBatch(projectId, changes))
  }
  createRequirement(projectId: string, input: RequirementInput): Requirement { return this.storage.createRequirement(projectId, input) }
  updateRequirement(id: string, input: RequirementInput): Requirement | null { return this.storage.updateRequirement(id, input) }
  deleteRequirement(id: string): void { this.storage.deleteRequirement(id) }
  listBugs(projectId: string): Bug[] { return this.storage.listBugs(projectId) }
  createBug(projectId: string, input: BugInput): Bug { return this.storage.createBug(projectId, input) }
  updateBug(id: string, input: BugInput): Bug | null { return this.storage.updateBug(id, input) }
  deleteBug(id: string): void { this.storage.deleteBug(id) }
  listInspirations(projectId?: string, paging?: { limit?: number; offset?: number }): Inspiration[] { return this.storage.listInspirations(projectId, paging) }
  createInspiration(input: InspirationInput): Inspiration { return this.storage.createInspiration(input) }
  updateInspiration(id: string, input: InspirationInput): Inspiration | null { return this.storage.updateInspiration(id, input) }
  deleteInspiration(id: string): void { this.storage.deleteInspiration(id) }
  listMaterialFolders(projectId: string) { return this.storage.listMaterialFolders(projectId) }
  createMaterialFolder(projectId: string, name: string, parentId?: string | null) { return this.storage.createMaterialFolder(projectId, name, parentId) }
  renameMaterialFolder(id: string, name: string) { return this.storage.renameMaterialFolder(id, name) }
  deleteMaterialFolder(id: string): void { return this.storage.deleteMaterialFolder(id) }
  listMaterials(projectId: string, query?: { tag?: string; kind?: MaterialKind; query?: string; folderId?: string | null }): Material[] { return this.storage.listMaterials(projectId, query) }
  listMaterialTags(projectId: string): Array<{ tag: string; count: number }> { return this.storage.listMaterialTags(projectId) }
  createMaterial(input: MaterialInput): Material { return this.storage.createMaterial(input) }
  getMaterial(id: string): Material | null { return this.storage.getMaterial(id) }
  updateMaterial(id: string, input: Partial<Pick<MaterialInput, 'tags' | 'note' | 'rating' | 'status' | 'folderId'>>): Material | null { return this.storage.updateMaterial(id, input) }
  deleteMaterial(id: string): void { this.storage.deleteMaterial(id) }
  listVersions(projectId: string): ReleaseVersionWithBuilds[] { return this.storage.listVersions(projectId) }
  pageVersions(projectId: string, query: VersionPageQuery): VersionPageResult { return this.storage.pageVersions(projectId, query) }
  versionFilterOptions(projectId: string): VersionFilterOptions { return this.storage.versionFilterOptions(projectId) }
  getVersionContainer(id: string): ReleaseVersionWithBuilds | null { return this.storage.getVersionContainer(id) }
  getReleaseVersion(id: string): ReleaseVersion | null { return this.storage.getReleaseVersion(id) }
  createVersionContainer(projectId: string, input: VersionContainerInput): ReleaseVersion { return this.storage.createVersionContainer(projectId, input) }
  updateVersionContainer(id: string, input: Partial<VersionContainerInput> & { status?: ReleaseVersionStatus; releaseAt?: string; notes?: string; downloadUrl?: string }): ReleaseVersion | null {
    return this.storage.updateVersionContainer(id, input)
  }
  removeVersionContainer(id: string): void { return this.storage.removeVersionContainer(id) }
  addVersionBuild(input: VersionBuildInput): VersionBuild { return this.storage.addVersionBuild(input) }
  updateVersionBuild(id: string, input: Partial<VersionBuildInput & { buildNumber: string }>): VersionBuild | null {
    return this.storage.updateVersionBuild(id, input)
  }
  removeVersionBuild(id: string): void { return this.storage.removeVersionBuild(id) }
  transferVersionItems(payload: { requirementIds: string[]; bugIds: string[]; targetVersionId: string | null }): void {
    return this.storage.transferVersionItems(payload)
  }
  linkBuildItems(payload: { buildId: string | null; requirementIds: string[]; bugIds: string[] }): void {
    return this.storage.linkBuildItems(payload)
  }
  generateVersionChangelog(versionId: string): { added: string[]; improved: string[]; fixed: string[] } {
    return this.storage.generateVersionChangelog(versionId)
  }
  listVersionCopies(versionId: string): VersionAppStoreCopy[] { return this.storage.listVersionCopies(versionId) }
  putVersionCopy(copy: VersionAppStoreCopy): void { this.storage.putVersionCopy(copy) }
  deleteVersionCopies(versionId: string): void { this.storage.deleteVersionCopies(versionId) }
  updateProject(id: string, input: ProjectInput): Project | null {
    if (input.category == null) return this.storage.updateProject(id, input)
    const category = categoryName(input.category, true)
    return this.storage.withTaskWrite(() => {
      const project = this.storage.updateProject(id, { ...input, category })
      if (project && category) this.storage.insertCategory(category)
      return project
    })
  }

  updateProjectPath(id: string, directory: string, vaultRoot: string | null): Project | null {
    return this.storage.updateProjectPath(id, directory, vaultRoot)
  }
  deleteProject(id: string): void { this.storage.deleteProject(id) }
  findProjectByDirectory(directory: string, excludeId?: string): Project | null {
    return this.storage.findProjectByDirectory(directory, excludeId)
  }
  findProjectByVaultRoot(vaultRoot: string, excludeId?: string): Project | null {
    return this.storage.findProjectByVaultRoot(vaultRoot, excludeId)
  }

  getProject(id: string): Project | null { return this.storage.getProject(id) }
  setVaultRoot(projectId: string, rootPath: string | null): void { this.storage.setVaultRoot(projectId, rootPath) }
  listVaultPermissions(projectId: string): VaultPermission[] { return this.storage.listVaultPermissions(projectId) }
  upsertVaultPermission(permission: VaultPermission): VaultPermission {
    return this.storage.upsertVaultPermission(permission)
  }
  deleteVaultPermission(projectId: string, path: string): void {
    this.storage.deleteVaultPermission(projectId, path)
  }
  deleteVaultPermissionsForProject(projectId: string): void {
    this.storage.deleteVaultPermissionsForProject(projectId)
  }
  resetAll(): void { this.storage.resetAll() }
}
