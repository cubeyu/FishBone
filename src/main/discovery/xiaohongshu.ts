/**
 * Xiaohongshu requests use the site's signed web API. The rule still declares
 * endpoints, payload and parsers; this adapter only adds the request signature
 * and validates which Xiaohongshu endpoints a rule is allowed to call.
 */
import { CryptoConfig, Xhshow } from '@ikenxuan/xhshow-ts'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import type { DiscoveryRequest } from '../../shared/discovery'
import { publicJson } from './public-http'

type Row = Record<string, unknown>
type QueryKind = 'list' | 'search' | 'lookup' | 'tab'
type TabKind = string | undefined

export const XHS_API_HOST = 'edith.xiaohongshu.com'
export const XHS_APP_ID = 'xhs-pc-web'
// specs observed in October 2026: the signed web client reports webBuild 6.57.6.
// A logged-in cookie's own webBuild value still wins inside xhshow-ts.
const xhsConfig = new CryptoConfig().withOverrides({ DATA_WEB_BUILD: '6.57.6' })
export const XHS_USER_AGENT = xhsConfig.PUBLIC_USERAGENT

const endpoints: Record<string, { method: 'GET' | 'POST'; kinds: QueryKind[]; tabs?: TabKind[] }> = {
  '/api/sns/web/v1/search/notes': { method: 'POST', kinds: ['search'] },
  '/api/sns/web/v2/search/notes': { method: 'POST', kinds: ['search'] },
  '/api/sns/web/v1/feed': { method: 'POST', kinds: ['lookup', 'tab'], tabs: ['body', 'article', 'gallery'] },
  '/api/sns/web/v1/homefeed': { method: 'POST', kinds: ['list'] },
  '/api/sns/web/v2/comment/page': { method: 'GET', kinds: ['tab'], tabs: ['comments'] },
  '/api/sns/web/v2/note/collect/page': { method: 'GET', kinds: ['list'] },
  '/api/sns/web/v1/note/like/page': { method: 'GET', kinds: ['list'] },
  '/api/sns/web/v1/board/user': { method: 'GET', kinds: ['list'] },
  '/api/sns/web/v1/board/note': { method: 'GET', kinds: ['list'] },
}

/** These account-scoped read endpoints need the signed-in user's numeric id. */
const selfScopedPaths = new Set(['/api/sns/web/v2/note/collect/page', '/api/sns/web/v1/note/like/page', '/api/sns/web/v1/board/user'])
export function xhsNeedsSelfUserId(pathname: string): boolean { return selfScopedPaths.has(pathname) }

let client: Xhshow | undefined
const signer = () => client ??= new Xhshow(xhsConfig)

export interface XhsSignedRequest {
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
}

/** Accept only the read endpoints the built-in Xiaohongshu rule needs. */
export function checkXhsRequest(ruleId: string, request: DiscoveryRequest, target: URL, method: string, kind: QueryKind, tabKind?: TabKind): void {
  if (ruleId !== 'red') throw new Error('该请求仅属于小红书来源')
  if (target.protocol !== 'https:' || target.hostname !== XHS_API_HOST) throw new Error('小红书请求只能访问 edith.xiaohongshu.com')
  if (request.auth && request.auth !== 'none') throw new Error('小红书使用来源账号 Cookie，不支持请求级鉴权')
  if (request.credential) throw new Error('小红书请求不能填写请求级凭证')
  if (Object.keys(request.headers ?? {}).length) throw new Error('小红书请求头由签名器生成，请移除自定义请求头')
  const allowed = endpoints[target.pathname]
  if (!allowed) throw new Error('小红书规则只能使用内置的只读接口')
  if (!allowed.kinds.includes(kind)) throw new Error('小红书规则把接口用到了不支持的模块')
  if (kind === 'tab' && allowed.tabs && !allowed.tabs.includes(tabKind)) throw new Error('小红书详情页签使用了不匹配的接口')
  if (method !== allowed.method) throw new Error('小红书接口请求方法不匹配')
  if (allowed.method === 'POST' && target.search) throw new Error('小红书 POST 请求不能携带查询参数')
  if (request.method !== allowed.method) throw new Error('小红书请求方法配置不匹配')
  if (request.path !== target.pathname) throw new Error('小红书请求路径配置不匹配')
}

const cookieMap = (value: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const part of value.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const key = part.slice(0, index).trim()
    if (key) out[key] = part.slice(index + 1).trim()
  }
  return out
}

export function validateXhsCredential(value: string): string {
  const cookie = value.trim().replace(/^cookie\s*:\s*/i, '')
  if (!cookie || cookie.length > 65536 || /[\r\n]/.test(cookie)) throw new Error('账号凭据无效或已过期：小红书 Cookie 格式无效')
  const parsed = cookieMap(cookie)
  if (!parsed.a1 || !parsed.web_session) throw new Error('账号凭据无效或已过期：小红书 Cookie 需包含 a1 和 web_session，请在账号管理里粘贴登录后的完整 Cookie')
  return cookie
}

/** Add the browser signature headers without ever logging or exposing the cookie. */
export function signXhsRequest(target: URL, method: 'GET' | 'POST', body: Row | null | undefined, credential: string): XhsSignedRequest {
  const cookie = validateXhsCredential(credential)
  const sign = signer()
  let dynamic: Record<string, string>
  if (method === 'POST') {
    if (target.search) throw new Error('小红书 POST 请求不能携带查询参数')
    dynamic = sign.signHeadersPost(target.pathname, cookie, XHS_APP_ID, body ?? {}, undefined, undefined, 'xys', undefined, true)
  } else {
    const params = Object.fromEntries(target.searchParams.entries())
    dynamic = sign.signHeadersGet(target.pathname, cookie, XHS_APP_ID, params, undefined, undefined, 'xys', undefined, false)
  }
  // Static browser headers mirror a logged-in XHS web session. Signature fields
  // are appended by xhshow-ts above; Content-Type is only meaningful for POST.
  const headers: Record<string, string> = {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'User-Agent': XHS_USER_AGENT,
    Origin: 'https://www.xiaohongshu.com',
    Referer: 'https://www.xiaohongshu.com/',
    Cookie: cookie,
    ...(method === 'POST' ? { 'Content-Type': 'application/json;charset=UTF-8' } : {}),
    ...dynamic,
  }
  return { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) }
}

function fail(message: string): never { throw new Error(message) }

/** Map XHS envelope failures to actionable UI errors. Session errors mark the account expired. */
export function assertXhsPayload(payload: unknown): void {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('小红书返回的数据格式不符')
  const row = payload as Row
  const numeric = typeof row.code === 'number' ? row.code : Number(row.code)
  const code = Number.isFinite(numeric) ? numeric : undefined
  const ok = row.success === true || (row.success === undefined && (code === 0 || code === 1000))
  if (ok && (code === undefined || code === 0 || code === 1000)) return
  const server = typeof row.msg === 'string' ? row.msg.trim().slice(0, 120) : ''
  if (code === -101 || code === -100 || code === -3) fail('账号凭据无效或已过期：小红书登录已失效，请在账号管理中重新登录并粘贴完整 Cookie')
  if (code === -1) fail('小红书请求校验失败（签名或请求已过期），请稍后重试')
  if (code === 461 || code === 471) fail('小红书触发了安全验证，请先在浏览器打开小红书完成验证后再试')
  if (code === 429 || /频繁|限流|风控/.test(server)) fail('小红书请求受限，请稍后再试')
  fail(`小红书请求失败：${server || (code !== undefined ? `code ${code}` : '未知错误')}`)
}

export function xhsSearchId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = randomBytes(21)
  let out = ''
  for (const byte of bytes) out += alphabet[byte % alphabet.length]
  return out
}

export function xhsRequestId(): string {
  return `${randomInt(1, 0x7ffffffe)}-${Date.now()}`
}

export function xhsSearchSource(kind: QueryKind): string {
  if (kind === 'list') return 'pc_feed'
  if (kind === 'search') return 'pc_search'
  return 'pc_search'
}

/** Only return a token from the URL the user explicitly pasted; never accepts a missing/invalid one. */
export function xhsLinkToken(url: URL): { xsec_token: string; xsec_source: string } | null {
  const token = url.searchParams.get('xsec_token') ?? ''
  const source = url.searchParams.get('xsec_source') ?? 'pc_search'
  if (!token) return null
  if (token.length > 512 || /[\s\x00-\x1f\x7f]/.test(token) || !/^[a-z][a-z0-9_]{1,20}$/i.test(source)) return null
  return { xsec_token: token, xsec_source: source }
}

export function isXhsLoginUrl(raw: string | undefined): boolean {
  if (!raw) return false
  try {
    const host = new URL(raw).hostname.toLowerCase()
    return host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com')
  } catch { return false }
}

/** Confirm the browser cookie belongs to a signed-in session before saving the account. */
export async function verifyXhsLogin(cookie: string, fetchImpl?: typeof fetch): Promise<{ username?: string; userId?: string }> {
  const target = new URL(`https://${XHS_API_HOST}/api/sns/web/v2/user/me`)
  const signed = signXhsRequest(target, 'GET', null, cookie)
  const { data } = await publicJson(target, AbortSignal.timeout(12000), fetchImpl, signed.headers, { method: 'GET', site: '小红书' })
  assertXhsPayload(data)
  const envelope = data as Row
  const info = envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data) ? envelope.data as Row : {}
  if (info.guest === true) throw new Error('登录尚未完成')
  const userId = String(info.user_id ?? info.userId ?? info.userid ?? '').trim()
  if (userId) selfUserIds.set(selfUserIdKey(cookie), userId)
  const rawUser = info.user_info ?? info.user ?? info
  const user = rawUser && typeof rawUser === 'object' && !Array.isArray(rawUser) ? rawUser as Row : {}
  const name = [user.nickname, user.nick_name, user.nickName, info.nickname].find(v => typeof v === 'string' && v.trim())
  return { ...(name ? { username: String(name).trim().slice(0, 80) } : {}), ...(userId ? { userId } : {}) }
}

// `/note/collect/page`, `/note/like/page` and `/board/user` need the signed-in numeric user id.
// Cache it per credential so paging and switching account modules do not call /user/me every time.
const selfUserIds = new Map<string, string>()
const selfUserIdKey = (credential: string) => createHash('sha256').update(credential).digest('hex')

export async function xhsSelfUserId(credential: string, fetchImpl?: typeof fetch, signal?: AbortSignal): Promise<string> {
  const key = selfUserIdKey(credential)
  const cached = selfUserIds.get(key)
  if (cached) return cached
  const target = new URL(`https://${XHS_API_HOST}/api/sns/web/v2/user/me`)
  const signed = signXhsRequest(target, 'GET', null, credential)
  const { data } = await publicJson(target, signal ?? AbortSignal.timeout(12000), fetchImpl, signed.headers, { method: 'GET', site: '小红书' })
  assertXhsPayload(data)
  const envelope = data as Row
  const info = envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data) ? envelope.data as Row : {}
  if (info.guest === true) throw new Error('账号凭据无效或已过期：小红书登录已失效，请在账号管理中重新登录')
  const userId = String(info.user_id ?? info.userId ?? info.userid ?? '').trim()
  if (!userId || userId.length > 64) throw new Error('无法获取当前小红书账号 ID，请在账号管理中重新登录')
  selfUserIds.set(key, userId)
  return userId
}

/** Covers are returned as http CDN URLs; only the HTTPS xhscdn origin is trusted for display/cache. */
export function xhsImageUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  let raw = value.trim()
  if (!raw) return ''
  if (raw.startsWith('//')) raw = 'https:' + raw
  try {
    const url = new URL(raw)
    if (url.protocol === 'http:') url.protocol = 'https:'
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return ''
    const host = url.hostname.toLowerCase()
    if (host !== 'xhscdn.com' && !host.endsWith('.xhscdn.com')) return ''
    return url.href
  } catch { return '' }
}


// The browser-search H5 gateway is a separate anonymous entry point for public search
// lists. It needs no Cookie or signature; signed-in search, homefeed and details still
// use edith. Only call the two read-only endpoints below.
export const XHS_BWS_HOST = 'bws.xiaohongshu.com'
const XHS_BWS_SEARCH_PATH = '/api/growth/browser/search/result'
const XHS_BWS_DECRYPT_PATH = '/api/growth/resource/decrypt'
const xhsGuestIds = new Map<string, string>()

function xhsBwsHeaders(): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json;charset=UTF-8',
    uuid: '000000',
    'User-Agent': XHS_USER_AGENT,
    Origin: 'https://www.xiaohongshu.com',
    Referer: 'https://www.xiaohongshu.com/',
  }
}

async function xhsBwsPost(path: string, body: unknown, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<Row> {
  const target = new URL('https://' + XHS_BWS_HOST + path)
  const { data } = await publicJson(target, signal, fetchImpl, xhsBwsHeaders(), { method: 'POST', body: JSON.stringify(body), site: '小红书' })
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('小红书公开搜索返回的数据格式不符')
  const envelope = data as Row
  if (envelope.success !== true || Number(envelope.code) !== 0) {
    const message = typeof envelope.msg === 'string' ? envelope.msg.trim().slice(0, 120) : ''
    throw new Error('小红书公开搜索失败：' + (message || '未知错误'))
  }
  if (!envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data)) throw new Error('小红书公开搜索返回的数据格式不符')
  return envelope.data as Row
}

async function xhsDecryptGuestId(encrypted: string, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<string> {
  const cached = xhsGuestIds.get(encrypted)
  if (cached) return cached
  const data = await xhsBwsPost(XHS_BWS_DECRYPT_PATH, { resourceId: encrypted, resourceType: 1 }, signal, fetchImpl)
  const id = typeof data.resourceId === 'string' ? data.resourceId.trim() : ''
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new Error('小红书公开搜索返回的笔记 ID 无效')
  if (xhsGuestIds.size >= 2000) xhsGuestIds.delete(xhsGuestIds.keys().next().value!)
  xhsGuestIds.set(encrypted, id)
  return id
}

function xhsGuestText(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }
function xhsGuestCount(value: unknown): string { return value == null ? '' : String(value) }

function xhsGuestRow(note: Row, id: string): Row {
  const user = note.user && typeof note.user === 'object' && !Array.isArray(note.user) ? note.user as Row : {}
  const images = (Array.isArray(note.imagesList) ? note.imagesList : []).flatMap(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const image = value as Row
    const url = xhsGuestText(image.urlSizeLarge) || xhsGuestText(image.url)
    if (!url) return []
    return [{ url_default: url, url: xhsGuestText(image.url), width: Number(image.width) || 0, height: Number(image.height) || 0 }]
  })
  const title = xhsGuestText(note.title) || xhsGuestText(note.desc).split(/\r?\n/)[0].slice(0, 80) || '未命名笔记'
  const first = images[0]
  const timestamp = Number(note.timestamp)
  return {
    id, model_type: 'note', guest: true,
    note_card: {
      type: note.type === 'video' ? 'video' : 'normal', title, display_title: title,
      desc: typeof note.desc === 'string' ? note.desc : '',
      user: { nickname: xhsGuestText(user.nickname), avatar: xhsGuestText(user.images), user_id: xhsGuestText(user.userid) },
      interact_info: {
        liked_count: xhsGuestCount(note.likedCount), collected_count: xhsGuestCount(note.collectedCount),
        comment_count: xhsGuestCount(note.commentsCount), share_count: xhsGuestCount(note.sharedCount),
      },
      cover: first ? { url_default: first.url_default, width: first.width, height: first.height } : {},
      image_list: images,
      tag_list: Array.isArray(note.tagList) ? note.tagList : [],
      ...(Number.isFinite(timestamp) && timestamp > 0 ? { time: timestamp } : {}),
    },
  }
}

/**
 * Anonymous search list via Xiaohongshu's browser-search gateway. Results are converted
 * to the same note shape as the signed API; no xsec_token exists on this path.
 */
export async function xhsGuestSearch(input: { keyword: string; page: number; pageSize: number; searchId: string; sort?: string; noteType?: string }, signal: AbortSignal, fetchImpl?: typeof fetch): Promise<Row> {
  const page = Math.max(1, Math.floor(input.page))
  const pageSize = Math.min(20, Math.max(1, Math.floor(input.pageSize)))
  // The browser gateway ignores note_type, so filter the returned notes locally.
  const wantedType = input.noteType === '1' ? 'video' : input.noteType === '2' ? 'normal' : ''
  const body = {
    keyword: input.keyword, page, pageSize, scene: 'ecology', source: 'ecology',
    searchId: input.searchId, requestId: input.searchId, pagePos: (page - 1) * pageSize,
    sessionId: Math.random().toString(36).slice(2, 4), xhsBrowserChannel: 'default',
    ...(input.sort ? { sort: input.sort } : {}), ...(input.noteType ? { note_type: input.noteType } : {}),
  }
  const data = await xhsBwsPost(XHS_BWS_SEARCH_PATH, body, signal, fetchImpl)
  if (!Array.isArray(data.items)) throw new Error('小红书公开搜索返回的数据格式不符')
  const rawItems = data.items as Row[]
  const notes = rawItems.filter(item => item.modelType === 'note' && item.note && typeof item.note === 'object' && !Array.isArray(item.note))
    .map(item => item.note as Row).filter(note => !wantedType || note.type === wantedType)
  const encrypted = [...new Set(notes.map(note => xhsGuestText(note.id)).filter(Boolean))]
  for (let i = 0; i < encrypted.length; i += 4) {
    const group = encrypted.slice(i, i + 4)
    await Promise.all(group.map(async id => { await xhsDecryptGuestId(id, signal, fetchImpl) }))
  }
  const items = rawItems.flatMap(item => {
    if (item.modelType !== 'note' || !item.note || typeof item.note !== 'object' || Array.isArray(item.note)) {
      return [{ model_type: typeof item.modelType === 'string' ? item.modelType : 'other' }]
    }
    const note = item.note as Row
    if (wantedType && note.type !== wantedType) return []
    const id = xhsGuestIds.get(xhsGuestText(note.id))
    if (!id) throw new Error('小红书公开搜索缺少笔记 ID，请刷新重试')
    return [xhsGuestRow(note, id)]
  })
  return { code: 0, success: true, data: { items, has_more: rawItems.length >= pageSize } }
}

/** Append the per-note security token to the public link so reopening and refresh keep working. */
export function xhsShareUrl(base: string, raw: Row): string {
  const token = typeof raw.xsec_token === 'string' ? raw.xsec_token : ''
  if (!token) return base
  const url = new URL(base)
  url.searchParams.set('xsec_token', token)
  if (typeof raw.xsec_source === 'string' && raw.xsec_source) url.searchParams.set('xsec_source', raw.xsec_source)
  return url.href
}
