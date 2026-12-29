import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow, session, type Session } from 'electron'
import type { DiscoveryChart, DiscoveryRule } from '../../shared/discovery'
import { pathVariable, validCollectionPath } from '../../shared/discovery-browser'
import { matchLink } from '../../shared/discovery-engine'
import type { ResolvedDiscoveryAccount } from './accounts'
import { readBrowserPage, type BrowserPage, type PageCard } from './browser-page'
import { publicIPv4, publicTarget } from './public-http'
import { itemUrl } from './network'

const protectedSessions = new WeakSet<Session>()

function profile(key?: string) {
  if (key !== undefined && !/^[0-9a-f-]{36}$/.test(key)) throw Error('浏览器会话无效，请重新登录')
  // Keep the original partition prefix so existing signed-in profiles survive an upgrade.
  const ses = session.fromPartition(key ? `persist:discovery-x-${key}` : `discovery-guest-${randomUUID()}`, { cache: false })
  if (!protectedSessions.has(ses)) {
    protectedSessions.add(ses)
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    ses.setPermissionCheckHandler(() => false)
    ses.on('will-download', event => event.preventDefault())
  }
  return ses
}

function allowed(url: string, domain: string) {
  try {
    const target = new URL(url)
    return target.origin === `https://${domain}` && !target.username && !target.password
  } catch { return false }
}

async function checkHost(ses: Session, domain: string) {
  publicTarget(`https://${domain}/`, domain)
  const { endpoints } = await ses.resolveHost(domain, { queryType: 'A' })
  if (!endpoints.length || endpoints.some(e => !publicIPv4(e.address))) throw Error('浏览器来源没有安全的公网地址')
}

function openWindow(ses: Session, domain: string, parent?: BrowserWindow) {
  const win = new BrowserWindow({
    parent, modal: !!parent, show: false, width: 1180, height: 860, title: domain, autoHideMenuBar: true,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      devTools: false, spellcheck: false, backgroundThrottling: false },
  })
  win.webContents.setAudioMuted(true)
  win.on('page-title-updated', e => e.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const guard = (event: Electron.Event, url: string) => { if (!allowed(url, domain)) event.preventDefault() }
  win.webContents.on('will-navigate', guard)
  win.webContents.on('will-redirect', guard)
  return win
}

async function inspectPage(win: BrowserWindow, rule: DiscoveryRule, chart?: DiscoveryChart, scroll = false): Promise<BrowserPage> {
  if (!rule.browser || win.isDestroyed() || !allowed(win.webContents.getURL(), rule.domain)) throw Error('无法打开来源页面')
  const config = chart && !chart.requiresAccount ? { ...rule.browser, profile: undefined } : rule.browser
  const args = [`https://${rule.domain}`, config, chart?.browser ?? {}, !chart ? 'login' : scroll ? 'scroll' : 'read']
  const code = `(${readBrowserPage.toString()})(...${JSON.stringify(args)})`
  return win.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code }])
}

interface Timeline {
  win: BrowserWindow; source: string; key?: string; url: string; cursor?: string; seen: Set<string>; idle?: NodeJS.Timeout
  readBeforeScroll?: boolean
}

export interface BrowserRecord extends PageCard { id: string }

function recordFor(rule: DiscoveryRule, card: PageCard): BrowserRecord | undefined {
  const vars = matchLink(rule, card.url)
  if (!vars || !allowed(card.url, rule.domain)) return
  const url = itemUrl(rule, vars.id, vars)
  if (!allowed(url, rule.domain)) return
  const handle = vars.handle && !rule.localLink?.ignoreHandles?.includes(vars.handle.toLowerCase()) ? `@${vars.handle}` : ''
  const title = card.title || card.description.replace(/\s+/g, ' ').slice(0, 110) || `${rule.name} · ${vars.id}`
  return { ...card, id: vars.id, title, author: card.author || handle, url }
}

/** The site owns the sign-in session. Only an opaque profile key goes in the account vault. */
export class BrowserSource {
  private current?: Timeline
  private loginWindow?: BrowserWindow
  constructor(private readonly parent: () => BrowserWindow | undefined) {}

  async login(rule: DiscoveryRule) {
    const { browser, auth, domain } = rule
    if (!browser?.profile || !auth?.loginUrl || !allowed(auth.loginUrl, domain)) throw Error('浏览器登录配置无效')
    const key = randomUUID()
    const ses = profile(key)
    await checkHost(ses, domain)
    if (this.loginWindow) throw Error('请先完成当前登录')
    const win = this.loginWindow = openWindow(ses, domain, this.parent())
    let keep = false
    let timedOut = false
    const deadline = setTimeout(() => { timedOut = true; if (!win.isDestroyed()) win.destroy() }, 300_000)
    try {
      win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show() })
      await win.loadURL(auth.loginUrl)
      while (!win.isDestroyed()) {
        // Redirects during sign-in can invalidate an in-flight document read.
        const page = await inspectPage(win, rule).catch(() => undefined)
        const username = page && pathVariable(browser.profile.path, page.profilePath)
        if (username && page && !page.expired && !page.failed) {
          await ses.cookies.flushStore()
          if (win.isDestroyed()) break
          keep = true
          return { key, username }
        }
        await delay(450)
      }
      if (timedOut) throw Error('登录超时')
      return null
    } catch {
      if (timedOut) throw Error('登录超时，请重试')
      if (win.isDestroyed()) return null
      throw Error('无法打开登录页面，请检查网络后重试')
    } finally {
      clearTimeout(deadline)
      if (!win.isDestroyed()) win.destroy()
      this.loginWindow = undefined
      if (!keep) await ses.clearData()
    }
  }

  reset(source?: string) {
    const timeline = this.current
    if (source && timeline?.source !== source) return
    this.current = undefined
    if (timeline) {
      clearTimeout(timeline.idle)
      if (!timeline.win.isDestroyed()) timeline.win.destroy()
    }
  }
  close() {
    this.reset()
    if (this.loginWindow && !this.loginWindow.isDestroyed()) this.loginWindow.destroy()
  }
  async forget(key: string) {
    if (this.current?.key === key) this.reset()
    await profile(key).clearData()
  }

  async list(rule: DiscoveryRule, chart: DiscoveryChart, account: ResolvedDiscoveryAccount | undefined,
    collectionId: string | undefined, cursor: string | undefined, signal: AbortSignal) {
    const { browser, domain } = rule
    const { limit } = chart
    const username = account?.username
    const key = account?.credential
    if (!browser || (chart.requiresAccount && (!username || !/^[\w~-][\w~.-]{0,79}$/.test(username)))) throw Error('账号凭据无效或已过期')
    if (collectionId !== undefined && !validCollectionPath(chart, collectionId)) throw Error('子列表地址无效')
    const path = collectionId || chart.path.replace('{account}', username ?? '')
    const url = publicTarget(`https://${domain}${path}`, domain).href
    const identity = JSON.stringify([rule.id, chart.chartKey || chart.label, url])
    signal.throwIfAborted()
    let timeline = this.current
    if (cursor) {
      if (!timeline || timeline.key !== key || timeline.url !== identity || cursor !== timeline.cursor) throw Error('分页已失效，请刷新当前分类')
      clearTimeout(timeline.idle)
      timeline.cursor = undefined
    } else {
      const ses = profile(key)
      await checkHost(ses, domain)
      signal.throwIfAborted()
      this.reset()
      this.current = timeline = { win: openWindow(ses, domain), source: rule.id, key, url: identity, seen: new Set() }
    }
    const { win, seen } = timeline
    const stop = () => { if (this.current === timeline) this.reset() }
    let expired = false
    const deadline = setTimeout(() => { expired = true; stop() }, 25_000)
    signal.addEventListener('abort', stop, { once: true })
    try {
      if (!cursor) await win.loadURL(url).catch(() => { throw Error('无法加载来源页面，请检查网络后重试') })
      const items: BrowserRecord[] = []
      const collections = new Map<string, string>()
      let moves = 0, unchanged = 0
      let scroll = !!cursor && !timeline.readBeforeScroll
      timeline.readBeforeScroll = false
      while (!win.isDestroyed()) {
        if (scroll) {
          await inspectPage(win, rule, chart, true)
          moves++
        }
        await delay(350, undefined, { signal })
        const page = await inspectPage(win, rule, chart)
        if (page.failed) throw Error('来源页面暂不可用，请稍后重试')
        scroll = false
        if (account) {
          const current = browser.profile && pathVariable(browser.profile.path, page.profilePath)
          if (page.expired || (current && current !== username)) throw Error('账号凭据无效或已过期')
          if (!current) continue
        }
        if (page.path !== path && (collectionId || !chart.browser?.alternatePaths?.includes(page.path))) throw Error('未打开所选分类，请检查页面地址及账号权限')
        for (const row of page.collections) if (validCollectionPath(chart, row.id)) collections.set(row.id, row.label)
        const listIndex = chart.browser?.collection?.indexOnly && !collectionId
        if (listIndex && collections.size) break
        if (page.empty && !page.items.length) break
        if (listIndex || (!page.items.length && !cursor)) continue
        const before = items.length
        for (const card of page.items) {
          const item = recordFor(rule, card)
          if (!item || seen.has(item.id)) continue
          seen.add(item.id)
          items.push(item)
          if (seen.size >= limit) break
          if (browser.pagination === 'scroll' && items.length >= browser.pageSize) {
            // Virtualized pages can remove still-unseen cards on the next scroll.
            timeline.readBeforeScroll = true
            break
          }
        }
        if (seen.size >= limit || browser.pagination === 'none') break
        if (items.length && (items.length >= browser.pageSize || moves >= 5)) {
          timeline.cursor = randomUUID()
          break
        }
        unchanged = before === items.length ? unchanged + 1 : 0
        if (unchanged >= 5 && !page.pending) break
        scroll = !page.pending || before !== items.length
      }
      signal.throwIfAborted()
      if (expired || this.current !== timeline) throw Error('来源页面已关闭')
      if (timeline.cursor) timeline.idle = setTimeout(stop, 180_000)
      return { items, collections: [...collections].map(([id, label]) => ({ id, label })), next: timeline.cursor }
    } catch (error) {
      signal.throwIfAborted()
      if (expired) throw Error('页面加载超时，请检查规则选择器、网络或登录状态')
      throw error
    } finally {
      clearTimeout(deadline)
      signal.removeEventListener('abort', stop)
      if (!timeline.cursor) stop()
    }
  }
}
