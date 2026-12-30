import { useEffect, useRef, useState } from 'react'
import { IconChevronRight, IconFileImport, IconPlus } from '@tabler/icons-react'
import type { DiscoveryBrowserProps, DiscoveryItem, DiscoveryRule, DiscoveryRuleFocus, DiscoveryView } from '../../../shared/discovery'
import { isAppStoreRule, isGooglePlayRule } from '../../../shared/discovery'
import { isDiscoveryPreset, newDiscoveryRule } from '../../../shared/discovery-presets'
import { discoveryT as t } from '../../messages/discovery'
import { discoveryName } from '../../messages/discoveryBrowser'
import { useLocale } from '../../use-locale'
import { toast } from '../common/Toast'
import { Modal } from '../Modal'
import { ImportAppModal } from '../collections/saved-apps/ImportAppModal'
import { clearSavedAppsCountryPreference, openAllSaved, openRankings, savedAppsCountryParam, savedAppsRuleCountry } from '../collections/saved-apps/store'
import { DiscoverySidebar } from './DiscoverySidebar'
import { DiscoveryBrowser } from './DiscoveryBrowser'
import { DiscoveryDrawer } from './DiscoveryDrawer'
import { DiscoveryIcon } from './DiscoveryIcon'
import { AppleDiscoveryDrawer } from './AppleWorkspace'
import { AddDiscovery } from './AddDiscovery'
import { RuleEditor } from './RuleEditor'
import { RuleManager, type RuleImport } from './RuleManager'
import { useDiscovery } from './state'
import { AccountControl } from './AccountControl'
import { isAlbumItem, isStoreApp, storeRule } from './sourceIdentity'
import './discovery.css'

type Editing = {rule: DiscoveryRule; focus?: DiscoveryRuleFocus; creating: boolean}
type Popup = 'new' | 'add' | 'apple' | null

/** The rail and body live in separate slots of the desktop shell. */
export function useDiscoveryWorkspace(active:boolean) {
  useLocale()
  const { state, view, setView, error, query, mutate, refresh, reload, paramValues, selectParam, accountState, saveAccount, loginAccount, removeAccount, selectAccount } = useDiscovery(active)
  const [detail,setDetail] = useState<DiscoveryItem | null>(null)
  const previewAccount = useRef('')
  const accountVersionOf = (source: string) => {
    const id = accountState.active[source]
    return `${source}:${id ?? ''}:${accountState.accounts.find(account => account.id === id)?.updatedAt ?? ''}`
  }
  const detailAccount = detail ? accountVersionOf(detail.src) : ''
  useEffect(() => {
    if (detail?.snapshot && previewAccount.current !== detailAccount && !state.items.some(item => item.uid === detail.uid)) setDetail(null)
  }, [detail, detailAccount, state.items])
  const [popup,setPopup] = useState<Popup>(null)
  const [editing,setEditing] = useState<Editing | null>(null)
  const [importing,setImporting] = useState<RuleImport>(false)
  const [appleItems,setAppleItems] = useState<Awaited<ReturnType<NonNullable<Window['desktopApi']>['savedApps']['list']>>>([])
  const selectedRule=view.kind==='source'?state.rules.find(rule=>rule.id===view.id):undefined
  const appleRule=storeRule(state.rules,selectedRule?.id)
  const countryParam=savedAppsCountryParam(appleRule)
  const pendingStore = useRef(false)
  useEffect(()=>{
    if (!active || !state.rules.length) return
    if (pendingStore.current || (isAppStoreRule(selectedRule) && !selectedRule?.enabled)) {
      pendingStore.current = false
      setView(appleRule ? {kind:'source', id:appleRule.id} : {kind:'library'})
    }
    for (const rule of state.rules) {
      if (isAppStoreRule(rule) && !savedAppsCountryParam(rule)?.persist) clearSavedAppsCountryPreference(rule.id)
    }
  },[active,state.rules,selectedRule,appleRule,setView])
  useEffect(() => {
    if(!active){setDetail(null);setPopup(null);setEditing(null);setImporting(false)}
  }, [active])
  function onView(next:DiscoveryView) {
    if(next.kind==='source'&&isAppStoreRule(state.rules.find(rule=>rule.id===next.id)))openRankings()
    setPopup(null); setEditing(null); setDetail(null); setImporting(false); setView(next)
  }
  function openApple(){
    const store = storeRule(state.rules)
    pendingStore.current = !state.rules.length
    onView(store ? {kind:'source',id:store.id} : {kind:'library'})
    openAllSaved()
  }
  function openRuleImport(files?: File[]) {
    pendingStore.current = false
    onView({ kind: 'rules' })
    setImporting(files ?? true)
  }
  if(!active)return {sidebar:null,content:null,openApple,openRuleImport}
  const onNewRule = () => setPopup('new')
  const onRule = (rule:DiscoveryRule,focus?:DiscoveryRuleFocus) => {
    setPopup(null)
    setEditing({rule,focus,creating:!state.rules.some(x=>x.id===rule.id)})
  }
  const onOpen = (item:DiscoveryItem) => {
    // 收藏专辑不是笔记：点击专辑卡片直接打开小红书专辑页，避免把它送进笔记详情接口。
    if(isAlbumItem(item)&&item.url){
      void window.desktopApi.app.openUrl(item.url).catch(()=>toast(t('failed')))
      return
    }
    previewAccount.current = accountVersionOf(item.src)
    setPopup(null);setDetail(item)
    if(state.events.some(event=>event.uid===item.uid&&!event.read))void mutate({type:'read',uid:item.uid}).catch(()=>{})
  }
  const onSave = async (rule:DiscoveryRule) => {
    if(editing?.creating&&state.rules.some(r=>r.id===rule.id))throw new Error(t('duplicate'))
    if(!editing?.creating&&rule.id!==editing?.rule.id)throw new Error(t('duplicate'))
    await mutate({type:'saveRule',rule})
    setEditing(null);toast(t('changed'))
    if(editing?.creating && view.kind !== 'rules')onView(rule.enabled?{kind:'source',id:rule.id}:{kind:'rules'})
  }
  const onApple = async () => {
    try {
      if(!appleRule?.enabled){toast(t('disabled'));return}
      const items=await window.desktopApi?.savedApps.list()
      setAppleItems(items??[]);setPopup('apple')
    } catch {toast(t('failed'))}
  }
  const currentRule=state.rules.find(r=>r.id===detail?.src)
  const sourceRule=selectedRule?.enabled?selectedRule:undefined
  const sourceAccounts=sourceRule?accountState.accounts.filter(account=>account.channel===sourceRule.id):[]
  const activeAccountId=sourceRule?(accountState.active[sourceRule.id]??null):null
  const accountVersion=sourceRule?accountVersionOf(sourceRule.id):`${view.kind}:${view.id??''}`
  const accountActive=!!sourceRule?.auth&&sourceAccounts.some(account=>account.id===activeAccountId&&account.status==='active')
  const accountControl=sourceRule?.auth?<AccountControl rule={sourceRule} accounts={sourceAccounts} activeId={activeAccountId} onSelect={selectAccount} onSave={saveAccount} onLogin={loginAccount} onRemove={removeAccount}/>:undefined
  const item=detail&&(isStoreApp(detail)||isGooglePlayRule(currentRule)?detail:state.items.find(x=>x.uid===detail.uid)??detail)
  const browserProps:DiscoveryBrowserProps={state,view,onView,query,mutate,onOpen,onAdd:()=>setPopup('add'),onRule,onRefresh:refresh}
  const close=()=>setDetail(null)
  const sidebar=<DiscoverySidebar {...{state,view,onView,onNewRule,mutate}} />
  const appleParams = isAppStoreRule(sourceRule) ? paramValues : undefined
  const content=<div className="discovery-root">
    {error?<div role="alert" className="discovery-loading">{error}<button className="db-btn" onClick={()=>void reload()}>{t('retry')}</button></div>
      : !state.rules.length?<div className="discovery-loading">{t('load')}</div>
      : view.kind==='rules'?<RuleManager state={state} mutate={mutate} onEdit={onRule} onNew={onNewRule} importing={importing} onImportChange={setImporting}/>
      : <DiscoveryBrowser {...browserProps} paramValues={paramValues} selectParam={selectParam} accountControl={accountControl} accountVersion={accountVersion} accountActive={accountActive}/>}
    {item && (isStoreApp(item)?<AppleDiscoveryDrawer key={item.uid} {...{item,state,mutate,query,onRule}} paramValues={item.src === sourceRule?.id ? appleParams : undefined} onClose={close}/>
      : <DiscoveryDrawer key={item.uid} rule={currentRule??{...newDiscoveryRule(),id:item.src,enabled:false,name:item.src}} {...{item,state,mutate,query,onRule}} onRefresh={refresh} onClose={close}/>)}
    {popup==='new'&&<Modal open title={t('new')} width={460} onClose={()=>setPopup(null)}>
      <div className="discovery-templates">
        <button className="discovery-blank" onClick={()=>{const blank=newDiscoveryRule();let n=1;while(state.rules.some(r=>r.id===blank.id))blank.id=`custom-${n++}`;onRule(blank)}}><IconPlus size={17}/><span className="discovery-template-label">{t('create')}</span><IconChevronRight size={16}/></button>
        <button onClick={()=>openRuleImport()}><IconFileImport size={17}/><span className="discovery-template-label">{t('importRule')}</span><IconChevronRight size={16}/></button>
        <small>{t('builtin')}</small>
        {state.rules.filter(isDiscoveryPreset).map(r=><button key={r.id} onClick={()=>onRule(r)}><DiscoveryIcon source={r.id} rule={r}/><span className="discovery-template-label">{discoveryName(r)}</span><IconChevronRight size={16}/></button>)}
      </div>
    </Modal>}
    {popup==='add'&&<AddDiscovery {...{state,query,mutate,onOpen}} accountState={accountState} saveAccount={saveAccount} loginAccount={loginAccount} removeAccount={removeAccount} selectAccount={selectAccount} sourceId={view.kind==='source'?view.id:undefined} onClose={()=>setPopup(null)} onApple={()=>void onApple()}/>}
    {popup==='apple'&&<ImportAppModal defaultCountry={countryParam?savedAppsRuleCountry(appleRule):'us'} countryParam={countryParam}
      rule={appleRule} query={query} params={appleParams}
      saved={appleItems} onClose={()=>setPopup(null)} onImported={reload} onViewSaved={()=>onView({kind:'library'})}/>}
    {editing&&<RuleEditor {...editing} rules={state.rules} items={state.items} onClose={()=>setEditing(null)} onSave={onSave}/>}
  </div>
  return {sidebar,content,openApple,openRuleImport}
}
