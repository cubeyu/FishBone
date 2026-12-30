/** Discovery stores declarative rules, never executable source or credential values. */
import type {
  DiscoveryCacheMediaInput, DiscoveryCacheMediaResult, DiscoveryCacheProgress, DiscoveryCachedMediaFile,
} from './discovery-cache'

export type DiscoveryType = 'app' | 'repo' | 'note' | 'post' | 'article'
export type DiscoveryProvider = 'app-store' | 'xiaohongshu' | 'google-play'
/** A provider chooses a guarded protocol, never an account, an arbitrary host or a storage ID. */
export const isAppStoreRule = (rule?: DiscoveryRule) => rule?.provider === 'app-store'
export const isGooglePlayRule = (rule?: DiscoveryRule) => rule?.provider === 'google-play'
export const isXhsRule = (rule?: DiscoveryRule) => rule?.provider === 'xiaohongshu'
/** Link lookup stays local even for sources with separate signed-in browser views. */
export const hasLocalDiscoveryLinks = (rule: DiscoveryRule) => !!rule.browser || !!rule.localLink || (rule.id === 'play' && !isGooglePlayRule(rule))
export type DiscoveryTabKind = 'overview' | 'compare' | 'ranking' | 'reviews' | 'versions' | 'revenue' | 'readme' | 'release' | 'issues' | 'body' | 'article' | 'comments' | 'author' | 'gallery' | 'video' | 'trend' | 'text' | 'fields' | 'json'
export type DiscoveryMode = 'source' | 'free' | 'paid' | 'rating' | 'count' | 'metric' | 'recent' | 'name'
export type DiscoveryValueType = 'string' | 'number' | 'boolean' | 'list' | 'json'
export interface DiscoveryField {
  key: string; label?: string; path: string; type: DiscoveryValueType; required: boolean; fallback: string
  fallbackPaths?: string[]; transform?: 'none' | 'base64' | 'date' | 'compact' | 'enum' | 'join' | 'template'; argument?: string
}
export interface DiscoveryParser {
  root: string; fields: DiscoveryField[]; sample?: unknown; dedupeKey?: string
  filter?: { path: string; op: 'missing' | 'exists' | 'equals' | 'notEquals'; value?: string }
}
export interface DiscoveryRequest {
  method: 'GET' | 'POST'; path: string; headers?: Record<string,string>; query?: Record<string,unknown>; body?: Record<string,unknown>
  auth?: 'none' | 'apiKey' | 'bearer' | 'oauth2'; credential?: string; dependsOn?: string
  pagination?: {kind: 'none' | 'page' | 'offset' | 'cursor' | 'link'; pageKey?: string; sizeKey?: string; size?: number; nextPath?: string}
}
export interface DiscoveryBlock { label: string; labelEn?: string; enabled: boolean; parser?: DiscoveryParser; apiDomain?: string; request?: DiscoveryRequest }
export interface DiscoveryChart extends DiscoveryBlock {
  chartKey?: string; mode: DiscoveryMode; limit: number; path: string; requiresAccount?: boolean
  defaultCategory?: string
  browser?: DiscoveryBrowserChart
}
export interface DiscoveryLocalLink {
  titlePrefix?: string; idFormat?: 'number' | 'package'; handleMaxLength?: number; ignoreHandles?: string[]; stripSuffixes?: string[]
}
export interface DiscoveryBrowserChart {
  item?: string; link?: string; title?: string; author?: string; description?: string; date?: string; image?: string
  tabIndex?: number; alternatePaths?: string[]
  collection?: { selector: string; paths: string[]; label: string; labelEn?: string; indexOnly?: boolean; numeric?: boolean }
}
export interface DiscoveryBrowserRecipe {
  version: 1; root?: string; item: string; link: string; title?: string; author?: string; description?: string; date?: string; image?: string
  exclude?: string; empty?: string; loading?: string; error?: string
  profile?: { selector: string; path: string; signedOut?: string; loginPaths?: string[] }
  pagination: 'scroll' | 'none'; pageSize: number
}
export interface DiscoveryCategory extends DiscoveryBlock { field: string; value: string; param: string; chart?: string; kind?: 'filter' | 'list'; limit?: number }
export interface DiscoveryTab extends DiscoveryBlock { kind: DiscoveryTabKind; path: string; field: string; when?: string }
export interface DiscoveryParamOption { value: string; label?: string; labelEn?: string; pinned?: boolean }
export type DiscoveryParamValues = Record<string, string | string[]>
export interface DiscoveryParam {
  name: string; label: string; labelEn?: string; type: 'select' | 'multi-select' | 'text' | 'number'
  default?: string | string[]; options?: DiscoveryParamOption[]; persist?: boolean
}
export type DiscoveryFilterWidget = 'view' | 'category' | 'search' | 'param' | 'local'
export type DiscoveryFilterControl = 'auto' | 'select' | 'segmented' | 'tabs' | 'chips' | 'multi-select' | 'text' | 'number' | 'toggle'
export interface DiscoveryFilterWhen {
  context?: Array<'list' | 'search' | 'tab'>
  chartKeys?: string[]
  account?: 'any' | 'signedIn' | 'signedOut'
  capability?: string
}
export interface DiscoveryFilter {
  id: string; widget: DiscoveryFilterWidget; ref?: string
  label?: string; labelEn?: string; allLabel?: string; control?: DiscoveryFilterControl
  zone?: 'toolbar' | 'row'; width?: 'auto' | 's' | 'm' | 'l' | 'fill'
  when?: DiscoveryFilterWhen; clearable?: boolean
}
export type DiscoveryPageUtility = 'status' | 'refresh' | 'layout' | 'bulk' | 'sort'
export type DiscoveryPageBlock =
  | { kind: 'filter'; filter: DiscoveryFilter; enabled?: boolean }
  | { kind: 'utility'; tool: DiscoveryPageUtility; enabled?: boolean }
export type DiscoveryPageAction = 'configure' | 'add'
export type DiscoveryPageTool = 'params' | 'charts' | 'categories' | 'search' | 'status' | 'refresh' | 'bulk' | 'filter' | 'sort' | 'layout'
export interface DiscoveryPageColumn { field: string; label?: string; labelEn?: string }
export type DiscoveryDetailLayout = 'tabs' | 'stack'
export interface DiscoveryPage {
  actions: DiscoveryPageAction[]
  toolbar: DiscoveryPageTool[]
  blocks?: DiscoveryPageBlock[]
  categories: 'tabs' | 'menu'
  layout: 'list' | 'grid'
  detailLayout: DiscoveryDetailLayout
  columns: DiscoveryPageColumn[]
}
export type DiscoveryAccountKind = 'cookie' | 'token' | 'browser'
export type DiscoveryAccountStatus = 'active' | 'expired' | 'needs-login' | 'disabled'
export interface DiscoveryRuleAuth {
  type: DiscoveryAccountKind; label?: string; labelEn?: string; loginUrl?: string
  cookieDomains?: string[]; cookieNames?: string[]; capabilities?: string[]; required?: boolean
}
export interface DiscoveryAccountSummary {
  id: string; channel: string; name: string; username?: string; kind: DiscoveryAccountKind
  status: DiscoveryAccountStatus; capabilities: string[]; createdAt: string; updatedAt: string
  lastUsedAt?: string; lastError?: string
}
export interface DiscoveryAccountInput {
  id?: string; channel: string; name: string; username?: string; kind: DiscoveryAccountKind
  capabilities?: string[]; value?: string
}
export interface DiscoveryAccountState { accounts: DiscoveryAccountSummary[]; active: Record<string, string | null> }
export interface DiscoveryLoginInput { channel: string; accountId?: string; name?: string; username?: string }
export interface DiscoveryRule {
  id: string; name: string; icon?: string; type: DiscoveryType; version: string; enabled: boolean; interval: string; recipeVersion?: number
  /** Runtime-only local address for an installed remote source icon. Never serialized into a source file. */
  iconPreview?: string
  provider?: DiscoveryProvider; nameEn?: string; brand?: DiscoveryProvider; card?: 'standard' | 'note'
  guest?: 'explore'; albumPath?: string
  domain: string; apiDomain: string; linkPatterns: string[]; path: string; request: DiscoveryRequest; searchRequest?: DiscoveryRequest
  map: Record<string,string>; sample: unknown; parser?: DiscoveryParser; params?: DiscoveryParam[]; charts: DiscoveryChart[]; categories: DiscoveryCategory[]; tabs: DiscoveryTab[]
  page?: DiscoveryPage; auth?: DiscoveryRuleAuth
  browser?: DiscoveryBrowserRecipe; localLink?: DiscoveryLocalLink
}
export interface DiscoveryItem {
  uid: string; id: string; src: string; type: DiscoveryType; title: string; author: string; url: string
  provider?: DiscoveryProvider; card?: 'standard' | 'note'
  snapshot?: boolean
  description?: string; metric?: string; lang?: string; version?: string; category?: string; iconUrl?: string; authorAvatar?: string; linkOnly?: boolean
  addedAt?: string; updatedAt?: string; appleSavedId?: string; country?: string; raw?: Record<string,unknown>
  extra?: Array<{key:string; label:string; value:string}>; note?: string; tags?: string[]; subscribed?: boolean; groupIds?: string[]
}
export const discoveryUid = (src:string,type:DiscoveryType,id:string): string => `${src}:${type}:${encodeURIComponent(id)}`
export interface DiscoveryGroup {id:string; name:string; color:string}
export interface DiscoveryEvent {id:string; uid:string; title:string; detail:string; at:string; read:boolean}
export interface DiscoveryLog {source:string; at:string; status:string; ok:boolean}
export interface DiscoveryState {rules:DiscoveryRule[]; items:DiscoveryItem[]; groups:DiscoveryGroup[]; events:DiscoveryEvent[]; logs:DiscoveryLog[]; rollbackIds:string[]}
export type DiscoveryAction =
  | {type:'saveRule'; rule:DiscoveryRule} | {type:'toggleRule'; id:string; enabled:boolean} | {type:'rollbackRule' | 'removeRule'; id:string}
  | {type:'importRules'; rules:DiscoveryRule[]; replaceIds:string[]}
  | {type:'save'; item:DiscoveryItem} | {type:'remove'; uid:string}
  | {type:'edit'; uid:string; patch:Pick<DiscoveryItem,'note'|'tags'|'groupIds'|'subscribed'>}
  | {type:'saveGroup'; group:DiscoveryGroup} | {type:'removeGroup'; id:string} | {type:'read'; uid?:string}
export interface DiscoveryQuery {
  source:string; kind:'list'|'search'|'lookup'|'tab'; chart?:string; category?:string; keyword?:string; url?:string; item?:DiscoveryItem; tab?:string
  collectionId?:string
  country?:string; page?:number; cursor?:string; limit?:number; force?:boolean; requestId?:string; params?:DiscoveryParamValues; accountId?:string; capability?:string
}
export interface DiscoveryResult {items:DiscoveryItem[]; rows?:Record<string,unknown>[]; next?:string; status?:string; cached?:boolean; fetchedAt?:string; filtered?:number; collections?:Array<{id:string; label:string}>}
export interface DiscoveryDownloadInput { urls: string[]; name?: string }
export interface DiscoveryDownloadResult { canceled: boolean; files: string[]; folder?: string; errors?: string[] }
export interface DiscoveryApi {
  state():Promise<DiscoveryState>
  mutate(command:DiscoveryAction):Promise<DiscoveryState>
  query(query:DiscoveryQuery):Promise<DiscoveryResult>
  cancel(requestId:string):Promise<void>
  onChanged(listener:()=>void):()=>void
  accounts():Promise<DiscoveryAccountState>
  saveAccount(input:DiscoveryAccountInput):Promise<DiscoveryAccountState>
  /** Open an isolated browser window and register the signed-in account. */
  loginAccount(input:DiscoveryLoginInput):Promise<DiscoveryAccountState | null>
  /** Choose a folder and save the requested trusted media files there. */
  downloadMedia(input:DiscoveryDownloadInput):Promise<DiscoveryDownloadResult>
  /** Read already-cached local URLs for this article's media; never touches the network. */
  lookupMediaCache(input:DiscoveryCacheMediaInput):Promise<DiscoveryCachedMediaFile[]>
  /** Download and cache missing article media; resolves when the attempt finishes. */
  cacheMedia(input:DiscoveryCacheMediaInput):Promise<DiscoveryCacheMediaResult>
  /** Open the app-managed discovery media cache folder (or one cached item). */
  openMediaCache(uid?:string):Promise<void>
  /** Subscribe to main-process byte progress for an in-flight cache request. */
  onCacheProgress(listener:(progress:DiscoveryCacheProgress)=>void):()=>void
  removeAccount(id:string):Promise<DiscoveryAccountState>
  selectAccount(channel:string,id:string|null):Promise<DiscoveryAccountState>
}
export type DiscoveryView = { kind:'library'|'updates'|'watching'|'source'|'group'|'rules'; id?:string }
export type DiscoveryMutate = (command:DiscoveryAction)=>Promise<void>
export type DiscoveryQueryFn = (query:DiscoveryQuery)=>Promise<DiscoveryResult>
export interface DiscoveryRuleFocus {section?:'base'|'list'|'charts'|'categories'|'tabs'; index?:number}
export interface DiscoveryBrowserProps {
  paramValues?: DiscoveryParamValues
  state:DiscoveryState; view:DiscoveryView; onView:(view:DiscoveryView)=>void; mutate:DiscoveryMutate; query:DiscoveryQueryFn
  onOpen:(item:DiscoveryItem)=>void; onAdd:()=>void; onRule:(rule:DiscoveryRule,focus?:DiscoveryRuleFocus)=>void; onRefresh:(item?:DiscoveryItem)=>Promise<void>
}
