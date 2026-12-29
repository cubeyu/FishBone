import { createHash } from 'node:crypto'
import { isAppStoreRule, type DiscoveryParamValues, type DiscoveryRule } from '../../shared/discovery'
import { normalizeRule } from '../../shared/discovery-engine'
import { resolveDiscoveryParams } from '../../shared/discovery-params'
import { discoveryPresets } from '../../shared/discovery-presets'
import { ruleOperation, type DiscoveryRuleContext } from '../../shared/discovery-runtime'
import type { SavedAppChartType } from '../../shared/saved-apps'

const preset = discoveryPresets().find(isAppStoreRule)!
const normalizedPreset = normalizeRule(preset)
const modes = { 'top-free': 'free', 'top-paid': 'paid', 'top-grossing': 'count' } as const

export function appleContext(rule: DiscoveryRule, country: string, params?: DiscoveryParamValues, tab?: string): DiscoveryRuleContext {
  if (!isAppStoreRule(rule) || !rule.enabled) throw new Error('该来源不可用或已停用')
  return { rule, params: resolveDiscoveryParams(rule, params, country), tab }
}

// The legacy SQLite cache is only keyed by country and chart (or tab). A changed
// data contract must not reuse or overwrite those records, even after a restart.
export function nativeCacheScope(ctx: DiscoveryRuleContext | undefined, type: SavedAppChartType | 'reviews' | 'versions'): string {
  if (!ctx) return ''
  if (!isAppStoreRule(ctx.rule) || !ctx.rule.enabled) throw new Error('该来源不可用或已停用')
  const catalog = type === 'reviews' || type === 'versions'
  function signature(rule: DiscoveryRule, current: boolean) {
    const tab = catalog && rule.tabs.find(row => row.enabled && (current && ctx?.tab ? row.label === ctx.tab : row.kind === type))
    const chart = !catalog && rule.charts.find(row => row.enabled && (current && ctx?.chart ? row.label === ctx.chart : row.mode === modes[type]))
    const extra = current && Object.entries(ctx?.params ?? {}).filter(([name]) => name !== 'country')
    return JSON.stringify([rule.id, rule.apiDomain, tab || chart, catalog ? null : [rule.request, rule.parser, rule.map], extra || []])
  }
  const signatureNow = signature(ctx.rule, true)
  if (!ctx.category && !ctx.cursor && !ctx.limit && (!ctx.page || ctx.page === 1) &&
      (signatureNow === signature(preset, false) || signatureNow === signature(normalizedPreset, false))) return ''
  const category = ctx.category && ctx.rule.categories.find(row => row.label === ctx.category && (!row.chart || row.chart === ctx.chart))
  return createHash('sha256').update(JSON.stringify([signatureNow, ctx.rule.version, category, ctx.cursor, ctx.limit, ctx.page])).digest('hex')
}

export function nativeTabContext(ctx: DiscoveryRuleContext | undefined, kind: 'reviews' | 'versions') {
  if (!ctx) return undefined
  const tab = ctx.rule.tabs.find(row => row.enabled && row.kind === kind && (!ctx.tab || row.label === ctx.tab))
  if (!tab?.request?.path) throw new Error('该来源未配置此详情请求')
  return { ...ctx, tab: tab.label }
}

export function chartContext(ctx: DiscoveryRuleContext | undefined, chart: SavedAppChartType) {
  if (!ctx) return undefined
  const label = ctx.chart || ctx.rule.charts.find(row => row.enabled && row.mode === modes[chart])?.label
  if (!label) throw new Error('该来源未配置此榜单')
  const selected = { ...ctx, chart: label }
  const { request, independent } = ruleOperation(selected, 'list')
  const usesCategory = independent || JSON.stringify([request?.path, request?.query]).includes('{category}')
  return usesCategory ? selected : { ...selected, category: undefined }
}
