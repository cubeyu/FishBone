import type {
  DiscoveryChart, DiscoveryFilter, DiscoveryFilterControl, DiscoveryFilterWhen, DiscoveryFilterWidget,
  DiscoveryPage, DiscoveryPageBlock, DiscoveryPageTool, DiscoveryRule,
} from './discovery'
import { choice, object, text } from './discovery-parser'
import { isAppStoreRule } from './discovery'

export type DiscoveryBlockContext = 'list' | 'search' | 'tab'
export interface DiscoveryFilterContext {
  context: DiscoveryBlockContext
  chartKey?: string
  /** Legacy label fallback for chartKeys saved before stable chart keys existed. */
  chartLabel?: string
  signedIn?: boolean
  capability?: string
}

export function chartKeyOf(chart: Pick<DiscoveryChart, 'label' | 'chartKey'>): string {
  return chart.chartKey || chart.label
}

const widgets: DiscoveryFilterWidget[] = ['view', 'category', 'search', 'param', 'local']
const controls: DiscoveryFilterControl[] = ['auto', 'select', 'segmented', 'tabs', 'chips', 'multi-select', 'text', 'number', 'toggle']
const zones = ['toolbar', 'row'] as const
const widths = ['auto', 's', 'm', 'l', 'fill'] as const
const contexts = ['list', 'search', 'tab'] as const
const accounts = ['any', 'signedIn', 'signedOut'] as const
const utilities = ['status', 'refresh', 'layout', 'bulk', 'sort'] as const
const widgetTools: Record<DiscoveryFilterWidget, DiscoveryPageTool> = {
  view: 'charts', category: 'categories', search: 'search', param: 'params', local: 'filter',
}

export function blockTool(block: DiscoveryPageBlock): DiscoveryPageTool {
  return block.kind === 'utility' ? block.tool : widgetTools[block.filter.widget]
}

/** Decorations only; deliberately independent from the legacy per-source conditions. */
function accountChartKeys(rule: DiscoveryRule) {
  return rule.charts.filter(chart => chart.requiresAccount).map(chartKeyOf)
}

function defaultWhen(rule: DiscoveryRule, widget: DiscoveryFilterWidget, ref?: string): DiscoveryFilterWhen | undefined {
  if (isAppStoreRule(rule) && widget === 'category') return { context: ['list'] }
  if (rule.guest !== 'explore') return undefined
  if (widget === 'category') return { context: ['list'] }
  if (widget === 'view') { const keys = accountChartKeys(rule); return keys.length ? { chartKeys: keys } : undefined }
  if (widget === 'param' && ref === 'noteType') return { context: ['search'] }
  if (widget === 'param' && ref === 'sort') return { context: ['search'], account: 'signedIn' }
  return undefined
}

/** Expand the legacy toolbar into the unified block layout. */
export function blocksFromToolbar(rule: DiscoveryRule, page: Pick<DiscoveryPage, 'toolbar' | 'categories'>, previous?: DiscoveryPageBlock[]): DiscoveryPageBlock[] {
  const blocks: DiscoveryPageBlock[] = []
  for (const tool of page.toolbar) {
    if (tool === 'params') {
      for (const param of rule.params ?? []) {
        const when = defaultWhen(rule, 'param', param.name)
        blocks.push({ kind: 'filter', filter: { id: 'param:' + param.name, widget: 'param', ref: param.name, ...(when ? { when } : {}) } })
      }
    } else if (tool === 'charts') {
      const when = defaultWhen(rule, 'view')
      blocks.push({ kind: 'filter', filter: { id: 'view', widget: 'view', ...(rule.guest === 'explore' ? { zone: 'row' as const } : {}), ...(when ? { when } : {}) } })
    } else if (tool === 'categories') {
      if (rule.categories?.length) {
        const when = defaultWhen(rule, 'category')
        const mainChart = rule.charts.find(chart => chart.chartKey === 'recommend') ?? rule.charts[0]
        const allLabel = rule.guest === 'explore' ? mainChart?.label : undefined
        blocks.push({ kind: 'filter', filter: { id: 'category', widget: 'category', ...(allLabel ? { allLabel } : {}), control: page.categories === 'tabs' ? 'tabs' : 'select', zone: page.categories === 'tabs' ? 'row' : 'toolbar', ...(when ? { when } : {}) } })
      }
    } else if (tool === 'search') {
      blocks.push({ kind: 'filter', filter: { id: 'search', widget: 'search' } })
    } else if (tool === 'filter') {
      blocks.push({ kind: 'filter', filter: { id: 'local', widget: 'local' } })
    } else {
      blocks.push({ kind: 'utility', tool })
    }
  }
  if (!previous?.length) return blocks
  // Reordering the legacy toolbar must not wipe block-level conditions/labels.
  return blocks.map(block => {
    if (block.kind !== 'filter') return block
    const old = previous.find(item => item.kind === 'filter' && item.filter.id === block.filter.id)
    if (!old || old.kind !== 'filter') return block
    const keep = (key: 'label' | 'labelEn' | 'width' | 'clearable') => old.filter[key] !== undefined ? { [key]: old.filter[key] } : {}
    return { kind: 'filter' as const, filter: { ...block.filter, ...keep('label'), ...keep('labelEn'), ...keep('width'), ...keep('clearable'), ...(old.filter.when ? { when: old.filter.when } : {}) } }
  })
}

/** Backfill the combined chart/category row semantics onto already stored Xiaohongshu blocks. */
export function applyDefaultXhsBlockLayout(rule: DiscoveryRule, blocks: DiscoveryPageBlock[]): DiscoveryPageBlock[] {
  if (rule.guest !== 'explore') return blocks
  const accountKeys = accountChartKeys(rule)
  const mainChart = rule.charts.find(chart => chart.chartKey === 'recommend') ?? rule.charts[0]
  return blocks.map(block => {
    if (block.kind !== 'filter') return block
    if (block.filter.id === 'view') {
      const when = block.filter.when ?? (accountKeys.length ? { chartKeys: accountKeys } : undefined)
      const zone = block.filter.zone ?? 'row'
      if (when === block.filter.when && zone === block.filter.zone) return block
      return { ...block, filter: { ...block.filter, ...(when ? { when } : {}), zone } }
    }
    if (block.filter.id === 'category' && block.filter.allLabel === undefined && mainChart) {
      return { ...block, filter: { ...block.filter, allLabel: mainChart.label } }
    }
    return block
  })
}

/** Compatibility projection for older consumers; deduplicated by tool name. */
export function toolbarFromBlocks(blocks: DiscoveryPageBlock[]): DiscoveryPageTool[] {
  const tools: DiscoveryPageTool[] = []
  for (const block of blocks) {
    if (block.enabled === false) continue
    const tool = blockTool(block)
    if (!tools.includes(tool)) tools.push(tool)
  }
  return tools
}

function cleanWhen(value: unknown): DiscoveryFilterWhen | undefined {
  if (value == null) return undefined
  const row = object(value, '筛选显示条件')
  const when: DiscoveryFilterWhen = {}
  if (row.context !== undefined) {
    if (!Array.isArray(row.context) || !row.context.length || row.context.length > contexts.length) throw Error('筛选场景无效')
    when.context = [...new Set(row.context.map(item => choice(item, contexts, '筛选场景')))]
  }
  if (row.chartKeys !== undefined) {
    if (!Array.isArray(row.chartKeys) || row.chartKeys.length > 24) throw Error('筛选所属榜单无效')
    const keys = row.chartKeys.map(item => text(item, '筛选所属榜单', 80))
    if (keys.some(key => !key)) throw Error('筛选所属榜单无效')
    when.chartKeys = [...new Set(keys)]
  }
  if (row.account !== undefined) when.account = choice(row.account, accounts, '筛选账号条件')
  if (row.capability !== undefined) {
    const capability = text(row.capability, '筛选能力', 64)
    if (capability && !/^[a-z][a-z0-9_-]{0,31}$/.test(capability)) throw Error('筛选能力无效')
    if (capability) when.capability = capability
  }
  return Object.keys(when).length ? when : undefined
}

export function cleanDiscoveryBlocks(value: unknown, rule: DiscoveryRule): DiscoveryPageBlock[] {
  if (!Array.isArray(value) || value.length > 80) throw Error('页面筛选布局应为数组，最多 80 项')
  const ids = new Set<string>()
  return value.map((raw, index) => {
    const block = object(raw, `页面筛选布局第 ${index + 1} 项`)
    const kind = choice(block.kind, ['filter', 'utility'] as const, '页面布局项类型')
    if (block.enabled !== undefined && typeof block.enabled !== 'boolean') throw Error('页面布局启用标记无效')
    const enabled = block.enabled === false ? { enabled: false as const } : {}
    if (kind === 'utility') return { kind: 'utility' as const, ...enabled, tool: choice(block.tool, utilities, '页面工具') }
    const row = object(block.filter, '筛选器')
    const id = text(row.id, '筛选器标识', 80)
    if (!id) throw Error('筛选器标识不能为空')
    if (ids.has(id)) throw Error('筛选器标识不能重复')
    ids.add(id)
    const widget = choice(row.widget, widgets, '筛选器类型')
    const filter: DiscoveryFilter = { id, widget }
    if (row.ref !== undefined) filter.ref = text(row.ref, '筛选器引用', 80)
    if (row.label !== undefined) filter.label = text(row.label, '筛选器名称', 24)
    if (row.labelEn !== undefined) filter.labelEn = text(row.labelEn, '筛选器英文名称', 48)
    if (row.allLabel !== undefined) { const allLabel = text(row.allLabel, '筛选器全部选项', 24); if (allLabel) filter.allLabel = allLabel }
    if (row.control !== undefined) filter.control = choice(row.control, controls, '筛选器控件')
    if (row.zone !== undefined) filter.zone = choice(row.zone, zones, '筛选器位置')
    if (row.width !== undefined) filter.width = choice(row.width, widths, '筛选器宽度')
    if (row.clearable !== undefined) { if (typeof row.clearable !== 'boolean') throw Error('清除标记无效'); filter.clearable = row.clearable }
    const when = cleanWhen(row.when)
    if (when) filter.when = when
    if (widget === 'param' && !filter.ref) throw Error('参数筛选器缺少参数名')
    return { kind: 'filter' as const, ...enabled, filter }
  })
}

/** New params added after a page was saved still get a filter block (the legacy editor has no block list). */
export function withMissingParamBlocks(rule: DiscoveryRule, blocks: DiscoveryPageBlock[]): DiscoveryPageBlock[] {
  const present = new Set(blocks.flatMap(block => block.kind === 'filter' && block.filter.widget === 'param' ? [block.filter.ref] : []))
  const missing = (rule.params ?? []).filter(param => !present.has(param.name))
  if (!missing.length) return blocks
  return [...blocks, ...missing.map(param => {
    const when = defaultWhen(rule, 'param', param.name)
    return { kind: 'filter' as const, filter: { id: 'param:' + param.name, widget: 'param' as const, ref: param.name, ...(when ? { when } : {}) } }
  })]
}

/** Keep param filter blocks in sync while the legacy param editor adds/removes params. */
export function syncParamFilterBlocks(rule: DiscoveryRule, page: DiscoveryPage): DiscoveryPage {
  const names = new Set((rule.params ?? []).map(param => param.name))
  const base = page.blocks ?? blocksFromToolbar(rule, page)
  const kept = base.filter(block => !(block.kind === 'filter' && block.filter.widget === 'param' && block.filter.ref && !names.has(block.filter.ref)))
  const blocks = withMissingParamBlocks(rule, kept)
  return { ...page, blocks, toolbar: toolbarFromBlocks(blocks) }
}

export function resolveDiscoveryBlocks(blocks: DiscoveryPageBlock[], ctx: DiscoveryFilterContext): DiscoveryPageBlock[] {
  return blocks.filter(block => {
    if (block.enabled === false) return false
    if (block.kind !== 'filter') return true
    const when = block.filter.when
    if (!when) return true
    if (when.context && !when.context.includes(ctx.context)) return false
    if (when.chartKeys?.length && !when.chartKeys.some(key => key === ctx.chartKey || key === ctx.chartLabel)) return false
    if (when.account === 'signedIn' && !ctx.signedIn) return false
    if (when.account === 'signedOut' && ctx.signedIn) return false
    if (when.capability && ctx.capability !== when.capability) return false
    return true
  })
}
