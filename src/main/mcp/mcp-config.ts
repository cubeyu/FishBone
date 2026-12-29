/** MCP 运行环境与开放配置（mcp.json：开关、写权限、HTTP 端点、访问凭证） */

import path from 'node:path'
import fs from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import type { McpToolProfile } from '../../shared/desktop-api'
import { DEFAULT_MCP_HTTP_PORT } from '../../shared/mcp-transport'

/**
 * MCP 运行环境。GUI 与 --mcp-http 进程都用 Electron app 懒加载得到；测试脚本可显式注入。
 */
export interface McpRuntime {
  version: string
  userDataDir: string
  exit(code: number): void
}

let mcpRuntime: McpRuntime | null = null

export function setMcpRuntime(runtime: McpRuntime): void {
  mcpRuntime = runtime
}

export function currentRuntime(): McpRuntime {
  if (!mcpRuntime) {
    const { app } = require('electron') as typeof import('electron')
    mcpRuntime = {
      version: app.getVersion(),
      userDataDir: process.env.FISHBONE_USER_DATA || app.getPath('userData'),
      exit: (code) => app.exit(code),
    }
  }
  return mcpRuntime
}

/** MCP 开放配置存放位置：<userData>/mcp.json */
export function mcpConfigPath(): string {
  return path.join(currentRuntime().userDataDir, 'mcp.json')
}

export { DEFAULT_MCP_HTTP_PORT }

/* 工具档位类型的两端共用一份定义（shared/desktop-api），这里只复述给主进程内部用 */
export type { McpToolProfile } from '../../shared/desktop-api'

/** 一条 MCP 访问凭证：名称用于识别来源，token 不透明、与名称解耦；客户端格式只在复制时选择 */
export interface McpAccessKey {
  id: string
  name: string
  token: string
  createdAt: string
  /** 这条凭证能看到的工具范围；缺省按 full 兼容旧配置 */
  profile: McpToolProfile
  /** true 跟随总开关，false 固定只读；旧配置没有此字段时跟随总开关。 */
  allowWrite: boolean
  /** 最近一次成功鉴权时间；只在内存里更新，按需落盘 */
  lastUsedAt?: string | null
}

export interface McpHttpConfig {
  enabled: boolean
  port: number
  keys: McpAccessKey[]
}

/** 生成不透明 token：fbk_ + 24 字节 base64url，名称不参与，改名不影响已配置的客户端 */
export function createMcpAccessToken(): string {
  return `fbk_${randomBytes(24).toString('base64url')}`
}

/** 新建一条凭证：默认「核心」档，需要长尾工具时显式传 full */
export function createMcpAccessKey(name: string, profile: McpToolProfile = 'core', allowWrite = true): McpAccessKey {
  return {
    id: `k_${randomBytes(4).toString('hex')}`,
    name: name.trim().slice(0, 60) || '未命名凭证',
    token: createMcpAccessToken(),
    createdAt: new Date().toISOString(),
    profile: profile === 'core' ? 'core' : 'full',
    allowWrite,
    lastUsedAt: null,
  }
}

/**
 * 归一化时补出来的稳定 id：旧版只有一个 token、没有 keys，
 * 若每次读配置都随机生成 id，列表里的 id 与 copy-key / rotate-key 查到的 id 就对不上，
 * 表现为「复制命令一直读取令牌」「重置无反应」。这里用 token 哈希派生，读多少次都一致。
 */
function stableKeyId(token: string): string {
  return `k_${createHash('sha256').update(token).digest('hex').slice(0, 8)}`
}

export interface McpConfig {
  enabled: boolean
  allowWrite: boolean
  /** 本地 HTTP 端点及客户端凭证。 */
  http: McpHttpConfig
}

const DEFAULT_CONFIG: McpConfig = { enabled: false, allowWrite: false, http: { enabled: false, port: DEFAULT_MCP_HTTP_PORT, keys: [] } }

/** 直写和延迟确认共用此判定。按最新配置复查凭证，已撤销或只读均不可写。 */
export function mcpWriteDenial(config: McpConfig, clientId?: string, requestAllowsWrite = true): string | undefined {
  if (!config.enabled || (clientId && !config.http.enabled)) return 'MCP 服务已关闭，无法写入。'
  if (!config.allowWrite) return '当前为只读模式：FishBone 未开启「允许写入」。'
  const key = clientId ? config.http.keys.find(row => row.id === clientId) : undefined
  if (clientId && !key) return '提交凭证已撤销，无法写入。'
  if (!requestAllowsWrite || key?.allowWrite === false) return '当前凭证仅限只读，无法写入或提交提议。'
}

/**
 * 归一化凭证列表：过滤空 token，补齐 id/名称/时间；
 * 旧版只有一个 `http.token`，迁移成名为「默认客户端」的一条，升级不丢配置。
 */
function normalizeAccessKeys(raw: unknown, legacyToken?: unknown): McpAccessKey[] {
  const list = Array.isArray(raw) ? raw : []
  const keys: McpAccessKey[] = []
  for (const item of list) {
    const value = (item ?? {}) as Partial<McpAccessKey>
    if (typeof value.token !== 'string' || !value.token.trim()) continue
    keys.push({
      id: typeof value.id === 'string' && value.id ? value.id : stableKeyId(value.token),
      name: typeof value.name === 'string' && value.name.trim() ? value.name.trim().slice(0, 60) : '未命名凭证',
      token: value.token,
      createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date().toISOString(),
      // 旧配置没有 profile：按 full 保住原有工具面，档位由用户在设置页显式收窄
      profile: value.profile === 'core' ? 'core' : 'full',
      allowWrite: value.allowWrite === undefined || value.allowWrite === true,
      lastUsedAt: typeof value.lastUsedAt === 'string' ? value.lastUsedAt : null,
    })
  }
  if (keys.length === 0 && typeof legacyToken === 'string' && legacyToken) {
    keys.push({
      id: stableKeyId(legacyToken),
      name: '默认客户端',
      token: legacyToken,
      createdAt: new Date().toISOString(),
      profile: 'full',
      allowWrite: true,
      lastUsedAt: null,
    })
  }
  return keys
}

/** 归一化 HTTP 配置：缺字段或非法端口回退默认值，旧版 mcp.json 没有 http 字段也能读 */
function normalizeHttpConfig(raw: unknown): McpHttpConfig {
  const value = (raw ?? {}) as Partial<McpHttpConfig> & { token?: unknown }
  const port = typeof value.port === 'number' && Number.isInteger(value.port) && value.port > 0 && value.port < 65536
    ? value.port
    : DEFAULT_MCP_HTTP_PORT
  return { enabled: value.enabled === true, port, keys: normalizeAccessKeys(value.keys, value.token) }
}

export async function readMcpConfig(): Promise<McpConfig> {
  try {
    const raw = await fs.readFile(mcpConfigPath(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<McpConfig>
    return {
      enabled: parsed.enabled === true,
      allowWrite: parsed.allowWrite === true,
      // 旧配置只有 enabled：stdio 已下线，自动迁移为 HTTP 端点，避免升级后工具整体消失
      http: normalizeHttpConfig(parsed.http === undefined ? { enabled: parsed.enabled === true } : parsed.http),
    }
  } catch {
    return { ...DEFAULT_CONFIG, http: { ...DEFAULT_CONFIG.http, keys: [] } }
  }
}

export async function writeMcpConfig(next: Partial<McpConfig>): Promise<McpConfig> {
  const current = await readMcpConfig()
  const merged: McpConfig = {
    enabled: next.enabled ?? current.enabled,
    allowWrite: next.allowWrite ?? current.allowWrite,
    http: next.http ? normalizeHttpConfig({ ...current.http, ...next.http }) : current.http,
  }
  await fs.mkdir(path.dirname(mcpConfigPath()), { recursive: true })
  // 文件里有 HTTP 端点令牌：先以 0600 创建，再修正已存在文件的权限
  await fs.writeFile(mcpConfigPath(), JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 })
  await fs.chmod(mcpConfigPath(), 0o600).catch(() => undefined)
  return merged
}
