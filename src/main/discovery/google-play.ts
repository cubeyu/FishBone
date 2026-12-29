import { discoveryUid, isGooglePlayRule, type DiscoveryItem, type DiscoveryQuery, type DiscoveryResult, type DiscoveryRule, type DiscoveryTab } from '../../shared/discovery'
import { matchLink, parseResponse } from '../../shared/discovery-engine'
import { resolveDiscoveryParams } from '../../shared/discovery-params'
import { playImage, playPackage, validatePlayRule } from '../../shared/discovery-play'
import { defaultDiscoveryParser } from '../../shared/discovery-presets'
import { ruleOperation } from '../../shared/discovery-runtime'
import { playChart, playDetails, playReviews, playRpcData, playSearch } from './google-play-data'
import { playAppUrl, playSearchUrl, playTransport, type PlayMarket } from './google-play-http'

const cursorPattern = /^[\w+/=-]{1,4096}$/
const maxApps = 100
const cacheLimit = 40
const cacheLifetime = 5 * 60_000
// A listing has the card fields; a detail page or featured result also supplies metadata.
type App = ReturnType<typeof playChart>[number] & Partial<ReturnType<typeof playDetails>>
type PlayPlan = ReturnType<typeof planPlay>

// An imported source selects a collection, not an arbitrary RPC or request body.
function chartPayload(collection: string, category: string, limit: number) {
  const fields = [64, 1, 195, 71, 8, 72, 9, 10, 11, 139, 12, 16, 145, 148, 150, 151, 152, 27, 30, 31, 96, 32, 34, 163, 100, 165, 104, 169, 108, 110, 113, 55, 56, 57, 122]
  const card = [1, 73, 96, 103, 97, 58, 50, 92, 52, 112, 69, 19, 31, 101, 123, 74, 49, 80, 38, 20, 10, 14, 79, 43, 42, 139]
  const mask = [null, null, null, [[[[7, 1], [card]]]]]
  return [[null, [[8, [20, limit]], true, null, fields, mask, null, null, [[[1, 2], [10, 8, 9], [], []]]], [2, collection, category]]]
}

export function planPlay(rule: DiscoveryRule, q: DiscoveryQuery, authenticated = false) {
  if (authenticated) throw Error('Google Play 只支持匿名查询')
  if (!isGooglePlayRule(rule) || !rule.enabled || q.source !== rule.id || q.accountId || q.capability) throw Error('Google Play 来源不可用或不支持账号')
  validatePlayRule(rule)
  const { chart, filter, tab, request } = ruleOperation({ ...q, rule }, q.kind)
  if (!request?.path || (q.kind === 'tab' && !tab)) throw Error('未配置 Google Play 请求')
  const params = resolveDiscoveryParams(rule, q.params, q.country?.toLowerCase())
  const market: PlayMarket = { country: String(params.country ?? 'us'), lang: String(params.lang ?? 'en') }
  const reviews = tab?.kind === 'reviews'
  const cursor = q.cursor ?? ''
  if (typeof cursor !== 'string' || (cursor && !(reviews ? cursorPattern : /^\d{1,3}$/).test(cursor))) throw Error('Google Play 分页标记无效')
  const limit = q.limit ?? request.pagination?.size ?? 20
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Google Play 请求数量无效')
  const size = Math.min(maxApps, limit)
  const page = !reviews && cursor ? Number(cursor) : q.page ?? 1
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) throw Error('Google Play 页码无效')
  const common = { rule, market, force: !!q.force, size }
  if (q.kind === 'lookup' || tab) {
    const id = tab ? q.item?.id : matchLink(rule, q.url ?? '')?.id
    if (!playPackage(id)) throw Error('请使用有效的 Google Play 应用链接')
    if (tab && (q.item?.src !== rule.id || q.item.type !== 'app' || q.item.uid !== discoveryUid(rule.id, 'app', id))) {
      throw Error('Google Play 详情与来源不匹配')
    }
    return { ...common, kind: 'detail' as const, id, tab, cursor }
  }
  const cap = Math.min(chart?.limit ?? maxApps, maxApps)
  const offset = (page - 1) * size
  if (offset >= cap) throw Error('已超出 Google Play 列表上限')
  const list = { ...common, page, offset, cap }
  if (chart) {
    const collection = String(request.query?.collection)
    const category = filter?.value || chart.defaultCategory || 'APPLICATION'
    return { ...list, kind: 'chart' as const, chart, filter, collection, category }
  }
  const keyword = q.keyword?.trim() ?? ''
  if (!keyword || keyword.length > 256) throw Error('请输入 1 到 256 个字符的搜索词')
  return { ...list, kind: 'search' as const, keyword }
}

function mappedItems(apps: App[], plan: PlayPlan): DiscoveryItem[] {
  const { rule, market } = plan
  const chart = plan.kind === 'chart' ? plan.chart : undefined
  const category = plan.kind === 'chart' ? plan.filter?.label : undefined
  const parser = chart ? defaultDiscoveryParser('charts', rule, rule.charts.indexOf(chart)) : defaultDiscoveryParser('base', rule)
  const records = apps.map(app => ({ ...app, ...market, category: app.category || category || '' }))
  const parsed = parseResponse(parser, chart ? { items: records } : records)
  const items = new Map<string, DiscoveryItem>()
  for (const [index, row] of parsed.output.entries()) {
    const app = records[parsed.sourceIndexes[index]]
    if (!app || (row.id && row.id !== app.id) || typeof row.title !== 'string' || !row.title.trim()) throw Error('Google Play 规则未匹配到正确的应用标识或标题')
    if (items.has(app.id)) continue
    const raw = { ...app, ...row, id: app.id, ...market }
    items.set(app.id, {
      uid: discoveryUid(rule.id, 'app', app.id), src: rule.id, provider: 'google-play', type: 'app',
      id: app.id, url: playAppUrl(market, app.id).href, title: row.title.slice(0, 512),
      author: String(row.author ?? app.author).slice(0, 512),
      description: String(row.description ?? app.description).slice(0, 16000),
      category: String(row.category ?? app.category), metric: String(row.metric ?? app.rating ?? ''),
      iconUrl: playImage(row.iconUrl ?? app.iconUrl), version: String(row.version ?? app.version ?? ''),
      ...market, raw, linkOnly: false,
    })
  }
  return [...items.values()]
}

/** Small per-service cache: page slices and the three detail views reuse the same public response. */
export class GooglePlayClient {
  private readonly cache = new Map<string, { expires: number; apps: App[] }>()
  clear() { this.cache.clear() }

  private async cached(key: string, force: boolean, signal: AbortSignal, load: () => Promise<App[]>) {
    const entry = this.cache.get(key)
    if (!force && entry && entry.expires > Date.now()) return entry.apps
    const apps = await load()
    signal.throwIfAborted()
    this.cache.delete(key)
    if (this.cache.size >= cacheLimit) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(key, { apps, expires: Date.now() + cacheLifetime })
    return apps
  }

  async query(rule: DiscoveryRule, q: DiscoveryQuery, signal: AbortSignal, fetchImpl?: typeof fetch) {
    signal.throwIfAborted()
    return this.execute(planPlay(rule, q), signal, fetchImpl)
  }

  async execute(plan: PlayPlan, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<DiscoveryResult> {
    signal.throwIfAborted()
    const { market, rule, force, size } = plan
    const transport = playTransport(market, signal, fetchImpl)
    if (plan.kind === 'detail') {
      const { id, tab, cursor } = plan
      if (tab?.kind === 'reviews') {
        const paging = cursor ? [size, null, cursor] : [size]
        const response = await transport.rpc('oCPfdb', [null, [2, 2, paging], [id, 7]])
        const result = playReviews(playRpcData(response, 'oCPfdb'))
        const next = typeof result.cursor === 'string' && result.cursor !== cursor && cursorPattern.test(result.cursor) ? result.cursor : undefined
        return tabResult(rule, tab, { reviews: result.reviews }, next)
      }
      const target = playAppUrl(market, id)
      const [app] = await this.cached(target.href, force, signal, async () => [playDetails(await transport.page(target), id)])
      if (!tab) return { items: mappedItems([app], plan) }
      return tabResult(rule, tab, { ...app, ...market })
    }
    const { cap, offset, page } = plan
    let apps: App[]
    if (plan.kind === 'chart') {
      const { collection, category } = plan
      const key = JSON.stringify([market, collection, category, cap])
      apps = await this.cached(key, force, signal, async () => {
        const response = await transport.rpc('vyAe2', chartPayload(collection, category, cap))
        return playChart(playRpcData(response, 'vyAe2'))
      })
    } else {
      const target = playSearchUrl(market, plan.keyword)
      apps = await this.cached(target.href, force, signal, async () => playSearch(await transport.page(target)))
    }
    const items = mappedItems(apps.slice(0, cap), plan)
    return { items: items.slice(offset, offset + size), next: offset + size < items.length ? String(page + 1) : undefined }
  }
}

function tabResult(rule: DiscoveryRule, tab: DiscoveryTab, data: unknown, next?: string): DiscoveryResult {
  const parser = defaultDiscoveryParser('tabs', rule, rule.tabs.indexOf(tab))
  return { items: [], rows: parseResponse(parser, data).output, ...(next && { next }) }
}
