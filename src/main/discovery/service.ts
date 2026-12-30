import { createHash } from 'node:crypto'
import type { ProjectDatabase } from '../db/project-database'
import type { SavedAppsService } from '../appstore/saved-apps'
import type { SavedAppChartEntry, SavedAppSummary, SavedAppSearchResult } from '../../shared/saved-apps'
import { discoveryUid, isAppStoreRule, isGooglePlayRule, isXhsRule, type DiscoveryAccountInput, type DiscoveryAccountState, type DiscoveryAction, type DiscoveryItem, type DiscoveryQuery, type DiscoveryResult, type DiscoveryRule } from '../../shared/discovery'
import { playImage } from '../../shared/discovery-play'
import { XHS_HOMEFEED_PATH } from '../../shared/discovery-xhs-requests'
import { matchLink, normalizeRule, parseResponse } from '../../shared/discovery-engine'
import { validCollectionPath, validateBrowserRule } from '../../shared/discovery-browser'
import {
  checkedRule, discoveryBatchCount, discoveryBatchLimit, discoveryRuleConflict, discoveryTransferLimit, trialDiscoveryRule,
} from '../../shared/discovery-transfer'
import type { BrowserSource } from './browser-source'
import { discoveryPresets } from '../../shared/discovery-presets'
import { resolveDiscoveryParams } from '../../shared/discovery-params'
import { ruleOperation } from '../../shared/discovery-runtime'
import { filterCategory, prepareDiscoveryQuery } from './network'
import { githubDetail } from './github'
import { GooglePlayClient } from './google-play'
import { DiscoveryAccountStore, type ResolvedDiscoveryAccount } from './accounts'
import type { DiscoveryIconCache } from './icon-cache'
import type { DiscoveryMediaCache } from './media-cache'

const stamp = () => new Date().toISOString()
// The native app library has a single identity per Apple ID, even with several ranking sources.
const uidApple = (id: string) => discoveryUid('apple', 'app', id)
const webApple = (id: string, country: string) => `https://apps.apple.com/${country}/app/id${id}`
const itemLimit = 512 * 1024
const cacheDuration = 15 * 60_000

function appleItem(app: SavedAppSummary, src = 'apple'): DiscoveryItem {
  return {
    uid: discoveryUid(src, 'app', app.appleId), id: app.appleId, src, provider: 'app-store', type: 'app', appleSavedId: app.id, country: app.primaryStorefront,
    title: app.name || app.appleId, author: app.developer, iconUrl: app.iconUrl, url: webApple(app.appleId, app.primaryStorefront),
    category: app.primaryGenre, metric: app.rating ? app.rating.toFixed(2) : '', version: app.version,
    addedAt: app.addedAt, updatedAt: app.lastSyncedAt || app.updatedAt, note: app.note, tags: app.tags,
    raw: { price: app.priceText, ratingCount: app.ratingCount, countries: app.storefronts, syncing: app.syncing, bundleId: app.bundleId },
  }
}
function sourceItem(app: SavedAppSearchResult | SavedAppChartEntry, country: string, src: string): DiscoveryItem {
  const { mapped, ...card } = app
  const raw = { ...mapped, ...card, country, primaryGenre: app.genre, count: app.ratingCount, trackId: app.appleId,
    trackName: app.name, artistName: app.developer, averageUserRating: app.rating }
  return { uid: discoveryUid(src, 'app', app.appleId), id: app.appleId, src, provider: 'app-store', type: 'app', title: app.name, author: app.developer,
    country, iconUrl: app.iconUrl, category: app.genre, metric: String(mapped?.metric ?? (app.rating ? app.rating.toFixed(2) : '')),
    url: webApple(app.appleId, country), raw }
}

function nativeOperation(rule: DiscoveryRule, q: DiscoveryQuery) {
  if (!isAppStoreRule(rule)) return false
  if (q.kind !== 'tab') return true
  const tab = rule.tabs.find(row => row.enabled && row.label === q.tab)
  return tab?.kind === 'reviews' || tab?.kind === 'versions'
}

interface Options {
  confirmHost?: (domain: string) => Promise<boolean>
  changed?: () => void
  fetchImpl?: typeof fetch
  now?: () => number
  accounts?: DiscoveryAccountStore
  browser?: Pick<BrowserSource, 'login' | 'list' | 'reset' | 'close' | 'forget'>
  icons?: DiscoveryIconCache
  media?: DiscoveryMediaCache
}
export class DiscoveryService {
  private readonly defaults = discoveryPresets()
  private play?: GooglePlayClient
  private readonly pending = new Map<string, { source: string; controller: AbortController }>()
  private readonly permissions = new Set<string>()
  private readonly previews = new Map<string, DiscoveryItem>()
  private readonly now: () => number
  private readonly accounts?: DiscoveryAccountStore
  constructor(private readonly db: ProjectDatabase, private readonly apple: SavedAppsService, private readonly options: Options = {}) {
    this.now = options.now || Date.now
    this.accounts = options.accounts
  }
  state() {
    const state = this.db.discovery.state(this.defaults, this.apple.list().map(app => appleItem(app)))
    const rules = new Map(state.rules.map(r => [r.id, r]))
    const icons = this.options.icons
    if (icons) {
      icons.replaceRuleIcons(state.rules.flatMap(rule => rule.icon?.startsWith('https://') ? [rule.icon] : []))
      for (const rule of state.rules) {
        if (rule.icon?.startsWith('https://')) rule.iconPreview = icons.ruleUrl(rule.icon)
      }
    }
    return { ...state, items: state.items.map(item => this.localIcon(this.describe(item, rules.get(item.src)))) }
  }
  private describe(item: DiscoveryItem, rule?: DiscoveryRule): DiscoveryItem {
    if (!rule?.provider && !rule?.card) return item
    return { ...item, provider: rule.provider, card: rule.card }
  }
  private localIcon(item: DiscoveryItem): DiscoveryItem {
    if (!this.options.icons) return item
    let next = item
    if (item.iconUrl) {
      const iconUrl = this.options.icons.localUrl(item.iconUrl)
      if (iconUrl !== item.iconUrl) next = { ...next, iconUrl }
    }
    if (item.authorAvatar) {
      const authorAvatar = this.options.icons.localUrl(item.authorAvatar)
      if (authorAvatar !== item.authorAvatar) next = { ...next, authorAvatar }
    }
    return next
  }
  accountState(): DiscoveryAccountState { return this.accounts?.state() ?? { accounts: [], active: {} } }
  private accountChanged(channel?: string) {
    if (channel) {
      for (const [key, p] of this.pending) if (p.source === channel) this.cancel(key)
      this.options.browser?.reset(channel)
    }
    this.previews.clear(); this.options.changed?.()
  }
  private async allowBrowser(rule: DiscoveryRule) {
    validateBrowserRule(rule)
    const permission = `browser:${rule.id}:${rule.domain}`
    if (this.permissions.has(permission)) return
    if (!await this.options.confirmHost?.(rule.domain)) throw Error('未允许访问此站点')
    if (JSON.stringify(this.rule(rule.id)) !== JSON.stringify(rule)) throw Error('来源规则已变更，请重试')
    this.permissions.add(permission)
  }
  async loginBrowser(channel: string, accountId?: string): Promise<DiscoveryAccountState | null> {
    const { accounts, browser } = this.options
    const rule = this.rule(channel)
    if (!accounts || !browser || !rule.browser || rule.auth?.type !== 'browser') throw Error('来源不支持浏览器登录')
    const previous = accountId ? accounts.get(accountId) : null
    if (accountId && previous?.channel !== rule.id) throw Error('账号与来源不匹配')
    await this.allowBrowser(rule)
    const login = await browser.login(rule)
    if (!login) return null
    let saved = false
    try {
      if (previous && (accounts.get(previous.id) !== previous || previous.username?.toLowerCase() !== login.username.toLowerCase())) {
        throw Error('登录的账号与原账号不符，请使用添加账号')
      }
      if (JSON.stringify(this.rule(rule.id)) !== JSON.stringify(rule)) throw Error('来源规则已变更，请重新登录')
      const same = previous || accounts.list().find(a => a.channel === rule.id && a.username?.toLowerCase() === login.username.toLowerCase())
      const oldKey = same && accounts.readSecret(same.id)?.value
      const next = await accounts.save({ id: same?.id, channel: rule.id, kind: 'browser', name: `@${login.username}`.slice(0,64),
        username: login.username, value: login.key, capabilities: rule.auth.capabilities })
      saved = true
      const id = next.accounts.find(a => a.channel === rule.id && a.username === login.username)!.id
      const selected = await accounts.select(rule.id, id)
      this.accountChanged(rule.id)
      if (oldKey && oldKey !== login.key) await browser.forget(oldKey)
      return selected
    } finally {
      if (!saved) await browser.forget(login.key)
    }
  }
  async saveAccount(input: DiscoveryAccountInput): Promise<DiscoveryAccountState> {
    if (!this.accounts) throw new Error('账号存储不可用')
    const rule = this.db.discovery.rules(this.defaults).find(r => r.id === input.channel)
    if (!rule) throw new Error('来源不存在')
    if (!rule.auth) throw new Error('该来源未配置账号接入')
    if (rule.browser || input.kind === 'browser') throw Error('请通过来源官网登录')
    if (input.kind !== rule.auth.type) throw new Error('账号类型与规则不匹配')
    const allowed = rule.auth.capabilities ?? []
    const capabilities = input.capabilities ?? allowed
    if (allowed.length && capabilities.some(cap => !allowed.includes(cap))) throw new Error('账号能力不在规则允许范围内')
    const next = await this.accounts.save({ ...input, capabilities })
    this.accountChanged()
    return next
  }
  async removeAccount(id: string): Promise<DiscoveryAccountState> {
    if (!this.accounts) throw new Error('账号存储不可用')
    const account = this.accounts.get(id)
    if (account?.kind === 'browser') {
      const key = this.accounts.readSecret(id)?.value
      if (key) await this.options.browser?.forget(key)
    }
    const next = await this.accounts.remove(id)
    this.accountChanged(account?.channel)
    return next
  }
  async selectAccount(channel: string, id: string | null): Promise<DiscoveryAccountState> {
    if (!this.accounts) throw new Error('账号存储不可用')
    if (!this.db.discovery.rules(this.defaults).some(r => r.id === channel)) throw new Error('来源不存在')
    const next = await this.accounts.select(channel, id)
    this.accountChanged(channel)
    return next
  }
  private resolveAccount(rule: DiscoveryRule, q: DiscoveryQuery): ResolvedDiscoveryAccount | undefined {
    if (!rule.auth) {
      if (q.accountId || q.capability) throw new Error('该来源未配置账号接入')
      return undefined
    }
    if (!this.accounts) return undefined
    const account = q.accountId ? this.accounts.get(q.accountId) : this.accounts.activeFor(rule.id)
    if (q.accountId && (!account || account.channel !== rule.id)) throw new Error('账号与来源不匹配')
    if (!account) {
      if (rule.auth.required) throw new Error('该来源需要登录账号，请先在来源页添加账号')
      return undefined
    }
    if (account.status !== 'active') {
      if (rule.auth.required || q.accountId) throw new Error('账号已过期，请重新登录')
      return undefined
    }
    if (account.kind !== rule.auth.type) throw new Error('账号类型与来源规则不匹配')
    if (q.capability && !account.capabilities.includes(q.capability)) throw new Error('当前账号不具备此能力')
    const secret = this.accounts.readSecret(account.id)
    if (!secret || secret.kind !== account.kind) throw new Error('账号凭据已失效，请重新登录')
    return { ...account, credential: secret.value }
  }
  private rule(id: string) {
    const rule = this.db.discovery.rules(this.defaults).find(r => r.id === id)
    if (!rule?.enabled) throw new Error('该来源不可用或已停用')
    return rule
  }
  private invalidate(id: string) {
    this.play?.clear()
    this.options.browser?.reset(id)
    for (const [key,p] of this.pending) if (p.source===id) this.cancel(key)
    for (const [uid,x] of this.previews) if (x.src===id) this.previews.delete(uid)
    this.db.discovery.clearDetailsForSource(id)
    this.permissions.clear()
  }
  cancel(key: string) { this.pending.get(key)?.controller.abort(); this.pending.delete(key) }
  close() {
    for (const key of this.pending.keys()) this.cancel(key)
    this.options.browser?.close()
    this.previews.clear()
    this.permissions.clear()
    this.play = undefined
  }
  private remember(result:DiscoveryResult, rule: DiscoveryRule){
    const items = result.items.map(item => this.describe(item, rule))
    const saved = isAppStoreRule(rule) && items.length ? new Map(this.apple.list().map(app => [app.appleId, app.id])) : undefined
    for(const x of items){
      if (saved) x.appleSavedId = saved.get(x.id)
      this.previews.delete(x.uid);this.previews.set(x.uid, x)
      if(this.previews.size>1000)this.previews.delete(this.previews.keys().next().value!)
    }
    const output = { ...result, items: items.map(item => this.localIcon(item)) }
    if (isGooglePlayRule(rule) && result.rows && this.options.icons) {
      const icons = this.options.icons
      output.rows = result.rows.map(row => {
        const image = playImage(row.image), icon = playImage(row.iconUrl)
        return { ...row, ...(image && { image: icons.localUrl(image) }), ...(icon && { iconUrl: icons.localUrl(icon) }) }
      })
    }
    return output
  }
  private itemFor(uid:string){return this.previews.get(uid) || this.db.discovery.findItem(uid)}
  private checkRuleChange(rule: DiscoveryRule, rules: DiscoveryRule[]) {
    const builtin = this.defaults.find(r => r.id === rule.id)
    if (builtin && (builtin.domain !== rule.domain || builtin.type !== rule.type || builtin.apiDomain !== rule.apiDomain)) {
      throw Error('预置来源的域名与对象类型不可替换')
    }
    const conflict = discoveryRuleConflict(rule, rules)
    if (conflict) throw Error(conflict.code === 'domainConflict' ? '同一站点已有规则' : '已有来源的域名和对象类型不可替换')
    const old = rules.find(r => r.id === rule.id)
    const accounts = this.accounts?.list().filter(a => a.channel === rule.id) ?? []
    // A pre-FBS profile can have an account and no stored override. Only reconnect its original protocol.
    const restoreAccount = accounts.every(a => a.kind === rule.auth?.type) && (
      (rule.id === 'github' && rule.auth?.type === 'token' && rule.apiDomain === 'api.github.com') ||
      (rule.id === 'red' && isXhsRule(rule) && rule.auth?.type === 'cookie') ||
      (rule.id === 'twitter' && rule.auth?.type === 'browser' && rule.domain === 'x.com'))
    if (accounts.length && (old ? old.provider !== rule.provider || old.apiDomain !== rule.apiDomain || old.auth?.type !== rule.auth?.type : !restoreAccount)) {
      throw Error('请先移除原来源的账号，再更改接口域名或登录方式')
    }
    return old
  }

  async mutate(command: DiscoveryAction) {
    const limit = command?.type === 'importRules' ? discoveryBatchLimit : discoveryTransferLimit
    if (!command || Buffer.byteLength(JSON.stringify(command)) > limit) throw Error('无效的发现操作或数据过大')
    const repo=this.db.discovery
    switch(command.type){
      case 'saveRule': {
        const rule = normalizeRule(command.rule)
        this.checkRuleChange(rule, repo.rules(this.defaults))
        this.invalidate(rule.id); repo.mutate({ type: 'saveRule', rule }, this.defaults); break
      }
      case 'importRules': {
        const { rules, replaceIds } = command
        if (!Array.isArray(rules) || !rules.length || rules.length > discoveryBatchCount ||
            !Array.isArray(replaceIds) || replaceIds.length > rules.length) throw Error('无效的批量导入请求')
        const current = repo.rules(this.defaults)
        const approved = new Set(replaceIds)
        const seen = new Set<string>()
        const selected = rules.map(value => {
          const rule = checkedRule(value)
          if (seen.has(rule.id)) throw Error(`批次中有重复的来源标识：${rule.id}`)
          seen.add(rule.id)
          const previous = this.checkRuleChange(rule, current)
          if (!!previous !== approved.delete(rule.id)) throw Error('本地规则已变更，请重新预览')
          trialDiscoveryRule(rule)
          current.push(rule)
          return rule
        })
        if (approved.size || Buffer.byteLength(JSON.stringify(selected)) > discoveryBatchLimit) throw Error('批量导入数据无效或过大')
        // No cache invalidation, browser reset or write until every selection has passed validation.
        repo.mutate({ type: 'importRules', rules: selected, replaceIds }, this.defaults)
        for (const rule of selected) this.invalidate(rule.id)
        break
      }
      case 'rollbackRule':case 'removeRule':case 'toggleRule':
        if (command.type === 'removeRule' && !this.defaults.some(r => r.id === command.id) && this.accounts?.list().some(a => a.channel === command.id)) throw Error('请先移除该来源的账号')
        this.invalidate(command.id);repo.mutate(command,this.defaults);break
      case 'save': {
        const {item}=command;const rule=this.rule(item.src)
        if(item.uid!==discoveryUid(rule.id,rule.type,item.id))throw Error('收藏标识与对象不符')
        if(isAppStoreRule(rule)){
          if(!/^[0-9]{5,20}$/.test(item.id))throw Error('无效的 App Store ID')
          const country=item.country||'us'
          await this.apple.addMany([{appleId:item.id,country,source:{type:'link',country}}])
          if(!this.db.getSavedAppByAppleId(item.id))throw Error('无法添加此应用')
        }else{
          // Only materialize records the main process has actually returned, never renderer-provided source data.
          const current=this.itemFor(item.uid)
          if(!current||current.id!==item.id||current.src!==rule.id||current.type!==rule.type)throw Error('该预览已失效，请刷新重试')
          if(current.src==='github')githubDetail(current)
          if(Buffer.byteLength(JSON.stringify(current))>itemLimit)throw Error('收藏结果过大')
          repo.mutate({type:'save',item:current},this.defaults)
        }
        break
      }
      case 'remove':case 'edit':{
        const [source, type, appId] = command.uid.split(':')
        const uid = type === 'app' && /^[0-9]{5,20}$/.test(appId) && command.uid === discoveryUid(source, 'app', appId)
          && isAppStoreRule(repo.rules(this.defaults).find(r => r.id === source)) ? uidApple(appId) : command.uid
        if(uid.startsWith(uidApple(''))){
          const app=this.db.getSavedAppByAppleId(uid.slice(uidApple('').length))
          if(!app)throw Error('收藏不存在')
          if(command.type==='remove')await this.apple.remove(app.id)
          else if(command.patch.tags!==undefined||command.patch.note!==undefined)await this.apple.update(app.id,command.patch)
        }
        repo.mutate({ ...command, uid },this.defaults)
        if(command.type==='remove')await this.options.media?.forget(uid)
        break
      }
      case 'saveGroup':case 'removeGroup':case 'read':repo.mutate(command,this.defaults);break
      default:throw Error('未知发现操作')
    }
    this.options.changed?.();return this.state()
  }
  appleRule(sourceId?: string): DiscoveryRule {
    const rule = sourceId ? this.rule(sourceId) : this.db.discovery.rules(this.defaults).find(r => r.enabled && isAppStoreRule(r))
    if (!rule || !isAppStoreRule(rule)) throw Error('App Store 来源不可用或已停用')
    return rule
  }

  private async browserList(rule: DiscoveryRule, q: DiscoveryQuery, account: ResolvedDiscoveryAccount | undefined, signal: AbortSignal): Promise<DiscoveryResult> {
    const browser = this.options.browser
    const chart = rule.charts.find(c => c.enabled && (!q.chart || c.label === q.chart))
    if (!browser || !chart?.parser || !rule.browser) throw Error('当前浏览器分类不可用')
    if (chart.requiresAccount && (!account || account.kind !== 'browser' || account.id !== this.accounts?.activeFor(rule.id)?.id)) throw Error('请先登录并选择账号')
    if (q.collectionId !== undefined && !validCollectionPath(chart, q.collectionId)) throw Error('子列表地址无效')
    await this.allowBrowser(rule)
    signal.throwIfAborted()
    const page = await browser.list(rule, chart, chart.requiresAccount ? account : undefined, q.collectionId, q.cursor, signal)
    signal.throwIfAborted()
    const parsed = parseResponse(chart.parser, { items: page.items })
    const items = parsed.output.map((row, index): DiscoveryItem => {
      const post = page.items[parsed.sourceIndexes[index]]
      if (!post || row.id !== post.id || matchLink(rule, post.url)?.id !== post.id || typeof row.title !== 'string' || !row.title.trim()) throw Error('来源返回的对象标识或标题无效')
      const date = String(row.date ?? post.date)
      return { uid: discoveryUid(rule.id, rule.type, post.id), id: post.id, type: rule.type, src: rule.id, url: post.url, snapshot: true,
        author: String(row.author ?? post.author).slice(0, 128), title: row.title.slice(0, 512), description: String(row.description ?? '').slice(0, 8192),
        ...(date && Number.isFinite(Date.parse(date)) ? { updatedAt: new Date(date).toISOString() } : {}) }
    })
    return { items, next: page.next, collections: page.collections, filtered: parsed.filtered + parsed.duplicates }
  }

  private async appleQuery(q: DiscoveryQuery, rule: DiscoveryRule, signal: AbortSignal): Promise<DiscoveryResult> {
    const link = q.kind === 'lookup' ? matchLink(rule, q.url || '') : undefined
    if (q.kind === 'lookup' && !link?.id) throw Error('无法识别应用链接')
    const params = resolveDiscoveryParams(rule, q.params, q.country, link ?? undefined)
    const country = String(params.country ?? link?.country ?? q.country ?? q.item?.country ?? 'us')
    const ctx = { ...q, rule, params, signal }
    if (link) {
      const preview = await this.apple.previewApp(link.id, country, params, ctx)
      if (!preview) return { items: [] }
      const saved = this.db.getSavedAppByAppleId(link.id)
      return { items: [{ ...appleItem(preview, rule.id), appleSavedId: saved?.id }] }
    }
    if (q.kind === 'search') {
      const term = q.keyword?.trim()
      if (!term) throw Error('请输入搜索关键词')
      const apps = await this.apple.search(term, country, ctx)
      return { items: apps.map(app => sourceItem(app, country, rule.id)) }
    }
    if (q.kind === 'list') {
      const { chart, filter, limit, request } = ruleOperation(ctx, 'list')
      if (!chart || !request?.path) throw Error('请配置榜单请求')
      const type = chart.mode === 'paid' ? 'top-paid' : chart.mode === 'count' ? 'top-grossing' : 'top-free'
      const result = await this.apple.chart(country, type, { force: q.force }, ctx)
      const rows = result.entries.map(entry => sourceItem(entry, country, rule.id))
      const items = filterCategory(rule, rows, request, filter).slice(0, limit)
      return { items, filtered: rows.length - items.length, status: result.source, cached: result.fromCache, fetchedAt: result.fetchedAt }
    }
    if (q.kind === 'tab' && q.item) {
      const { tab } = ruleOperation(ctx, 'tab')
      if (tab?.kind === 'reviews') {
        const offset = q.cursor ? Number(q.cursor) : 0
        if (!Number.isSafeInteger(offset) || offset < 0) throw Error('无效的评价游标')
        const data = await this.apple.reviews(q.item.id, country, { offset, force: q.force }, ctx)
        return { items: [], rows: data.reviews.map(row => row.mapped ?? { ...row }), next: data.nextOffset == null ? undefined : String(data.nextOffset) }
      }
      if (tab?.kind === 'versions') {
        const data = await this.apple.versions(q.item.id, country, { force: q.force }, ctx)
        return { items: [], rows: data.versions.map(row => row.mapped ?? { ...row }) }
      }
    }
    throw Error('该来源未配置此请求')
  }
  async query(input:DiscoveryQuery):Promise<DiscoveryResult>{
    if(!input||!['list','search','lookup','tab'].includes(input.kind)||Buffer.byteLength(JSON.stringify(input))>1024*1024)throw Error('查询无效或过大')
    const rule=this.rule(input.source),repo=this.db.discovery
    const q={...input};const id=q.requestId||Math.random().toString(36).slice(2)
    if(q.kind==='tab'){
      let item=this.itemFor(q.item?.uid||'')
      if (!item && isAppStoreRule(rule) && q.item && q.item.uid === discoveryUid(rule.id, 'app', q.item.id)) {
        const app = this.db.discovery.findItem(uidApple(q.item.id))
        if (app) item = { ...app, uid: q.item.uid, src: rule.id }
      }
      if(!item||item.src!==rule.id||item.id!==q.item?.id)throw Error('详情与收藏不匹配，请重新打开')
      q.item=item
    }else delete q.item
    this.cancel(id);const controller=new AbortController();this.pending.set(id,{source:q.source,controller})
    const {signal}=controller
    try{
      const tab = q.kind === 'tab' ? rule.tabs.find(row => row.label === q.tab) : undefined
      // Play tabs are market/language dependent. The item's shared UID is not a sufficient cache key.
      const play = isGooglePlayRule(rule)
      const detailUid = !play && q.kind === 'tab' ? q.item?.uid : undefined
      const savedDetail = detailUid ? repo.getDetail(detailUid) : null
      const snapshot = q.kind === 'tab' && q.tab ? savedDetail?.tabs[q.tab] : undefined
      // Favorites keep their last rendered article: reopen it before account/network checks so it still works offline.
      if(!q.force&&tab?.kind==='article'&&snapshot?.result.rows?.length)return this.remember({...snapshot.result,cached:true}, rule)
      const native = nativeOperation(rule, q)
      const operation = !native && !play && q.kind === 'list' ? ruleOperation({ ...q, rule }, q.kind) : undefined
      // XHS account modules (saved / liked / albums) are manually paged and should not refetch on re-entry.
      // Keep their page results cached until the user explicitly refreshes (force), then invalidate old pages.
      const accountModule = isXhsRule(rule) && operation?.chart?.requiresAccount === true
        && operation.chart.request?.path !== XHS_HOMEFEED_PATH
      // Credentials belong only to account-scoped requests. Xiaohongshu still uses an
      // active account for every signed request (search tokens, details, homefeed and
      // account modules); without one, public search falls back to the anonymous gateway.
      const xhsSigned = isXhsRule(rule) && !!this.accounts?.activeFor(rule.id)
      const accountScoped = !native && (
        !!rule.auth?.required || operation?.chart?.requiresAccount === true
        || xhsSigned
        || !!q.accountId || !!q.capability
        || (q.kind === 'tab' && rule.id === 'github' && q.item?.raw?.private === true)
      )
      const account = accountScoped ? this.resolveAccount(rule, q) : undefined
      if (operation?.chart?.requiresAccount && !account) throw new Error('该模块需要先登录账号，请先添加账号后再试')
      const browserList = !!rule.browser && q.kind === 'list'
      if (play) this.play ??= new GooglePlayClient()
      const { domain, run } = browserList
        ? { domain: null, run: () => this.browserList(rule, q, account, signal) }
        : native
          ? { domain: null, run: () => this.appleQuery(q, rule, signal) }
          : prepareDiscoveryQuery(rule, q, signal, this.options.fetchImpl, account, this.play)
      // Private browser timelines never enter the persistent discovery cache.
      const cacheable = !!domain || (native && (q.kind === 'search' || q.kind === 'list'))
      const { page: _page, ...dataRule } = rule
      const accountKey = account ? [account.id, account.updatedAt] : null
      const cacheScope = accountModule ? createHash('sha256').update(JSON.stringify([rule.id, accountKey, q.chart, q.category])).digest('hex') + ':' : ''
      const hash=cacheScope+createHash('sha256').update(JSON.stringify([dataRule,q.kind,q.chart,q.category,q.keyword,q.url,q.country,q.params,q.item?.uid,q.tab,q.page,q.cursor,q.limit,q.capability,accountKey])).digest('hex')
      const cached = cacheable ? repo.getCached(hash) : null
      if(!q.force&&cached?.fetchedAt&&(accountModule||this.now()-Date.parse(cached.fetchedAt)<cacheDuration))return this.remember({...cached,cached:true}, rule)
      if(domain&&rule.id!=='github'&&!isXhsRule(rule)&&!this.permissions.has(domain)){
        if(!await this.options.confirmHost?.(domain))throw Error('未允许访问此站点')
        signal.throwIfAborted();this.permissions.add(domain)
      }
      try{
        const result = await run()
        signal.throwIfAborted()
        result.fetchedAt ??= new Date(this.now()).toISOString()
        const detail = detailUid && q.tab && !q.cursor ? { uid: detailUid, tab: q.tab } : undefined
        const fitsCache = (cacheable || detail) && Buffer.byteLength(JSON.stringify(result)) <= 2 * 1024 * 1024
        if (cacheable && fitsCache) {
          // A manual refresh starts a fresh paging chain; drop old cursor-page rows after the first page succeeds.
          if (cacheScope && q.force && !q.cursor) repo.clearCache(cacheScope)
          repo.putCached(hash, result)
        }
        if (detail && fitsCache && (!snapshot?.result.rows?.length || result.rows?.length)) {
          repo.putDetailTab(detail.uid, detail.tab, result)
        }
        repo.log({ source: rule.id, at: stamp(), ok: true, status: q.kind })
        return this.remember(result, rule)
      }catch(err){
        if(signal.aborted)throw err
        repo.log({source:rule.id,at:stamp(),ok:false,status:q.kind})
        if (account && err instanceof Error && err.message.includes('账号凭据无效或已过期')) {
          this.accounts?.markFailed(account.id, err.message)
          this.accountChanged(rule.id)
          throw new Error('账号登录已失效，请在来源页重新登录')
        }
        const fallback = cached ?? (q.kind === 'tab' ? snapshot?.result : undefined)
        if(fallback&&!input.force)return this.remember({...fallback,cached:true,status:'stale'}, rule)
        throw err
      }
    }finally{if(this.pending.get(id)?.controller===controller)this.pending.delete(id)}
  }
}
