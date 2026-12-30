import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { IconArrowBackUp, IconCheck, IconDownload, IconFileImport, IconHistory, IconPencil, IconPlus, IconSearch, IconTrash, IconX } from '@tabler/icons-react'
import type { DiscoveryAction, DiscoveryMutate, DiscoveryRule, DiscoveryRuleFocus, DiscoveryState } from '../../../shared/discovery'
import { hasLocalDiscoveryLinks } from '../../../shared/discovery'
import { discoveryRuleTargets } from '../../../shared/discovery-transfer'
import { getLocale } from '../../i18n'
import { intervalKey, ruleT as t } from '../../messages/discoveryRules'
import { discoveryChartLabel, discoveryName } from '../../messages/discoveryBrowser'
import { Modal } from '../Modal'
import { toast } from '../common/Toast'
import { RowMenu } from '../common/RowMenu'
import { GroupedStatsTable, type GroupedColumn } from '../common/GroupedStatsTable'
import { DrawerShell } from '../common/DrawerShell'
import { useDrawerResize } from '../common/useDrawerResize'
import { useDrawerTabReporter } from '../common/DrawerTabContext'
import { useDrawerOutsideClose } from '../common/useDrawerOutsideClose'
import { DiscoveryIcon } from './DiscoveryIcon'
import { BatchExport, BatchPreview, downloadRules, reviewRules, ruleConflict, transferError, type RulePreview } from './RuleBatch'
import './rules.css'

// Drops can arrive before the manager has loaded the current list for conflict checks.
export type RuleImport = boolean | File[]

interface RuleManagerProps {
  state: DiscoveryState
  mutate: DiscoveryMutate
  onEdit: (rule: DiscoveryRule, focus?: DiscoveryRuleFocus) => void
  onNew: () => void
  importing: RuleImport
  onImportChange: (open: boolean) => void
}

function ruleDetails(rule: DiscoveryRule) {
  return <dl>
    <dt>{t('id')}</dt><dd><code>{rule.id}</code></dd>
    <dt>{t('version')}</dt><dd>{rule.version}</dd>
    <dt>{t('importMode')}</dt><dd>{rule.provider ? t('importProvider', { provider: rule.provider }) : t(rule.browser ? 'importBrowser' : hasLocalDiscoveryLinks(rule) ? 'importLinks' : 'importApi')}</dd>
    <dt>{t('importAuth')}</dt><dd>{t(!rule.auth ? 'importAnonymous' : rule.auth.type === 'browser' ? 'importSession' : rule.auth.type === 'cookie' ? 'importCookie' : 'importToken')}</dd>
    <dt>{t('domain')}</dt><dd><code>{rule.domain}</code></dd>
    <dt>{t('importDomains')}</dt><dd>{discoveryRuleTargets(rule).map(host => <code key={host}>{host}</code>)}</dd>
    {rule.auth?.loginUrl && <><dt>{t('importLogin')}</dt><dd><code>{rule.auth.loginUrl}</code></dd></>}
    <dt>{t('importModules')}</dt><dd>{t('charts')} {rule.charts.length} · {t('pageCategory')} {rule.categories.length} · {t('tabs')} {rule.tabs.length}</dd>
    {!!rule.charts.length && <><dt>{t('chartList')}</dt><dd>{rule.charts.map(row => discoveryChartLabel(rule, row)).join(' · ')}</dd></>}
    <dt>{t('importStatus')}</dt><dd>{t(rule.enabled ? 'on' : 'off')}</dd>
  </dl>
}

function ImportRule({ state, mutate, onEdit, importing, onImportChange }: Omit<RuleManagerProps, 'onNew'>) {
  const input = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const [paste, setPaste] = useState('')
  const [previews, setPreviews] = useState<RulePreview[]>([])
  const [selection, setSelection] = useState<number[]>([])
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const rows = useMemo(() => previews.map(row => {
    const { rule, existing } = row
    if (!rule || row.error) return row
    const local = state.rules.find(r => r.id === rule.id)
    if (local !== existing && JSON.stringify(local) !== JSON.stringify(existing)) return { ...row, error: t('importChanged') }
    return { ...row, error: ruleConflict(rule, state.rules) }
  }), [previews, state.rules])
  const batch = rows.length > 1
  const preview = batch ? undefined : rows[0]
  const rule = preview?.rule
  const existing = preview?.existing
  const selected = selection.filter(i => rows[i]?.rule && !rows[i].error && !rows[i].trialError)
  const replacing = selected.some(i => rows[i].existing)
  const problem = preview?.error || preview?.trialError || error

  function resetPreview() {
    setPreviews([]); setSelection([]); setError('')
  }

  function close() {
    sequence.current++
    setReading(false); setPaste(''); resetPreview(); onImportChange(false)
  }
  async function review(files?: File[]) {
    const ticket = ++sequence.current
    if (files) setPaste('')
    onImportChange(true); resetPreview(); setReading(true)
    try {
      const results = await reviewRules(files ?? paste, state.rules, () => ticket === sequence.current)
      if (ticket !== sequence.current) return
      setPreviews(results)
      setSelection(results.flatMap((row, i) => row.rule && !row.existing && !row.error && !row.trialError ? [i] : []))
    } catch (e) {
      if (ticket === sequence.current) setError(transferError(e))
    } finally {
      if (ticket === sequence.current) setReading(false)
    }
  }
  useLayoutEffect(() => {
    if (Array.isArray(importing) && !saving) void review(importing)
  }, [importing])

  async function confirm() {
    if (saving || reading || (batch ? !selected.length : !rule || preview?.error || preview?.trialError)) return
    const chosen = batch ? rows.filter((_, i) => selected.includes(i)) : [preview!]
    const rules = chosen.map(row => row.rule!)
    const replaceIds = chosen.flatMap(row => row.existing ? [row.existing.id] : [])
    setSaving(true); setError('')
    try {
      await mutate({ type: 'importRules', rules, replaceIds })
      close()
      toast(batch ? t('importedCount', { count: rules.length }) : t('imported', { name: discoveryName(rules[0]) }))
    } catch (e) { setError(transferError(e)) }
    finally { setSaving(false) }
  }
  return <>
    <input type="file" ref={input} hidden multiple accept=".fbs,.json,application/json" onChange={event => {
      const files = Array.from(event.target.files ?? [])
      event.target.value = ''
      if (files.length && !saving) void review(files)
    }} />
    <button type="button" className="dr-btn" onClick={() => onImportChange(true)}><IconFileImport size={16} />{t('import')}</button>
    <Modal open={!!importing} title={t(rule || batch ? 'importPreview' : 'importRule')} width={batch ? 640 : 560} className="dr-import"
      onClose={() => { if (!saving) close() }} closable={!saving} footer={<>
        {(rule || batch) && <button className="dr-btn dr-import-back" disabled={saving} onClick={resetPreview}><IconArrowBackUp size={15} />{t('importBack')}</button>}
        <button className="dr-btn dr-import-cancel" disabled={saving} onClick={close}>{t('cancel')}</button>
        {batch ? <button className="dr-btn primary dr-import-confirm" disabled={saving || !selected.length} onClick={confirm}>
          <IconCheck size={15} />{saving ? t('saving') : replacing ? t('replaceSelected') : t('importSelected', { count: selected.length })}
        </button> : rule ? <>
          <button className="dr-btn dr-import-edit" disabled={saving || !!preview?.error} onClick={() => { close(); onEdit(rule) }}><IconPencil size={15} />{t('review')}</button>
          <button className="dr-btn primary dr-import-confirm" disabled={saving || !!preview?.error || !!preview?.trialError} onClick={confirm}>
            <IconCheck size={15} />{t(saving ? 'saving' : existing ? 'importReplace' : 'importConfirm')}
          </button>
        </> : <button className="dr-btn primary dr-import-review" disabled={reading || !paste.trim()} onClick={() => void review()}>{t('importPreviewAction')}</button>}
      </>}>
      {batch ? <BatchPreview rows={rows} selected={selected} saving={saving} details={ruleDetails}
        onSelect={indices => { setSelection(indices); setError('') }} /> : rule ? <div className="dr-import-preview" aria-busy={saving}>
        <div className="dr-bar"><DiscoveryIcon source={rule.id} rule={{ ...rule, iconPreview: undefined }} size={24} /><strong>{discoveryName(rule)}</strong>
          <span className="dr-count">{t(rule.type)}</span></div>
        {ruleDetails(rule)}
        {!preview?.error && <div className={existing ? 'dr-import-overwrite' : 'dr-success'}>{existing
          ? t('importOverwrite', { name: discoveryName(existing), version: existing.version }) : t('importNew')}</div>}
      </div> : <>
        <button type="button" className="dr-btn dr-import-file" disabled={reading} onClick={() => input.current?.click()}>
          <IconFileImport size={20} /><span>{t(reading ? 'readingRule' : 'importFile')}</span>
        </button>
        <label className="dr-import-label">{t('importPaste')}
          <textarea className="dr-import-paste" autoFocus autoComplete="off" spellCheck={false} value={paste} disabled={reading}
            onChange={event => { resetPreview(); setPaste(event.currentTarget.value) }} />
        </label>
      </>}
      {problem && <div role="alert" className="dr-error">{problem}</div>}
    </Modal>
  </>
}

export function RuleLogsDrawer({ state, open, onClose }: { state: DiscoveryState; open: boolean; onClose: () => void }) {
  const { width, resizing, startResize } = useDrawerResize({ storageKey: 'fb.discoveryRuleLogsWidth', defaultWidth: 440 })
  useDrawerTabReporter(open ? { label: t('logs'), pushContent: true, close: onClose } : null, width)
  useDrawerOutsideClose(open ? onClose : () => {})
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (!document.querySelector('.overlay, [data-popover], .ins-lightbox')) { event.preventDefault(); onClose() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  const names = new Map(state.rules.map(rule => [rule.id, discoveryName(rule)]))
  return <DrawerShell width={width} resizing={resizing} onResizeStart={startResize} className="dr-logs-drawer">
    <header className="dr-logs-head">
      <h2><IconHistory size={18} />{t('logs')}<span className="dr-count">{state.logs.length}</span></h2>
      <button type="button" className="dr-icon" title={t('close')} aria-label={t('close')} onClick={onClose}><IconX size={16} /></button>
    </header>
    <div className="dr-logs-body">
      {!state.logs.length && <div className="dr-empty">{t('noLogs')}</div>}
      {state.logs.map((log, i) => <div key={i} className="dr-log">
        {log.ok ? <IconCheck className="dr-success" size={16} /> : <IconX className="dr-error" size={16} />}
        <b>{names.get(log.source) ?? log.source}</b>
        <span>{log.status}</span><time>{new Date(log.at).toLocaleString(getLocale())}</time>
      </div>)}
    </div>
  </DrawerShell>
}

export function RuleManager({ state, mutate, onEdit, onNew, importing, onImportChange }: RuleManagerProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'on' | 'off'>('all')
  const [logsOpen, setLogsOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const visible = state.rules.filter(r =>
    (filter === 'all' || r.enabled === (filter === 'on')) &&
    `${r.name} ${r.nameEn ?? ''} ${r.domain} ${r.id} ${r.apiDomain}`.toLowerCase().includes(query.trim().toLowerCase()))

  async function update(action: DiscoveryAction) {
    setError('')
    setBusy(true)
    try { await mutate(action) }
    catch (e) { setError(e instanceof Error ? e.message : t('failed')) }
    finally { setBusy(false) }
  }

  function exportRule(rule: DiscoveryRule) {
    setError('')
    try { downloadRules([rule]) } catch (e) { setError(transferError(e)) }
  }

  const columns: GroupedColumn[] = [
    { key: 'source', label: t('sourceName'), width: 'minmax(168px, 2.2fr)', align: 'left' },
    { key: 'enabled', label: t('enabled'), width: 'minmax(108px, 1fr)', align: 'left' },
    { key: 'version', label: t('version'), width: '74px', align: 'left' },
    { key: 'interval', label: t('interval'), width: '88px', align: 'left' },
    { key: 'actions', label: t('actions'), width: '140px', align: 'right' },
  ]

  return <main className="dr-manager">
    <header className="dr-bar">
      <h1>{t('manage')}<span className="dr-count">{state.rules.length}</span></h1>
      <button className="dr-btn" onClick={() => setLogsOpen(true)}><IconHistory size={16} />{t('logs')}</button>
      <ImportRule {...{ state, mutate, onEdit, importing, onImportChange }} />
      <BatchExport rules={state.rules} />
      <button className="dr-btn primary" onClick={onNew}><IconPlus size={16} />{t('addRule')}</button>
    </header>
    <div className="dr-bar dr-toolbar">
      <div className="task-tabs">
        {(['all', 'on', 'off'] as const).map(key => <button key={key} className={key === filter ? 'active' : ''}
          aria-pressed={key === filter} onClick={() => setFilter(key)}>{t(key)}</button>)}
      </div>
      <label className="dr-search"><IconSearch size={16} />
        <input type="search" aria-label={t('search')} placeholder={t('search')} value={query} onChange={e => setQuery(e.target.value)} />
      </label>
    </div>
    {error && <div role="alert" className="dr-error">{error}</div>}
    <div className="dr-scroll">
      {visible.length ? <GroupedStatsTable
        className="dr-rules-table dash-code-repos"
        columns={columns}
        separatorsBefore={['enabled', 'actions']}
        rows={visible.map(rule => ({
          key: rule.id,
          className: 'dr-rule-row',
          cells: {
            source: <button type="button" className="dr-source hname" onClick={() => onEdit(rule)}>
              <DiscoveryIcon source={rule.id} rule={rule} size={26} />
              <span className="dash-code-cell-name"><b>{discoveryName(rule)}</b><span className="dash-code-branch"><em>{rule.domain}</em></span></span>
            </button>,
            enabled: <div className="dr-bar dr-capacity">
              {(['charts', 'tabs'] as const).map(section => <button className="dr-count" key={section} onClick={() => onEdit(rule, { section })}>
                {t(section)} {rule[section].filter(item => item.enabled).length}
              </button>)}
            </div>,
            version: <code>{rule.version}</code>,
            interval: t(intervalKey(rule.interval)),
            actions: <div className="dr-bar dr-controls">
              <button role="switch" className="dr-switch" aria-label={discoveryName(rule)} title={t(rule.enabled ? 'disable' : 'enable', { name: discoveryName(rule) })}
                aria-checked={rule.enabled} disabled={busy} onClick={() => update({ type: 'toggleRule', id: rule.id, enabled: !rule.enabled })} />
              <button className="dr-btn small" onClick={() => onEdit(rule)}>{t('edit')}</button>
              <RowMenu title={t('actions')} items={[
                { label: t('export'), icon: <IconDownload size={15} />, onSelect: () => exportRule(rule) },
                { label: t('rollback'), icon: <IconArrowBackUp size={15} />, confirmLabel: t('rollbackConfirm'),
                  disabled: busy || !state.rollbackIds.includes(rule.id), onSelect: () => update({ type: 'rollbackRule', id: rule.id }) },
                { label: t('removeRule'), icon: <IconTrash size={15} />, confirmLabel: t('confirmRemove'), danger: true,
                  separatorBefore: true, disabled: busy, onSelect: () => update({ type: 'removeRule', id: rule.id }) },
              ]} />
            </div>,
          },
        }))}
        ariaLabel={t('manage')}
      /> : <div className="dr-empty">{t('noMatches')}
        {(query || filter !== 'all') && <button className="dr-btn" onClick={() => { setFilter('all'); setQuery('') }}>{t('clear')}</button>}
      </div>}
    </div>
    <RuleLogsDrawer state={state} open={logsOpen} onClose={() => setLogsOpen(false)} />
  </main>
}
