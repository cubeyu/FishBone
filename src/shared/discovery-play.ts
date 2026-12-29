import type { DiscoveryRequest, DiscoveryRule, DiscoveryTabKind } from './discovery'

export const PLAY_HOST = 'play.google.com'
export const PLAY_DETAILS = '/store/apps/details'
export const PLAY_SEARCH = '/store/search'
export const PLAY_CHARTS = '/store/apps'
const collections = new Set(['topselling_free', 'topselling_paid', 'topgrossing'])
const detailKinds = ['overview', 'gallery', 'reviews', 'versions'] as const
export type PlayTabKind = typeof detailKinds[number]
export const isPlayTab = (kind: DiscoveryTabKind): kind is PlayTabKind => detailKinds.some(value => value === kind)
export const playPackage = (id: unknown): id is string => typeof id === 'string' && id.length <= 255 && /^\w+(?:\.\w+)+$/.test(id)
const category = /^[A-Z][A-Z0-9_]{0,63}$/

/** Only public store views are declarative. A rule never supplies transport-level RPC data. */
export function validatePlayRule(rule: DiscoveryRule) {
  if (rule.type !== 'app' || rule.domain !== PLAY_HOST || rule.apiDomain !== PLAY_HOST || rule.auth ||
      rule.localLink || rule.browser || rule.linkPatterns.some(p => p !== `${PLAY_DETAILS}?id={id}` && p !== `https://${PLAY_HOST}${PLAY_DETAILS}?id={id}`)) {
    throw Error('Google Play 仅支持官方应用链接和匿名访问')
  }
  for (const param of rule.params ?? []) {
    const pattern = param.name === 'country' ? /^[a-z]{2}$/ : param.name === 'lang' ? /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/ : null
    if (!pattern || param.type !== 'select' || !param.options?.length || param.options.some(o => !pattern.test(o.value))) throw Error('Google Play 地区或语言配置无效')
  }
  const locale = { gl: '{country}', hl: '{lang}' }
  const details = { ...locale, id: '{id}' }
  function check(request: DiscoveryRequest | undefined, path: string, query: Record<string, string>, host = PLAY_HOST) {
    if (host !== PLAY_HOST || request?.method !== 'GET' || request.path !== path || request.credential || request.dependsOn ||
        (request.auth && request.auth !== 'none') || Object.keys(request.headers ?? {}).length || Object.keys(request.body ?? {}).length ||
        Object.keys(request.query ?? {}).length !== Object.keys(query).length || Object.entries(query).some(([k, v]) => request.query?.[k] !== v)) {
      throw Error('Google Play 仅允许指定的只读商店请求')
    }
  }
  check(rule.request, PLAY_DETAILS, details)
  if (rule.searchRequest) check(rule.searchRequest, PLAY_SEARCH, { ...locale, c: 'apps', q: '{keyword}' })
  for (const chart of rule.charts) {
    const collection = chart.request?.query?.collection
    if (typeof collection !== 'string' || !collections.has(collection) || chart.requiresAccount ||
        !category.test(chart.defaultCategory || 'APPLICATION')) throw Error('Google Play 榜单配置无效')
    check(chart.request, PLAY_CHARTS, { ...locale, collection, category: '{category}' }, chart.apiDomain)
  }
  for (const row of rule.categories) {
    if (row.kind !== 'filter' || !category.test(row.value) || row.request || row.apiDomain) throw Error('Google Play 仅支持商店分类筛选')
  }
  for (const tab of rule.tabs) {
    if (tab.apiDomain && tab.apiDomain !== PLAY_HOST) throw Error('Google Play 详情域名不可替换')
    if (!tab.request?.path) continue
    if (!isPlayTab(tab.kind)) throw Error('不支持的 Google Play 详情请求')
    check(tab.request, PLAY_DETAILS, details, tab.apiDomain)
  }
}

/** Public images only. Never forward arbitrary URLs found in page data or rule output. */
export function playImage(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/(?:play-lh|lh[3-6])\.googleusercontent\.com\/[A-Za-z0-9_./=+-]+$/.test(value)) return
  if (value.includes('/../') || value.includes('/./')) return
  return value
}
