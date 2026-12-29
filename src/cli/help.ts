import type { CliCommand } from '../shared/cli-commands'
import { flag, types } from './args'
import { CliError, commands, type Catalog, type Tool } from './client'
import { sourceCommands } from './source'

declare const __FB_VERSION__: string
export const version = __FB_VERSION__

const intro = `FishBone CLI ${version} · fishbone（快捷别名：fb）
  fishbone capabilities --json              当前凭证的能力与权限
  fishbone <分组> --help                    查看分组命令
  fishbone <分组> <操作> --help             查看参数和类型
  fishbone <分组> schema --json             获取分组参数定义
  fishbone schema <工具名> --json            获取单个工具定义
  fishbone call <工具名> --args '<JSON>'     按原名调用；--args - 从 stdin 读取
  fishbone source --help                    离线制作 FBS 数据源
  fishbone --version                        CLI 版本
写入需 --yes 和服务端授权；项目写入请指定 --project。`

export function offlineHelp(asJson: boolean) {
  return asJson ? { version, connected: false, local: sourceCommands } : `${intro}\n未绑定：在 FishBone 设置 → MCP 与技能中选择凭证。`
}

export function catalogHelp(catalog: Catalog, group: string | undefined, asJson: boolean) {
  const visible = (command: CliCommand) => !group || command.path.startsWith(`${group} `)
  const tools = catalog.tools.map(tool => ({ ...tool, commands: commands(tool) }))
    .filter(tool => !group || tool.commands.some(visible))
  if (group && !tools.length) throw new CliError('unknown_group', '当前凭证没有这个分组。')
  if (asJson) return { cliVersion: version, ...catalog, tools, local: { source: sourceCommands } }

  const access = catalog.allowWrite === undefined ? '权限由服务端检查' : catalog.allowWrite ? '允许写入' : '只读'
  const lines = tools.map(tool => {
    const paths = tool.commands.filter(visible).map(command => command.path)
    const label = paths.join(' / ') || `call ${tool.name}`
    return `  ${label}  ${tool.annotations?.readOnlyHint ? '' : '[写] '}${tool.name}`
  })
  return [
    group ? `fishbone ${group} · 使用 --help 查看操作参数` : intro,
    `FishBone ${catalog.appVersion ?? ''} · ${catalog.profile ?? 'MCP'} · ${access}`,
    ...lines.sort(),
  ].join('\n')
}

export function toolHelp(tool: Tool, command: CliCommand, asJson: boolean) {
  if (asJson) return { ...tool, command }
  const schema = tool.inputSchema
  const fields = Object.entries(schema.properties ?? {}).filter(([key]) => !Object.hasOwn(command.fixed ?? {}, key))
  const options = fields.map(([key, field]) => {
    const kind = types(field).join('|') || 'json'
    const required = schema.required?.includes(key) ? ' 必填' : ''
    return `  --${flag(key)} <${kind}>${required}  ${field.description ?? ''}`
  })
  return [
    `fishbone ${command.path} ${(command.positional ?? []).map(key => `<${key}>`).join(' ')}`,
    `${tool.name} · ${tool.annotations?.readOnlyHint ? '只读' : '写入需 --yes'}  ${tool.description ?? ''}`,
    ...options,
    ...(schema.properties?.content ? ['  --file <文件路径或 ->  从文件或标准输入读取 content'] : []),
    '  --args <JSON 或 ->     传入 JSON 对象；--json 输出机器可读结果',
  ].join('\n')
}
