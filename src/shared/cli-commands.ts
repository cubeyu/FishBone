/** Data-only hints in tools/list. Older servers can use the same naming convention. */
export const CLI_META = 'fishbone.dev/cli'
export interface CliCommand {
  path: string
  positional?: string[]
  fixed?: Record<string, string>
}

function command(path: string, positional: string[] = [], fixed?: Record<string, string>): CliCommand {
  return { path, ...(positional.length && { positional }), ...(fixed && { fixed }) }
}

// Only nonstandard names and conveniences go here. Argument types and permissions always come from MCP.
const shortcuts: Record<string, CliCommand[]> = {
  get_project_context: [command('project context', ['project']), command('project info', ['project'])],
  create_project: [command('project create', ['name'])],
  list_tasks: [command('task list', [], { kind: 'requirement' }), command('bug list', [], { kind: 'bug' })],
  get_task: [command('task show', ['id']), command('bug show', ['id'])],
  create_task: [command('task add', ['title'], { kind: 'requirement' }), command('bug add', ['title'], { kind: 'bug' })],
  update_task: [command('task update', ['id']), command('bug update', ['id'])],
  batch_update_tasks: [command('task batch')],
  get_task_field_guide: [command('task guide'), command('bug guide')],
  search_knowledge: [command('doc search', ['query'])],
  search_documents: [command('doc find', ['query'])],
  read_document: [command('doc read', ['path'])],
  create_document: [command('doc create', ['path'])],
  write_document: [command('doc update', ['path'])],
  append_to_document: [command('doc append', ['path'])],
  move_document: [command('doc move', ['from', 'to'])],
  create_version: [command('version create', ['version'])],
  list_version_scope: [command('version scope', ['versionId'])],
  generate_version_changelog: [command('version notes', ['versionId'])],
  propose_capture: ['requirement', 'bug', 'inspiration', 'document'].map(kind => command(`capture ${kind}`, ['title'], { kind })),
  propose_close: [command('capture close', ['taskId']), command('task close', ['taskId']), command('bug close', ['taskId'])],
  get_proposal_status: [command('capture status', ['proposalId'])],
}

export function cliCommands(name: string): CliCommand[] {
  if (Object.hasOwn(shortcuts, name)) return shortcuts[name]
  const match = /^([a-z][a-z0-9]*)_([a-z][a-z0-9_]+)$/.exec(name)
  if (!match) return []
  const [, operation, subject] = match
  const [head, ...rest] = subject.split('_')
  const entity = head.endsWith('s') && !head.endsWith('ss') && !head.endsWith('us') ? head.slice(0, -1) : head
  const group = entity === 'document' ? 'doc' : entity
  const verb = operation === 'get' ? 'show' : operation
  const action = operation === 'get' && rest.length ? rest.join('-') : [...rest, verb].join('-')
  return [command(`${group} ${action}`)]
}
