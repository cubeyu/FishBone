import type { DiscoveryBrowserChart, DiscoveryBrowserRecipe, DiscoveryChart, DiscoveryLocalLink, DiscoveryRule } from './discovery'
import { choice, object, text, type Dict } from './discovery-parser'
import { integer } from './discovery-requests'

function fields(value: unknown, allowed: string[], name: string) {
  const row = object(value, name)
  for (const k of Object.keys(row)) if (!allowed.includes(k)) throw Error(`${name}不支持字段：${k}`)
  return row
}

function stringList(input: unknown, check: (s: string) => boolean, label: string) {
  if (!Array.isArray(input) || !input.length || input.length > 32) throw Error(`${label}需要 1 到 32 项`)
  return input.map(item => {
    const value = text(item, label, 240)
    if (!value || !check(value)) throw Error(`${label}格式无效`)
    return value
  })
}

export function cleanLocalLink(raw: unknown): DiscoveryLocalLink {
  const r = fields(raw, ['titlePrefix', 'idFormat', 'handleMaxLength', 'ignoreHandles', 'stripSuffixes'], '本地链接')
  const out: DiscoveryLocalLink = {}
  if (r.titlePrefix !== undefined) out.titlePrefix = text(r.titlePrefix, '标题前缀', 40)
  if (r.idFormat !== undefined) out.idFormat = choice(r.idFormat, ['number', 'package'] as const, '链接标识格式')
  if (r.handleMaxLength !== undefined) out.handleMaxLength = integer(r.handleMaxLength, 1, 80, '账号长度')
  if (r.ignoreHandles !== undefined) out.ignoreHandles = stringList(r.ignoreHandles, s => /^[\w-]+$/.test(s), '忽略账号')
  if (r.stripSuffixes !== undefined) out.stripSuffixes = stringList(r.stripSuffixes, s => /^(?:\/[\w-]+){1,4}$/.test(s), '链接后缀')
  return out
}

// Literal selectors only. No arbitrary attribute access, pseudo-classes or scripts.
function selector(input: unknown, key: string) {
  const value = text(input, key, 240)
  const groups = value.split(',')
  if (!value || groups.length > 6) throw Error(`请检查选择器：${key}`)
  for (const group of groups) {
    const parts = group.trim().split(/\s+/)
    if (parts.length > 6) throw Error(`选择器层级过多：${key}`)
    for (const part of parts) {
      const node = part.replace(/\[(?:data-[\w-]+|role|href|itemprop|aria-label)(?:[*^$]?="[\w.\/-]+")?\]/g, '.attr')
      if (!node || !/^(?:[a-zA-Z][\w-]*)?(?:[.#][a-zA-Z_][\w-]*)*$/.test(node) ||
        /^(?:script|style|input|textarea|form|option|select|iframe|object|embed|meta|link)\b/i.test(node)) throw Error(`请检查选择器：${key}`)
    }
  }
  return value
}

const cardKeys = ['item', 'link', 'title', 'author', 'description', 'date', 'image']
function selectors(r: Dict, keys: string[]) {
  return Object.fromEntries(keys.filter(k => r[k] !== undefined).map(k => [k, selector(r[k], k)]))
}

// Named placeholders are whole path segments, never a URL, query or regular expression.
function safePath(value: string, slot?: 'account' | 'id') {
  const parts = value.split('/').slice(1)
  if (!value.startsWith('/') || value.length > 300) return false
  if (slot && parts.filter(part => part === `{${slot}}`).length !== 1) return false
  return value === '/' ? !slot : parts.every(s => (slot && s === `{${slot}}`) || /^[\w~-][\w~.-]*$/.test(s))
}

export function pathVariable(pattern: string, path: string): string | undefined {
  const expected = pattern.split('/')
  const actual = path.split('/')
  if (actual.length !== expected.length) return
  const index = expected.findIndex(part => part === '{id}' || part === '{account}')
  if (index < 0 || !/^[\w~-][\w~.-]{0,79}$/.test(actual[index])) return
  if (expected.every((part, i) => i === index || part === actual[i])) return actual[index]
}

export function validCollectionPath(chart: DiscoveryChart, path: unknown): path is string {
  const c = chart.browser?.collection
  return typeof path === 'string' && path.length <= 300 && !!c?.paths.some(pattern => {
    const id = pathVariable(pattern, path)
    return id && (!c.numeric || /^\d{1,20}$/.test(id))
  })
}

export function cleanBrowserChart(raw: unknown): DiscoveryBrowserChart {
  const r = fields(raw, [...cardKeys, 'tabIndex', 'alternatePaths', 'collection'], '浏览器分类')
  const out: DiscoveryBrowserChart = selectors(r, cardKeys)
  if (r.tabIndex !== undefined) out.tabIndex = integer(r.tabIndex, 0, 15, '页面标签序号')
  if (r.alternatePaths !== undefined) out.alternatePaths = stringList(r.alternatePaths, s => safePath(s), '备用路径')
  if (r.collection !== undefined) {
    const c = fields(r.collection, ['selector', 'paths', 'label', 'labelEn', 'indexOnly', 'numeric'], '子列表')
    const label = text(c.label, '子列表名称', 40)
    const labelEn = text(c.labelEn, '英文子列表名称', 60)
    if (!label || [c.indexOnly, c.numeric].some(v => v !== undefined && typeof v !== 'boolean')) throw Error('子列表配置无效')
    out.collection = { selector: selector(c.selector, 'collection.selector'), label, ...(labelEn && { labelEn }),
      paths: stringList(c.paths, s => safePath(s, 'id'), '子列表路径'),
      ...(c.indexOnly === true && { indexOnly: true }), ...(c.numeric === true && { numeric: true }) }
  }
  return out
}

export function cleanBrowser(raw: unknown): DiscoveryBrowserRecipe {
  const keys = [...cardKeys, 'root', 'exclude', 'empty', 'loading', 'error']
  const r = fields(raw, [...keys, 'version', 'profile', 'pagination', 'pageSize'], '浏览器规则')
  if (r.version !== 1) throw Error('不支持的浏览器规则版本')
  const out: DiscoveryBrowserRecipe = {
    version: 1, ...selectors(r, keys), item: selector(r.item, 'item'), link: selector(r.link, 'link'),
    pagination: choice(r.pagination ?? 'none', ['none', 'scroll'] as const, '浏览器分页'),
    pageSize: integer(r.pageSize ?? 12, 1, 60, '浏览器每页数量'),
  }
  if (r.profile !== undefined) {
    const p = fields(r.profile, ['selector', 'path', 'signedOut', 'loginPaths'], '登录标识')
    const path = text(p.path, '账号路径', 240)
    if (!safePath(path, 'account')) throw Error('账号路径必须包含完整的 {account} 段')
    out.profile = { selector: selector(p.selector, 'profile.selector'), path,
      ...(p.signedOut !== undefined && { signedOut: selector(p.signedOut, 'profile.signedOut') }),
      ...(p.loginPaths !== undefined && { loginPaths: stringList(p.loginPaths, s => safePath(s), '登录路径') }) }
  }
  return out
}

export function validateBrowserRule(rule: DiscoveryRule) {
  const { browser, auth, domain } = rule
  if (!browser) {
    if (auth?.type === 'browser' || rule.charts.some(c => c.browser)) throw Error('缺少浏览器规则 browser')
    return
  }
  if (rule.apiDomain !== domain || /\.(?:localhost|local|localdomain|internal|home|lan|corp|arpa|onion)$/.test(domain)) throw Error('浏览器规则仅允许同一公网域名')
  if (auth && (auth.type !== 'browser' || !auth.loginUrl?.startsWith(`https://${domain}/`) ||
      !safePath(auth.loginUrl.slice(`https://${domain}`.length)) || !browser.profile)) throw Error('请使用同域 HTTPS 登录地址和账号路径')
  if (!auth && browser.profile) throw Error('请在 auth 中声明浏览器登录')
  if (rule.searchRequest?.path || rule.tabs.some(tab => tab.path) || rule.categories.length) throw Error('浏览器规则使用页面分类、本地搜索和本地详情')
  for (const chart of rule.charts) {
    const r = chart.request
    const personal = chart.path.includes('{account}')
    if (!safePath(chart.path, personal ? 'account' : undefined) || (personal && !chart.requiresAccount) ||
        (chart.apiDomain && chart.apiDomain !== domain) || r?.method !== 'GET' || r.path !== chart.path ||
        r.credential || r.dependsOn || (r.auth && r.auth !== 'none') || (r.pagination && r.pagination.kind !== 'none') ||
        [r.headers, r.query, r.body].some(obj => Object.keys(obj ?? {}).length)) throw Error(`浏览器分类路径或请求无效：${chart.label}`)
    if (!chart.parser || chart.parser.root !== 'items') throw Error(`浏览器分类应从 items 解析：${chart.label}`)
  }
}
