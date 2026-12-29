import { hasLocalDiscoveryLinks, isAppStoreRule, isXhsRule, type DiscoveryChart, type DiscoveryPage, type DiscoveryPageBlock, type DiscoveryPageTool, type DiscoveryRequest, type DiscoveryRule } from './discovery'
import { xhsRequestAllowed } from './discovery-xhs-requests'
import { checkData, choice, object, reserved, text, type Dict } from './discovery-parser'
import { applyDefaultXhsBlockLayout, blockTool, blocksFromToolbar, cleanDiscoveryBlocks, toolbarFromBlocks, withMissingParamBlocks } from './discovery-filters'

const actionKinds = ['configure', 'add'] as const
const tools = ['params', 'charts', 'categories', 'search', 'status', 'refresh', 'bulk', 'filter', 'sort', 'layout'] as const
const commonFields = ['title', 'category', 'metric', 'rating', 'rank', 'price', 'tags', 'updatedAt', 'actions']

// Keep the declaration independent of current requests: adding a chart to an old rule
// should not require another trip through the page editor.
export function defaultDiscoveryPage(rule: DiscoveryRule): DiscoveryPage {
  const apple = isAppStoreRule(rule)
  const notes = rule.card === 'note'
  const fields = apple
    ? ['rank', 'title', 'category', 'rating', 'price', 'actions']
    : rule.browser ? ['title', 'tags', 'updatedAt', 'actions']
    : notes ? ['title', 'author', 'metric', 'category', 'actions']
      : ['title', 'category', 'metric', 'tags', 'updatedAt', 'actions']
  const page: DiscoveryPage = {
    actions: [...actionKinds],
    toolbar: rule.browser ? ['charts', 'search', 'refresh', 'sort', 'layout']
      : hasLocalDiscoveryLinks(rule) ? ['search', 'sort', 'layout'] : tools.filter(tool => tool !== (apple ? 'layout' : 'bulk')),
    categories: apple || notes ? 'tabs' : 'menu',
    layout: notes ? 'grid' : 'list',
    detailLayout: 'tabs',
    columns: fields.map(field => {
      if (rule.id === 'github' && field === 'metric') return { field, label: 'Star', labelEn: 'Stars' }
      if (notes && field === 'author') return { field, label: '作者', labelEn: 'Author' }
      if (notes && field === 'metric') return { field, label: '赞', labelEn: 'Likes' }
      if (notes && field === 'category') return { field, label: '类型', labelEn: 'Type' }
      return { field }
    }),
  }
  page.blocks = blocksFromToolbar(rule, page)
  page.toolbar = toolbarFromBlocks(page.blocks)
  return page
}

function labels(row: Dict) {
  const label = text(row.label, '页面名称', 24)
  const labelEn = text(row.labelEn, '页面英文名称', 48)
  return { ...(label && { label }), ...(labelEn && { labelEn }) }
}

function entries(value: unknown, name: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw Error(`${name}应为数组，最多 ${max} 项`)
  return value
}

function distinct<T>(rows: T[], key: (row: T) => string, name: string): T[] {
  if (new Set(rows.map(key)).size !== rows.length) throw Error(`${name}不能重复`)
  return rows
}

function selection<T extends readonly string[]>(value: unknown, allowed: T, name: string): T[number][] {
  const rows = entries(value, name, allowed.length).map(item => choice(item, allowed, name))
  return distinct(rows, item => item, name)
}

function fieldKey(key: string) {
  return /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) && !reserved(key) && key !== 'uid' && key !== 'src'
}

/** Data-only schema for storage and import. Never drop a valid setting because its source is temporarily unavailable. */
export function cleanDiscoveryPage(value: unknown, rule: DiscoveryRule): DiscoveryPage {
  const defaults = defaultDiscoveryPage(rule)
  if (value === undefined) return defaults
  checkData(value)
  // Page-view tabs were removed; drop legacy views/initial fields on read and write.
  const { views: _views, initial: _initial, ...stored } = object(value, '来源页面')
  const page = { ...defaults, ...stored }
  const columns = entries(page.columns, '结果列', 16).map(item => {
    const row = object(item, '结果列')
    const field = text(row.field, '结果列字段', 40)
    if (!fieldKey(field)) throw Error('结果列字段无效')
    return { field, ...labels(row) }
  })
  if (!columns.some(col => col.field === 'title')) throw Error('结果列必须包含标题')
  const categories = choice(page.categories, ['tabs', 'menu'], '分类展示方式')
  const legacyToolbar = selection(page.toolbar, tools, '工具栏项目')
  let blocks: DiscoveryPageBlock[], toolbar: DiscoveryPageTool[]
  if (stored.blocks !== undefined) {
    blocks = applyDefaultXhsBlockLayout(rule, cleanDiscoveryBlocks(stored.blocks, rule))
    toolbar = toolbarFromBlocks(blocks)
  } else {
    blocks = applyDefaultXhsBlockLayout(rule, blocksFromToolbar(rule, { toolbar: legacyToolbar, categories }))
    toolbar = toolbarFromBlocks(blocks)
  }
  return {
    actions: selection(page.actions, actionKinds, '页面操作'),
    toolbar,
    blocks,
    categories,
    layout: choice(page.layout, ['list', 'grid'], '结果布局'),
    detailLayout: choice(page.detailLayout, ['tabs', 'stack'], '详情布局'),
    columns: distinct(columns, row => row.field, '结果列'),
  }
}

/** Selectable output keys, not arbitrary paths into raw objects or detail-only parsers. */
export function discoveryPageFields(rule: DiscoveryRule): string[] {
  const fields = new Set(commonFields)
  const add = (key: string) => { if (fieldKey(key)) fields.add(key) }
  if (rule.parser) rule.parser.fields.forEach(field => add(field.key))
  else for (const [key, path] of Object.entries(rule.map)) if (path) add(key)
  for (const row of [...rule.charts, ...rule.categories.filter(c => c.kind === 'list')]) {
    row.parser?.fields.forEach(field => add(field.key))
  }
  return [...fields]
}

/** UI eligibility only. The main process still validates the resolved host, path and permissions. */
export function discoveryPageRequest(rule: DiscoveryRule, request?: DiscoveryRequest): boolean {
  if (isXhsRule(rule)) {
    return rule.enabled && !!request && xhsRequestAllowed(request)
      && (!request.auth || request.auth === 'none') && !request.credential && !Object.keys(request.headers ?? {}).length
  }
  return rule.enabled && !hasLocalDiscoveryLinks(rule) && !!request?.path && request.method === 'GET'
    && (!request.auth || request.auth === 'none') && !request.credential
    && !Object.keys(request.headers ?? {}).length && !Object.keys(request.body ?? {}).length
    && (rule.id !== 'github' || ['none', 'link'].includes(request.pagination?.kind ?? 'none'))
}

export function discoveryChartEnabled(rule: DiscoveryRule, chart: DiscoveryChart) {
  return rule.enabled && chart.enabled && (!!rule.browser || discoveryPageRequest(rule, chart.request))
}

/** Intersect the declaration with live capabilities. This result is for rendering, never for saving. */
export function discoveryPage(rule: DiscoveryRule): DiscoveryPage {
  const page = cleanDiscoveryPage(rule.page, rule)
  const apple = isAppStoreRule(rule)
  const charts = page.toolbar.includes('charts') ? rule.charts.filter(c => discoveryChartEnabled(rule, c)) : []
  const search = page.toolbar.includes('search') && discoveryPageRequest(rule, rule.searchRequest)
  const browse = charts.length > 0 || search
  const local = hasLocalDiscoveryLinks(rule)
  const categories = rule.categories.some(c => c.enabled && (!c.chart || charts.some(chart => chart.label === c.chart))
    && (c.kind !== 'list' || (charts.length > 0 && discoveryPageRequest(rule, c.request))))
  const supported: Record<DiscoveryPageTool, boolean> = {
    params: !!rule.params?.length && !local,
    charts: browse && charts.length > 0,
    categories: browse && categories,
    search: local || search,
    status: browse || apple,
    refresh: browse || (!apple && discoveryPageRequest(rule, rule.request)),
    // App Store bulk import is exposed by the dedicated import workflow; the source page does not show an extra N-items action.
    bulk: false,
    filter: !local,
    sort: local,
    layout: true,
  }
  const fields = new Set(discoveryPageFields(rule))
  if (!supported.charts) fields.delete('rank')
  const blocks = (page.blocks ?? []).filter(block => block.enabled !== false && (block.kind === 'utility' ? supported[block.tool as DiscoveryPageTool] : supported[blockTool(block)]))
  return {
    ...page,
    toolbar: page.toolbar.filter(tool => supported[tool]),
    blocks,
    columns: page.columns.filter(column => fields.has(column.field)),
  }
}
