import { argumentsFor } from './args'
import { CliError, commands, connect, type Tool } from './client'
import { catalogHelp, offlineHelp, toolHelp, version } from './help'
import { runSource, sourceCommands } from './source'
import type { CliCommand } from '../shared/cli-commands'

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const args = argv.filter(arg => arg !== '--json')
const isHelpFlag = (arg: string) => arg === '--help' || arg === '-h'

function selectTool(tools: Tool[], group: string, action: string) {
  const choices: { tool: Tool; command: CliCommand }[] = []
  for (const tool of tools) {
    if (group === 'call' || group === 'schema') {
      if (tool.name === action) choices.push({ tool, command: { path: `call ${tool.name}` } })
      continue
    }
    for (const command of commands(tool)) if (command.path === `${group} ${action}`) choices.push({ tool, command })
  }
  if (choices.length !== 1) throw new CliError('unknown_command', choices.length
    ? '命令名冲突，请使用 fishbone call <工具名>。' : '当前凭证没有这条命令，请用 fishbone capabilities --json 核对。')
  return choices[0]
}

let redact = (value: string) => value
async function run() {
  const [group, action, ...rest] = args
  if (group === '--version' || group === '-V') return asJson ? { version } : version
  if (group === 'source' && (!action || sourceCommands.includes(action))) return runSource(args.slice(1))
  const root = !group || isHelpFlag(group) || group === 'help'
  let client
  try { client = connect() }
  catch (error) {
    if (root && error instanceof CliError && error.code === 'not_bound') return offlineHelp(asJson)
    throw error
  }
  redact = client.redact
  const catalog = await client.catalog()
  const schema = group === 'schema' || action === 'schema'
  if (root || group === 'capabilities' || !action || isHelpFlag(action) || action === 'schema') {
    const all = root || group === 'capabilities' || group === 'schema'
    return catalogHelp(catalog, all ? undefined : group, asJson || schema)
  }
  const { tool, command } = selectTool(catalog.tools, group, action)
  if (args.some(isHelpFlag) || schema) return toolHelp(tool, command, asJson || schema)
  const { args: input, write } = await argumentsFor(tool, command, rest)
  if (write && catalog.allowWrite === false) throw new CliError('read_only', '当前凭证或服务为只读，未提交写入。')
  return client.call(tool.name, input)
}

run().then(value => {
  const output = !asJson && typeof value === 'string' ? value : JSON.stringify(value, null, asJson ? 0 : 2)
  process.stdout.write(redact(output) + '\n')
}).catch(error => {
  const code = error instanceof CliError ? error.code : 'invalid_input'
  const message = error instanceof Error ? error.message : '未知错误'
  const data = { error: { code, message, details: error instanceof CliError ? error.details : undefined } }
  process.stderr.write(redact(asJson ? JSON.stringify(data) : `fishbone: ${message}`) + '\n')
  process.exitCode = code === 'arguments' || code === 'invalid_input' ? 2 : 1
})
