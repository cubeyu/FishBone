import type { DiscoveryField, DiscoveryItem, DiscoveryParser, DiscoveryRequest, DiscoveryRule, DiscoveryTab } from './discovery'
import { isAppStoreRule, isXhsRule } from './discovery'
import { buildRequestPlan, matchLink, normalizeRule, parseResponse, readMapped } from './discovery-engine'
import { defaultDiscoveryPage } from './discovery-page'
import appStore from './discovery-rules/app-store.json'
import { discoveryParamDefaults, paramVariables, resolveDiscoveryParams } from './discovery-params'
export { discoveryParamDefaults } from './discovery-params'

type Scope = 'base' | 'charts' | 'categories' | 'tabs'
const field = (key: string, path = key, required = false, type: DiscoveryField['type'] = 'string', fallback = '', extra: Partial<DiscoveryField> = {}): DiscoveryField => ({ key, path, required, type, fallback, ...extra })
const parser = (root: string, ...fields: DiscoveryField[]): DiscoveryParser => ({ root, fields })
const get = (path: string, query: Record<string, unknown> = {}): DiscoveryRequest => ({ method: 'GET', path, query })
const tab = (label: string, kind: 'overview' | 'json') => ({ label, kind, enabled: true, path: '', field: '' })
const issueParser: DiscoveryParser = {
  ...parser('$', { ...field('id', 'number', true), label: '议题编号' }, field('title', 'title', true), field('category', 'labels[0].name', false, 'string', 'Issue'), { ...field('count', 'comments', false, 'number'), label: '评论数' }, field('date', 'created_at')),
  filter: { path: 'pull_request', op: 'missing', value: '' }, dedupeKey: 'id',
}
const releaseParser = parser('$', field('version', 'tag_name', true), field('date', 'published_at'), field('notes', 'body'))
const readmeParser = parser('$', { ...field('description', 'content', true), transform: 'base64' })
// The desktop service and both template pickers use this same catalogue, not the provider registry.
const builtins = [appStore] as const

export function discoveryPresets(): DiscoveryRule[] {
  return builtins.map(rule => normalizeRule(rule))
}

export const isDiscoveryPreset = (rule: Pick<DiscoveryRule, 'id'>) => builtins.some(entry => entry.id === rule.id)

function withPage(rule: DiscoveryRule): DiscoveryRule {
  return { ...rule, page: defaultDiscoveryPage(rule) }
}

export function newDiscoveryRule(): DiscoveryRule {
  return withPage({ id:'custom',name:'',type:'article',version:'1.0.0',recipeVersion:2,enabled:true,interval:'manual',domain:'example.org',apiDomain:'example.org',path:'/item/{id}',linkPatterns:['/item/{id}'],
    request:get('/item/{id}'),searchRequest:get('/search',{q:'{keyword}'}),sample:{data:{id:'demo',title:'示例内容',author:{name:'示例作者'},value:0}},map:{title:'data.title',author:'data.author.name',metric:'data.value'},
    charts:[],categories:[],tabs:[tab('概览','overview'),tab('来源数据','json')],
  })
}

// Editor helpers
export function defaultDiscoveryParser(section: Scope, rule: DiscoveryRule, index = 0): DiscoveryParser {
  const row = section === 'base' ? rule : rule[section][index]
  if (row?.parser) return structuredClone(row.parser)
  if (section === 'base') return parser('$', ...Object.entries(rule.map).map(([k,p])=>field(k,p,k==='title')))
  if (section === 'charts') {
    return isAppStoreRule(rule) ? parser('feed.results',field('id','id',true),field('title','name',true),field('author','artistName'),field('category','genres[0].name'),field('releaseDate','releaseDate'),field('url','url'))
      : parser('items',field('id','id',true),field('title','title',true),field('author'),field('metric'))
  }
  if (section === 'categories') return parser('items',field('match',rule.categories[index]?.field||'category'),field('title'),field('category'))
  const t=rule.tabs[index]
  switch(t?.kind){
    case 'text': return parser('$',field('value',t.field||'description',true))
    case 'fields': case 'json':return parser('$',field('value',t.field||'$',true,'json'))
    case 'release':return structuredClone(releaseParser)
    case 'readme':return parser('$',field('description',t.field||'description'))
    case 'issues':return structuredClone(issueParser)
    case 'versions':return parser('versions',field('version','version',true),field('date','releaseDate'),field('notes','releaseNotes'))
    case 'comments':case 'reviews':return parser(t.kind,field('id'),field('author'),field('stars','rating',false,'number'),field('title'),field('content','content',true),field('date'))
    case 'compare':return parser('regions',field('code'),field('rating'),field('count'),field('price'),field('version'))
    case 'ranking':return parser('rankings',field('title'),field('rank'))
    case 'gallery':return parser('screens',field('image','$',true))
    case 'video':return parser('$',field('video',t.field||'video',true))
    case 'author':return parser('$',field('author'),field('description'))
    case 'trend':case 'revenue':return parser('$',field('value',t.field||'metric'))
    default:return parser('$',field('title'),field('author'),field('description'),field('version'),field('category'))
  }
}

function sampleKey(rule:DiscoveryRule):string {
  if (rule.id !== 'github' && rule.parser) {
    try {
      const id = parseResponse(rule.parser, rule.sample).output[0]?.id
      if (typeof id === 'string' || typeof id === 'number') return String(id)
    } catch { /* Incomplete draft: show the parser error only on validation. */ }
  }
  const paths = rule.id==='github'?['full_name']:['data.id','id','item.id']
  for(const path of paths){const id=readMapped(rule.sample,path);if(typeof id==='string'||typeof id==='number')return String(id)}
  return ''
}
export function discoveryTestVars(rule:DiscoveryRule,item?:DiscoveryItem):Record<string,unknown>{
  const id=item?.id||sampleKey(rule)||'demo'
  const name=String(item?.raw?.full_name||id)
  const [owner,repo]=name.split('/')
  const defaults=paramVariables(discoveryParamDefaults(rule))
  const sampleRecord=isXhsRule(rule)?readMapped(rule.sample,'data.items[0]'):rule.sample
  const detail=item?.raw||(isXhsRule(rule)&&sampleRecord&&typeof sampleRecord==='object'?{...(sampleRecord as Record<string,unknown>),xsec_token:'sample-token',xsec_source:'pc_search'}:sampleRecord)
  return {id,owner,repo:repo||'demo',country:'us',category:'',keyword:'design',sort:'recent',limit:12,page:1,offset:0,cursor:'',account:'demo-brand',detail,slug:'app',
    ...(isXhsRule(rule)?{searchId:'demo-search',refreshType:1}:{}),...defaults,...(item?.country?{country:item.country}:{})}
}
export function exampleDiscoveryUrl(rule:DiscoveryRule):string {
  const vars=discoveryTestVars(rule)
  const template=rule.linkPatterns[0]||rule.path||'/{id}'
  const path=template.replace(/[{]([a-zA-Z0-9_]+)[}]/g,(_,k:string)=>encodeURIComponent(String(vars[k]??'demo')))
  return path.startsWith('/')?'https://'+rule.domain+path:path
}
export function visibleDiscoveryTab(t:DiscoveryTab,item:DiscoveryItem):boolean {
  if(!t.enabled)return false
  if(!t.when)return true
  try {
    const extra = Object.fromEntries((item.extra ?? []).map(field => [field.key, field.value]))
    const value=readMapped({...item.raw,...item,...extra},t.when)
    return Array.isArray(value)?value.length>0:value!==undefined&&value!==null&&value!==''&&value!==false
  } catch { return false }
}
export function discoverySample(rule:DiscoveryRule,section:Scope,index=0,item?:DiscoveryItem):unknown {
  if(section==='base')return rule.sample
  const block=rule[section][index]
  if(block?.parser?.sample!==undefined)return block.parser.sample
  const example={id:'sample-1',title:'示例内容',description:'仅用于验证字段',author:'示例作者',category:'Productivity',metric:0,version:'1.0',lang:'TypeScript'}
  const data=item?{...example,...item.raw,...item}:example
  if(section==='categories')return {items:[data]}
  if(section==='charts'){
    if(rule.id==='github')return {items:[rule.sample]}
    if(isXhsRule(rule))return rule.sample
    if(isAppStoreRule(rule))return appStore.charts[0].parser.sample
    return {items:[data]}
  }
  const review={id:'r1',rating:4,author:'Alex',title:'Example',content:'Great experience',date:'2026-01-02'}
  switch(rule.tabs[index]?.kind){
    case 'issues':return [{id:101,number:1,title:'Example issue',comments:0,labels:[{name:'bug'}],created_at:'2026-01-04'},{id:102,number:2,title:'Example PR',pull_request:{},comments:1}]
    case 'release':return [{tag_name:'v1.0',body:'First release',published_at:'2026-01-02'}]
    case 'readme':return {content:'IyBIZWxsbyBXb3JsZAo=',encoding:'base64',description:'Example'}
    case 'reviews':return {reviews:[review]}
    case 'comments':return {comments:[review]}
    case 'versions':return {versions:[{version:'1.0.0',releaseDate:'2026-01-02',releaseNotes:'First release'}]}
    case 'gallery':return {screens:['https://example.org/cover.jpg']}
    case 'video':return {video:'https://example.org/example.mp4'}
    case 'compare':return {regions:[{code:'us',rating:4.8,count:32,price:'Free',version:'1.0'}]}
    case 'ranking':return {rankings:[{title:'Top Free',rank:1}]}
    default:return data
  }
}

export function testDiscoveryRule(input:DiscoveryRule,url:string){
  const rule=normalizeRule(input)
  const vars=matchLink(rule,url.trim())
  if(!vars)throw new Error('链接域名或路径与站点规则不符')
  const parsed=parseResponse(defaultDiscoveryParser('base',rule),rule.sample)
  if(parsed.output.length!==1)throw new Error('基础信息应匹配一条记录')
  const fields=parsed.output[0]
  if(!String(fields.title??'').trim())throw new Error('标题未匹配')
  const key=sampleKey(rule)||String(fields.id??'')
  if(key&&(rule.id==='github'?key.toLowerCase()!==vars.id.toLowerCase():key!==vars.id))throw new Error('链接对象与示例响应不一致')
  const context={...discoveryTestVars(rule),...vars,...paramVariables(resolveDiscoveryParams(rule,undefined,undefined,vars))}
  const plan=buildRequestPlan(rule.apiDomain,rule.request,context)
  for(const section of ['charts','categories','tabs'] as const){
    rule[section].forEach((block,index)=>{
      if(!block.enabled||!block.parser)return
      try {parseResponse(block.parser,discoverySample(rule,section,index))}
      catch(err){throw new Error(`${block.label}: ${err instanceof Error?err.message:'解析失败'}`)}
    })
  }
  return {rule,fields,vars,url:plan.url}
}
