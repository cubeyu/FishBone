import type { Project } from '../../shared/models'
import type { ProjectDatabase } from '../db/project-database'

export interface DomainTool {
  name: string
  description: string
  group: 'inspirations' | 'versions' | 'tasks'
  write: boolean
  inputSchema: {
    type: 'object'
    properties: Record<string, Record<string, unknown>>
    required?: string[]
    additionalProperties?: false
  }
  run(database: ProjectDatabase, args: Record<string, unknown>, userDataDir: string): unknown
}

/** 仅包含可公开的项目选择提示，搜索接口不应将它和磁盘异常混在一起。 */
export class ProjectSelectionError extends Error {}

/** 按 ID 或唯一名称选择项目。只读操作保留原默认项，写入不能按最近更新顺序猜测归属。 */
export function resolveDomainProject(database: ProjectDatabase, value: unknown, options: { write?: boolean; requireVault?: boolean } = {}): Project {
  const projects = database.listProjects()
  if (value === undefined) {
    if (options.write && projects.length > 1) throw new ProjectSelectionError('存在多个项目，请用 list_projects 获取目标项目 ID 并传入 project')
    const fallback = options.requireVault ? projects.find(project => project.vaultRoot) : projects[0]
    if (fallback) return fallback
  }
  const key = typeof value === 'string' ? value.trim() : ''
  if (!key) throw new ProjectSelectionError('找不到项目，请通过 list_projects 获取项目 ID')
  const byId = projects.find(project => project.id === key)
  if (byId) return byId
  const matches = projects.filter(project => project.name === key)
  if (matches.length === 1) return matches[0]
  throw new ProjectSelectionError(matches.length > 1 ? '有多个同名项目，请通过 list_projects 获取项目 ID' : '找不到项目，请通过 list_projects 获取项目 ID')
}
