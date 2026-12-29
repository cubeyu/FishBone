import { useEffect, useRef, useState } from 'react'
import { IconArrowBackUp, IconCheck, IconDownload, IconFileImport, IconHistory, IconPencil, IconPlus, IconSearch, IconTrash, IconX } from '@tabler/icons-react'
import type { DiscoveryAction, DiscoveryMutate, DiscoveryRule, DiscoveryRuleFocus, DiscoveryState } from '../../../shared/discovery'
import { hasLocalDiscoveryLinks } from '../../../shared/discovery'
import {
  DiscoveryTransferError, discoveryRuleConflict, discoveryRuleTargets, discoveryTransferLimit,
  exportDiscoveryRule, importDiscoveryRule, trialDiscoveryRule,
} from '../../../shared/discovery-transfer'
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
import './rules.css'

interface RuleManagerProps {
  state: DiscoveryState
  mutate: DiscoveryMutate
  onEdit: (rule: DiscoveryRule, focus?: DiscoveryRuleFocus) => void
  onNew: () => void
  importing: boolean
  onImportChange: (open: boolean) => void
}

const reason = (error: unknown) => error instanceof DiscoveryTransferError ? t(error.code) : error instanceof Error ? error.message : t('failed')

function download(rule: DiscoveryRule) {
  const blob = new Blob([exportDiscoveryRule(rule)], { type: 'application/octet-stream' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = `${rule.id}.fbs`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

type Preview = { rule: DiscoveryRule; existing?: DiscoveryRule; trialError?: string }

function ImportRule({ state, mutate, onEdit, importing, onImportChange }: Omit<RuleManagerProps, 'onNew'>) {
  const input = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)
  const [paste, setPaste] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const rule = preview?.rule
  const existing = preview?.existing
  const conflict = rule && discoveryRuleConflict(rule, state.rules)
  const changed = rule && JSON.stringify(existing) !== JSON.stringify(state.rules.find(r => r.id === rule.id))
  const blocked = conflict ? t(conflict.code, { id: conflict.existing.id, domain: conflict.existing.domain }) : changed ? t('importChanged') : ''

  function close() {
    sequence.current++
    setReading(false); setPaste(''); setPreview(undefined); setError(''); onImportChange(false)
  }
  async function review(file?: File) {
    const ticket = ++sequence.current
    onImportChange(true); setError(''); setPreview(undefined); setReading(true)
    try {
      if (file && file.size > discoveryTransferLimit) throw new DiscoveryTransferError('tooLarge')
      const data = file ? await file.arrayBuffer() : paste
      if (ticket !== sequence.current) return
      const rule = importDiscoveryRule(data, state.rules)
      let trialError: string | undefined
      try { trialDiscoveryRule(rule) } catch (e) { trialError = reason(e) }
      setPreview({ rule, existing: state.rules.find(r => r.id === rule.id), trialError })
    } catch (e) {
      if (ticket === sequence.current) setError(reason(e))
    } finally {
      if (ticket === sequence.current) setReading(false)
    }
  }
  async function confirm() {
    if (!rule || saving || blocked || preview?.trialError) return
    setSaving(true); setError('')
    try {
      await mutate({ type: 'saveRule', rule })
      close(); toast(t('imported', { name: discoveryName(rule) }))
    } catch (e) { setError(reason(e)) }
    finally { setSaving(false) }
  }
  const problem = blocked || preview?.trialError || error
  return <>
    <input type="file" ref={input} hidden accept=".fbs,.json,application/json" onChange={event => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (file && !saving) { setPaste(''); void review(file) }
    }} />
    <button type="button" className="dr-btn" onClick={() => onImportChange(true)}><IconFileImport size={16} />{t('import')}</button>
    <Modal open={importing} title={t(rule ? 'importPreview' : 'importRule')} width={560} className="dr-import"
      onClose={() => { if (!saving) close() }} closable={!saving} footer={<>
        {rule && <button className="dr-btn dr-import-back" disabled={saving} onClick={() => { setPreview(undefined); setError('') }}><IconArrowBackUp size={15} />{t('importBack')}</button>}
        <button className="dr-btn dr-import-cancel" disabled={saving} onClick={close}>{t('cancel')}</button>
        {rule ? <>
          <button className="dr-btn dr-import-edit" disabled={saving || !!blocked} onClick={() => { close(); onEdit(rule) }}><IconPencil size={15} />{t('review')}</button>
          <button className="dr-btn primary dr-import-confirm" disabled={saving || !!blocked || !!preview?.trialError} onClick={confirm}>
            <IconCheck size={15} />{t(saving ? 'saving' : existing ? 'importReplace' : 'importConfirm')}
          </button>
        </> : <button className="dr-btn primary dr-import-review" disabled={reading || !paste.trim()} onClick={() => void review()}>{t('importPreviewAction')}</button>}
      </>}>
      {rule ? <div className="dr-import-preview">
        <div className="dr-bar"><DiscoveryIcon source={rule.id} rule={{ ...rule, iconPreview: undefined }} size={24} /><strong>{discoveryName(rule)}</strong>
          <span className="dr-count">{t(rule.type)}</span></div>
        <dl>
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
        {!blocked && <div className={existing ? 'dr-import-overwrite' : 'dr-success'}>{existing
          ? t('importOverwrite', { name: discoveryName(existing), version: existing.version }) : t('importNew')}</div>}
      </div> : <>
        <button className="dr-btn dr-import-file" disabled={reading} onClick={() => input.current?.click()}><IconFileImport size={16} />{t('importFile')}</button>
        <label className="dr-import-label">{t('importPaste')}
          <textarea className="dr-import-paste" autoFocus autoComplete="off" spellCheck={false} value={paste} disabled={reading}
            onChange={event => { setError(''); setPaste(event.currentTarget.value) }} />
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
    try { download(rule) } catch (e) { setError(reason(e)) }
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
