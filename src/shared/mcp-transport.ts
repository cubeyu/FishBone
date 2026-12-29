/** FishBone's local HTTP contract, shared by the server and standalone CLI. */
export const DEFAULT_MCP_HTTP_PORT = 47821
export const MCP_HTTP_PATH = '/mcp'
export const MCP_REQUEST_LIMIT = 2 * 1024 * 1024

export function localMcpUrl(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid MCP port')
  return `http://127.0.0.1:${port}${MCP_HTTP_PATH}`
}

/** Compare the original authority too: URL silently normalizes credentials, paths and ports. */
export function localMcpPort(url: unknown): number | undefined {
  if (typeof url !== 'string' || !url.endsWith(MCP_HTTP_PATH)) return
  const match = /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(url.slice(0, -MCP_HTTP_PATH.length))
  if (match && Number(match[1]) <= 65535) return Number(match[1])
}
