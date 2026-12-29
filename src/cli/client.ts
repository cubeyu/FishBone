import { request } from 'node:http'
import { homedir } from 'node:os'
import { CLI_META, cliCommands, type CliCommand } from '../shared/cli-commands'
import { DEFAULT_MCP_HTTP_PORT, MCP_HTTP_PATH, MCP_REQUEST_LIMIT, localMcpPort, localMcpUrl } from '../shared/mcp-transport'
import { readCliBinding, validToken } from '../shared/node/cli-files'

export type Values = Record<string, unknown>
export interface Field {
  type?: string | string[]
  description?: string
  anyOf?: Field[]
  oneOf?: Field[]
}
export interface Tool {
  name: string
  description?: string
  inputSchema: {
    properties?: Record<string, Field>
    required?: string[]
    additionalProperties?: unknown
  }
  annotations?: { readOnlyHint?: boolean }
  _meta?: Values
}
export interface Catalog {
  appVersion?: string
  profile?: string
  allowWrite?: boolean
  tools: Tool[]
}
export class CliError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message) }
}
export function object(v: unknown): v is Values { return !!v && typeof v === 'object' && !Array.isArray(v) }

export function commands(tool: Tool): CliCommand[] {
  const paths = tool._meta?.[CLI_META]
  if (!Array.isArray(paths)) return cliCommands(tool.name)
  return paths.filter(row => object(row) && typeof row.path === 'string' && /^[a-z][a-z0-9-]* [a-z][a-z0-9-]*$/.test(row.path)
    && (!row.positional || (Array.isArray(row.positional) && row.positional.every(k => typeof k === 'string')))
    && (!row.fixed || object(row.fixed)))
}

// Never combine a user-supplied endpoint with the desktop application's saved token.
function binding() {
  const { FISHBONE_MCP_URL: url, FISHBONE_MCP_TOKEN: token } = process.env
  if (url !== undefined || token !== undefined) {
    return { url: url ?? localMcpUrl(DEFAULT_MCP_HTTP_PORT), token }
  }
  let saved
  try { saved = readCliBinding(homedir()) }
  catch { throw new CliError('invalid_config', 'CLI 配置无效或权限不安全，请在 FishBone 中重新绑定。') }
  if (!saved) throw new CliError('not_bound', '请在 FishBone 设置 → MCP 与技能中绑定 CLI 凭证，或设置 FISHBONE_MCP_TOKEN。')
  return saved.value
}

export function connect() {
  const { url, token } = binding()
  if (!validToken(token)) throw new CliError('invalid_config', '请使用有效的 FISHBONE_MCP_TOKEN，端点和凭证应来自同一配置。')
  const port = localMcpPort(url)
  if (!port) throw new CliError('invalid_endpoint', '只支持 http://127.0.0.1:<port>/mcp 本机端点。')
  let seq = 0
  const redact = (s: string) => s.split(token).join('[REDACTED]')

  // FishBone uses stateless Streamable HTTP with JSON responses. One POST, no redirects or retries.
  function rpc(method: string, params: Values): Promise<Values> {
    const id = ++seq
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    const bytes = Buffer.byteLength(body)
    if (bytes > MCP_REQUEST_LIMIT) throw new CliError('too_large', '请求超过 2 MiB，请缩小输入。')
    return new Promise((resolve, reject) => {
      const abort = AbortSignal.timeout(30_000)
      const fail = () => reject(new CliError('connection', abort.aborted ? '请求超时，请先核对执行结果。' : '无法连接 FishBone，请检查本机 MCP 服务和端口。'))
      const req = request({ hostname: '127.0.0.1', port, method: 'POST', path: MCP_HTTP_PATH, agent: false, signal: abort,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          'Content-Length': bytes, 'MCP-Protocol-Version': '2025-03-26' },
      }, res => {
        if (res.statusCode !== 200) {
          res.resume()
          reject(new CliError(`http_${res.statusCode}`, res.statusCode === 401 ? '凭证无效或已撤销，请重新绑定。' : `FishBone HTTP ${res.statusCode}`))
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('error', fail)
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 16 * 1024 * 1024) { reject(new CliError('too_large', '响应超过 16 MiB，请分页查询。')); res.destroy(); return }
          chunks.push(chunk)
        })
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (data.id !== id || data.jsonrpc !== '2.0') throw Error()
            if (data.error) return reject(new CliError('rpc', redact(String(data.error.message))))
            if (!object(data.result)) throw Error()
            resolve(data.result)
          } catch { reject(new CliError('protocol', '本机端点没有返回有效的 FishBone JSON-RPC 响应。')) }
        })
      })
      req.on('error', fail)
      req.end(body)
    })
  }

  async function catalog(): Promise<Catalog> {
    const tools: Tool[] = []
    let cursor: string | undefined
    const seen = new Set<string>()
    const info: Catalog = { tools }
    do {
      const data = await rpc('tools/list', cursor ? { cursor } : {})
      if (!Array.isArray(data.tools)) throw new CliError('protocol', '未返回工具清单。')
      const meta = object(data._meta) ? data._meta[CLI_META] : undefined
      if (object(meta)) {
        if (typeof meta.profile === 'string') info.profile = meta.profile
        if (typeof meta.appVersion === 'string') info.appVersion = meta.appVersion
        if (typeof meta.allowWrite === 'boolean') info.allowWrite = meta.allowWrite
      }
      for (const tool of data.tools) {
        if (typeof tool?.name !== 'string' || !object(tool.inputSchema) || !/^[\w.-]+$/.test(tool.name)) throw new CliError('protocol', '工具声明无效。')
        tools.push(tool)
      }
      cursor = typeof data.nextCursor === 'string' ? data.nextCursor : undefined
      if (cursor && (seen.has(cursor) || seen.size >= 100)) throw new CliError('protocol', '工具列表分页无效。')
      if (cursor) seen.add(cursor)
    } while (cursor)
    return info
  }

  async function call(name: string, args: Values) {
    const result = await rpc('tools/call', { name, arguments: args })
    const text = Array.isArray(result.content) ? result.content.filter(row => row.type === 'text').map(row => row.text).join('\n') : ''
    let value: unknown = result.structuredContent ?? text
    if (typeof value === 'string' && /^[\s]*[\[{]/.test(value)) {
      try { value = JSON.parse(value) } catch { /* ordinary Markdown */ }
    }
    if (result.isError) {
      const error = object(value) ? value : undefined
      throw new CliError(typeof error?.code === 'string' ? error.code : 'tool', redact(String(error?.message || text || '工具调用失败')), error)
    }
    return value
  }
  return { catalog, call, redact }
}
