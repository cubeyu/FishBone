import type { DiscoveryQuery, DiscoveryRequest } from './discovery'

type QueryKind = DiscoveryQuery['kind']
interface Endpoint {
  method: DiscoveryRequest['method']
  kinds: QueryKind[]
  tabs?: string[]
  self?: boolean
}

export const XHS_API_HOST = 'edith.xiaohongshu.com'
export const XHS_HOMEFEED_PATH = '/api/sns/web/v1/homefeed'

// Only rule-facing reads belong here. Login verification and anonymous gateways are native-only.
const endpoints: Record<string, Endpoint> = {
  '/api/sns/web/v1/search/notes': { method: 'POST', kinds: ['search'] },
  '/api/sns/web/v2/search/notes': { method: 'POST', kinds: ['search'] },
  '/api/sns/web/v1/feed': { method: 'POST', kinds: ['lookup', 'tab'], tabs: ['body', 'article', 'gallery'] },
  [XHS_HOMEFEED_PATH]: { method: 'POST', kinds: ['list'] },
  '/api/sns/web/v2/comment/page': { method: 'GET', kinds: ['tab'], tabs: ['comments'] },
  '/api/sns/web/v2/note/collect/page': { method: 'GET', kinds: ['list'], self: true },
  '/api/sns/web/v1/note/like/page': { method: 'GET', kinds: ['list'], self: true },
  '/api/sns/web/v1/board/user': { method: 'GET', kinds: ['list'], self: true },
  '/api/sns/web/v1/board/note': { method: 'GET', kinds: ['list'] },
}

export function xhsNeedsSelfUserId(path: string): boolean {
  return Object.hasOwn(endpoints, path) && endpoints[path].self === true
}

export function xhsRequestIssue(request: DiscoveryRequest, kind?: QueryKind, tabKind?: string) {
  if (!Object.hasOwn(endpoints, request.path)) return 'endpoint'
  const endpoint = endpoints[request.path]
  if (kind !== undefined && !endpoint.kinds.includes(kind)) return 'kind'
  if (kind === 'tab' && endpoint.tabs && !endpoint.tabs.includes(tabKind ?? '')) return 'tab'
  if (endpoint.method !== request.method) return 'method'
}

export function xhsRequestAllowed(request: DiscoveryRequest | undefined, kind?: QueryKind, tabKind?: string): boolean {
  return !!request && !xhsRequestIssue(request, kind, tabKind)
}
