/**
 * Anonymous Xiaohongshu recommendation list.
 *
 * With no signed-in account, the official /explore page still embeds a first page of
 * recommendations in window.__INITIAL_STATE__.feed.feeds. Electron's Chromium network
 * stack can retrieve that page (ordinary Node fetch gets redirected to /login), so we
 * read the embedded state here and map it into the same note shape the rule parser uses.
 * This path intentionally does not touch the account cookie store or the signed API.
 */
type Row = Record<string, unknown>

export const XHS_EXPLORE_URL = 'https://www.xiaohongshu.com/explore'
const STATE_MARKER = /window\.__INITIAL_STATE__\s*=/

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stateSource(html: string): string {
  const marker = STATE_MARKER.exec(html)
  if (!marker) throw new Error('小红书推荐页没有返回初始数据')
  let index = marker.index + marker[0].length
  while (index < html.length && /\s/.test(html[index])) index++
  if (html[index] !== '{') throw new Error('小红书推荐页没有返回初始数据')
  const start = index
  let depth = 0, quote = false, escaped = false
  for (; index < html.length; index++) {
    const char = html[index]
    if (quote) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quote = false
    } else if (char === '"') quote = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return html.slice(start, index + 1)
  }
  throw new Error('小红书推荐页初始数据不完整')
}

/** The SSR payload is JavaScript (bare undefined); turn only unquoted undefined tokens into null. */
function stateValue(html: string): unknown {
  const source = stateSource(html)
  let out = '', quote = false, escaped = false
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quote) {
      out += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quote = false
      continue
    }
    if (char === '"') { quote = true; out += char; continue }
    if (source.startsWith('new Set(', index)) {
      // Only one Set literal lives in the SSR payload (an empty pending-note list); unwrap its array.
      let depth = 0, innerQuote = false, innerEscaped = false, end = index + 7
      for (; end < source.length; end++) {
        const inner = source[end]
        if (innerQuote) {
          if (innerEscaped) innerEscaped = false
          else if (inner === '\\') innerEscaped = true
          else if (inner === '"') innerQuote = false
        } else if (inner === '"') innerQuote = true
        else if (inner === '(') depth++
        else if (inner === ')' && --depth === 0) break
      }
      if (end >= source.length) throw new Error('小红书推荐页数据解析失败')
      out += source.slice(index + 8, end).trim() || '[]'
      index = end
      continue
    }
    if (char === 'u' && source.startsWith('undefined', index) && !/[\w$]/.test(source[index - 1] ?? '') && !/[\w$]/.test(source[index + 9] ?? '')) {
      out += 'null'; index += 8; continue
    }
    out += char
  }
  try { return JSON.parse(out) } catch { throw new Error('小红书推荐页数据解析失败') }
}

function coverUrl(cover: Row): string {
  const info = Array.isArray(cover.infoList) ? cover.infoList as Row[] : []
  const preferred = info.find(row => row.imageScene === 'WB_DFT')?.url
  return text(cover.urlDefault) || text(cover.urlPre) || text(cover.url) || text(preferred) || text(info[0]?.url)
}

function exploreRow(feed: Row): Row | null {
  if (feed.modelType !== 'note' || !feed.noteCard || typeof feed.noteCard !== 'object' || Array.isArray(feed.noteCard)) return null
  const card = feed.noteCard as Row
  const id = text(feed.id)
  const title = text(card.displayTitle) || text(card.title)
  if (!id || !title) return null
  const user = card.user && typeof card.user === 'object' ? card.user as Row : {}
  const interact = card.interactInfo && typeof card.interactInfo === 'object' ? card.interactInfo as Row : {}
  const cover = card.cover && typeof card.cover === 'object' ? card.cover as Row : {}
  const url = coverUrl(cover)
  const width = Number(cover.width) || 0, height = Number(cover.height) || 0
  const token = text(feed.xsecToken)
  return {
    id, model_type: 'note', guest: true, xsec_source: 'pc_feed', ...(token ? { xsec_token: token } : {}),
    note_card: {
      type: text(card.type) || 'normal', title, display_title: title,
      desc: text(card.desc),
      user: { nickname: text(user.nickname) || text(user.nickName), avatar: text(user.avatar), user_id: text(user.userId) },
      interact_info: { liked_count: text(interact.likedCount) || text(interact.liked_count), collected_count: text(interact.collectedCount) || text(interact.collected_count), comment_count: text(interact.commentCount) || text(interact.comment_count), share_count: text(interact.shareCount) || text(interact.share_count) },
      cover: { ...(url ? { url_default: url } : {}), ...(width > 0 ? { width } : {}), ...(height > 0 ? { height } : {}) },
      image_list: url ? [{ url_default: url, ...(width > 0 ? { width } : {}), ...(height > 0 ? { height } : {}) }] : [],
      tag_list: [],
    },
  }
}

const GUEST_PARTITION = 'xhs-guest-explore'
const GUEST_HTML_HEADERS = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'zh-CN,zh;q=0.9' }
let guestWarmed = false
let guestWarm: Promise<void> | null = null

function electronApi(): typeof import('electron') | undefined {
  if (!process.versions.electron) return undefined
  try { return require('electron') as typeof import('electron') } catch { return undefined }
}

function guestSession(electron: typeof import('electron')) {
  return electron.session.fromPartition(GUEST_PARTITION)
}

async function guestCookiesReady(ses: ReturnType<typeof guestSession>): Promise<boolean> {
  const cookies = await ses.cookies.get({})
  return cookies.some(cookie => cookie.name === 'a1' && !!cookie.value) && cookies.some(cookie => cookie.name === 'web_session' && !!cookie.value)
}

/**
 * Since late Dec 2026 /explore sends a feed-less SSR shell to completely cookie-less
 * clients. One hidden anonymous window loads the login page JavaScript, which writes
 * the ordinary guest cookies (a1, web_session) into an isolated in-memory session.
 * Subsequent SSR fetches and scroll pagination then work without an account cookie.
 */
async function warmGuestSession(electron: typeof import('electron'), signal: AbortSignal) {
  const ses = guestSession(electron)
  if (guestWarmed || await guestCookiesReady(ses)) { guestWarmed = true; return ses }
  if (!guestWarm) {
    guestWarm = (async () => {
      const win = new electron.BrowserWindow({
        show: false, width: 1200, height: 900,
        webPreferences: { session: ses, backgroundThrottling: false, sandbox: true, contextIsolation: true },
      })
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          win.loadURL(XHS_EXPLORE_URL),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 20000) }),
        ])
        const deadline = Date.now() + 8000
        while (Date.now() < deadline && !(await guestCookiesReady(ses))) await sleep(200)
        if (!(await guestCookiesReady(ses))) throw new Error('小红书匿名会话初始化失败')
        // Let the login page's JS finish writing its guest cookies before the first SSR fetch.
        await sleep(1200)
      } catch (error) {
        if (error instanceof Error && (error.message === 'timeout' || error.message.startsWith('ERR_'))) throw new Error('无法加载小红书匿名推荐，请稍后重试')
        throw error
      } finally {
        if (timer) clearTimeout(timer)
        if (!win.isDestroyed()) win.destroy()
      }
      guestWarmed = true
    })().finally(() => { guestWarm = null })
  }
  await guestWarm
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  return ses
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function exploreRows(feeds: Row[]) {
  return feeds.flatMap(feed => { const row = exploreRow(feed); return row ? [row] : [] })
}

function parseExploreItems(html: string): Row[] {
  const state = stateValue(html) as Row
  const feed = state.feed && typeof state.feed === 'object' ? state.feed as Row : {}
  if (!Array.isArray(feed.feeds)) throw new Error('小红书推荐页没有返回匿名列表数据')
  return exploreRows(feed.feeds as Row[])
}

async function requestGuestHtml(url: string, signal: AbortSignal, fetchFn: typeof fetch, credentials: RequestCredentials): Promise<string> {
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, 15000)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const response = await fetchFn(url, {
      method: 'GET', credentials, redirect: 'follow', signal: controller.signal, headers: GUEST_HTML_HEADERS,
    } as RequestInit)
    if (!response.ok) throw new Error('小红书推荐页请求失败（HTTP ' + response.status + '）')
    return await response.text()
  } catch (error) {
    if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
    if (error instanceof Error && error.message.startsWith('小红书推荐页请求失败')) throw error
    throw new Error('无法加载小红书匿名推荐，请检查网络后重试')
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort) }
}

/** Official /explore loads more recommendations by scrolling; use a hidden anonymous window for page 2+. */
async function exploreWindowFeeds(url: string, signal: AbortSignal, electron: typeof import('electron'), ses: ReturnType<typeof guestSession>): Promise<Row[]> {
  const win = new electron.BrowserWindow({
    show: false, width: 1200, height: 900,
    webPreferences: { session: ses, backgroundThrottling: false, sandbox: true, contextIsolation: true },
  })
  let aborted = false
  const onAbort = () => { aborted = true; if (!win.isDestroyed()) win.destroy() }
  signal.addEventListener('abort', onAbort, { once: true })
  const evaluate = <T>(script: string) => win.webContents.executeJavaScript(script) as Promise<T>
  let loadTimer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      win.loadURL(url),
      new Promise<never>((_, reject) => { loadTimer = setTimeout(() => reject(new Error('timeout')), 20000) }),
    ])
    if (loadTimer) clearTimeout(loadTimer)
    const count = () => evaluate<number>(`(() => { const f=window.__INITIAL_STATE__&&window.__INITIAL_STATE__.feed; const v=x=>x&&x.value!==undefined?x.value:x; return (v(f&&f.feeds)||[]).length })()`)
    const readFeeds = async () => JSON.parse(await evaluate<string>(`(() => { const f=window.__INITIAL_STATE__&&window.__INITIAL_STATE__.feed; const v=x=>x&&x.value!==undefined?x.value:x; return JSON.stringify(v(f&&f.feeds)||[]) })()`)) as Row[]
    let before = 0
    for (let i = 0; i < 20; i++) {
      if (aborted) throw new DOMException('请求已取消', 'AbortError')
      before = await count().catch(() => 0)
      if (before > 0) break
      await sleep(300)
    }
    if (!before) throw new Error('小红书推荐页没有返回匿名列表数据')
    await sleep(800)
    for (let attempt = 0; attempt < 3; attempt++) {
      await evaluate('window.scrollTo(0, document.body.scrollHeight)')
      const deadline = Date.now() + 6000
      while (Date.now() < deadline) {
        await sleep(400)
        if (aborted) throw new DOMException('请求已取消', 'AbortError')
        const next = await count().catch(() => before)
        if (next > before) return (await readFeeds()).slice(before)
      }
    }
    throw new Error('小红书匿名推荐没有加载出下一页')
  } catch (error) {
    if (signal.aborted || aborted) throw new DOMException('请求已取消', 'AbortError')
    if (error instanceof Error && (error.message === 'timeout' || error.message.startsWith('ERR_'))) throw new Error('无法加载小红书匿名推荐下一页，请稍后重试')
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (!win.isDestroyed()) win.destroy()
  }
}

/** Fetch /explore anonymously and return an edith-shaped envelope for the existing note parser. */
export async function xhsGuestExplore(signal: AbortSignal, fetchImpl?: typeof fetch, channel?: string, page = 1): Promise<Row> {
  if (channel && !/^[A-Za-z0-9_.-]{1,80}$/.test(channel)) throw new Error('无效的小红书频道')
  const url = channel ? XHS_EXPLORE_URL + '?channel_id=' + encodeURIComponent(channel) : XHS_EXPLORE_URL
  const electron = electronApi()
  if (page > 1) {
    if (!electron?.BrowserWindow) throw new Error('当前环境无法加载小红书的匿名推荐')
    const ses = await warmGuestSession(electron, signal)
    const feeds = await exploreWindowFeeds(url, signal, electron, ses)
    const items = exploreRows(feeds)
    return { code: 0, success: true, data: { items, ...(items.length ? { cursor_score: String(page + 1) } : {}) } }
  }
  if (fetchImpl) {
    const items = parseExploreItems(await requestGuestHtml(url, signal, fetchImpl, 'omit'))
    return { code: 0, success: true, data: { items, ...(items.length ? { cursor_score: String(page + 1) } : {}) } }
  }
  if (!electron) throw new Error('当前环境无法加载小红书的匿名推荐')
  const ses = await warmGuestSession(electron, signal)
  const fetchFn = ses.fetch.bind(ses) as unknown as typeof fetch
  let items = parseExploreItems(await requestGuestHtml(url, signal, fetchFn, 'include'))
  if (!items.length) {
    // A freshly warmed session can briefly still get the empty SSR shell; retry once.
    await sleep(800)
    items = parseExploreItems(await requestGuestHtml(url, signal, fetchFn, 'include'))
  }
  return { code: 0, success: true, data: { items, ...(items.length ? { cursor_score: String(page + 1) } : {}) } }
}
