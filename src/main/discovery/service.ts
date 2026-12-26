import { createHash } from 'node:crypto'
import type { ProjectDatabase } from '../db/project-database'
import type { SavedAppsService } from '../appstore/saved-apps'
import type { SavedAppChartEntry, SavedAppSummary, SavedAppSearchResult } from '../../shared/saved-apps'
import { discoveryUid, type DiscoveryAccountInput, type DiscoveryAccountState, type DiscoveryAction, type DiscoveryItem, type DiscoveryQuery, type DiscoveryResult, type DiscoveryRule } from '../../shared/discovery'
import { matchLink, normalizeRule } from '../../shared/discovery-engine'
import { discoveryPresets } from '../../shared/discovery-presets'
import { resolveDiscoveryParams } from '../../shared/discovery-params'
import { ruleOperation } from '../../shared/discovery-runtime'
import { discoveryRequestHost, filterCategory, queryDiscovery } from './network'
import { githubDetail } from './github'
import { DiscoveryAccountStore, type ResolvedDiscoveryAccount } from './accounts'
import type { DiscoveryIconCache } from './icon-cache'
import type { DiscoveryMediaCache } from './media-cache'

const stamp = () => new Date().toISOString()
const uidApple = (id: string) => discoveryUid('apple', 'app', id)
const webApple = (id: string, country: string) => `https://apps.apple.com/${country}/app/id${id}`
const itemLimit = 512 * 1024
const cacheDuration = 15 * 60_000

function appleItem(app: SavedAppSummary): DiscoveryItem {
  return {
    uid: uidApple(app.appleId), id: app.appleId, src: 'apple', type: 'app', appleSavedId: app.id, country: app.primaryStorefront,
    title: app.name || app.appleId, author: app.developer, iconUrl: app.iconUrl, url: webApple(app.appleId, app.primaryStorefront),
    category: app.primaryGenre, metric: app.rating ? app.rating.toFixed(2) : '', version: app.version,
    addedAt: app.addedAt, updatedAt: app.lastSyncedAt || app.updatedAt, note: app.note, tags: app.tags,
    raw: { price: app.priceText, ratingCount: app.ratingCount, countries: app.storefronts, syncing: app.syncing, bundleId: app.bundleId },
  }
}
function sourceItem(app: SavedAppSearchResult | SavedAppChartEntry, country: string): DiscoveryItem {
  const { mapped, ...card } = app
  const raw = { ...mapped, ...card, country, primaryGenre: app.genre, count: app.ratingCount, trackId: app.appleId,
    trackName: app.name, artistName: app.developer, averageUserRating: app.rating }
  return { uid: uidApple(app.appleId), id: app.appleId, src: 'apple', type: 'app', title: app.name, author: app.developer,
    country, iconUrl: app.iconUrl, category: app.genre, metric: String(mapped?.metric ?? (app.rating ? app.rating.toFixed(2) : '')),
    url: webApple(app.appleId, country), raw }
}

function nativeOperation(rule: DiscoveryRule, q: DiscoveryQuery) {
  if (rule.id !== 'apple') return false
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
  icons?: DiscoveryIconCache
  media?: DiscoveryMediaCache
}
export class DiscoveryService {
  private readonly defaults = discoveryPresets()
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
    const state = this.db.discovery.state(this.defaults, this.apple.list().map(appleItem))
    return { ...state, items: state.items.map(item => this.localIcon(item)) }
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
  private accountChanged() { this.previews.clear(); this.options.changed?.() }
  async saveAccount(input: DiscoveryAccountInput): Promise<DiscoveryAccountState> {
    if (!this.accounts) throw new Error('账号存储不可用')
    const rule = this.db.discovery.rules(this.defaults).find(r => r.id === input.channel)
    if (!rule) throw new Error('来源不存在')
    if (!rule.auth) throw new Error('该来源未配置账号接入')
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
    const next = await this.accounts.remove(id)
    this.accountChanged()
    return next
  }
  async selectAccount(channel: string, id: string | null): Promise<DiscoveryAccountState> {
    if (!this.accounts) throw new Error('账号存储不可用')
    if (!this.db.discovery.rules(this.defaults).some(r => r.id === channel)) throw new Error('来源不存在')
    const next = await this.accounts.select(channel, id)
    this.accountChanged()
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
    for (const [key,p] of this.pending) if (p.source===id) this.cancel(key)
    for (const [uid,x] of this.previews) if (x.src===id) this.previews.delete(uid)
    this.db.discovery.clearDetailsForSource(id)
    this.permissions.clear()
  }
  cancel(key: string) { this.pending.get(key)?.controller.abort(); this.pending.delete(key) }
  close() { for (const key of this.pending.keys()) this.cancel(key); this.previews.clear(); this.permissions.clear() }
  private remember(result:DiscoveryResult){
    for(const x of result.items){
      this.previews.delete(x.uid);this.previews.set(x.uid, x)
      if(this.previews.size>1000)this.previews.delete(this.previews.keys().next().value!)
    }
    return { ...result, items: result.items.map(item => this.localIcon(item)) }
  }
  private itemFor(uid:string){return this.previews.get(uid) || this.db.discovery.findItem(uid)}
  async mutate(command: DiscoveryAction) {
    if(!command || Buffer.byteLength(JSON.stringify(command)) > 2*1024*1024)throw Error('无效的发现操作或数据过大')
    const repo=this.db.discovery
    switch(command.type){
      case 'saveRule': {
        const rule=normalizeRule(command.rule)
        const builtin=this.defaults.find(r=>r.id===rule.id)
        if(builtin && (builtin.domain!==rule.domain||builtin.type!==rule.type||builtin.apiDomain!==rule.apiDomain))throw Error('预置来源的域名与对象类型不可替换')
        const others=repo.rules(this.defaults).filter(r=>r.id!==rule.id)
        if(others.some(r=>r.domain.replace(/^www[.]/,'')===rule.domain.replace(/^www[.]/,'')))throw Error('同一站点已有规则')
        this.invalidate(rule.id);repo.mutate({type:'saveRule',rule},this.defaults);break
      }
      case 'rollbackRule':case 'removeRule':case 'toggleRule':
        this.invalidate(command.id);repo.mutate(command,this.defaults);break
      case 'save': {
        const {item}=command;const rule=this.rule(item.src)
        if(item.uid!==discoveryUid(rule.id,rule.type,item.id))throw Error('收藏标识与对象不符')
        if(item.src==='apple'){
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
        const {uid}=command
        if(uid.startsWith(uidApple(''))){
          const app=this.db.getSavedAppByAppleId(uid.slice(uidApple('').length))
          if(!app)throw Error('收藏不存在')
          if(command.type==='remove')await this.apple.remove(app.id)
          else if(command.patch.tags!==undefined||command.patch.note!==undefined)await this.apple.update(app.id,command.patch)
        }
        repo.mutate(command,this.defaults)
        if(command.type==='remove')await this.options.media?.forget(uid)
        break
      }
      case 'saveGroup':case 'removeGroup':case 'read':repo.mutate(command,this.defaults);break
      default:throw Error('未知发现操作')
    }
    this.options.changed?.();return this.state()
  }
  appleRule(): DiscoveryRule { return this.rule('apple') }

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
      return { items: [{ ...appleItem(preview), appleSavedId: saved?.id }] }
    }
    if (q.kind === 'search') {
      const term = q.keyword?.trim()
      if (!term) throw Error('请输入搜索关键词')
      const apps = await this.apple.search(term, country, ctx)
      return { items: apps.map(app => sourceItem(app, country)) }
    }
    if (q.kind === 'list') {
      const { chart, filter, limit, request } = ruleOperation(ctx, 'list')
      if (!chart || !request?.path) throw Error('请配置榜单请求')
      const type = chart.mode === 'paid' ? 'top-paid' : chart.mode === 'count' ? 'top-grossing' : 'top-free'
      const result = await this.apple.chart(country, type, { force: q.force }, ctx)
      const rows = result.entries.map(entry => sourceItem(entry, country))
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
      const item=this.itemFor(q.item?.uid||'')
      if(!item||item.src!==rule.id||item.id!==q.item?.id)throw Error('详情与收藏不匹配，请重新打开')
      q.item=item
    }else delete q.item
    this.cancel(id);const controller=new AbortController();this.pending.set(id,{source:q.source,controller})
    const {signal}=controller
    try{
      const tab = q.kind === 'tab' ? rule.tabs.find(row => row.label === q.tab) : undefined
      const savedDetail = q.kind === 'tab' && q.item ? repo.getDetail(q.item.uid) : null
      const snapshot = q.kind === 'tab' && q.tab ? savedDetail?.tabs[q.tab] : undefined
      // Favorites keep their last rendered article: reopen it before account/network checks so it still works offline.
      if(!q.force&&tab?.kind==='article'&&snapshot?.result.rows?.length)return this.remember({...snapshot.result,cached:true})
      const native = nativeOperation(rule, q)
      const operation = !native && q.kind === 'list' ? ruleOperation({ ...q, rule }, q.kind) : undefined
      // XHS account modules (saved / liked / albums) are manually paged and should not refetch on re-entry.
      // Keep their page results cached until the user explicitly refreshes (force), then invalidate old pages.
      const accountModule = rule.id === 'red' && q.kind === 'list' && operation?.chart?.requiresAccount === true
        && operation.chart.request?.path !== '/api/sns/web/v1/homefeed'
      // Credentials belong only to account-scoped requests. Xiaohongshu still uses an
      // active account for every signed request (search tokens, details, homefeed and
      // account modules); without one, public search falls back to the anonymous gateway.
      const xhsSigned = rule.id === 'red' && !!this.accounts?.activeFor(rule.id)
      const accountScoped = !native && (
        !!rule.auth?.required || operation?.chart?.requiresAccount === true
        || xhsSigned
        || !!q.accountId || !!q.capability
        || (q.kind === 'tab' && rule.id === 'github' && q.item?.raw?.private === true)
      )
      const account = accountScoped ? this.resolveAccount(rule, q) : undefined
      if (operation?.chart?.requiresAccount && !account) throw new Error('该模块需要先登录账号，请先添加账号后再试')
      const domain = native ? null : discoveryRequestHost(rule, q, Boolean(account))
      const cacheable = !!domain || (native && (q.kind === 'search' || q.kind === 'list'))
      const { page: _page, ...dataRule } = rule
      const accountKey = account ? [account.id, account.updatedAt] : null
      const hash=createHash('sha256').update(JSON.stringify([dataRule,q.kind,q.chart,q.category,q.keyword,q.url,q.country,q.params,q.item?.uid,q.tab,q.page,q.cursor,q.limit,q.capability,accountKey])).digest('hex')
      const cached = cacheable ? repo.getCached(hash) : null
      if(!q.force&&cached?.fetchedAt&&(accountModule||this.now()-Date.parse(cached.fetchedAt)<cacheDuration))return this.remember({...cached,cached:true})
      if(domain&&rule.id!=='github'&&rule.id!=='red'&&!this.permissions.has(domain)){
        if(!await this.options.confirmHost?.(domain))throw Error('未允许访问此站点')
        signal.throwIfAborted();this.permissions.add(domain)
      }
      try{
        const result = native ? await this.appleQuery(q, rule, signal) : await queryDiscovery(rule, q, signal, this.options.fetchImpl, account)
        signal.throwIfAborted()
        result.fetchedAt ??= new Date(this.now()).toISOString()
        if (cacheable && Buffer.byteLength(JSON.stringify(result)) <= 2 * 1024 * 1024) {
          // A manual refresh starts a fresh paging chain; drop old cursor-page rows after the first page succeeds.
          if (accountModule && q.force) repo.clearCache()
          repo.putCached(hash, result)
        }
        if (q.kind === 'tab' && q.item && q.tab && !q.cursor && Buffer.byteLength(JSON.stringify(result)) <= 2 * 1024 * 1024) {
          if (!snapshot?.result.rows?.length || result.rows?.length) repo.putDetailTab(q.item.uid, q.tab, result)
        }
        repo.log({ source: rule.id, at: stamp(), ok: true, status: q.kind })
        return this.remember(result)
      }catch(err){
        if(signal.aborted)throw err
        repo.log({source:rule.id,at:stamp(),ok:false,status:q.kind})
        if (account && err instanceof Error && err.message.includes('账号凭据无效或已过期')) {
          this.accounts?.markFailed(account.id, err.message)
          this.accountChanged()
          throw new Error('账号登录已失效，请在来源页重新登录')
        }
        const fallback = cached ?? (q.kind === 'tab' ? snapshot?.result : undefined)
        if(fallback&&!input.force)return this.remember({...fallback,cached:true,status:'stale'})
        throw err
      }
    }finally{if(this.pending.get(id)?.controller===controller)this.pending.delete(id)}
  }
}
