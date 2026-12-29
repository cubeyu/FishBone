import type { DiscoveryBlock, DiscoveryCategory, DiscoveryChart, DiscoveryParser, DiscoveryRule, DiscoveryRuleAuth, DiscoveryTab } from './discovery'
import { isAppStoreRule, isGooglePlayRule, isXhsRule } from './discovery'
import { providerFields, validateProvider } from './discovery-providers'
import { PLAY_HOST, playPackage } from './discovery-play'
import { cleanDiscoveryParams } from './discovery-params'
import { cleanDiscoveryPage } from './discovery-page'
import { cleanBrowser, cleanBrowserChart, cleanLocalLink, validateBrowserRule } from './discovery-browser'
import { cleanDiscoveryIcon } from './discovery-icon'
import { storefrontOf } from './appstore-storefronts'
import { checkData, choice, cleanParser, fieldPath, object, reserved, sensitive, text } from './discovery-parser'
import type { Dict } from './discovery-parser'
import { cleanRequest, host, integer } from './discovery-requests'

export { checkData, cleanParser, parseResponse, readMapped } from './discovery-parser'
export { buildRequestPlan, cleanRequest } from './discovery-requests'

const site = (domain: string) => domain.toLowerCase().replace(/^www\./, '')
const segments = (path: string) => path.slice(1).replace(/\/$/, '').split('/').map(decodeURIComponent)
const capture = /^([^{}]*)\{([a-zA-Z][a-zA-Z0-9_]*)\}([^{}]*)$/

function linkShape(pattern: string, domain: string) {
  const match = /^(?:https:\/\/([a-z0-9.-]+))?(\/[^?]*)(?:\?(.*))?$/i.exec(pattern)
  if (!match || /[\\#@\s]/.test(pattern) || match[2].startsWith('//')) throw Error('链接格式应为 HTTPS 地址或以 / 开头的路径')
  const hostname = site(host(match[1] || domain))
  const parts = segments(match[2])
  const query = new URLSearchParams(match[3])
  const names = new Set<string>()
  for (const key of query.keys()) {
    if (!key || /[{}]/.test(key) || sensitive(key) || reserved(key) || query.getAll(key).length !== 1) throw Error('链接参数无效或重复')
  }
  for (const format of [...parts, ...query.values()]) {
    if (!format || format === '.' || format === '..' || /[\/\\\x00-\x1f]/.test(format)) throw Error('链接路径无效')
    if (!/[{}]/.test(format)) continue
    const key = capture.exec(format)?.[2]
    if (!key || names.has(key) || reserved(key) || sensitive(key)) throw Error('链接变量无效或重复')
    names.add(key)
  }
  if (names.size > 10 || (!names.has('id') && !(names.has('owner') && names.has('repo')))) {
    throw Error('链接格式应包含 {id} 或 {owner}/{repo}')
  }
  return { hostname, parts, query }
}

const nonOwners = new Set(['settings', 'notifications', 'orgs', 'users', 'features', 'topics', 'marketplace', 'search', 'login', 'explore', 'account', 'sponsors'])

/** Only match the website. API hosts and arbitrary URL parameters never become captures. */
export function matchLink(rule: DiscoveryRule, url: string): Record<string, string> | null {
  try {
    const link = text(url, '链接', 8192)
    const target = link.includes('://') ? link : 'https://' + link
    if (!/^https:\/\/[^/@:?#]+(?:[/?#]|$)/i.test(target) || target.includes('\\') || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(target.split(/[?#]/)[0])) return null
    const u = new URL(target)
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null
    const parts = segments(u.pathname)
    const policy = rule.localLink
    for (const suffix of policy?.stripSuffixes ?? []) {
      const tail = segments(suffix)
      if (tail.every((s, i) => parts.at(i - tail.length) === s)) { parts.splice(-tail.length); break }
    }
    for (const pattern of rule.linkPatterns) {
      const shape = linkShape(pattern, rule.domain)
      if (shape.hostname !== site(u.hostname) || shape.parts.length !== parts.length) continue
      const vars: Record<string, string> = {}
      function bind(format: string, value: string | null) {
        if (!value || /[\/\\\x00-\x1f\x7f]/.test(value)) return false
        const m = capture.exec(format)
        if (!m) return format === value
        if (!value.startsWith(m[1]) || !value.endsWith(m[3])) return false
        const v = value.slice(m[1].length, value.length - m[3].length)
        if (!v.trim() || v === '.' || v === '..') return false
        vars[m[2]] = v
        return true
      }
      if (!shape.parts.every((format, i) => bind(format, parts[i]))) continue
      if (![...shape.query].every(([k, format]) => u.searchParams.getAll(k).length === 1 && bind(format, u.searchParams.get(k)))) continue
      if (rule.id === 'github' && (!vars.owner || !vars.repo || parts.length !== 2)) continue
      if (vars.owner && vars.repo) {
        vars.repo = vars.repo.replace(/\.git$/i, '')
        if (!/^[a-zA-Z0-9-]+$/.test(vars.owner) || nonOwners.has(vars.owner.toLowerCase())
          || !/^[a-zA-Z0-9_.-]+$/.test(vars.repo) || /^\.{1,2}$/.test(vars.repo)) continue
        vars.id = `${vars.owner}/${vars.repo}`
      }
      if (!vars.id) continue
      if (isAppStoreRule(rule)) {
        if (!/^\d{5,20}$/.test(vars.id) || (vars.country && !/^[a-z]{2}$/i.test(vars.country))) continue
        if (vars.country) vars.country = vars.country.toLowerCase()
      }
      if (isXhsRule(rule) && !/^[a-zA-Z0-9_-]{5,64}$/.test(vars.id)) continue
      if ((rule.id === 'play' || isGooglePlayRule(rule) || policy?.idFormat === 'package') && !playPackage(vars.id)) continue
      if (policy?.idFormat === 'number' && !/^[1-9]\d{0,19}$/.test(vars.id)) continue
      if (policy?.handleMaxLength && vars.handle && (vars.handle.length > policy.handleMaxLength || !/^\w+$/.test(vars.handle))) continue
      return vars
    }
  } catch { return null }
  return null
}

const modes = ['source', 'free', 'paid', 'rating', 'count', 'metric', 'recent', 'name'] as const
const kinds = ['overview', 'compare', 'ranking', 'reviews', 'versions', 'revenue', 'readme', 'release', 'issues', 'body', 'article', 'comments', 'author', 'gallery', 'video', 'trend', 'text', 'fields', 'json'] as const
const requiredFields: Record<string, string[]> = {
  base: ['title'], charts: ['id', 'title'], categories: ['match'], reviews: ['content'], comments: ['content'],
  versions: ['version'], release: ['version'], issues: ['title'], gallery: ['image'], video: ['video'], text: ['value'], fields: ['value'], json: ['value'],
}

function parserFor(kind: string, raw: unknown): DiscoveryParser {
  const parser = cleanParser(raw)
  for (const key of requiredFields[kind] || []) {
    if (!parser.fields.some(f => f.key === key)) throw Error(`缺少目标字段：${key}`)
  }
  return parser
}

function enabled(value: unknown) {
  if (value !== undefined && typeof value !== 'boolean') throw Error('启用标记无效')
  return value !== false
}

function blocks<T>(input: unknown, section: string, build: (block: DiscoveryBlock, row: Dict) => T): T[] {
  if (!Array.isArray(input) || input.length > 60) throw Error(`${section}应为数组，最多 60 项`)
  const seen = new Set<string>()
  return input.map((value: unknown, i) => {
    const row = object(value, section)
    const label = text(row.label, '名称', 24)
    const scope = section === 'categories' && typeof row.chart === 'string' ? row.chart.trim() : ''
    const key = scope ? `${scope}\u0000${label}` : label
    if (!label || seen.has(key)) throw Error(`${section}第 ${i + 1} 项名称为空或重复`)
    seen.add(key)
    const block: DiscoveryBlock = { label, enabled: true }
    const labelEn = text(row.labelEn, '英文名称', 60)
    if (labelEn) block.labelEn = labelEn
    if (row.apiDomain) block.apiDomain = host(row.apiDomain)
    if (row.parser != null) {
      const parserKind = section === 'tabs' ? choice(row.kind, kinds, '内容模块')
        : section === 'categories' ? (row.kind === 'list' ? 'charts' : 'categories') : section
      block.parser = parserFor(parserKind, row.parser)
    }
    if (section !== 'categories' || row.request != null) {
      const request = object(row.request ?? {}, '模块请求')
      block.request = cleanRequest({ ...request, path: row.path ?? request.path })
    }
    return build(block, row)
  })
}

function layout(raw: Dict) {
  const charts = blocks<DiscoveryChart>(raw.charts === undefined ? [] : raw.charts, 'charts', (block, row) => {
    const mode = choice(row.mode ?? (raw.browser ? 'source' : undefined), modes, '排序方式')
    const limit = integer(row.limit ?? (raw.browser ? 500 : undefined), 1, 5000, '榜单数量')
    const path = block.request?.path
    if (!path) throw Error('请填写榜单请求路径')
    if (row.requiresAccount !== undefined && typeof row.requiresAccount !== 'boolean') throw Error('登录要求无效')
    const chartKey = row.chartKey === undefined ? '' : text(row.chartKey, '榜单标识', 40)
    if (chartKey && !/^[a-z][a-z0-9_-]{0,39}$/.test(chartKey)) throw Error('榜单标识无效')
    if (raw.browser && !block.parser) {
      block.parser = { root: 'items', fields: ['id', 'title', 'author', 'description', 'date'].map(key => ({
        key, path: key, type: 'string', required: key === 'id' || key === 'title', fallback: '',
      })) }
    }
    const defaultCategory = text(row.defaultCategory, '默认分类值', 128)
    return { ...block, ...(chartKey ? { chartKey } : {}), mode, limit, path,
      ...(defaultCategory && { defaultCategory }),
      ...(row.browser !== undefined && { browser: cleanBrowserChart(row.browser) }),
      ...(row.requiresAccount === true ? { requiresAccount: true } : {}) }
  })
  const chartKeys = charts.flatMap(chart => chart.chartKey ? [chart.chartKey] : [])
  if (new Set(chartKeys).size !== chartKeys.length) throw Error('榜单标识不能重复')
  const chartLabels = new Set(charts.map(c => c.label))
  let categories = blocks<DiscoveryCategory>(raw.categories === undefined ? [] : raw.categories, 'categories', (block, row) => {
    const chart = typeof row.chart === 'string' ? text(row.chart, '所属榜单', 40) : ''
    if (chart && !chartLabels.has(chart)) throw Error('分类筛选所属榜单不存在')
    if (row.kind === 'list') {
      if (!block.request?.path) throw Error('请填写独立列表请求路径')
      if (!block.parser) throw Error('独立列表需要配置字段解析')
      const limit = integer(row.limit ?? 100, 1, 200, '列表数量')
      return { ...block, kind: 'list', field: '', value: '', param: '', limit, ...(chart ? { chart } : {}) }
    }
    const field = block.parser && !row.field ? '' : fieldPath(row.field)
    const value = text(row.value, '匹配值')
    if (!value) throw Error('请填写分类匹配值')
    return { ...block, kind: 'filter', field, value, param: text(row.param, '分类参数') || value, ...(chart ? { chart } : {}) }
  })
  if (charts.length && categories.some(c => !c.chart)) {
    categories = charts.flatMap(ch => categories.filter(c => !c.chart || c.chart === ch.label).map(c => c.chart === ch.label ? c : { ...c, chart: ch.label }))
  }
  const defaultTabs = [{ label: '概览', kind: 'overview' }, { label: '来源数据', kind: 'json' }]
  const tabs = blocks<DiscoveryTab>(raw.tabs === undefined ? defaultTabs : raw.tabs, 'tabs', (block, row) => {
    const kind = choice(row.kind, kinds, '内容模块')
    const field = text(row.field, '详情字段')
    if (field || (!block.parser && (kind === 'text' || kind === 'fields'))) fieldPath(field)
    const when = text(row.when, '显示条件')
    if (when) fieldPath(when)
    return { ...block, kind, field, path: block.request?.path || '', when }
  })
  if (!tabs.some(tab => tab.enabled)) throw Error('详情页签至少要启用一项')
  return { charts, categories, tabs }
}

// Legacy exports used one path for web matching and the API, and kept request options on the rule.
function endpoints(raw: Dict, id: string, domain: string) {
  const legacyPath = text(raw.path, '站点路径', 320)
  const defaults: Record<string, string[]> = {
    github: ['/{owner}/{repo}'], apple: ['/{country}/app/{slug}/id{id}', '/{country}/app/id{id}', '/app/{slug}/id{id}', '/app/id{id}'],
    red: ['/explore/{id}', '/discovery/item/{id}'], play: ['/store/apps/details?id={id}'],
  }
  const patterns = raw.linkPatterns ?? defaults[id] ?? [legacyPath || '/{id}']
  if (!Array.isArray(patterns) || !patterns.length || patterns.length > 16) throw Error('请填写 1 到 16 条链接格式')
  const linkPatterns = patterns.map((value: unknown) => {
    const pattern = text(value, '链接格式', 320)
    linkShape(pattern, domain)
    return pattern
  })
  if (new Set(linkPatterns).size !== linkPatterns.length) throw Error('链接格式重复')
  const path = legacyPath || linkPatterns[0]
  const apiDefault: Record<string, string> = { github: 'api.github.com', apple: 'itunes.apple.com', red: 'edith.xiaohongshu.com' }
  const apiDomain = host(raw.apiDomain ?? apiDefault[id] ?? domain)
  const legacyRequest = id === 'github' ? { path: '/repos/{owner}/{repo}' } : id === 'apple'
    ? { path: '/lookup', query: { id: '{id}', country: '{country}' } }
    : { path: path.replace(/^https:\/\/[^/]+/i, '') }
  const config = raw.request === undefined ? legacyRequest : object(raw.request, '基础请求')
  const options = ['method', 'headers', 'query', 'body', 'auth', 'credential', 'pagination', 'dependsOn']
  // A top-level object under `auth` is the channel account declaration; legacy request auth is a string.
  const topLevel = Object.fromEntries(options.filter(key => Object.hasOwn(raw, key) && !(key === 'auth' && typeof raw.auth === 'object')).map(key => [key, raw[key]]))
  const request = cleanRequest({ ...config, ...topLevel })
  if (!request.path) throw Error('请填写基础请求路径')
  const searchRequest = raw.searchRequest == null ? undefined : cleanRequest(raw.searchRequest)
  return { path, apiDomain, request, linkPatterns, ...(searchRequest && { searchRequest }) }
}

/** Declarative account hint for a channel. Credentials themselves live only in the local account store. */
function cleanAuth(raw: unknown, domain: string, apiDomain: string): DiscoveryRuleAuth | undefined {
  if (raw === undefined) return undefined
  const a = object(raw, '账号配置')
  const type = choice(a.type, ['cookie', 'token', 'browser'] as const, '账号类型')
  const label = text(a.label, '账号名称', 24)
  const labelEn = text(a.labelEn, '英文账号名称', 48)
  let loginUrl: string | undefined
  if (a.loginUrl !== undefined && a.loginUrl !== '') {
    loginUrl = text(a.loginUrl, '登录地址', 500)
    let parsed: URL
    try { parsed = new URL(loginUrl) } catch { throw Error('登录地址无效') }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw Error('登录地址仅支持不含凭据的 HTTP(S) 链接')
  }
  const list = (value: unknown, name: string, max: number) => {
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > max) throw Error(`${name}应为数组，最多 ${max} 项`)
    const out: string[] = []
    for (const item of value) {
      const s = text(item, name, 96)
      if (!s) throw Error(`${name}不能为空`)
      if (!out.includes(s)) out.push(s)
    }
    return out
  }
  const hosts = list(a.cookieDomains, 'Cookie 域名', 16)
  const cookieDomains = type === 'cookie' ? (hosts.length ? hosts.map(v => host(v)) : [apiDomain, domain]) : undefined
  const cookieNames = type === 'cookie' ? list(a.cookieNames, 'Cookie 名称', 24) : undefined
  if (cookieNames?.some(name => !/^[!#$%&'*+.^_`|~\w-]+$/.test(name))) throw Error('Cookie 名称无效')
  const capabilities = list(a.capabilities, '账号能力', 16)
  if (capabilities.some(name => !/^[a-z][a-z0-9_-]{0,31}$/.test(name))) throw Error('账号能力标识无效')
  if (a.required !== undefined && typeof a.required !== 'boolean') throw Error('账号必填标记无效')
  return { type, ...(label ? { label } : {}), ...(labelEn ? { labelEn } : {}), ...(loginUrl ? { loginUrl } : {}),
    ...(cookieDomains ? { cookieDomains } : {}), ...(cookieNames?.length ? { cookieNames } : {}),
    ...(capabilities.length ? { capabilities } : {}), ...(a.required === true ? { required: true } : {}) }
}

export function normalizeRule(raw: unknown): DiscoveryRule {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { throw Error('规则 JSON 无效') }
  }
  checkData(raw)
  let r = object(raw, '规则')
  const id = text(r.id, '来源标识', 31)
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(id) || reserved(id) || ['library', 'updates', 'watching', 'rules', 'add', 'editor', 'detail'].includes(id)) {
    throw Error('标识应为 2 到 31 位小写字母、数字或短横线，且以字母开头')
  }
  const name = text(r.name, '来源名称', 32)
  if (!name) throw Error('请填写来源名称')
  const icon = cleanDiscoveryIcon(r.icon)
  const domain = host(r.domain)
  const type = choice(r.type, ['app', 'repo', 'note', 'post', 'article'], '对象类型')
  // Early X exports did not carry selectors. Keep link import usable without bundling a replacement source.
  const legacyX = id === 'twitter' && !r.browser && (r.recipeVersion === 2 || r.recipeVersion === 3)
  if (legacyX) r = { ...r, localLink: { titlePrefix: name + ' ·', idFormat: 'number', handleMaxLength: 15, ignoreHandles: ['i'] }, auth: undefined, charts: [] }
  const version = text(r.version, '版本号', 32) || '1.0.0'
  const older: Record<string, string> = { 手动: 'manual', 每小时: 'hourly', 每天: 'daily', 每周: 'weekly' }
  const frequency = text(r.interval, '更新频率') || 'daily'
  const interval = choice(older[frequency] ?? frequency, ['manual', 'hourly', 'daily', 'weekly'], '更新频率')
  const parser = r.parser == null ? undefined : parserFor('base', r.parser)
  const map: Record<string, string> = {}
  for (const [key, path] of Object.entries(object(r.map ?? {}, '字段映射'))) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)) throw Error('字段映射名称无效')
    map[key] = path === '' ? '' : fieldPath(path)
  }
  if (!parser && !map.title) throw Error('缺少标题字段路径')
  const sample = r.sample === undefined ? parser?.sample : r.sample
  if (sample === undefined) throw Error('请提供示例响应')
  const params = cleanDiscoveryParams(r.params)
  const features = providerFields(r, id)
  const market = features.provider === 'app-store' && params?.find(param => param.name === 'country')
  if (market && (market.type !== 'select' || market.options?.some(o => storefrontOf(o.value)?.code !== o.value))) {
    throw Error('App Store 的 country 参数须为单选，选项值须为有效的小写地区代码')
  }
  const recipeVersion = r.browser !== undefined || features.provider === 'xiaohongshu' || features.provider === 'google-play'
    ? 4 : features.provider === 'app-store' || (id === 'github' && r.recipeVersion === 3) ? 3 : 2
  const rule: DiscoveryRule = { id, name, ...features, ...(icon ? { icon } : {}), type, domain, version, interval, enabled: enabled(r.enabled), recipeVersion,
    ...(r.browser !== undefined && { browser: cleanBrowser(r.browser) }), ...(r.localLink !== undefined && { localLink: cleanLocalLink(r.localLink) }),
    ...endpoints(r, id, domain), ...layout(r), ...(params && { params }), map, sample: structuredClone(sample), ...(parser && { parser }) }
  rule.page = cleanDiscoveryPage(r.page, rule)
  rule.auth = cleanAuth(typeof r.auth === 'string' ? undefined : r.auth, rule.domain, rule.apiDomain)
  if (id === 'twitter' && (domain !== 'x.com' || rule.apiDomain !== domain || type !== 'post' ||
      (!legacyX && (!rule.browser || rule.auth?.loginUrl !== 'https://x.com/i/flow/login')))) throw Error('来源的登录地址不可替换')
  if (['github', 'play'].includes(id) && (rule.browser || rule.localLink)) throw Error('此来源标识的执行方式不可替换')
  if (id === 'github' && (domain !== 'github.com' || rule.apiDomain !== 'api.github.com' || type !== 'repo' ||
      (rule.auth && (rule.auth.type !== 'token' || (rule.auth.loginUrl && new URL(rule.auth.loginUrl).origin !== 'https://github.com'))))) throw Error('GitHub 仅支持官方仓库和登录地址')
  if (id === 'play' && !isGooglePlayRule(rule) && (domain !== PLAY_HOST || rule.apiDomain !== domain || type !== 'app' || rule.auth)) throw Error('Google Play 仅支持官方应用链接')
  validateProvider(rule)
  if (!rule.browser && rule.localLink && (rule.charts.length || rule.auth || rule.searchRequest?.path || rule.tabs.some(t => t.path))) throw Error('纯链接规则不支持在线栏目或登录')
  validateBrowserRule(rule)
  if (rule.charts.some(chart => chart.requiresAccount) && !rule.auth) throw Error('需要登录的模块必须配置账号接入')
  return rule
}
