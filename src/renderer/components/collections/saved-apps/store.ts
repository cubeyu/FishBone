import { useSyncExternalStore } from 'react'
import { APP_STORE_STOREFRONTS } from '../../../../shared/appstore-storefronts'
import type { DiscoveryRule } from '../../../../shared/discovery'
import {
  isSavedAppChartType,
  type SavedAppChartType,
  type SavedAppSummary,
} from '../../../../shared/saved-apps'

/**
 * 项目收藏的跨组件状态：侧栏（视图 / 标签 / 计数）与内容区（排行榜 / 我的收藏）共用。
 * 榜单缓存、搜索与筛选是视图局部状态；这里只放两边都要读、或切换视图后要保留的值。
 */
export type SavedAppsView = 'ranking' | 'saved'

export interface SavedAppsState {
  /** 内容区当前展示：各国排行榜 / 我的收藏 */
  view: SavedAppsView
  /** 侧栏点中的标签筛选（null = 全部）；只作用于我的收藏 */
  tag: string | null
  /** 收藏摘要列表（SavedAppsPanel 加载后写入，侧栏计数与标签也读它） */
  saved: SavedAppSummary[]
  listLoaded: boolean
  listLoading: boolean
  listError: string | null
  /** 排行榜当前国家 / 榜单（切回排行榜时沿用上次选择） */
  country: string
  chart: SavedAppChartType
  /** 侧栏点「全部收藏」时自增，SavedView 据此清空搜索与筛选 */
  resetTick: number
}

const COUNTRY_KEY = 'fb.savedApps.country'
const CHART_KEY = 'fb.savedApps.chart'

// Preserve the old standalone / built-in preference keys; imported sources get their own namespace.
function preferenceKey(key: string, sourceId?: string): string {
  return sourceId && sourceId !== 'apple' ? `${key}.${sourceId}` : key
}

function savedAppsCountryPreference(sourceId?: string): string | null {
  try { return localStorage.getItem(preferenceKey(COUNTRY_KEY, sourceId)) } catch { return null }
}

export function savedAppsCountryParam(rule?: DiscoveryRule) {
  return rule?.params?.find(p => p.name === 'country' && p.type === 'select' && p.options?.length)
}

/** 榜单首帧和导入入口共用；规则缺省值不代表用户已选择，不能写回偏好。 */
export function savedAppsRuleCountry(rule?: DiscoveryRule): string {
  const param = savedAppsCountryParam(rule)
  if (!param?.options?.length) return rule ? readCountry(rule.id) : state.country
  const saved = param.persist === true ? savedAppsCountryPreference(rule?.id) : null
  if (saved && param.options.some(option => option.value === saved)) return saved
  return param.options.find(option => option.value === param.default)?.value ?? param.options[0].value
}

export function clearSavedAppsCountryPreference(sourceId?: string): void {
  try { localStorage.removeItem(preferenceKey(COUNTRY_KEY, sourceId)) } catch { /* ignore */ }
}

function readCountry(sourceId?: string): string {
  const saved = savedAppsCountryPreference(sourceId)
  if (saved && APP_STORE_STOREFRONTS.some((item) => item.code === saved)) return saved
  return 'us'
}

export function savedAppsRuleChart(rule?: DiscoveryRule): SavedAppChartType {
  try {
    const saved = localStorage.getItem(preferenceKey(CHART_KEY, rule?.id))
    if (isSavedAppChartType(saved)) return saved
  } catch { /* 同上 */ }
  return 'top-free'
}

let state: SavedAppsState = {
  view: 'ranking',
  tag: null,
  saved: [],
  listLoaded: false,
  listLoading: false,
  listError: null,
  country: readCountry(),
  chart: savedAppsRuleChart(),
  resetTick: 0,
}

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function setState(patch: Partial<SavedAppsState>): void {
  state = { ...state, ...patch }
  emit()
}

export function subscribeSavedApps(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getSavedAppsState(): SavedAppsState {
  return state
}

export function useSavedAppsStore(): SavedAppsState {
  return useSyncExternalStore(subscribeSavedApps, getSavedAppsState, getSavedAppsState)
}

export function setSavedAppsView(view: SavedAppsView): void {
  if (state.view === view) return
  setState({ view })
}

export function openRankings(): void {
  if (state.view === 'ranking') return
  setState({ view: 'ranking' })
}

/** 侧栏「全部收藏」：回到我的收藏并清空搜索 / 筛选（由 resetTick 通知 SavedView）。 */
export function openAllSaved(): void {
  setState({ view: 'saved', tag: null, resetTick: state.resetTick + 1 })
}

/** 侧栏标签点击：切到我的收藏并按标签筛选；再点同一个标签取消。 */
export function toggleSavedAppsTag(tag: string): void {
  setState({ view: 'saved', tag: state.tag === tag ? null : tag })
}

export function setSavedAppsTag(tag: string | null): void {
  if (state.tag === tag) return
  setState({ tag })
}

export function setSavedAppsCountry(country: string, sourceId?: string): void {
  const key = preferenceKey(COUNTRY_KEY, sourceId)
  try { localStorage.setItem(key, country) } catch { /* ignore */ }
  if (key === COUNTRY_KEY && state.country !== country) setState({ country })
}

export function setSavedAppsChart(chart: SavedAppChartType, sourceId?: string): void {
  const key = preferenceKey(CHART_KEY, sourceId)
  try { localStorage.setItem(key, chart) } catch { /* ignore */ }
  if (key === CHART_KEY && state.chart !== chart) setState({ chart })
}

export function patchSavedAppsList(patch: Partial<Pick<SavedAppsState, 'saved' | 'listLoaded' | 'listLoading' | 'listError'>>): void {
  setState(patch)
}

/** 侧栏标签统计：按出现次数降序，次数相同按当前语言排序。 */
export function savedAppsTagCounts(saved: SavedAppSummary[], locale: string): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>()
  for (const app of saved) {
    for (const tag of app.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, locale))
}
