import { useState } from 'react'
import { IconBrandAppstore, IconCheck, IconChevronRight, IconLink, IconPlus, IconSearch } from '@tabler/icons-react'
import type { DiscoveryAccountInput, DiscoveryAccountState, DiscoveryItem, DiscoveryLoginInput, DiscoveryMutate, DiscoveryQuery, DiscoveryQueryFn, DiscoveryState } from '../../../shared/discovery'
import { hasLocalDiscoveryLinks, isGooglePlayRule } from '../../../shared/discovery'
import { matchLink } from '../../../shared/discovery-engine'
import { discoveryBrowserT as browserT, discoveryName } from '../../messages/discoveryBrowser'
import { discoveryDetailT as t } from '../../messages/discoveryDetail'
import { useLocale } from '../../use-locale'
import { Modal } from '../Modal'
import { Select } from '../common/Select'
import { toast } from '../common/Toast'
import { DiscoveryIcon } from './DiscoveryIcon'
import { AccountControl } from './AccountControl'
import { DiscoveryPages } from './DiscoveryDrawer'
import { isStoreApp } from './sourceIdentity'
import './detail.css'

interface AddProps {
  state: DiscoveryState; query: DiscoveryQueryFn; mutate: DiscoveryMutate; sourceId?: string
  accountState: DiscoveryAccountState
  saveAccount: (input: DiscoveryAccountInput) => Promise<unknown>
  loginAccount: (input: DiscoveryLoginInput) => Promise<DiscoveryAccountState | null>
  removeAccount: (id: string) => Promise<unknown>
  selectAccount: (channel: string, id: string | null) => Promise<unknown>
  onClose: () => void; onOpen: (item: DiscoveryItem) => void; onApple: () => void
}

export function AddDiscovery({ state, query, mutate, sourceId, accountState, saveAccount, loginAccount, removeAccount, selectAccount, onClose, onOpen, onApple }: AddProps) {
  useLocale()
  const [search, setSearch] = useState(false)
  const [input, setInput] = useState('')
  const [selected, setSelected] = useState(sourceId)
  const [submitted, setSubmitted] = useState<DiscoveryQuery>()
  const [saving, setSaving] = useState('')
  const enabled = state.rules.filter(rule => rule.enabled)
  const searchable = enabled.filter(rule => rule.searchRequest?.path && !hasLocalDiscoveryLinks(rule))
  const value = input.trim()
  const url = value.includes('://') ? value : `https://${value}`
  const legacy = !search && /^\d{5,20}$/.test(value)
  const matches = search || !value || legacy ? [] : enabled.flatMap(rule => {
    const params = matchLink(rule, url)
    return params ? [{ rule, params }] : []
  })
  const match = matches.find(m => m.rule.id === selected) ?? matches[0]
  const options = search ? searchable : matches.map(m => m.rule)
  const target = search ? searchable.find(rule => rule.id === selected) ?? searchable[0] : match?.rule
  const sourceRule = sourceId ? state.rules.find(rule => rule.id === sourceId) : undefined
  const accountRule = target ?? sourceRule
  const accountRuleAccounts = accountRule ? accountState.accounts.filter(account => account.channel === accountRule.id) : []
  const accountRuleActive = accountRule ? accountState.active[accountRule.id] ?? null : null
  const saved = new Map(state.items.map(item => [item.uid, item]))
  const savedApps = new Map(state.items.filter(isStoreApp).map(item => [item.id, item]))

  function update(value: string) {
    setSubmitted(undefined)
    setInput(value)
  }

  function submit() {
    if (legacy) { onApple(); return }
    if (!value || !target || submitted) return
    setSubmitted(search ? { source: target.id, kind: 'search', keyword: value } : { source: target.id, kind: 'lookup', url })
  }

  async function save(item: DiscoveryItem) {
    setSaving(item.uid)
    try {
      await mutate({ type: 'save', item })
      toast(t('savedItem', { title: item.title }))
    } catch { /* The mutation owner reports errors. Leave the result available for retry. */ }
    finally { setSaving('') }
  }

  return <Modal open title={t('add')} className="dd-add" width={590} fixedHeight={502} onClose={onClose}
    footer={<>
      <button className="dd-tool" onClick={onApple}><IconBrandAppstore size={16} />{t('apple')}</button>
      <span className="dd-grow" />
      <button className="btn-ghost" onClick={onClose}>{t('done')}</button>
    </>}>
    <div className="dd-tabs">
      <button aria-pressed={!search} onClick={() => { if (search) { setSearch(false); update('') } }}><IconLink size={15} />{t('link')}</button>
      <button aria-pressed={search} onClick={() => { if (!search) { setSearch(true); update('') } }}><IconSearch size={15} />{t('search')}</button>
    </div>
    <form className="dd-line" onSubmit={event => { event.preventDefault(); submit() }}>
      {(search || matches.length > 1) && options.length > 0 && <Select title={t('choose')} value={target?.id ?? ''} align="left"
        menuClassName="project-modal-menu"
        options={options.map(rule => ({ value: rule.id, label: discoveryName(rule) }))}
        onChange={id => { setSelected(id); setSubmitted(undefined) }} />}
      <input className="dd-input dd-grow" key={String(search)} autoFocus autoComplete="off" spellCheck={false} value={input}
        aria-label={t(search ? 'keywordHint' : 'linkHint')} placeholder={t(search ? 'keywordHint' : 'linkHint')}
        onChange={event => update(event.target.value)} />
      {!submitted && <button type="submit" className="btn-primary" disabled={!value || (!target && !legacy)}>
        {legacy ? t('add') : t(search ? 'find' : 'lookup')}
      </button>}
    </form>
    {accountRule?.auth && <section className="dd-add-account-config" aria-label={browserT('accountConfig')}>
      <div className="dd-add-account-config-head">
        <strong>{browserT('accountConfig')}</strong>
        <span className="dd-meta">{browserT('accountConfigHint')}</span>
      </div>
      <AccountControl key={`${accountRule.id}:${accountRule.domain}:${accountRule.auth.type}`} rule={accountRule} accounts={accountRuleAccounts} activeId={accountRuleActive}
        onSelect={selectAccount} onSave={saveAccount} onLogin={loginAccount} onRemove={removeAccount} />
    </section>}
    {!search && !value && <div className="dd-formats">
      <div className="dd-meta">{t(enabled.length ? 'formats' : 'noSites')}</div>
      {enabled.map(rule => <div key={rule.id} className="dd-line dd-format">
        <DiscoveryIcon source={rule.id} rule={rule} /><strong>{discoveryName(rule)}</strong>
        <div className="dd-grow">{rule.linkPatterns.map(pattern => <code key={pattern}>
          {pattern.startsWith('/') ? rule.domain : ''}{pattern}
        </code>)}</div>
      </div>)}
    </div>}
    {search && !searchable.length && <p className="dd-meta">{t('noSearch')}</p>}
    {!search && value && !legacy && (match ? <div className="dd-line dd-match">
      <DiscoveryIcon source={match.rule.id} rule={match.rule} /><strong>{discoveryName(match.rule)}</strong>
      <span className="dd-meta">{match.params.id}</span>
    </div> : <p className="dd-alert" role="alert">{t('mismatch')}</p>)}
    {submitted && submitted.source === target?.id && <DiscoveryPages request={submitted} query={query}>
      {({ items }) => <>
        <div className="dd-meta">{items.length ? t('matches', { count: items.length }) : t('noResults')}</div>
        {items.map(item => {
          const existing = isStoreApp(item) ? savedApps.get(item.id) : saved.get(item.uid)
          // The canonical saved ID must not replace the source/country of the query.
          const open = () => onOpen(isStoreApp(item) ? { ...item, appleSavedId: existing?.appleSavedId ?? item.appleSavedId }
            : isGooglePlayRule(target) ? item : existing ?? item)
          return <div className="dd-line dd-choice" key={item.uid}>
            <button className="dd-line dd-grow" title={t('preview')} onClick={open}>
              <DiscoveryIcon source={item.src} item={item} rule={target} size={36} />
              <span className="dd-grow"><strong>{item.title}</strong>
                <span className="dd-meta">{[item.author, item.lang, item.metric, item.linkOnly && t('linkOnly')].filter(Boolean).join(' · ')}</span>
              </span><IconChevronRight size={15} />
            </button>
            {existing || item.appleSavedId ? <button className="dd-tool" onClick={open}><IconCheck size={14} />{t('saved')}</button>
              : <button className="btn-primary" disabled={!!saving} onClick={() => void save(item)}><IconPlus size={14} />{t('save')}</button>}
          </div>
        })}
      </>}
    </DiscoveryPages>}
  </Modal>
}
