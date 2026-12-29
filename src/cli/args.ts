import { lstat, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { CliError, object, type Field, type Tool, type Values } from './client'
import type { CliCommand } from '../shared/cli-commands'
import { MCP_REQUEST_LIMIT } from '../shared/mcp-transport'

export const flag = (name: string) => name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)
function invalid(message: string): never { throw new CliError('arguments', message) }

async function projectFromDirectory() {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const root = join(dir, '.fishbone')
    const file = join(root, 'project.json')
    try {
      if (!(await lstat(root)).isDirectory()) throw Error()
      const info = await lstat(file)
      if (!info.isFile() || info.size > 64 * 1024) throw Error()
      const data = JSON.parse(await readFile(file, 'utf8'))
      if (data.app !== 'FishBone' || typeof data.id !== 'string' || !data.id.trim()) throw Error()
      return data.id.trim()
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') invalid('项目标识无效，请显式传 --project。')
    }
    if (dirname(dir) === dir) return
  }
}

async function input(path: string) {
  if (path !== '-') {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > MCP_REQUEST_LIMIT) invalid('只接受不超过 2 MiB 的普通文件。')
    return readFile(path, 'utf8')
  }
  if (process.stdin.isTTY) invalid('请通过管道提供标准输入。')
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    text += chunk
    if (text.length > MCP_REQUEST_LIMIT) invalid('标准输入超过 2 MiB。')
  }
  if (Buffer.byteLength(text) > MCP_REQUEST_LIMIT) invalid('标准输入超过 2 MiB。')
  return text
}

function json(value: string, label: string): unknown {
  try { return JSON.parse(value) } catch { invalid(`${label} 需要有效的 JSON。`) }
}

export function types(field: Field): string[] {
  const options = field.anyOf ?? field.oneOf
  if (options) return options.flatMap(types)
  return Array.isArray(field.type) ? field.type : field.type ? [field.type] : []
}

function convert(key: string, field: Field, value: string) {
  const kinds = types(field)
  if (value === 'null' && kinds.includes('null')) return null
  if (kinds.includes('string') || !kinds.length) return value
  const parsed = json(value, `--${flag(key)}`)
  if (kinds.includes('array') && Array.isArray(parsed)) return parsed
  if (kinds.includes('object') && object(parsed)) return parsed
  if (kinds.includes('integer') && Number.isSafeInteger(parsed)) return parsed
  if (kinds.includes('number') && Number.isFinite(parsed)) return parsed
  if (kinds.includes('boolean') && typeof parsed === 'boolean') return parsed
  invalid(`--${flag(key)} 类型应为 ${kinds.join(' | ')}。`)
}

export async function argumentsFor(tool: Tool, command: CliCommand, argv: string[]) {
  const fields = tool.inputSchema.properties ?? {}
  const options: Record<string, { type: 'string' | 'boolean'; multiple: true }> = Object.create(null)
  const keys = new Map<string, string>()
  for (const key of Object.keys(fields)) {
    for (const name of [key, flag(key)]) {
      if (!/^[A-Za-z][\w-]*$/.test(name)) continue
      options[name] = { type: 'string', multiple: true }
      keys.set(name, key)
    }
  }
  options.args = { type: 'string', multiple: true }
  options.yes = { type: 'boolean', multiple: true }
  if (Object.hasOwn(fields, 'content') && !keys.has('file')) options.file = { type: 'string', multiple: true }
  const { values, positionals } = parseArgs({ args: argv, options, strict: true, allowPositionals: true })
  const args: Values = Object.create(null)
  function put(key: string, value: unknown) {
    if (['__proto__', 'constructor', 'prototype'].includes(key) || (!Object.hasOwn(fields, key) && tool.inputSchema.additionalProperties === false)) invalid(`不支持参数 ${key}。`)
    if (Object.hasOwn(args, key)) invalid(`参数 ${key} 重复。`)
    args[key] = value
  }
  for (const [key, value] of Object.entries(command.fixed ?? {})) put(key, value)
  positionals.forEach((text, i) => {
    const key = command.positional?.[i]
    if (!key || !Object.hasOwn(fields, key)) invalid('位置参数过多，请用 --help 查看参数。')
    put(key, convert(key, fields[key], text))
  })
  for (const [name, arguments_] of Object.entries(values)) {
    if (!arguments_ || arguments_.length !== 1) invalid(`--${name} 重复。`)
    const value = String(arguments_[0])
    if (name === 'yes') continue
    if (name === 'args') {
      const supplied = json(value === '-' ? await input('-') : value, '--args')
      if (!object(supplied)) invalid('--args 必须是 JSON 对象。')
      for (const [key, v] of Object.entries(supplied)) put(key, v)
    } else if (name === 'file' && !keys.has('file')) put('content', await input(value))
    else {
      const key = keys.get(name)
      if (!key) invalid(`未知参数 --${name}`)
      put(key, convert(key, fields[key], value))
    }
  }
  const write = tool.annotations?.readOnlyHint !== true && !(tool.name === 'batch_update_tasks' && (args.mode === undefined || args.mode === 'preview'))
  if (write && !values.yes) throw new CliError('confirmation_required', '写入前请核对目标和参数，经用户确认后显式传 --yes。')
  if (Object.hasOwn(fields, 'project') && args.project === undefined) {
    const project = process.env.FISHBONE_PROJECT?.trim() || (!write && await projectFromDirectory())
    if (project) args.project = project
    else if (!(tool.name === 'propose_close' && args.taskId)) invalid('请显式指定 --project <ID 或唯一名称>，可用 fishbone project list 查看。')
  }
  const missing = tool.inputSchema.required?.filter(k => !Object.hasOwn(args, k)) ?? []
  if (missing.length) invalid(`缺少参数：${missing.map(k => '--' + flag(k)).join(' ')}`)
  return { args, write }
}
