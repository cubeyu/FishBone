import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DiscoveryAccountInput, DiscoveryAccountState, DiscoveryAction, DiscoveryItem, DiscoveryLoginInput, DiscoveryParamValues, DiscoveryQuery, DiscoveryState, DiscoveryView } from '../../../shared/discovery'
import { isAppStoreRule, isGooglePlayRule } from '../../../shared/discovery'
import { discoveryParamDefaults } from '../../../shared/discovery-params'
import { clearSavedAppsCountryPreference, savedAppsCountryParam, savedAppsRuleCountry } from '../collections/saved-apps/store'
import { rememberedParams, saveParamPreferences } from './paramPreferences'
import { isStoreApp, matchesSource, playMarketParams, storeRule } from './sourceIdentity'
import { discoveryT as t } from '../../messages/discovery'
import { toast } from '../common/Toast'

const initial: DiscoveryState = { rules: [], items: [], groups: [], events: [], logs: [], rollbackIds: [] }
const initialAccounts: DiscoveryAccountState = { accounts: [], active: {} }
export const describeError = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : t('failed')

function api() {
  const bridge = window.desktopApi?.discovery
  if (!bridge) throw new Error(t('unavailable'))
  return bridge
}

export function useDiscovery(active: boolean) {
  const [state, setState] = useState(initial)
  const [accountState, setAccountState] = useState<DiscoveryAccountState>(initialAccounts)
  const [view, setView] = useState<DiscoveryView>({ kind:'library' })
  const [error, setError] = useState('')
  const source = active && view.kind === 'source' ? state.rules.find(rule => rule.id === view.id && rule.enabled) : undefined
  const showParams = source?.page?.toolbar.includes('params') ?? true
  const scope = source && JSON.stringify([source.id, source.domain, source.apiDomain, source.params, showParams])
  const [selection, setSelection] = useState<{ scope: string; values: DiscoveryParamValues }>()
  const initialParams = useMemo(() => source ? { ...discoveryParamDefaults(source),
    ...(showParams ? rememberedParams(source) : {}) } : {}, [source, showParams])
  const paramValues = selection && selection.scope === scope ? selection.values : initialParams
  useEffect(() => { if (selection && selection.scope !== scope) setSelection(undefined) }, [selection, scope])
  function selectParam(name: string, value: string | string[]) {
    const values = { ...paramValues, [name]: value }
    if (source && scope) {
      saveParamPreferences(source, name, value)
      setSelection({ scope, values })
    }
    return values
  }
  const generation = useRef(0)
  const current = useRef(active)
  current.current = active
  const reload = useCallback(async () => {
    const sequence = ++generation.current
    try {
      const [next, nextAccounts] = await Promise.all([api().state(), api().accounts()])
      if (sequence !== generation.current) return
      setState(next); setAccountState(nextAccounts); setError('')
    } catch (e) { if (sequence === generation.current) setError(describeError(e)) }
  }, [])

  useEffect(() => {
    if (!active) return
    void reload()
    let timer = 0
    const changed = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => void reload(), 125)
    }
    const off = window.desktopApi?.discovery?.onChanged(changed)
    const offApple = window.desktopApi?.savedApps?.onChanged(changed)
    return () => { ++generation.current; clearTimeout(timer); off?.(); offApple?.() }
  }, [active, reload])

  const mutate = useCallback(async (action:DiscoveryAction) => {
    const sequence = ++generation.current
    try {
      const next = await api().mutate(action)
      const changedIds = action.type === 'importRules' ? action.rules.map(rule => rule.id)
        : action.type === 'saveRule' ? [action.rule.id]
        : action.type === 'rollbackRule' || action.type === 'removeRule' ? [action.id] : []
      for (const id of changedIds) {
        const rule = next.rules.find(r => r.id === id)
        if (rule) {
          saveParamPreferences(rule)
          if (isAppStoreRule(rule) && !savedAppsCountryParam(rule)?.persist) clearSavedAppsCountryPreference(rule.id)
        }
      }
      if (sequence === generation.current) setState(next)
    } catch (e) { toast(describeError(e)); throw e }
  }, [])
  const saveAccount = useCallback(async (input: DiscoveryAccountInput) => {
    const next = await api().saveAccount(input)
    setAccountState(next)
    return next
  }, [])
  const loginAccount = useCallback(async (input: DiscoveryLoginInput) => {
    const next = await api().loginAccount(input)
    if (next) setAccountState(next)
    return next
  }, [])
  const removeAccount = useCallback(async (id: string) => {
    const next = await api().removeAccount(id)
    setAccountState(next)
    return next
  }, [])
  const selectAccount = useCallback(async (channel: string, id: string | null) => {
    const next = await api().selectAccount(channel, id)
    setAccountState(next)
    return next
  }, [])
  const query = useCallback(async (request:DiscoveryQuery) => {
    const rule = state.rules.find(r => r.id === request.source)
    let params = request.params
    if (!params && rule?.params?.length) {
      const visible = rule.page?.toolbar.includes('params') ?? true
      params = rule.id === source?.id ? paramValues : visible ? rememberedParams(rule) : {}
      if (visible && isAppStoreRule(rule) && savedAppsCountryParam(rule)) params = { ...params, country: savedAppsRuleCountry(rule) }
    }
    try { return await api().query({ ...request, params }) }
    catch (e) { throw new Error(describeError(e)) }
  }, [state.rules, source, paramValues])

  async function refreshItem(item: DiscoveryItem) {
    const itemRule = state.rules.find(rule => rule.id === item.src)
    if ((item.linkOnly && !isGooglePlayRule(itemRule)) || item.snapshot) throw new Error(t('skipped'))
    if (item.appleSavedId) {
      const rule = storeRule(state.rules, isAppStoreRule(source) ? source?.id : item.src)
      const params = rule && rule.page?.toolbar.includes('params') ? (source?.id === rule.id ? paramValues : rememberedParams(rule)) : undefined
      const detail = await window.desktopApi?.savedApps.refresh(item.appleSavedId, undefined, rule?.id, params)
      if (!detail || detail.syncError) throw new Error(detail?.syncError || t('failed'))
      await reload(); return
    }
    const result = await query({ source:item.src, kind:'lookup', url:item.url, force:true, params: playMarketParams(itemRule, item) })
    const next = result.items.find(x => x.uid === item.uid)
    if (!next || next.linkOnly || next.snapshot) throw new Error(t('incorrectItem'))
    const existing = await api().state()
    if (!existing.items.some(x => x.uid === item.uid)) return
    await mutate({type:'save', item:next})
  }
  async function refresh(item?: DiscoveryItem) {
    if (item) {
      try { await refreshItem(item) } catch (e) { toast(describeError(e)); throw e }
      return
    }
    const enabled = new Set(state.rules.filter(r => r.enabled).map(r => r.id))
    const ids = view.kind === 'group' ? view.id : null
    const store = storeRule(state.rules)
    const list = state.items.filter(x => x.subscribed && !x.linkOnly && !x.snapshot && x.raw?.guest !== true
      && (enabled.has(x.src) || (store && isStoreApp(x))) && (!ids || x.groupIds?.includes(ids))
      && (view.kind !== 'source' || (source && matchesSource(x, source))))
    if (!list.length) { await reload(); toast(t('empty')); return }
    let count = 0
    for (const x of list) {
      if (!current.current) return
      try { await refreshItem(x); count++ } catch { /* Report one batch summary. */ }
    }
    toast(t(count===list.length?'refreshSuccess':'refreshSome', {count,errors:list.length-count}))
  }
  return {view,setView,state,error,mutate,query,refresh,reload,paramValues,selectParam,accountState,saveAccount,loginAccount,removeAccount,selectAccount}
}
