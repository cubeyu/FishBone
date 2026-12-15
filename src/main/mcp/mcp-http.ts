import http from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { ProjectDatabase } from '../db/project-database'
import type { VaultService } from '../vault/vault-service'
import type { VaultPermissionService } from '../vault/vault-permissions'
import type { CaptureInbox } from '../capture/capture-inbox'
import { DEFAULT_MCP_HTTP_PORT, createFishboneMcpServer, type McpAccessKey } from './mcp-server'
import type { DataChangeDomain } from '../../shared/data-change'

/** HTTP 端点的固定路径：客户端配置里只需填 host + 端口 */
const MCP_HTTP_PATH = '/mcp'

/** 单次请求体上限：MCP 参数都是小 JSON，超过即拒绝，避免内存被大包拖垮 */
const MAX_BODY_BYTES = 2 * 1024 * 1024
/** 同时在跑的服务实例上限，超出返回 429 */
const MAX_SESSIONS = 32
/** 本地回环常见写法；Host/Origin 不是这些一律拒绝，挡 DNS 重绑定 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

export interface McpHttpHandle {
  url: string
  port: number
  close(): Promise<void>
}

export interface McpHttpOptions {
  port?: number
  /** 当前凭证列表：每次请求实时读取，增删凭证无需重启端点 */
  keys: () => McpAccessKey[]
  /** 鉴权成功后回调，用于记录最近使用时间 */
  onUsed?: (key: McpAccessKey) => void
  /** 默认只绑回环地址，避免把项目数据暴露到局域网 */
  host?: string
  log?: (message: string) => void
}

interface Session {
  server: Server
  transport: StreamableHTTPServerTransport
}

/**
 * 恒定时间比较 Authorization 头，返回命中的凭证。
 * 逐条比较且早退只发生在长度不等时，避免按前缀猜测 token。
 */
function resolveKey(header: string | undefined, keys: readonly McpAccessKey[]): McpAccessKey | null {
  if (!header) return null
  const actual = Buffer.from(header)
  for (const key of keys) {
    const expected = Buffer.from(`Bearer ${key.token}`)
    if (actual.length === expected.length && timingSafeEqual(actual, expected)) return key
  }
  return null
}

function localHostname(value: string | undefined): boolean {
  if (!value) return false
  const host = value.replace(/^\[|\]$/g, '').split(':')[0]
  return LOCAL_HOSTS.has(host) || LOCAL_HOSTS.has(`[${host}]`)
}

/** Origin 只允许本地回环；浏览器发起的跨站请求会被挡在这里 */
function allowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true
  try {
    return localHostname(new URL(origin).host)
  } catch {
    return false
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) })
  res.end(payload)
}

/**
 * 启动本地 Streamable HTTP 端点，供同机多个 Agent 共用一份 MCP 服务。
 * 无状态模式：每个请求建一个服务实例与传输，不保存会话，客户端断开不会留下悬挂会话。
 * @param deps 数据库与知识库服务
 * @param options 端口、令牌、监听地址与日志回调
 * @returns 端点 URL、实际端口与关闭函数
 */
export async function startMcpHttpServer(
  deps: {
    database: ProjectDatabase
    vault: VaultService
    vaultPermissions: VaultPermissionService
    defaultProjectDir: () => string
    skillsDir?: string
    capture?: CaptureInbox
    /** 写工具成功后转发给宿主，由宿主合并后广播给界面 */
    onDataChanged?: (domain: DataChangeDomain) => void
  },
  options: McpHttpOptions,
): Promise<McpHttpHandle> {
  const host = options.host ?? '127.0.0.1'
  const log = options.log ?? (() => undefined)
  const sessions = new Set<Session>()

  const handler = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? '/', `http://${host}`).pathname
    if (path !== MCP_HTTP_PATH) {
      sendJson(res, 404, { error: 'not_found', hint: `端点路径是 ${MCP_HTTP_PATH}` })
      return
    }
    if (!allowedOrigin(req.headers.origin) || !localHostname(req.headers.host)) {
      sendJson(res, 403, { error: 'forbidden_host', hint: '只接受本机回环地址的请求' })
      return
    }
    const key = resolveKey(req.headers.authorization, options.keys())
    if (!key) {
      sendJson(res, 401, { error: 'unauthorized', hint: '需要 Authorization: Bearer <token>' })
      return
    }
    options.onUsed?.(key)
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { error: 'method_not_allowed', hint: '无状态模式只接受 POST' })
      return
    }
    const declared = Number(req.headers['content-length'] ?? 0)
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      res.setHeader('connection', 'close')
      sendJson(res, 413, { error: 'payload_too_large', hint: `单次请求体上限 ${MAX_BODY_BYTES} 字节` })
      req.destroy()
      return
    }
    if (sessions.size >= MAX_SESSIONS) {
      sendJson(res, 429, { error: 'too_many_requests', hint: '并发请求过多，稍后重试' })
      return
    }
    const server = createFishboneMcpServer(deps.database, deps.vault, deps.vaultPermissions, {
      skillsDir: deps.skillsDir,
      clientName: key.name,
      clientId: key.id,
      allowWrite: key.allowWrite,
      toolProfile: key.profile,
      defaultProjectDir: deps.defaultProjectDir,
      onDataChanged: deps.onDataChanged,
    }, deps.capture)
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    const session: Session = { server, transport }
    sessions.add(session)
    let closed = false
    const cleanup = () => {
      if (closed) return
      closed = true
      sessions.delete(session)
      void transport.close().catch(() => undefined)
      void server.close().catch(() => undefined)
    }
    transport.onclose = cleanup
    /* 注意：不能在 req 上挂 data 监听——会切到 flowing 模式，SDK 的 async 迭代读不到请求体。
       体积上限由 content-length 预检 + requestTimeout + maxConnections 共同兜底。 */
    req.on('aborted', cleanup)
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
      res.on('close', cleanup)
      res.on('finish', cleanup)
    } catch (error) {
      cleanup()
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error', message: (error as Error).message })
      else res.end()
    }
  }

  const httpServer = http.createServer((req, res) => { void handler(req, res) })
  httpServer.on('clientError', (_error, socket) => { socket.destroy() })
  // 慢连接与半开连接不排队等死：请求 30s、头 10s、空闲 5s
  httpServer.requestTimeout = 30_000
  httpServer.headersTimeout = 10_000
  httpServer.keepAliveTimeout = 5_000
  httpServer.maxConnections = 64

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(options.port ?? DEFAULT_MCP_HTTP_PORT, host, () => {
      httpServer.removeListener('error', reject)
      resolve()
    })
  })

  const address = httpServer.address()
  const port = typeof address === 'object' && address ? address.port : (options.port ?? DEFAULT_MCP_HTTP_PORT)
  const url = `http://${host}:${port}${MCP_HTTP_PATH}`
  log(`[mcp] HTTP 端点已启动 ${url}`)

  return {
    url,
    port,
    async close() {
      for (const session of [...sessions]) {
        sessions.delete(session)
        await session.transport.close().catch(() => undefined)
        await session.server.close().catch(() => undefined)
      }
      httpServer.closeAllConnections?.()
      await new Promise<void>((resolve) => httpServer.close(() => resolve()))
    },
  }
}
