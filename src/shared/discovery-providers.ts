import type { DiscoveryProvider, DiscoveryQuery, DiscoveryRequest, DiscoveryRule } from './discovery'
import { choice, text, type Dict } from './discovery-parser'
import { XHS_API_HOST, XHS_HOMEFEED_PATH, xhsRequestAllowed } from './discovery-xhs-requests'
import { validatePlayRule } from './discovery-play'

const providers = ['app-store', 'xiaohongshu', 'google-play'] as const

/** Only old official exports may infer the protocol from their historical ID. */
export function providerFields(row: Dict, id: string) {
  const legacy: DiscoveryProvider | undefined = id === 'apple' ? 'app-store' : id === 'red' ? 'xiaohongshu' : undefined
  const provider = row.provider === undefined ? legacy : choice(row.provider, providers, '来源协议')
  if ((legacy && provider !== legacy) || (provider && ['twitter', 'github'].includes(id)) ||
      (id === 'play' && provider && provider !== 'google-play')) throw Error('此来源标识的执行方式不可替换')
  const brand = row.brand === undefined ? provider : choice(row.brand, providers, '来源图标')
  if (brand !== provider) throw Error('来源图标与协议不匹配')
  const nameEn = text(row.nameEn, '来源英文名称', 64)
  const notes = provider === 'xiaohongshu'
  const card = row.card === undefined ? (notes ? 'note' as const : undefined) : choice(row.card, ['standard', 'note'] as const, '卡片样式')
  const guest = row.guest === undefined ? (notes && !row.provider ? 'explore' as const : undefined) : choice(row.guest, ['explore'] as const, '游客访问')
  const albumPath = text(row.albumPath, '专辑路径', 160) || (notes ? '/board/{id}' : '')
  if (!notes && (guest || albumPath)) throw Error('当前来源不支持该游客访问方式或专辑路径')
  if (albumPath && !/^(?:\/[\w-]+)+\/\{id\}$/.test(albumPath)) throw Error('专辑路径必须是以 /{id} 结尾的同站路径')
  return { ...(provider && { provider, brand }), ...(nameEn && { nameEn }), ...(card && { card }), ...(guest && { guest }), ...(albumPath && { albumPath }) }
}

/** Protocol grants are fixed in the client. A file never supplies a signer or widens its scope. */
export function validateProvider(rule: DiscoveryRule) {
  const { provider, domain, apiDomain, auth } = rule
  if (!provider) return
  if (rule.localLink || rule.browser) throw Error('来源协议与网页或本地链接模式不能混用')
  if (rule.linkPatterns.some(pattern => !pattern.startsWith('/') && new URL(pattern).hostname !== domain)) throw Error('专用来源只能匹配本站链接')
  if (provider === 'google-play') return validatePlayRule(rule)
  if (provider === 'app-store') {
    if (rule.type !== 'app' || domain !== 'apps.apple.com' || apiDomain !== 'itunes.apple.com' || auth) throw Error('App Store 仅支持官方域名和匿名应用查询')
    const check = (request: DiscoveryRequest | undefined, host = apiDomain, catalog = false) => {
      if (!request?.path) return
      if (!['itunes.apple.com', 'rss.marketingtools.apple.com', 'apps.apple.com'].includes(host) || request.method !== 'GET' ||
          request.credential || (request.auth && request.auth !== 'none') || (!catalog && Object.keys(request.headers ?? {}).length)) throw Error('App Store 仅允许官方匿名 GET 请求')
    }
    check(rule.request); check(rule.searchRequest)
    for (const row of [...rule.charts, ...rule.categories]) check(row.request, row.apiDomain)
    for (const tab of rule.tabs) check(tab.request, tab.apiDomain, tab.kind === 'reviews' || tab.kind === 'versions')
    return
  }
  if (rule.type !== 'note' || !['www.xiaohongshu.com', 'xiaohongshu.com'].includes(domain) || apiDomain !== XHS_API_HOST) throw Error('小红书仅支持官方笔记站点和接口域名')
  if (auth && (auth.type !== 'cookie' || (auth.loginUrl && auth.loginUrl !== 'https://www.xiaohongshu.com/login') ||
      auth.cookieDomains?.some(host => host !== XHS_API_HOST) || auth.cookieNames?.some(name => !['a1', 'web_session'].includes(name)))) {
    throw Error('小红书登录地址或账号域名不符合官方规则')
  }
  const check = (request: DiscoveryRequest | undefined, kind: DiscoveryQuery['kind'], host = apiDomain, tab?: string) => {
    if (!request?.path) return
    if (host !== XHS_API_HOST || !xhsRequestAllowed(request, kind, tab) || request.credential || (request.auth && request.auth !== 'none') ||
      Object.keys(request.headers ?? {}).length || (request.method === 'POST' && Object.keys(request.query ?? {}).length)) throw Error('小红书仅允许指定的只读接口和请求方法')
  }
  check(rule.request, 'lookup'); check(rule.searchRequest, 'search')
  for (const chart of rule.charts) {
    check(chart.request, 'list', chart.apiDomain)
    if (chart.path !== XHS_HOMEFEED_PATH && !chart.requiresAccount) throw Error('账号分类必须声明需要登录')
    // Saved v4 templates predate the category variable. Upgrade only their original literal.
    if (chart.path === XHS_HOMEFEED_PATH && chart.request?.body?.category === 'homefeed_recommend' && !chart.defaultCategory) {
      chart.defaultCategory = chart.request.body.category
      chart.request.body.category = '{category}'
    }
  }
  for (const c of rule.categories) {
    check(c.request, 'list', c.apiDomain)
    if (c.kind === 'list' && c.request?.path !== XHS_HOMEFEED_PATH && !rule.charts.find(row => row.label === c.chart)?.requiresAccount) throw Error('账号列表不能挂在公开分类下')
  }
  for (const tab of rule.tabs) check(tab.request, 'tab', tab.apiDomain, tab.kind)
}
