import type { Project } from '../shared/models'

/** 项目栏支持的排序方式：最近修改 / 最新创建 / 名称。 */
export const PROJECT_SORTS = ['updated', 'created', 'name'] as const
export type ProjectSort = (typeof PROJECT_SORTS)[number]

export const PROJECT_SORT_STORAGE_KEY = 'fb.projectSort'

export function isProjectSort(value: unknown): value is ProjectSort {
  return value === 'updated' || value === 'created' || value === 'name'
}

/** 读取上次选择的排序方式；旧值或读不到 localStorage 时沿用原来的更新时间倒序。 */
export function loadProjectSort(): ProjectSort {
  try {
    const saved = localStorage.getItem(PROJECT_SORT_STORAGE_KEY)
    return isProjectSort(saved) ? saved : 'updated'
  } catch {
    return 'updated'
  }
}

export function saveProjectSort(sort: ProjectSort): void {
  try {
    localStorage.setItem(PROJECT_SORT_STORAGE_KEY, sort)
  } catch {
    /* localStorage 不可用时仅本次会话生效 */
  }
}

function timeValue(value: string): number {
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : 0
}

/** 名称按界面语言本地化排序（中文走拼音），数字自然排序；时间排序用创建时间与名称兜底。 */
export function sortProjects(projects: readonly Project[], sort: ProjectSort, locale: string): Project[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
  const byName = (left: Project, right: Project) => collator.compare(left.name, right.name)
  const byId = (left: Project, right: Project) => left.id.localeCompare(right.id)
  const byCreated = (left: Project, right: Project) => timeValue(right.createdAt) - timeValue(left.createdAt)

  return [...projects].sort((left, right) => {
    if (sort === 'name') return byName(left, right) || byCreated(left, right) || byId(left, right)
    const updatedOrder = timeValue(right.updatedAt) - timeValue(left.updatedAt)
    if (sort === 'updated') return updatedOrder || byCreated(left, right) || byName(left, right) || byId(left, right)
    return byCreated(left, right) || updatedOrder || byName(left, right) || byId(left, right)
  })
}
