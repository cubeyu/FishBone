import type { DiscoveryBlock, DiscoveryParser, DiscoveryQuery, DiscoveryRule } from './discovery'
import { isAppStoreRule } from './discovery'
import { buildRequestPlan } from './discovery-requests'
import { paramVariables, resolveDiscoveryParams } from './discovery-params'
import { defaultDiscoveryParser } from './discovery-presets'

/** Runtime context comes from the stored rule, never a renderer-provided request. */
export interface DiscoveryRuleContext extends Pick<DiscoveryQuery, 'params' | 'chart' | 'category' | 'tab' | 'page' | 'cursor' | 'limit'> {
  rule: DiscoveryRule
  signal?: AbortSignal
}

function selected<T extends DiscoveryBlock>(rows: T[], label?: string): T {
  const row = rows.find(r => r.enabled && (!label || r.label === label))
  if (!row) throw new Error('站点未配置或已停用该栏目')
  return row
}

// A filter inherits its parent. An independent list owns the request, parser and limit.
export function ruleOperation(ctx: DiscoveryRuleContext, kind: DiscoveryQuery['kind']) {
  const { rule } = ctx
  const chart = kind === 'list' ? selected(rule.charts, ctx.chart) : undefined
  const tab = kind === 'tab' && ctx.tab ? selected(rule.tabs, ctx.tab) : undefined
  const parent = chart?.label ?? (kind === 'search' ? ctx.chart : undefined)
  const category = ctx.category && (chart || kind === 'search')
    ? selected(rule.categories.filter(c => !parent || !c.chart || c.chart === parent), ctx.category) : undefined
  const independent = kind === 'list' && category?.kind === 'list' ? category : undefined
  const filter = category && category.kind !== 'list' ? category : undefined
  const block = independent ?? chart ?? tab
  const request = block?.request ?? (kind === 'lookup' ? rule.request : kind === 'search' ? rule.searchRequest : undefined)
  const host = block?.apiDomain || rule.apiDomain
  const limit = independent?.limit ?? chart?.limit
  return { request, host, chart, tab, independent, filter, limit }
}

function sourceParser(rule: DiscoveryRule): DiscoveryParser {
  if (rule.parser) return rule.parser
  const fields = Object.entries({ id: 'id', ...rule.map }).filter(([, path]) => path).map(([key, path]) => ({
    key, path, type: 'string' as const, required: false, fallback: '',
    fallbackPaths: key === 'id' && path === 'id' ? ['data.id'] : [],
  }))
  return { root: '$', fields }
}

export function planRuleRequest(ctx: DiscoveryRuleContext, kind: DiscoveryQuery['kind'], vars: Record<string, unknown>) {
  ctx.signal?.throwIfAborted()
  const { rule } = ctx
  if (!rule.enabled) throw new Error('该来源不可用或已停用')
  const { request, host, chart, tab, independent, filter, limit: cap } = ruleOperation(ctx, kind)
  if (!request?.path) throw new Error('该来源未配置此请求')
  const block = chart ?? tab
  if (!independent && block?.path && block.path !== request.path) throw new Error('请求路径与栏目不一致')
  const parser = independent?.parser ?? chart?.parser ?? tab?.parser ?? (tab
    ? rule.id === 'github' ? undefined : defaultDiscoveryParser('tabs', rule, rule.tabs.indexOf(tab))
    : chart && isAppStoreRule(rule) ? defaultDiscoveryParser('charts', rule, rule.charts.indexOf(chart)) : sourceParser(rule))
  if (!parser) throw new Error('请配置响应解析规则')
  const params = paramVariables(resolveDiscoveryParams(rule, ctx.params, typeof vars.country === 'string' ? vars.country : undefined))
  const page = ctx.page ?? 1
  const size = Math.min(ctx.limit ?? request.pagination?.size ?? cap ?? 20, cap ?? 100, 100)
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000 || !Number.isSafeInteger(size) || size < 1) throw new Error('无效的页码或请求数量')
  const values = { country: 'us', ...params, page, limit: size, cursor: ctx.cursor ?? '', offset: (page - 1) * size,
    category: chart?.defaultCategory ? filter?.value || chart.defaultCategory : filter?.param || filter?.value || '', ...vars }
  return { ...buildRequestPlan(host, request, values), parser, request, host }
}
