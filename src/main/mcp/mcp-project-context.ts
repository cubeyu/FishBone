import type { Project } from '../../shared/models'
import { PROJECT_MEMORY_MAX_CHARS, PROJECT_TYPES } from '../../shared/models'
import { BUG_STATUS_OPTIONS, REQUIREMENT_STATUS_OPTIONS } from '../../shared/task-enums'
import type { TaskKind } from '../../shared/task-page'
import type { VersionPageQuery } from '../../shared/version-page'
import { resolveVaultAccess } from '../../shared/vault-permissions'
import type { ProjectDatabase } from '../db/project-database'
import { resolveStatus } from '../tasks/task-fields'
import type { VaultPermissionService } from '../vault/vault-permissions'
import type { VaultService } from '../vault/vault-service'

/** 单类版本最多返回三条；总数独立提供，避免输出随项目规模增长。 */
const VERSION_LIMIT = 3

/** 只包含可见文件总数；不可用时不透露异常细节、隐藏数量或权限配置。 */
interface KnowledgeOverview {
  bound: boolean
  status: 'unbound' | 'readable' | 'empty' | 'unavailable'
  readableFiles: number | null
}

/** 限制项目背景字段长度；入参为用户文本和上限，返回有界文本。 */
function brief(value: string | undefined, limit: number): string {
  return (value ?? '').slice(0, limit)
}

/** 每类只分组一次，合并历史中文状态；未识别状态仅计数，不回传原文。 */
function taskCounts(database: ProjectDatabase, projectId: string, kind: TaskKind) {
  const options = kind === 'requirements' ? REQUIREMENT_STATUS_OPTIONS : BUG_STATUS_OPTIONS
  const byStatus: Record<string, number> = Object.fromEntries(options.map(([status]) => [status, 0]))
  let total = 0, other = 0
  for (const { status, count } of database.taskStatusCounts(projectId, kind)) {
    const canonical = resolveStatus(kind, status ?? '')
    total += count
    if (canonical) byStatus[canonical] += count
    else other += count
  }
  return { total, byStatus, other }
}

/** 复用版本分页返回有界容器摘要；tab 决定活跃或已发布，返回数量和白名单元数据。 */
function versionOverview(database: ProjectDatabase, projectId: string, tab: 'open' | 'released') {
  /** formal 排除测试包子行；已发布按实际发布时间、活跃按版本号倒序。 */
  const query: VersionPageQuery = {
    tab, type: 'formal', sortKey: tab === 'released' ? 'released' : 'version',
    sortDir: 'desc', limit: VERSION_LIMIT, offset: 0,
  }
  /** 数据层完成筛选和排序；只白名单输出字段，省略说明、下载路径和测试包正文。 */
  const page = database.pageVersions(projectId, query)
  return {
    total: page.total,
    items: page.rows.filter((row) => row.kind === 'version').slice(0, VERSION_LIMIT).map(({ container }) => ({
      id: container.id,
      version: brief(container.version, 64),
      status: container.status,
      plannedAt: container.plannedAt,
      releaseAt: container.releaseAt,
      requirementCount: container.requirementCount,
      bugCount: container.bugCount,
    })),
  }
}

/** 读取知识库目录元数据并在返回前复核绑定与权限；异常只影响知识库概况，不读取正文。 */
async function knowledgeOverview(
  database: ProjectDatabase, project: Project, vault: VaultService, permissions: VaultPermissionService | undefined,
): Promise<KnowledgeOverview> {
  if (!project.vaultRoot) return { bound: false, status: 'unbound', readableFiles: 0 }
  /** 缺少权限服务时关闭读取；统一状态不暴露锁或错误来源。 */
  const unavailable: KnowledgeOverview = { bound: true, status: 'unavailable', readableFiles: null }
  if (!permissions) return unavailable
  try {
    // 读锁目录整棵跳过；扫描期间读锁变化仅重试一次，持续变化或换绑则不返回旧计数。
    const readLocks = () => permissions.list(project.id).filter(row => row.denyRead)
    for (let attempt = 0; attempt < 2; attempt++) {
      if (database.getProject(project.id)?.vaultRoot !== project.vaultRoot) return unavailable
      const rows = readLocks()
      const snapshot = JSON.stringify(rows)
      const { docs } = await vault.countEntries(project.id, rows.length
        ? relative => !resolveVaultAccess(rows, project.vaultRoot, relative).denyRead : undefined)
      if (database.getProject(project.id)?.vaultRoot !== project.vaultRoot) return unavailable
      if (snapshot === JSON.stringify(readLocks())) {
        return { bound: true, status: docs ? 'readable' : 'empty', readableFiles: docs }
      }
    }
    return unavailable
  } catch {
    return unavailable
  }
}

/**
 * 已严格解析项目的只读 MCP 摘要。database/vault/permissions 沿用服务器实例，project 由调用方解析。
 * 返回有界背景、需求/BUG 状态计数、最多各三条版本与权限过滤后的知识库概况，不含正文或本机路径字段。
 */
export async function getProjectContext(
  database: ProjectDatabase, project: Project, vault: VaultService, permissions: VaultPermissionService | undefined,
) {
  /** 在进入异步知识库扫描前完成同步业务快照。 */
  const requirements = taskCounts(database, project.id, 'requirements')
  /** BUG 状态单独聚合，不与需求状态合并。 */
  const bugs = taskCounts(database, project.id, 'bugs')
  /** 当前活跃容器，仅包含 planning/developing/testing。 */
  const active = versionOverview(database, project.id, 'open')
  /** 最近正式发布容器，按发布时间而非版本号选取。 */
  const released = versionOverview(database, project.id, 'released')
  return {
    project: {
      id: project.id,
      name: brief(project.name, 160),
      description: brief(project.description, 1000),
      category: brief(project.category, 160),
      status: project.status,
      types: PROJECT_TYPES.filter((type) => project.types?.includes(type)),
      languages: project.languages ?? [],
    },
    requirements,
    bugs,
    versions: {
      active: active.items, activeTotal: active.total,
      recentReleased: released.items, releasedTotal: released.total,
      limit: VERSION_LIMIT,
    },
    memory: project.memory?.trim() ? brief(project.memory, PROJECT_MEMORY_MAX_CHARS) : null,
    knowledge: await knowledgeOverview(database, project, vault, permissions),
  }
}
