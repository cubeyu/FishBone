import type { ActivityDescriptor } from '../activity-feed'
import type { ActivityAction, ActivityDomain, ActivitySubject } from '../../shared/activity'
import type { DataChangeDomain } from '../../shared/data-change'

const domains: Readonly<Record<string, ActivityDomain>> = {
  knowledge: 'knowledge', versions: 'version', tasks: 'task', inspirations: 'inspiration', basic: 'project',
}

/** 调用记录的域（单数）→ 界面要重拉的域（复数）；other（如 propose_capture）不触发刷新 */
const changeDomains: Partial<Record<ActivityDomain, DataChangeDomain>> = {
  project: 'projects', task: 'tasks', version: 'versions', inspiration: 'inspirations', knowledge: 'knowledge',
}

export function dataChangeDomain(domain: ActivityDomain): DataChangeDomain | null {
  return changeDomains[domain] ?? null
}

/** All strings returned by this classifier come from a closed taxonomy. */
export function classifyTool(name: string, group: string, write: boolean): ActivityDescriptor {
  const domain = domains[group] ?? 'other'
  let subject: ActivitySubject = domain === 'knowledge' ? 'document' : domain === 'materials' ? 'material' : domain
  if (name === 'knowledge_index_status') subject = 'vault'
  if (name === 'create_folder') subject = 'folder'
  if (name.includes('build')) subject = 'build'
  if (name.includes('attachment')) subject = 'other'
  let action: ActivityAction = 'read'
  if (write) {
    if (name.startsWith('create_') || name.startsWith('add_')) action = 'create'
    else if (name.startsWith('delete_') || name.startsWith('remove_')) action = 'delete'
    else if (name.startsWith('append_')) action = 'append'
    else if (name.startsWith('move_') || name.startsWith('transfer_')) action = 'move'
    else action = 'update'
  }
  return { domain, subject, action }
}
