import { createHash, randomUUID } from 'node:crypto'
import type { ProjectDatabase, TaskBatchChange } from '../db/project-database'
import { parseTaskPatch, resolveStatus } from '../tasks/task-fields'
import { taskKindName } from '../tasks/task-presenter'

/** 只有通过工具参数白名单的字段才能参与预览和提交。 */
type BatchItem = TaskBatchChange['fields'] & { id: string; expectedStatus?: string }
type BatchResult = {
  id: string
  result: 'preview' | 'updated' | 'unchanged' | 'invalid' | 'conflict' | 'skipped'
  kind?: string
  title?: string
  message?: string
  before?: Record<string, string | null>
  after?: TaskBatchChange['fields']
}

/** HTTP 每次请求重建 server，预览按数据库实例共享；仅保留短期指纹，不缓存任务内容。 */
type Preview = { owner: string; projectId: string; expires: number; hashes: string[] }
const previewStores = new WeakMap<ProjectDatabase, Map<string, Preview>>()
const previewLifetime = 10 * 60 * 1000
const previewLimit = 128

/** 读取仍有效的预览，重启、过期或被淘汰后均要求重新预览。 */
function activePreviews(database: ProjectDatabase) {
  const store = previewStores.get(database) ?? new Map<string, Preview>()
  previewStores.set(database, store)
  const now = Date.now()
  for (const [token, preview] of store) if (preview.expires <= now) store.delete(token)
  return store
}

/** 参数已由 MCP schema 验证。按请求顺序给出逐项差异，提交时在同一个同步写事务内复核和落库。 */
export function batchUpdateTasks(database: ProjectDatabase, projectId: string, args: Record<string, unknown>, clientId?: string) {
  const items = args.items as BatchItem[]
  const ids = items.map(item => item.id.trim())
  const commit = args.mode === 'commit'
  const mode = commit ? 'commit' : 'preview'
  const owner = clientId ?? ''
  const store = activePreviews(database)
  const token = args.previewToken as string | undefined
  const previous = token ? store.get(token) : undefined
  const skipped = ids.map(id => ({ id, result: 'skipped' as const }))
  /** 任意一项失败时，其余项明确标记跳过，不能把预览误读成写入。 */
  const reject = (message: string, results: BatchResult[] = skipped) => ({
    ok: false, projectId, mode, message, updatedCount: 0,
    results: results.map(row => row.result === 'invalid' || row.result === 'conflict' ? row : { id: row.id, result: 'skipped' }),
  })
  if (commit) {
    if (!token || !previous || previous.owner !== owner || previous.projectId !== projectId || previous.hashes.length !== ids.length) {
      return reject('预览已失效或与本批不符，请用原凭证重新预览并确认')
    }
    // 领取后不允许重复提交，包括冲突和存储错误；其他凭证不能消耗此预览。
    store.delete(token)
  } else if (token !== undefined) return reject('预览不传 previewToken；确认后须显式传 mode=commit')

  /** 预览不取写锁；提交时从数据库重新读取，绝不沿用预览时的行对象。 */
  const run = () => {
    if (!database.getProject(projectId)) return reject('请用 list_projects 获取准确的项目 ID')
    const rows = database.taskBatchRows(projectId, ids)
    const changes: TaskBatchChange[] = []
    const hashes: string[] = []
    const results = items.map((item, index): BatchResult => {
      const id = ids[index]
      const matches = rows.filter(row => row.id === id)
      if (ids.indexOf(id) !== ids.lastIndexOf(id)) return { id, result: 'invalid', message: '同一任务不能重复提交' }
      if (matches.length !== 1) return { id, result: commit ? 'conflict' : 'invalid', message: '当前项目找不到唯一任务' }
      const row = matches[0]
      const kind = 'priority' in row ? 'requirements' : 'bugs'
      const parsed = parseTaskPatch(item, kind, { partial: true })
      if (!parsed.ok) return { id, result: 'invalid', message: parsed.error }
      const fields: TaskBatchChange['fields'] = parsed.patch
      if (!Object.keys(fields).length) return { id, result: 'invalid', message: '请指定要修改的字段' }
      const current = resolveStatus(kind, row.status) ?? row.status
      const expected = item.expectedStatus === undefined ? undefined : resolveStatus(kind, item.expectedStatus) ?? item.expectedStatus.trim()
      if (expected !== undefined && expected !== current) return { id, result: 'conflict', message: `当前状态为 ${current}，请重新核对` }
      // 全行参与指纹，避免时间戳同毫秒或只改正文时漏判；解析后的字段顺序固定。
      const hash = createHash('sha256').update(JSON.stringify([row, kind, expected, fields])).digest('hex')
      if (previous && previous.hashes[index] !== hash) return { id, result: 'conflict', message: '任务或修改内容已变化，请重新预览' }
      hashes.push(hash)
      const before: Record<string, string | null> = {}
      let changed = false
      for (const key of Object.keys(fields) as (keyof TaskBatchChange['fields'])[]) {
        const value = row[key] ?? null
        before[key] = value
        if ((value ?? '') !== fields[key]) changed = true
      }
      if (changed) changes.push({ id, kind, fields })
      return { id, kind: taskKindName(kind), title: row.title.slice(0, 120), before, after: fields,
        result: !changed ? 'unchanged' : commit ? 'updated' : 'preview' }
    })
    if (results.some(row => row.result === 'invalid' || row.result === 'conflict')) return reject('存在无效条目或冲突，整批未写入', results)
    const summary = { ok: true, projectId, mode, results, updatedCount: commit ? changes.length : 0 }
    if (!changes.length) return summary
    if (commit) {
      database.applyTaskBatch(projectId, changes)
      return summary
    }
    const previewToken = randomUUID()
    const expires = Date.now() + previewLifetime
    if (store.size >= previewLimit) store.delete(store.keys().next().value!)
    store.set(previewToken, { owner, projectId, expires, hashes })
    return { ...summary, previewToken, expiresAt: new Date(expires).toISOString() }
  }
  try {
    return commit ? database.withTaskWrite(run) : run()
  } catch {
    return reject('批量操作失败，整批未写入，请检查存储后重新预览')
  }
}
