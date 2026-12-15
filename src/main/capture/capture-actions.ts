import type { CaptureApproveResult, CaptureItem, CloseDraft } from '../../shared/capture'
import { normalizeVaultPath } from '../../shared/vault-permissions'
import { VaultPermissionService } from '../vault/vault-permissions'
import { resolveDomainProject } from '../mcp/mcp-domain'
import { mcpWriteDenial, readMcpConfig } from '../mcp/mcp-config'
import type { ProjectDatabase } from '../db/project-database'
import type { VaultService } from '../vault/vault-service'
import { TaskService } from '../tasks/task-service'
import { findTaskRow, taskKindName } from '../tasks/task-presenter'
import type { TaskKind } from '../tasks/task-fields'

const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3'])
const SEVERITIES = new Set(['blocker', 'critical', 'major', 'minor'])

function stamp(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
}

function sourceLabel(item: CaptureItem): string {
  return item.source ? `Agent 讨论 · ${item.source}` : 'Agent 讨论'
}

function requirementDescription(item: CaptureItem & { summary: string }): string {
  return ['## 背景', item.summary, '', '## 来源', `- ${sourceLabel(item)}`, `- 收录时间：${stamp()}`].join('\n')
}

function bugDescription(item: CaptureItem & { summary: string }): string {
  return ['## 现象', item.summary, '', '## 来源', `- ${sourceLabel(item)}`, `- 记录时间：${stamp()}`].join('\n')
}

function safeFileName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/\s+/g, ' ').trim()
  return [...(cleaned || '未命名讨论')].slice(0, 60).join('')
}

function documentContent(item: CaptureItem & { title: string; summary: string }): string {
  const day = stamp().slice(0, 10)
  return [
    `# ${item.title}`,
    '',
    '适用范围：Agent 讨论形成的结论，供需求与实现参考。',
    `适用版本 · 最后核验：${day}`,
    '',
    item.summary,
    '',
    '## 来源',
    `- ${sourceLabel(item)}`,
    `- 收录时间：${stamp()}`,
  ].join('\n')
}

/** 已解析的关闭目标；只能由主进程从数据库生成，不能信任 Agent 传入的展示标题。 */
export type CloseTarget = Required<Pick<CloseDraft, 'taskId' | 'project' | 'taskKind' | 'title' | 'expectedStatus' | 'targetStatus'>> & { projectName: string }

/** 提交时固定唯一目标，关键词多匹配时停止，交由调用方用 list_tasks 选定 ID。 */
export function resolveCloseTarget(database: ProjectDatabase, args: Record<string, unknown>): CloseTarget {
  const owner = args.project === undefined ? undefined : resolveDomainProject(database, args.project)
  const id = String(args.taskId ?? '').trim()
  const query = String(args.taskQuery ?? '').trim().toLowerCase()
  if (!id && !query) throw new Error('请提供 taskId 或 taskQuery')
  let found = id ? findTaskRow(database, id) : null
  if (!id) {
    for (const project of owner ? [owner] : database.listProjects()) {
      for (const kind of ['requirements', 'bugs'] as const) {
        const rows = kind === 'requirements' ? database.listRequirements(project.id) : database.listBugs(project.id)
        for (const row of rows) {
          if (!row.title.toLowerCase().includes(query)) continue
          if (found) throw new Error('匹配到多个任务，请用 list_tasks 确认后传入 taskId')
          found = { project, kind, row }
        }
      }
    }
  }
  if (!found || (owner && found.project.id !== owner.id)) throw new Error('找不到匹配的任务，请用 list_tasks 核对项目和任务 ID')
  return {
    project: found.project.id, projectName: found.project.name, taskId: found.row.id, title: found.row.title,
    taskKind: taskKindName(found.kind), expectedStatus: found.row.status,
    targetStatus: closeStatus(found.kind, String(args.status ?? 'auto')),
  }
}

function closeStatus(kind: TaskKind, requested: string | undefined): string {
  if (requested === 'dropped') return kind === 'bugs' ? 'wontfix' : 'dropped'
  if (requested === 'verified') return kind === 'requirements' ? 'done' : 'verified'
  if (requested === 'done') return kind === 'bugs' ? 'verified' : 'done'
  return kind === 'bugs' ? 'verified' : 'done'
}

/** 仅对提议绑定的项目和任务进行写入；返回实际保存的记录，不在确认时重新搜索。 */
export async function createCapturedItem(
  database: ProjectDatabase,
  vault: VaultService,
  item: CaptureItem,
): Promise<CaptureApproveResult> {
  // 卡片可能跨越一次重启或权限调整，不沿用提交时的授权。
  const denial = mcpWriteDenial(await readMcpConfig(), item.clientId)
  if (denial) return { ok: false, message: denial }
  if (item.action === 'close') {
    // 在同一写事务内检查和更新，防止其他窗口在确认期间改动状态或标题。
    return database.withTaskWrite(() => {
      const found = item.taskId ? findTaskRow(database, item.taskId) : null
      if (!found || found.project.id !== item.project || found.row.title !== item.title ||
          taskKindName(found.kind) !== item.taskKind || found.row.status !== item.expectedStatus ||
          closeStatus(found.kind, item.status) !== item.targetStatus) {
        return { ok: false, message: '任务已变更或提议缺少目标快照，请忽略此卡并重新提交。' }
      }
      const saved = new TaskService(database).save({
        project: found.project, kind: found.kind, fields: { status: item.targetStatus }, current: found.row,
      })
      return { ok: true, taskId: saved.row.id, kind: item.taskKind, title: saved.row.title, status: saved.row.status }
    })
  }

  const project = item.project ? database.getProject(item.project) : null
  if (!project) return { ok: false, message: '提议没有绑定有效项目，请忽略此卡并重新提交。' }

  if (item.kind === 'requirement' || item.kind === 'bug') {
    const service = new TaskService(database)
    const kind: TaskKind = item.kind === 'bug' ? 'bugs' : 'requirements'
    const fields: Record<string, unknown> = {
      title: item.title,
      description: item.kind === 'bug' ? bugDescription(item) : requirementDescription(item),
      source: sourceLabel(item),
    }
    if (item.acceptance) fields.acceptance = item.acceptance
    if (item.kind === 'requirement' && item.priority && PRIORITIES.has(item.priority)) fields.priority = item.priority
    if (item.kind === 'bug') {
      if (item.severity && SEVERITIES.has(item.severity)) fields.severity = item.severity
      if (item.repro) fields.reproSteps = item.repro
      if (item.environment) fields.environment = item.environment
    }
    const saved = service.saveFromArgs(project, kind, fields)
    return {
      ok: true,
      taskId: saved.row.id,
      kind: item.kind,
      title: saved.row.title,
      status: saved.row.status,
    }
  }

  if (item.kind === 'inspiration') {
    const created = database.createInspiration({
      projectId: project.id,
      content: `# ${item.title}\n\n${item.summary}\n\n来源：${sourceLabel(item)} · ${stamp()}`,
      source: sourceLabel(item),
      status: 'storage',
    })
    return { ok: true, taskId: created.id, kind: 'inspiration', title: item.title, status: 'storage' }
  }

  if (!project.vaultRoot) return { ok: false, message: `项目「${project.name}」还没有绑定知识库` }
  const group = (item.docGroup || '需求说明').replace(/^\/+|\/+$/g, '')
  const path = normalizeVaultPath(`${group}/${safeFileName(item.title)}.md`)
  // 收录与直写共用知识库限制，确认之前用户也可能刚刚锁定目录。
  const access = new VaultPermissionService(database).access(project.id, path)
  if (access.denyWrite || access.denyRead) return { ok: false, message: '目标分组受知识库权限限制，无法收录。' }
  const created = await vault.createDocument(project.id, path, documentContent(item))
  return { ok: true, taskId: created.path, kind: 'document', title: item.title, status: 'created' }
}
