/**
 * 项目收藏（App Store 排行与收录）服务：收藏 CRUD、榜单缓存、多国快照抓取队列。
 * 全局收藏数据，不按项目隔离；抓取与收藏变化通过 onChanged 通知主窗口刷新。
 */

import {
  APP_STORE_COMMON_COUNTRIES,
  APP_STORE_PINNED_COUNTRIES,
  APP_STORE_STOREFRONTS,
} from '../../shared/appstore-storefronts'
import type {
  SavedApp,
  SavedAppChartResult,
  SavedAppChartType,
  SavedAppDetail,
  SavedAppImportItem,
  SavedAppImportResult,
  SavedAppLinkPreview,
  SavedAppRank,
  SavedAppReviewSort,
  SavedAppReviewsResult,
  SavedAppSearchResult,
  SavedAppSource,
  SavedAppStorefrontSnapshot,
  SavedAppSummary,
  SavedAppVersionsResult,
} from '../../shared/saved-apps'
import { SAVED_APP_CHARTS, isSavedAppChartType, isSavedAppReviewSort, parseSavedAppInputLine } from '../../shared/saved-apps'
import type { ProjectDatabase, SavedAppPatch, SavedAppSnapshotSummary } from '../db/project-database'
import { AppleStoreClient, type AppleLookupApp } from './apple-client'
import { appleContext, chartContext, nativeCacheScope, nativeTabContext } from './rule-context'
import type { DiscoveryRule, DiscoveryParamValues } from '../../shared/discovery'
import type { DiscoveryRuleContext } from '../../shared/discovery-runtime'
import type { SavedAppImages } from './app-images'

export interface SavedAppsServiceOptions {
  client?: AppleStoreClient
  currentRule?: () => DiscoveryRule
  images?: SavedAppImages
  isOnline?: () => boolean
  onChanged?: () => void
  now?: () => number
  chartTtlMs?: number
  reviewsTtlMs?: number
}

const DEFAULT_CHART_TTL_MS = 15 * 60_000
const DEFAULT_REVIEWS_TTL_MS = 30 * 60_000
const MAX_PREVIEW_LINES = 50
const MAX_TAG_LENGTH = 24
const APPLE_ID_PATTERN = /^\d{5,}$/

const STOREFRONT_CODES = new Set(APP_STORE_STOREFRONTS.map((item) => item.code))
const COMMON_COUNTRY_INDEX = new Map<string, number>(APP_STORE_COMMON_COUNTRIES.map((code, index) => [code, index]))
const CHART_INDEX = new Map<string, number>(SAVED_APP_CHARTS.map((chart, index) => [chart, index]))

function normalizeCountry(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function isStorefront(code: string): boolean {
  return STOREFRONT_CODES.has(code)
}

function compareCountryCodes(a: string, b: string): number {
  const ai = COMMON_COUNTRY_INDEX.get(a)
  const bi = COMMON_COUNTRY_INDEX.get(b)
  if (ai !== undefined && bi !== undefined) return ai - bi
  if (ai !== undefined) return -1
  if (bi !== undefined) return 1
  return a < b ? -1 : a > b ? 1 : 0
}

/** 常用市场（APP_STORE_COMMON_COUNTRIES）优先，其余按 code 排序；去重。 */
function sortCountryCodes(codes: Iterable<string>): string[] {
  return [...new Set(codes)].sort(compareCountryCodes)
}

function compareRanks(a: SavedAppRank, b: SavedAppRank): number {
  const countryDiff = compareCountryCodes(a.country, b.country)
  if (countryDiff !== 0) return countryDiff
  const chartDiff = (CHART_INDEX.get(a.chart) ?? 99) - (CHART_INDEX.get(b.chart) ?? 99)
  if (chartDiff !== 0) return chartDiff
  return a.rank - b.rank
}

function toSearchResult(app: AppleLookupApp): SavedAppSearchResult {
  return {
    appleId: app.appleId,
    name: app.name,
    developer: app.developer,
    iconUrl: app.artworkUrl,
    genre: app.primaryGenre,
    rating: app.rating,
    ratingCount: app.ratingCount,
    price: app.price,
    priceText: app.priceText,
    storeUrl: app.trackViewUrl,
  }
}

function snapshotFromLookup(app: AppleLookupApp, country: string, fetchedAt: string): SavedAppStorefrontSnapshot {
  return {
    appleId: app.appleId,
    country,
    available: true,
    name: app.name,
    developer: app.developer,
    description: app.description,
    releaseNotes: app.releaseNotes,
    rating: app.rating,
    ratingCount: app.ratingCount,
    price: app.price,
    currency: app.currency,
    priceText: app.priceText,
    genres: [...app.genres],
    primaryGenre: app.primaryGenre,
    ageRating: app.ageRating,
    version: app.version,
    releaseDate: app.releaseDate,
    updatedAt: app.updatedAt,
    sizeBytes: app.sizeBytes,
    minOS: app.minOS,
    languageCodes: [...app.languageCodes],
    screenshotUrls: [...app.screenshotUrls],
    ipadScreenshotUrls: [...app.ipadScreenshotUrls],
    artworkUrl: app.artworkUrl,
    trackViewUrl: app.trackViewUrl,
    sellerName: app.sellerName,
    fetchedAt,
  }
}

/** 该地区未上架：占位行（其余字段空 / 0）。 */
function unavailableSnapshot(appleId: string, country: string, fetchedAt: string): SavedAppStorefrontSnapshot {
  return {
    appleId,
    country,
    available: false,
    name: '',
    developer: '',
    description: '',
    releaseNotes: '',
    rating: 0,
    ratingCount: 0,
    price: 0,
    currency: '',
    priceText: '',
    genres: [],
    primaryGenre: '',
    ageRating: '',
    version: '',
    releaseDate: '',
    updatedAt: '',
    sizeBytes: 0,
    minOS: '',
    languageCodes: [],
    screenshotUrls: [],
    ipadScreenshotUrls: [],
    artworkUrl: '',
    trackViewUrl: '',
    sellerName: '',
    fetchedAt,
  }
}

function normalizeSource(raw: unknown): SavedAppSource | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  if (record.type !== 'chart' && record.type !== 'link' && record.type !== 'search') return null
  const source: SavedAppSource = { type: record.type }
  if (record.country !== undefined) {
    const cc = normalizeCountry(record.country)
    if (!isStorefront(cc)) return null
    source.country = cc
  }
  if (record.chart !== undefined) {
    if (!isSavedAppChartType(record.chart)) return null
    source.chart = record.chart
  }
  if (record.rank !== undefined) {
    if (typeof record.rank !== 'number' || !Number.isFinite(record.rank) || record.rank < 0) return null
    source.rank = record.rank
  }
  return source
}

type CatalogEntry<T> = { at: number; value: T } | { pending: Promise<T> }

export class SavedAppsService {
  private readonly database: ProjectDatabase
  private readonly client: AppleStoreClient
  private readonly currentRule?: () => DiscoveryRule
  private readonly images?: SavedAppImages
  private readonly isOnline: () => boolean
  private readonly onChanged: () => void
  private readonly now: () => number
  private readonly chartTtlMs: number
  private readonly reviewsTtlMs: number
  private readonly pendingCharts = new Map<string, Promise<SavedAppChartResult>>()

  /** 内存热缓存包含未收藏预览，已收藏数据同时持久化。 */
  private readonly reviewCache = new Map<string, CatalogEntry<SavedAppReviewsResult>>()
  private readonly versionsCache = new Map<string, CatalogEntry<SavedAppVersionsResult>>()

  /** 本地收藏 id → 引用计数（同一 App 可能有多个排队中的同步任务） */
  private readonly syncing = new Map<string, number>()
  /** 串行同步队列：所有抓取任务按入队顺序依次执行 */
  private syncQueue: Promise<void> = Promise.resolve()

  constructor(database: ProjectDatabase, options: SavedAppsServiceOptions = {}) {
    this.database = database
    this.client = options.client ?? new AppleStoreClient()
    this.currentRule = options.currentRule
    this.images = options.images
    this.isOnline = options.isOnline ?? (() => true)
    this.onChanged = options.onChanged ?? (() => {})
    this.now = options.now ?? (() => Date.now())
    this.chartTtlMs = Math.max(0, options.chartTtlMs ?? DEFAULT_CHART_TTL_MS)
    this.reviewsTtlMs = Math.max(0, options.reviewsTtlMs ?? DEFAULT_REVIEWS_TTL_MS)
  }

  private context(country: string, params?: DiscoveryParamValues, tab?: string, rule = this.currentRule?.()) {
    return rule && appleContext(rule, country, params, tab)
  }

  private emitChanged(): void {
    try {
      this.onChanged()
    } catch (error) {
      console.warn('[saved-apps] onChanged 回调失败:', error)
    }
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  /** 主国家快照（primaryStorefront 且 available）优先，否则第一个可用快照。 */
  private pickPrimarySnapshot(snapshots: SavedAppStorefrontSnapshot[], primaryStorefront: string): SavedAppStorefrontSnapshot | null {
    const available = snapshots.filter((snapshot) => snapshot.available)
    return available.find((snapshot) => snapshot.country === primaryStorefront) ?? available[0] ?? null
  }

  private toSummary(app: SavedApp, snapshots: SavedAppSnapshotSummary[], ranks: SavedAppRank[]): SavedAppSummary {
    const ordered = [...snapshots].sort((a, b) => compareCountryCodes(a.country, b.country))
    const available = ordered.filter((snapshot) => snapshot.available)
    const primary = available.find(snapshot => snapshot.country === app.primaryStorefront) ?? available[0]
    const names: string[] = []
    for (const snapshot of available) {
      if (snapshot.name && !names.includes(snapshot.name)) names.push(snapshot.name)
    }
    return {
      ...app,
      iconUrl: this.images?.iconUrl(app.appleId, app.iconUrl) ?? app.iconUrl,
      storefronts: available.map((snapshot) => snapshot.country),
      attemptedCountries: ordered.map((snapshot) => snapshot.country),
      ranks: [...ranks].sort(compareRanks),
      syncing: (this.syncing.get(app.id) ?? 0) > 0,
      primaryGenre: primary?.primaryGenre ?? '',
      rating: primary?.rating ?? 0,
      ratingCount: primary?.ratingCount ?? 0,
      price: primary?.price ?? 0,
      priceText: primary?.priceText ?? '',
      version: primary?.version ?? '',
      primaryUpdatedAt: primary?.updatedAt ?? '',
      names,
    }
  }

  private ranksFor(appleId: string): SavedAppRank[] {
    return this.database
      .listSavedAppRanks([appleId])
      .map((row) => ({ country: row.country, chart: row.chart, rank: row.rank, fetchedAt: row.fetchedAt }))
      .sort(compareRanks)
  }

  list(): SavedAppSummary[] {
    const apps = this.database.listSavedApps()
    if (apps.length === 0) return []
    const snapshotsByAppleId = new Map<string, SavedAppSnapshotSummary[]>()
    for (const row of this.database.listSavedAppSnapshotSummaries()) {
      const list = snapshotsByAppleId.get(row.appleId) ?? []
      list.push(row)
      snapshotsByAppleId.set(row.appleId, list)
    }
    const ranksByAppleId = new Map<string, SavedAppRank[]>()
    for (const row of this.database.listSavedAppRanks(apps.map((app) => app.appleId))) {
      const list = ranksByAppleId.get(row.appleId) ?? []
      list.push({ country: row.country, chart: row.chart, rank: row.rank, fetchedAt: row.fetchedAt })
      ranksByAppleId.set(row.appleId, list)
    }
    return apps.map((app) =>
      this.toSummary(app, snapshotsByAppleId.get(app.appleId) ?? [], ranksByAppleId.get(app.appleId) ?? []))
  }

  detail(id: string): SavedAppDetail | null {
    const app = this.database.getSavedApp(id)
    if (!app) return null
    const snapshots = [...this.database.listSavedAppSnapshots(app.appleId)].sort((a, b) => compareCountryCodes(a.country, b.country))
    return {
      ...this.toSummary(app, snapshots, this.ranksFor(app.appleId)),
      snapshots: this.images ? snapshots.map(snapshot => this.images!.localSnapshot(snapshot)) : snapshots,
    }
  }

  /**
   * 未收藏 App 的临时预览（排行榜点「未收藏」看详情）：按 appleId + country 做一次 lookup，不写库。
   * 若榜单 / 预览刚 lookup 过同国结果，会命中 AppleStoreClient 的内存缓存，不再重复请求。
   */
  async previewApp(appleId: string, country: string, params?: DiscoveryParamValues, ctx?: DiscoveryRuleContext): Promise<SavedAppDetail | null> {
    const id = String(appleId ?? '').trim()
    const cc = normalizeCountry(country)
    if (!APPLE_ID_PATTERN.test(id) || !isStorefront(cc)) return null
    const apps = await this.client.lookup([id], cc, { context: ctx ?? this.context(cc, params) })
    const app = apps.find((item) => item.appleId === id)
    if (!app) return null
    const snapshot = snapshotFromLookup(app, cc, this.isoNow())
    const base: SavedAppSummary = {
      id: '',
      appleId: id,
      bundleId: app.bundleId,
      primaryStorefront: cc,
      name: app.name,
      developer: app.developer,
      iconUrl: app.artworkUrl,
      note: '',
      tags: [],
      source: { type: 'link', country: cc },
      addedAt: '',
      updatedAt: '',
      lastSyncedAt: null,
      syncError: null,
      storefronts: [cc],
      attemptedCountries: [cc],
      ranks: this.ranksFor(id),
      syncing: false,
      primaryGenre: snapshot.primaryGenre,
      rating: snapshot.rating,
      ratingCount: snapshot.ratingCount,
      price: snapshot.price,
      priceText: snapshot.priceText,
      version: snapshot.version,
      primaryUpdatedAt: snapshot.updatedAt,
      names: snapshot.name ? [snapshot.name] : [],
    }
    return { ...base, snapshots: [snapshot] }
  }

  async chart(country: string, chart: SavedAppChartType, options?: { force?: boolean }, ctx?: DiscoveryRuleContext): Promise<SavedAppChartResult> {
    const cc = normalizeCountry(country)
    if (!isStorefront(cc)) throw new Error(`未知的 App Store 国家 / 地区：${String(country ?? '')}`)
    if (!isSavedAppChartType(chart)) throw new Error(`未知的榜单类型：${String(chart)}`)
    const context = chartContext(ctx ?? this.context(cc), chart)
    const scope = nativeCacheScope(context, chart)
    const cached = !scope && this.database.getSavedAppChart(cc, chart)
    if (cached && !options?.force) {
      const fetchedMs = Date.parse(cached.fetchedAt)
      if (Number.isFinite(fetchedMs) && this.now() - fetchedMs < this.chartTtlMs) {
        return { country: cc, chart, entries: cached.entries, fetchedAt: cached.fetchedAt, source: cached.source, fromCache: true }
      }
    }
    // 快速往返同一榜单时，连同落库、排名替换和通知一起复用。
    if (scope || context?.signal) return this.fetchChart(cc, chart, context, !scope)
    const key = `${cc}:${chart}`
    const active = this.pendingCharts.get(key)
    if (active) return active
    const pending = this.fetchChart(cc, chart, context, true).finally(() => this.pendingCharts.delete(key))
    this.pendingCharts.set(key, pending)
    return pending
  }

  private async fetchChart(cc: string, chart: SavedAppChartType, context: DiscoveryRuleContext | undefined, canonical: boolean): Promise<SavedAppChartResult> {
    const data = await this.client.chart(cc, chart, context)
    context?.signal?.throwIfAborted()
    const fetchedAt = this.isoNow()
    if (!canonical) return { country: cc, chart, ...data, fetchedAt, fromCache: false }
    this.database.putSavedAppChart(cc, chart, data.entries, fetchedAt, data.source)
    this.database.replaceSavedAppRanks(cc, chart, data.entries.map((entry) => ({ appleId: entry.appleId, rank: entry.rank })), fetchedAt)
    this.emitChanged()
    return { country: cc, chart, entries: data.entries, fetchedAt, source: data.source, fromCache: false }
  }

  async search(term: string, country: string, ctx?: DiscoveryRuleContext): Promise<SavedAppSearchResult[]> {
    const query = String(term ?? '').trim()
    if (!query) return []
    const cc = normalizeCountry(country)
    if (!isStorefront(cc)) throw new Error(`未知的 App Store 国家 / 地区：${String(country ?? '')}`)
    return this.client.search(query, cc, ctx ?? this.context(cc))
  }

  /** 同页并发只解析一次；TTL 从成功返回时算起，刷新失败保留原缓存。 */
  private async catalogPage<T extends SavedAppReviewsResult | SavedAppVersionsResult>(
    cache: Map<string, CatalogEntry<T>>, key: string, force: boolean | undefined,
    read: () => { at: number; value: T } | null, write: (value: T, at: number) => void, load: () => Promise<T>,
  ): Promise<T> {
    const cached = cache.get(key) ?? read()
    if (cached && 'pending' in cached) return cached.pending
    if (cached && !force) {
      if (this.now() - cached.at < this.reviewsTtlMs) return cached.value
      if (!this.isOnline()) return { ...cached.value, stale: true }
    }
    const pending = load()
    const entry = { pending }
    cache.set(key, entry)
    try {
      const value = await pending
      // 请求飞行期间可能已移除收藏，不能让旧请求重新写入。
      if (cache.get(key) !== entry) return value
      const at = this.now()
      if (this.database.getSavedAppByAppleId(value.appleId)) write(value, at)
      cache.set(key, { at, value })
      if (cache.size > 300) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      return value
    } catch (error) {
      if (cache.get(key) === entry) {
        if (cached) cache.set(key, cached)
        else cache.delete(key)
      }
      if (!force && cached) return { ...cached.value, stale: true }
      throw error
    }
  }

  /**
   * 评价按市场、排序和 offset 独立保存，保留下一页游标。
   * 该区无评价 / 未上架时返回空 reviews + nextOffset=null。
   */
  async reviews(appleId: string, country: string, options?: { sort?: SavedAppReviewSort; offset?: number; force?: boolean; tab?: string; params?: DiscoveryParamValues }, ctx?: DiscoveryRuleContext): Promise<SavedAppReviewsResult> {
    const id = String(appleId ?? '').trim()
    if (!APPLE_ID_PATTERN.test(id)) throw new Error('无效的 App Store ID')
    const cc = normalizeCountry(country)
    if (!isStorefront(cc)) throw new Error(`未知的 App Store 国家 / 地区：${String(country ?? '')}`)
    const sort: SavedAppReviewSort = isSavedAppReviewSort(options?.sort) ? options!.sort! : 'recent'
    const offset = Math.max(0, Math.floor(Number(options?.offset) || 0))
    const context = nativeTabContext(ctx ?? this.context(cc, options?.params, options?.tab), 'reviews')
    const scope = nativeCacheScope(context, 'reviews')
    const key = `${id}:${cc}:${sort}:${offset}${scope ? ':rule:' + scope : ''}`
    return this.catalogPage(this.reviewCache, key, options?.force,
      () => scope ? null : this.database.getSavedAppReviews(id, cc, sort, offset),
      (value, at) => { if (!scope) this.database.putSavedAppReviews(value, at) },
      () => this.client.reviews(id, cc, { sort, offset, context }))
  }

  /** 版本历史按 App 和市场保存。 */
  async versions(appleId: string, country: string, options?: { force?: boolean; tab?: string; params?: DiscoveryParamValues }, ctx?: DiscoveryRuleContext): Promise<SavedAppVersionsResult> {
    const id = String(appleId ?? '').trim()
    if (!APPLE_ID_PATTERN.test(id)) throw new Error('无效的 App Store ID')
    const cc = normalizeCountry(country)
    if (!isStorefront(cc)) throw new Error(`未知的 App Store 国家 / 地区：${String(country ?? '')}`)
    const context = nativeTabContext(ctx ?? this.context(cc, options?.params, options?.tab), 'versions')
    const scope = nativeCacheScope(context, 'versions')
    const key = `${id}:${cc}${scope ? ':rule:' + scope : ''}`
    return this.catalogPage(this.versionsCache, key, options?.force,
      () => scope ? null : this.database.getSavedAppVersions(id, cc),
      (value, at) => { if (!scope) this.database.putSavedAppVersions(value, at) },
      () => this.client.versions(id, cc, context))
  }

  /** 解析并批量校验链接 / App ID（不写库）；最多处理 50 行。 */
  async previewLinks(text: string, defaultCountry: string, rule?: DiscoveryRule, params?: DiscoveryParamValues): Promise<SavedAppLinkPreview[]> {
    const defaultCc = normalizeCountry(defaultCountry)
    const fallbackCountry = isStorefront(defaultCc) ? defaultCc : 'us'
    const markets = rule?.params?.find(param => param.name === 'country')?.options
    const lines = String(text ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, MAX_PREVIEW_LINES)
    if (lines.length === 0) return []

    const previews: SavedAppLinkPreview[] = []
    const seenIds = new Set<string>()
    const pending: Array<{ index: number; appleId: string; country: string }> = []
    for (const raw of lines) {
      const parsed = parseSavedAppInputLine(raw, fallbackCountry)
      if (!parsed.appleId) {
        previews.push({ raw, status: 'invalid', errorCode: 'unrecognized' })
        continue
      }
      const cc = normalizeCountry(parsed.country ?? fallbackCountry)
      if (!isStorefront(cc) || (markets && !markets.some(option => option.value === cc))) {
        previews.push({ raw, appleId: parsed.appleId, country: parsed.country, status: 'invalid', errorCode: 'unrecognized' })
        continue
      }
      if (seenIds.has(parsed.appleId)) {
        previews.push({ raw, appleId: parsed.appleId, country: cc, status: 'invalid', errorCode: 'duplicate' })
        continue
      }
      seenIds.add(parsed.appleId)
      const index = previews.length
      previews.push({ raw, appleId: parsed.appleId, country: cc, status: 'invalid', errorCode: 'notFound' })
      pending.push({ index, appleId: parsed.appleId, country: cc })
    }

    const byCountry = new Map<string, Array<{ index: number; appleId: string }>>()
    for (const item of pending) {
      const list = byCountry.get(item.country) ?? []
      list.push({ index: item.index, appleId: item.appleId })
      byCountry.set(item.country, list)
    }
    for (const [cc, items] of byCountry) {
      const apps = await this.client.lookup(items.map(item => item.appleId), cc, { context: this.context(cc, params, undefined, rule) })
      const byId = new Map(apps.map((app) => [app.appleId, app]))
      for (const item of items) {
        const app = byId.get(item.appleId)
        if (!app) continue
        const base = previews[item.index]
        previews[item.index] = { raw: base.raw, appleId: base.appleId, country: base.country, status: 'ok', app: toSearchResult(app) }
      }
    }
    return previews
  }

  /** 写入收藏并后台抓取来源国 + 常用市场（不等待抓取完成）。 */
  async addMany(items: SavedAppImportItem[]): Promise<SavedAppImportResult> {
    const addedIds: string[] = []
    const sourceCountries: string[] = []
    let skipped = 0
    const list = Array.isArray(items) ? items : []
    for (const item of list) {
      const appleId = String(item?.appleId ?? '').trim()
      const country = normalizeCountry(item?.country)
      const source = normalizeSource(item?.source)
      if (!APPLE_ID_PATTERN.test(appleId) || !isStorefront(country) || !source) {
        skipped += 1
        continue
      }
      if (this.database.getSavedAppByAppleId(appleId)) {
        skipped += 1
        continue
      }
      const prefill = this.prefillFromCache(appleId, country)
      try {
        const created = this.database.createSavedApp({
          appleId,
          primaryStorefront: country,
          source,
          name: prefill.name,
          developer: prefill.developer,
          iconUrl: prefill.iconUrl,
        })
        addedIds.push(created.id)
        sourceCountries.push(country)
      } catch (error) {
        if (this.database.getSavedAppByAppleId(appleId)) {
          skipped += 1
          continue
        }
        throw error
      }
    }

    if (addedIds.length > 0) {
      // 预览时已看过的页直接入库，不必等用户再次打开。
      const added = new Set(addedIds.map(id => this.database.getSavedApp(id)?.appleId))
      for (const [key, page] of this.reviewCache) {
        if (key.includes(':rule:')) continue
        if ('value' in page && added.has(page.value.appleId)) this.database.putSavedAppReviews(page.value, page.at)
      }
      for (const [key, page] of this.versionsCache) {
        if (key.includes(':rule:')) continue
        if ('value' in page && added.has(page.value.appleId)) this.database.putSavedAppVersions(page.value, page.at)
      }
      const countries: string[] = []
      const seen = new Set<string>()
      for (const cc of sourceCountries) {
        if (seen.has(cc)) continue
        seen.add(cc)
        countries.push(cc)
      }
      const markets = this.currentRule?.().params?.find(p => p.name === 'country')?.options
      const pinned = markets ? markets.filter(o => o.pinned).map(o => o.value) : APP_STORE_PINNED_COUNTRIES
      for (const cc of pinned) {
        if (seen.has(cc)) continue
        seen.add(cc)
        countries.push(cc)
      }
      void this.enqueueSync(addedIds, countries).catch((error) => console.warn('[saved-apps] 后台同步失败:', error))
    }
    return { added: addedIds.length, skipped, addedIds }
  }

  /** 列表新增时先用已有缓存（lookup 内存缓存 / 榜单缓存 / 旧快照）预填展示字段。 */
  private prefillFromCache(appleId: string, country: string): { name: string; developer: string; iconUrl: string } {
    // The shared library may receive a country only available on another App Store source.
    const rule = this.currentRule?.()
    const markets = rule?.params?.find(p => p.name === 'country')?.options
    const peek = markets && !markets.some(option => option.value === country) ? null
      : this.client.cachedLookup?.(appleId, country, this.context(country, undefined, undefined, rule))
    if (peek) return { name: peek.name, developer: peek.developer, iconUrl: peek.artworkUrl }
    const snapshot = this.database.listSavedAppSnapshots(appleId).find((item) => item.country === country && item.available)
    if (snapshot) return { name: snapshot.name, developer: snapshot.developer, iconUrl: snapshot.artworkUrl }
    for (const chart of SAVED_APP_CHARTS) {
      const cached = this.database.getSavedAppChart(country, chart)
      const entry = cached?.entries.find((item) => item.appleId === appleId)
      if (entry) return { name: entry.name, developer: entry.developer, iconUrl: entry.iconUrl }
    }
    return { name: '', developer: '', iconUrl: '' }
  }

  /** 修改备注 / 标签：tags 去空、去重、单标签最长 24 字符。 */
  async update(id: string, input: { note?: string; tags?: string[] }): Promise<SavedApp | null> {
    const patch: SavedAppPatch = {}
    if (input?.note !== undefined) patch.note = String(input.note)
    if (input?.tags !== undefined) {
      const seen = new Set<string>()
      const tags: string[] = []
      for (const raw of Array.isArray(input.tags) ? input.tags : []) {
        const tag = String(raw ?? '').trim().slice(0, MAX_TAG_LENGTH).trim()
        if (!tag || seen.has(tag)) continue
        seen.add(tag)
        tags.push(tag)
      }
      patch.tags = tags
    }
    const updated = this.database.updateSavedApp(id, patch)
    if (updated) this.emitChanged()
    return updated
  }

  async remove(id: string): Promise<{ ok: true }> {
    const app = this.database.getSavedApp(id)
    const snapshots = app && this.images ? this.database.listSavedAppSnapshots(app.appleId) : []
    this.database.deleteSavedApp(id)
    if (app) {
      for (const cache of [this.reviewCache, this.versionsCache]) {
        for (const key of cache.keys()) if (key.startsWith(`${app.appleId}:`)) cache.delete(key)
      }
      this.images?.remove(app, snapshots)
    }
    this.emitChanged()
    return { ok: true }
  }

  /** 刷新已抓取国家（或指定国家）并等待完成；失败不抛，返回最新 detail。 */
  async refresh(id: string, countries?: string[], rule?: DiscoveryRule, params?: DiscoveryParamValues): Promise<SavedAppDetail | null> {
    const app = this.database.getSavedApp(id)
    if (!app) return null
    let targets: string[]
    if (countries === undefined) {
      const attempted = this.database.listSavedAppSnapshots(app.appleId).map((snapshot) => snapshot.country)
      const countryParam = rule?.params?.find(p => p.name === 'country')
      const markets = countryParam?.options
      const available = markets ? attempted.filter(country => markets.some(option => option.value === country)) : attempted
      const pinned = markets?.filter(option => option.pinned).map(option => option.value)
      if (available.length) targets = sortCountryCodes(available)
      else if (pinned?.length) targets = pinned
      else if (markets?.length) {
        const candidate = [params?.country, app.primaryStorefront, countryParam?.default]
          .find(code => typeof code === 'string' && markets.some(option => option.value === code))
        targets = [typeof candidate === 'string' ? candidate : markets[0].value]
      } else targets = [...APP_STORE_PINNED_COUNTRIES]
    } else {
      targets = []
      const seen = new Set<string>()
      for (const raw of Array.isArray(countries) ? countries : []) {
        const cc = normalizeCountry(raw)
        if (!isStorefront(cc) || seen.has(cc)) continue
        seen.add(cc)
        targets.push(cc)
      }
    }
    if (targets.length > 0) {
      try {
        await this.enqueueSync([id], targets, rule, params)
      } catch (error) {
        console.warn('[saved-apps] 刷新失败:', error)
      }
    }
    return this.detail(id)
  }

  /**
   * 私有：把一批 App 的抓取任务接到串行队列尾部。
   * 入队即计入 syncing（引用计数）并 onChanged；每国完成、结束再 onChanged。
   * 永不 reject（异常记录 console.warn）。
   */
  private enqueueSync(ids: string[], countries: string[], rule?: DiscoveryRule, params?: DiscoveryParamValues): Promise<void> {
    const uniqueIds = [...new Set(ids)]
    for (const id of uniqueIds) this.syncing.set(id, (this.syncing.get(id) ?? 0) + 1)
    this.emitChanged()
    const task = async (): Promise<void> => {
      try {
        await this.runSync(uniqueIds, countries, rule, params)
      } catch (error) {
        console.warn('[saved-apps] 同步任务异常:', error)
      } finally {
        for (const id of uniqueIds) {
          const count = (this.syncing.get(id) ?? 1) - 1
          if (count <= 0) this.syncing.delete(id)
          else this.syncing.set(id, count)
        }
        this.emitChanged()
      }
    }
    const run = this.syncQueue.then(task, task)
    this.syncQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private async runSync(ids: string[], countries: string[], rule?: DiscoveryRule, params?: DiscoveryParamValues): Promise<void> {
    if (ids.length === 0 || countries.length === 0) return
    let lastError: string | null = null
    let anySuccess = false
    /** 本次任务里每个国家 lookup 到的完整结果（bundleId 不在快照表里，需要它来补） */
    const lookupsByCountry = new Map<string, Map<string, AppleLookupApp>>()

    const markets = (rule ?? this.currentRule?.())?.params?.find(p => p.name === 'country')?.options
    for (const country of countries) {
      if (markets && !markets.some(o => o.value === country)) continue
      const apps = ids.map((id) => this.database.getSavedApp(id)).filter((app): app is SavedApp => Boolean(app))
      if (apps.length === 0) break
      let results: AppleLookupApp[]
      try {
        results = await this.client.lookup(apps.map((app) => app.appleId), country, { fresh: true, context: this.context(country, params, undefined, rule) })
      } catch (error) {
        lastError = `[${country}] ${error instanceof Error ? error.message : String(error)}`
        /* 失败：不覆盖旧快照；把错误先写到 app 上让 UI 立即看到，继续其它国家 */
        for (const app of apps) this.database.updateSavedApp(app.id, { syncError: lastError })
        this.emitChanged()
        continue
      }
      anySuccess = true
      const fetchedAt = this.isoNow()
      const byAppleId = new Map(results.map((app) => [app.appleId, app]))
      lookupsByCountry.set(country, byAppleId)
      for (const app of apps) {
        if (!this.database.getSavedApp(app.id)) continue
        const found = byAppleId.get(app.appleId)
        const snapshot = found ? snapshotFromLookup(found, country, fetchedAt) : unavailableSnapshot(app.appleId, country, fetchedAt)
        this.database.upsertSavedAppSnapshot(snapshot)
      }
      /* 抓取成功后：name 为空时用 primaryStorefront 快照补展示字段；lastSyncedAt=now；syncError=null */
      for (const app of apps) {
        const current = this.database.getSavedApp(app.id)
        if (!current) continue
        const patch: SavedAppPatch = { lastSyncedAt: fetchedAt, syncError: null }
        if (!current.name) {
          const primary = this.database
            .listSavedAppSnapshots(current.appleId)
            .find((snapshot) => snapshot.country === current.primaryStorefront && snapshot.available)
          if (primary) {
            patch.name = primary.name
            patch.developer = primary.developer
            patch.iconUrl = primary.artworkUrl
            const lookup = lookupsByCountry.get(primary.country)?.get(current.appleId)
            if (lookup?.bundleId) patch.bundleId = lookup.bundleId
          }
        }
        this.database.updateSavedApp(current.id, patch)
      }
      this.emitChanged()
    }

    /* 全部国家结束：从 snapshots 挑 primaryStorefront（或第一个可用）更新展示字段 */
    const syncedAt = this.isoNow()
    for (const id of ids) {
      const app = this.database.getSavedApp(id)
      if (!app) continue
      const snapshots = this.database.listSavedAppSnapshots(app.appleId)
      const chosen = this.pickPrimarySnapshot(snapshots, app.primaryStorefront)
      const patch: SavedAppPatch = { syncError: lastError }
      if (anySuccess) patch.lastSyncedAt = syncedAt
      if (chosen) {
        if (chosen.name) patch.name = chosen.name
        if (chosen.developer) patch.developer = chosen.developer
        if (chosen.artworkUrl) patch.iconUrl = chosen.artworkUrl
        const lookup = lookupsByCountry.get(chosen.country)?.get(app.appleId)
        if (lookup?.bundleId) patch.bundleId = lookup.bundleId
      }
      const updated = this.database.updateSavedApp(app.id, patch)
      if (updated) this.images?.sync(updated.id)
    }
    this.emitChanged()
  }
}
