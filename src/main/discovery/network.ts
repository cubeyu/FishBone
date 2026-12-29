import { randomUUID } from 'node:crypto'
import { discoveryUid, hasLocalDiscoveryLinks, isAppStoreRule, isGooglePlayRule, isXhsRule, type DiscoveryCategory, type DiscoveryItem, type DiscoveryParser,
  type DiscoveryQuery, type DiscoveryRequest, type DiscoveryResult, type DiscoveryRule, type DiscoveryTab } from '../../shared/discovery'
import { matchLink, parseResponse, readMapped } from '../../shared/discovery-engine'
import { checkData, decode, sensitive } from '../../shared/discovery-parser'
import { planRuleRequest, ruleOperation } from '../../shared/discovery-runtime'
import { paramVariables, resolveDiscoveryParams } from '../../shared/discovery-params'
import { XHS_API_HOST, XHS_HOMEFEED_PATH, xhsNeedsSelfUserId } from '../../shared/discovery-xhs-requests'
import { checkGithubRequest, githubDetail, githubItem, githubPayload } from './github'
import { GooglePlayClient, planPlay } from './google-play'
import { PLAY_HOST } from '../../shared/discovery-play'
import { publicJson, publicTarget } from './public-http'
import { XHS_BWS_HOST, assertXhsPayload, checkXhsRequest, signXhsRequest, xhsGuestSearch, xhsImageUrl, xhsLinkToken, xhsRequestId, xhsSearchId, xhsSearchSource, xhsSelfUserId, xhsShareUrl } from './xiaohongshu'
import { xhsGuestExplore } from './xiaohongshu-explore'
import type { ResolvedDiscoveryAccount } from './accounts'

type Row = Record<string, unknown>
const guestScopeError = '未登录时只能查看小红书匿名推荐或搜索公开笔记；详情和账号模块请先登录小红书账号'
// Keep one search_id across the pages of the same keyword/sort selection, like the web client.
const xhsSearchSessions = new Map<string, string>()
interface Online {
  target: URL; request: DiscoveryRequest; parser: DiscoveryParser; page: number; size: number; remaining: number
  tab?: DiscoveryTab; category?: DiscoveryCategory; repo?: string; repoId?: string; lookupId?: string
  linkVars: Record<string, string>; authenticated: boolean
  kind: DiscoveryQuery['kind']; xhs?: boolean; body?: Row | null
}

function lookupVars(rule: DiscoveryRule, input: string) {
  const vars = matchLink(rule, input)
  if (!vars?.id) throw new Error('链接与站点规则不匹配')
  if (rule.id === 'github') {
    const link = new URL(input.includes('://') ? input : `https://${input}`)
    const path = link.pathname.replace(/\/$/, '').replace(/\.git$/i, '')
    if (!['github.com', 'www.github.com'].includes(link.hostname) || path !== `/${vars.owner}/${vars.repo}` ||
        vars.id !== `${vars.owner}/${vars.repo}`) throw new Error('请使用 GitHub 公开仓库链接')
  }
  if (isXhsRule(rule)) {
    const link = new URL(input.includes('://') ? input : `https://${input}`)
    const token = xhsLinkToken(link)
    if (token) return { ...vars, ...token }
  }
  return vars
}

// Build a clean web link from the configured pattern, without tracking parameters or access tokens.
export function itemUrl(rule: DiscoveryRule, id: string, values: Row = {}) {
  const [owner, repo] = id.split('/')
  const vars: Row = { owner, repo, ...values, id }
  for (const pattern of rule.linkPatterns) {
    let missing = false
    const link = pattern.replace(/\{(\w+)\}/g, (_, key: string) => {
      const value = vars[key]
      if (typeof value !== 'string' && typeof value !== 'number') missing = true
      return encodeURIComponent(String(value))
    })
    if (missing) continue
    const href = link.startsWith('/') ? `https://${rule.domain}${link}` : link
    if (matchLink(rule, href)?.id === id) return href
  }
  throw new Error('无法用对象 ID 生成站点链接，请检查链接规则')
}

// Only remote fields may be referenced as {detail.*}. Never pass the saved library object itself.
const localFields = new Set(['note', 'tags', 'subscribed', 'groupIds', 'addedAt', 'updatedAt', 'appleSavedId', 'stats'])
function publicDetail(item: DiscoveryItem) {
  const detail = Object.fromEntries(Object.entries(item.raw ?? {}).filter(([key]) => !localFields.has(key)))
  checkData(detail, 'sample')
  return { id: item.id, detail }
}

function plan(rule: DiscoveryRule, q: DiscoveryQuery, authenticated = false, accountId?: string): Online | DiscoveryItem {
  if (!rule.enabled || q.source !== rule.id) throw new Error('发现来源不可用')
  const github = rule.id === 'github'
  const xhs = isXhsRule(rule)
  const lookup = q.kind === 'lookup' ? lookupVars(rule, q.url?.trim() || '') : undefined
  const params = resolveDiscoveryParams(rule, q.params, q.country, lookup)
  const linkVars = { ...lookup, ...paramVariables(params) }
  const ctx = { ...q, rule, params }
  const { tab, request, chart, independent, filter: category, limit: limitCap } = ruleOperation(ctx, q.kind)
  if (hasLocalDiscoveryLinks(rule) || !request?.path || (!xhs && (request.method !== 'GET' ||
      (request.auth && request.auth !== 'none') || request.credential))) {
    if (!lookup || github) throw new Error('仅支持已配置的匿名 GET 请求，此来源暂不可在线查询')
    const { id, handle } = lookup
    const author = handle && !rule.localLink?.ignoreHandles?.includes(handle.toLowerCase()) ? `@${handle}` : ''
    return { uid: discoveryUid(rule.id, rule.type, id), id, src: rule.id, type: rule.type,
      title: [rule.localLink?.titlePrefix, id].filter(Boolean).join(' '), author,
      url: itemUrl(rule, id, hasLocalDiscoveryLinks(rule) ? lookup : linkVars), linkOnly: true }
  }
  if (!xhs && (Object.keys(request.headers ?? {}).length || Object.keys(request.body ?? {}).length)) {
    throw new Error('公开 GET 不允许自定义请求头或请求体')
  }
  const keyword = q.kind === 'search' ? q.keyword?.trim() : ''
  if (q.kind === 'search' && !keyword) throw new Error('请输入搜索关键词')
  if (github && !['link', 'none'].includes(request.pagination?.kind ?? 'none')) throw new Error('GitHub 仅支持 Link 分页')
  if (xhs && lookup && !lookup.xsec_token) throw new Error('小红书链接缺少 xsec_token，请从网页搜索结果中复制完整笔记链接')
  const opaque = request.pagination?.kind === 'cursor'
  const cursor = q.cursor ?? ''
  if (typeof cursor !== 'string' || (cursor && !(opaque ? safeToken(cursor) : /^(?:[1-9]\d{0,2}|1000)$/.test(cursor)))) {
    throw new Error('无效的分页游标')
  }
  const page = !opaque && cursor ? Number(cursor) : q.page ?? 1
  const limit = q.limit ?? request.pagination?.size ?? limitCap ?? 20
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000 || !Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('无效的页码或请求数量')
  }
  const size = Math.min(100, limit, limitCap ?? 100)
  const remaining = limitCap ? limitCap - (page - 1) * size : Infinity
  if (remaining <= 0) throw new Error('已超出榜单数量限制')
  const vars: Row = { ...lookup, keyword, page, limit: size, offset: (page - 1) * size, cursor }
  if (q.country && !lookup?.country) vars.country = q.country
  if (xhs) {
    // Transient provider variables never enter exported rules.
    const searchKey = q.kind === 'search' ? JSON.stringify([rule.id, accountId, keyword, params]) : ''
    let searchId = searchKey ? xhsSearchSessions.get(searchKey) : undefined
    if (searchKey && !searchId) {
      searchId = xhsSearchId()
      if (xhsSearchSessions.size >= 100) xhsSearchSessions.delete(xhsSearchSessions.keys().next().value!)
      xhsSearchSessions.set(searchKey, searchId)
    }
    vars.searchId = searchId ?? xhsSearchId()
    vars.requestId = xhsRequestId()
    vars.sessionId = randomUUID()
    vars.refreshType = q.cursor ? 3 : 1
    if (lookup) vars.detail = { xsec_token: lookup.xsec_token, xsec_source: lookup.xsec_source || xhsSearchSource('lookup') }
  }
  if (tab) {
    const item = q.item
    if (!item || item.linkOnly || item.src !== rule.id || item.type !== rule.type || !item.id ||
        item.uid !== discoveryUid(rule.id, rule.type, item.id)) throw new Error('详情对象与来源不匹配')
    if (xhs && (typeof item.raw?.xsec_token !== 'string' || !item.raw.xsec_token)) {
      throw new Error(item.raw?.guest === true
        ? '该笔记来自未登录搜索结果，缺少详情凭证；请登录后在搜索中重新打开它'
        : '该笔记缺少 xsec_token，请在搜索结果中重新打开它')
    }
    Object.assign(vars, github ? githubDetail(item) : publicDetail(item))
  }
  const built = planRuleRequest(ctx, q.kind, vars)
  const { host, parser } = built
  if (xhs) {
    const target = publicTarget(built.url, host)
    checkXhsRequest(rule, request, target, built.method, q.kind, tab?.kind)
    const guestRead = q.kind === 'search' || (q.kind === 'list' && target.pathname === XHS_HOMEFEED_PATH)
    if (!authenticated && (!guestRead || rule.guest !== 'explore' || rule.auth?.required || chart?.requiresAccount)) throw new Error(guestScopeError)
    for (const [key, value] of target.searchParams) {
      if (sensitive(key) || /\{(?:credential|token|api[_-]?key|access[_-]?token)\}/i.test(decode(value))) {
        throw new Error('请求不允许使用凭据')
      }
    }
    return { target, request, parser, page, size, remaining, tab, category, lookupId: lookup?.id, linkVars,
      authenticated: Boolean(authenticated), kind: q.kind, xhs: true, body: (built.body as Row | null | undefined) ?? null }
  }
  if (built.method !== 'GET' || built.body || Object.keys(built.headers).length) throw new Error('仅允许匿名 GET 请求')
  const target = publicTarget(built.url, host)
  if (target.hostname === XHS_API_HOST || target.hostname === XHS_BWS_HOST) throw new Error('请使用小红书来源')
  for (const [key, value] of target.searchParams) {
    if (sensitive(key) || /\{(?:credential|token|api[_-]?key|access[_-]?token)\}/i.test(decode(value))) {
      throw new Error('请求不允许使用凭据')
    }
  }
  const repo = github ? (lookup?.id ?? (tab ? q.item?.title : undefined)) : undefined
  if (github) {
    if (category?.field === 'lang' && category.value) {
      const lang = category.value.includes(' ') ? `"${category.value}"` : category.value
      target.searchParams.set('q', `${target.searchParams.get('q') ?? ''} language:${lang}`.trim())
    }
    checkGithubRequest(target, repo, tab, authenticated)
  } else if (target.hostname === 'api.github.com') throw new Error('请导入并使用 GitHub 数据源')
  const searchChart = github && !repo && !independent && !chart?.requiresAccount
  return { target, request, parser: searchChart ? { ...parser, root: 'items' } : parser, page, size,
    remaining, tab, category, repo, repoId: tab && github ? q.item?.id : undefined, lookupId: lookup?.id, linkVars, authenticated, kind: q.kind }
}

/** Preflight only: use exactly the same block, variables and target as the subsequent query. */
export function discoveryRequestHost(rule: DiscoveryRule, q: DiscoveryQuery, authenticated = false): string | null {
  if (isGooglePlayRule(rule)) {
    planPlay(rule, q, authenticated)
    return PLAY_HOST
  }
  const request = plan(rule, q, authenticated)
  return 'target' in request ? request.target.hostname : null
}

function safeToken(value: string) { return /^[a-z0-9_.+=-]{1,512}$/i.test(value) }

// The Link URL is never fetched. Accept only a one-page increment on the same resource.
function linkPage(header: string | null, plan: Online): string | undefined {
  const candidate = /<([^<>]+)>\s*;\s*rel=(?:"next"|next)(?=\s*[,;]|\s*$)/i.exec(header ?? '')?.[1]
  if (!candidate) return
  const { target, repoId, page, request } = plan
  const key = request.pagination?.pageKey || 'page'
  let next: URL
  try { next = publicTarget(candidate, target.hostname) } catch { return }
  if (next.pathname !== target.pathname) {
    // GitHub may emit the numeric repository path instead of /repos/owner/name.
    const suffix = target.pathname.split('/').at(-1)
    if (!repoId || next.pathname !== `/repositories/${repoId}/${suffix}`) return
  }
  const number = String(page + 1)
  if (next.searchParams.getAll(key).length !== 1 || next.searchParams.get(key) !== number) return
  for (const [k, v] of next.searchParams) {
    if (k !== key && (target.searchParams.get(k) !== v || next.searchParams.getAll(k).length !== 1)) return
  }
  return number
}

function nextPage(plan: Online, data: unknown, headers: Headers, total: number): string | undefined {
  const { request, page, size, remaining, target } = plan
  const p = request.pagination
  if (!p || p.kind === 'none' || page >= 1000 || remaining <= size) return
  if (p.kind === 'link') return linkPage(headers.get('link'), plan)
  const next = p.nextPath ? readMapped(data, p.nextPath) : undefined
  if (p.kind === 'cursor') {
    if (typeof next !== 'string' && typeof next !== 'number') return
    const cursor = String(next)
    return safeToken(cursor) && cursor !== target.searchParams.get(p.pageKey || 'cursor') ? cursor : undefined
  }
  const more = p.nextPath ? (typeof next === 'boolean' ? next : Number(next) > (p.kind === 'offset' ? page * size : page)) : total >= size
  return more ? String(page + 1) : undefined
}

function display(value: unknown, max = 512) {
  if (value == null) return ''
  return (typeof value === 'object' ? JSON.stringify(value) : String(value)).trim().slice(0, max)
}

const itemKeys = new Set(['id', 'title', 'author', 'url', 'description', 'metric', 'lang', 'category', 'version', 'iconUrl', 'authorAvatar'])
function normalizeItem(rule: DiscoveryRule, plan: Online, row: Row, raw: Row): DiscoveryItem {
  let item: DiscoveryItem
  if (rule.id === 'github') {
    item = githubItem(raw, plan.authenticated)
  } else {
    const id = row.id ?? plan.lookupId
    if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || !String(id).trim() || String(id).length > 512 ||
        typeof row.title !== 'string' || !row.title.trim()) throw new Error('站点结果缺少有效的 ID 或标题')
    if (plan.lookupId && plan.lookupId !== String(id)) throw new Error('返回的对象与输入链接不一致')
    if (isXhsRule(rule)) {
      const linkSource = plan.kind === 'lookup' && typeof plan.linkVars.xsec_source === 'string' ? plan.linkVars.xsec_source : ''
      if (typeof raw.xsec_source !== 'string' || !raw.xsec_source) raw.xsec_source = linkSource || (plan.kind === 'list' ? 'pc_feed' : 'pc_search')
      if ((typeof raw.xsec_token !== 'string' || !raw.xsec_token) && typeof plan.linkVars.xsec_token === 'string') raw.xsec_token = plan.linkVars.xsec_token
    }
    checkData(raw, 'sample')
    item = { uid: discoveryUid(rule.id, rule.type, String(id)), id: String(id), src: rule.id, type: rule.type,
      title: display(row.title), author: display(row.author), url: itemUrl(rule, String(id), { ...row, ...plan.linkVars }), raw }
    if (isXhsRule(rule)) {
      if (typeof row.albumId === 'string' && row.albumId) {
        if (!rule.albumPath?.includes('{id}')) throw new Error('小红书专辑链接缺少 {id} 路径')
        const path = rule.albumPath.replace('{id}', encodeURIComponent(String(id)))
        item.url = publicTarget(`https://${rule.domain}${path}`, rule.domain).href
      } else item.url = xhsShareUrl(item.url, raw)
      const cover = xhsImageUrl(row.iconUrl)
      if (cover) item.iconUrl = cover
      const avatar = xhsImageUrl(row.authorAvatar)
      if (avatar) item.authorAvatar = avatar
    }
  }
  for (const key of ['metric', 'description', 'lang', 'category', 'version'] as const) {
    if (row[key] != null) item[key] = display(row[key], key === 'description' && rule.id !== 'github' ? 8192 : 512)
  }
  const extra = plan.parser.fields.filter(f => !itemKeys.has(f.key) && row[f.key] != null)
    .map(f => ({ key: f.key, label: f.label || f.key, value: display(row[f.key], 2048) }))
  if (extra.length) item.extra = extra
  return item
}

export function accountRequestHeaders(rule: DiscoveryRule, target: URL, account?: ResolvedDiscoveryAccount): Record<string, string> {
  if (!account) return {}
  if (account.kind === 'browser') throw new Error('浏览器会话不能作为请求凭据')
  if (/[\r\n]/.test(account.credential)) throw new Error('账号凭据格式无效')
  const sameOrigin = target.origin === `https://${rule.apiDomain}`
  if (account.kind === 'token') {
    if (!sameOrigin) throw new Error('账号令牌不能发送到当前请求域名')
    return { Authorization: `Bearer ${account.credential}` }
  }
  const allowed = rule.auth?.cookieDomains?.length ? rule.auth.cookieDomains : [rule.apiDomain, rule.domain]
  if (!sameOrigin || !allowed.some(host => host.toLowerCase() === target.hostname.toLowerCase())) throw new Error('账号 Cookie 不能发送到当前请求域名')
  return { Cookie: account.credential }
}

interface PreparedQuery {
  domain: string | null
  run: () => Promise<DiscoveryResult>
}

/** Validate once, then defer execution until the service has checked its cache and host permission. */
export function prepareDiscoveryQuery(
  rule: DiscoveryRule, q: DiscoveryQuery, signal: AbortSignal, fetchImpl?: typeof fetch,
  account?: ResolvedDiscoveryAccount, play?: GooglePlayClient,
): PreparedQuery {
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  if (isGooglePlayRule(rule)) {
    const request = planPlay(rule, q, !!account)
    return { domain: PLAY_HOST, run: () => (play ?? new GooglePlayClient()).execute(request, signal, fetchImpl) }
  }
  if (account && (account.channel !== rule.id || account.status !== 'active' || account.kind !== rule.auth?.type ||
      (q.accountId && q.accountId !== account.id))) throw new Error('账号与来源不匹配或已失效')
  if (q.accountId && !account) throw new Error('未找到所选账号，请重新登录')
  const request = plan(rule, q, Boolean(account), account?.id)
  if (!('target' in request)) return { domain: null, run: async () => ({ items: [request] }) }
  return {
    domain: request.target.hostname,
    run: () => executeOnline(rule, q, request, signal, fetchImpl, account),
  }
}

export async function queryDiscovery(...args: Parameters<typeof prepareDiscoveryQuery>): Promise<DiscoveryResult> {
  return prepareDiscoveryQuery(...args).run()
}

async function executeOnline(
  rule: DiscoveryRule, q: DiscoveryQuery, request: Online, signal: AbortSignal,
  fetchImpl?: typeof fetch, account?: ResolvedDiscoveryAccount,
): Promise<DiscoveryResult> {
  signal.throwIfAborted()
  let data: unknown, headers: Headers
  if (request.xhs) {
    if (!account) {
      if (q.kind === 'search') {
        const body = request.body ?? {}
        data = await xhsGuestSearch({
          keyword: q.keyword?.trim() ?? '',
          page: request.page,
          pageSize: request.size,
          searchId: typeof body.search_id === 'string' ? body.search_id : xhsSearchId(),
          // The anonymous browser gateway ignores sort; do not forward a hidden default.
          noteType: body.note_type == null ? undefined : String(body.note_type),
        }, signal, fetchImpl)
      } else if (q.kind === 'list' && request.target.pathname === XHS_HOMEFEED_PATH) {
        data = await xhsGuestExplore(signal, fetchImpl, request.category?.value, q.page ?? 1)
      } else {
        throw new Error(guestScopeError)
      }
      headers = new Headers()
    } else {
      if (account.kind !== 'cookie' || (rule.auth?.cookieDomains?.length && !rule.auth.cookieDomains.includes(XHS_API_HOST))) {
        throw new Error('小红书账号 Cookie 不能发送到当前请求域名')
      }
      if (xhsNeedsSelfUserId(request.target.pathname)) {
        const userId = await xhsSelfUserId(account.credential, fetchImpl, signal)
        request.target.searchParams.set('user_id', userId)
      }
      const signed = signXhsRequest(request.target, request.request.method, request.body, account.credential)
      const result = await publicJson(request.target, signal, fetchImpl, signed.headers, { method: signed.method, body: signed.body, site: '小红书' })
      data = result.data; headers = result.headers
      assertXhsPayload(data)
      const envelope = data as Row
      const inner = envelope.data
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        const body = inner as Row
        if ((q.kind === 'list' || q.kind === 'search') && !Array.isArray(body.items)) body.items = []
        if (q.kind === 'tab' && request.tab?.kind === 'comments' && !Array.isArray(body.comments)) body.comments = []
      }
    }
  } else {
    const accountHeaders = accountRequestHeaders(rule, request.target, account)
    const result = await publicJson(request.target, signal, fetchImpl, accountHeaders)
    data = result.data; headers = result.headers
  }
  const payload = rule.id === 'github' ? githubPayload(data, request.repo, request.tab, request.authenticated) : { data, filtered: 0 }
  const parsed = parseResponse(request.parser, payload.data)
  const next = nextPage(request, data, headers, parsed.total + payload.filtered)
  let filtered = payload.filtered + parsed.filtered + parsed.duplicates
  if (request.tab) return { items: [], rows: parsed.output, next, filtered }
  const root = readMapped(payload.data, request.parser.root)
  const records = Array.isArray(root) ? root : [root]
  const items = new Map<string, DiscoveryItem>()
  const { category } = request
  for (const [i, row] of parsed.output.entries()) {
    const raw = records[parsed.sourceIndexes[i]]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('站点结果不是有效的对象')
    const item = normalizeItem(rule, request, row, raw)
    if (items.has(item.uid)) { filtered++; continue }
    items.set(item.uid, item)
  }
  if (request.lookupId && items.size !== 1) throw new Error('链接未匹配到唯一的站点对象')
  const result = filterCategory(rule, [...items.values()], request.request, category)
  filtered += items.size - result.length
  return { items: result.slice(0, request.remaining), next, filtered }
}

export function filterCategory(rule: DiscoveryRule, result: DiscoveryItem[], request: DiscoveryRequest, category?: DiscoveryCategory) {
  // Xiaohongshu channel categories select a server-side feed; their label must not be applied as a field filter.
  if (isXhsRule(rule) && category) return result
  const serverFilter = (rule.id === 'github' && category?.field === 'lang') ||
    JSON.stringify([request.path, request.query]).includes('{category}')
  if (category && (!serverFilter || category.parser)) {
    const match = (value: unknown) => isAppStoreRule(rule) ? display(value).toLowerCase() === category.value.toLowerCase() : display(value).toLowerCase().includes(category.value.toLowerCase())
    if (category.parser) {
      const input = { items: result.map(item => ({ ...item.raw, ...item })) }
      const matches = parseResponse(category.parser, input)
      const root = readMapped(input, category.parser.root)
      const rows = Array.isArray(root) ? root : [root]
      const selected = new Set(matches.output.flatMap((row, i) => match(row.match) ? [rows[matches.sourceIndexes[i]]?.uid] : []))
      result = result.filter(item => selected.has(item.uid))
    } else result = result.filter(item => match(readMapped(item, category.field) ?? readMapped(item.raw, category.field)))
  }
  return result
}
