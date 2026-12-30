import { useState } from 'react'
import { IconChevronDown, IconDownload, IconFileAlert } from '@tabler/icons-react'
import type { DiscoveryRule } from '../../../shared/discovery'
import {
  DiscoveryTransferError, discoveryBatchCount, discoveryBatchLimit, discoveryRuleConflict,
  exportDiscoveryRules, importDiscoveryRules, trialDiscoveryRule,
} from '../../../shared/discovery-transfer'
import { discoveryName } from '../../messages/discoveryBrowser'
import { ruleT as t } from '../../messages/discoveryRules'
import { Modal } from '../Modal'
import { DiscoveryIcon } from './DiscoveryIcon'

export function transferError(error: unknown) {
  if (error instanceof DiscoveryTransferError) return t(error.code)
  if (error instanceof DOMException) return t('fileUnreadable')
  return error instanceof Error ? error.message : t('failed')
}

export function downloadRules(rules: DiscoveryRule[]) {
  const blob = new Blob([exportDiscoveryRules(rules)], { type: 'application/octet-stream' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = rules.length === 1 ? `${rules[0].id}.fbs` : 'fishbone-sources.fbs'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export interface RulePreview {
  label: string
  rule?: DiscoveryRule
  existing?: DiscoveryRule
  error?: string
  trialError?: string
}

export function ruleConflict(rule: DiscoveryRule, rules: DiscoveryRule[]) {
  const conflict = discoveryRuleConflict(rule, rules)
  if (conflict) return t(conflict.code, { id: conflict.existing.id, domain: conflict.existing.domain })
}

/** Read in picker order. Keep the first valid definition; never silently replace it with a duplicate. */
export async function reviewRules(input: File[] | string, rules: DiscoveryRule[], current: () => boolean) {
  const files = typeof input === 'string' ? [input] : input
  if (files.length > discoveryBatchCount) throw new DiscoveryTransferError('tooManyRules')
  if (Array.isArray(input) && input.reduce((sum, file) => sum + file.size, 0) > discoveryBatchLimit) {
    throw new DiscoveryTransferError('batchTooLarge')
  }
  const rows: RulePreview[] = []
  const accepted: DiscoveryRule[] = []
  for (const file of files) {
    const name = typeof file === 'string' ? 'FBS' : file.name
    let entries: (DiscoveryRule | Error)[]
    try {
      if (typeof file !== 'string' && !/\.(fbs|json)$/i.test(name)) throw Error(t('dropInvalid'))
      const data = typeof file === 'string' ? file : await file.arrayBuffer()
      if (!current()) return []
      entries = importDiscoveryRules(data, rules)
    } catch (e) {
      if (!current()) return []
      entries = [e instanceof Error ? e : Error(t('fileUnreadable'))]
    }
    if (rows.length + entries.length > discoveryBatchCount) throw new DiscoveryTransferError('tooManyRules')
    for (const [index, rule] of entries.entries()) {
      const label = entries.length === 1 ? name : `${name} · ${index + 1}`
      if (rule instanceof Error) {
        rows.push({ label, error: transferError(rule) })
        continue
      }
      const existing = rules.find(r => r.id === rule.id)
      const error = accepted.some(r => r.id === rule.id) ? t('batchRepeated', { id: rule.id })
        : ruleConflict(rule, rules) || ruleConflict(rule, accepted)
      let trialError: string | undefined
      if (!error) {
        try { trialDiscoveryRule(rule); accepted.push(rule) }
        catch (e) { trialError = transferError(e) }
      }
      rows.push({ label, rule, existing, error, trialError })
    }
  }
  return rows
}

function Selection({ count, total, disabled, onChange }: {
  count: number; total: number; disabled?: boolean; onChange: (checked: boolean) => void
}) {
  return <label className="dr-batch-all">
    <input type="checkbox" checked={total > 0 && count === total} disabled={disabled || !total}
      ref={node => { if (node) node.indeterminate = count > 0 && count < total }}
      onChange={event => onChange(event.target.checked)} />
    {t('selectAll')}<span aria-live="polite">{t('batchSelected', { count, total })}</span>
  </label>
}

export function BatchExport({ rules }: { rules: DiscoveryRule[] }) {
  const [selected, setSelected] = useState<Set<string> | null>(null)
  const [error, setError] = useState('')
  const chosen = rules.filter(rule => selected?.has(rule.id))
  function select(ids: string[] | null) {
    setError('')
    setSelected(ids && new Set(ids))
  }
  function save() {
    try { downloadRules(chosen); select(null) }
    catch (e) { setError(transferError(e)) }
  }
  return <>
    <button type="button" className="dr-btn dr-batch-export" disabled={!rules.length} onClick={() => select([])}>
      <IconDownload size={16} />{t('batchExport')}
    </button>
    {selected && <Modal open title={t('batchExportTitle')} width={560} className="dr-export" onClose={() => select(null)}
      footer={<>
        <button className="dr-btn" onClick={() => select(null)}>{t('cancel')}</button>
        <button className="dr-btn primary dr-export-confirm" disabled={!chosen.length} onClick={save}>
          <IconDownload size={16} />{t('exportSelected', { count: chosen.length })}
        </button>
      </>}>
      <Selection count={chosen.length} total={rules.length} onChange={all => select(all ? rules.map(r => r.id) : [])} />
      <div className="dr-batch-list">
        {rules.map(rule => <label key={rule.id} className="dr-batch-row" data-id={rule.id}>
          <input type="checkbox" checked={selected.has(rule.id)} onChange={event => select(event.target.checked
            ? [...selected, rule.id] : [...selected].filter(id => id !== rule.id))} />
          <DiscoveryIcon source={rule.id} rule={rule} size={26} />
          <span className="dr-batch-info"><b>{discoveryName(rule)}</b><small>{rule.id} · {rule.domain}</small></span>
          <span className="dr-batch-meta">{rule.version} · {t(rule.enabled ? 'on' : 'off')}</span>
        </label>)}
      </div>
      {error && <div className="dr-error" role="alert">{error}</div>}
    </Modal>}
  </>
}

export function BatchPreview({ rows, selected, onSelect, saving, details }: {
  rows: RulePreview[]; selected: number[]; onSelect: (indices: number[]) => void; saving: boolean
  details: (rule: DiscoveryRule) => React.ReactNode
}) {
  const [expanded, setExpanded] = useState<number>()
  const valid = rows.flatMap((row, i) => row.rule && !row.error && !row.trialError ? [i] : [])
  const newRows = valid.filter(i => !rows[i].existing)
  const replacements = selected.filter(i => rows[i].existing).length
  return <div className="dr-import-preview dr-batch-preview" aria-busy={saving}>
    <div className="dr-bar dr-batch-head">
      <Selection count={selected.length} total={valid.length} disabled={saving} onChange={all => onSelect(all ? valid : [])} />
      {replacements > 0 && <span className="dr-import-overwrite" aria-live="polite">{t('batchReplace', { count: replacements })}</span>}
      {newRows.length < valid.length && <button className="dr-btn small" disabled={saving} onClick={() => onSelect(newRows)}>{t('onlyNew')}</button>}
    </div>
    <div className="dr-batch-list">
      {rows.map(({ rule, label, existing, error, trialError }, i) => {
        const problem = error || trialError
        const name = rule ? discoveryName(rule) : label
        const show = expanded === i
        return <div className="dr-batch-entry" key={i} data-id={rule?.id}>
          <div className="dr-bar">
            <label className="dr-batch-row">
              <input type="checkbox" checked={selected.includes(i)} disabled={saving || !!problem || !rule}
                onChange={event => onSelect(event.target.checked ? [...selected, i] : selected.filter(id => id !== i))} />
              {rule ? <DiscoveryIcon source={rule.id} rule={rule} size={26} /> : <IconFileAlert size={26} className="dr-error" />}
              <span className="dr-batch-info"><b>{name}</b>
                {rule && <small>{rule.domain} · {rule.version} · {label}</small>}
              </span>
              <span className={problem ? 'dr-error' : existing ? 'dr-import-overwrite' : 'dr-success'}>
                {t(problem ? 'batchBlocked' : existing ? 'batchExisting' : 'batchNew')}
              </span>
            </label>
            {rule && <button className="dr-icon" title={t('batchDetails', { name })} aria-label={t('batchDetails', { name })}
              aria-expanded={show} onClick={() => setExpanded(show ? undefined : i)}><IconChevronDown size={16} /></button>}
          </div>
          {problem && <div role="alert" className="dr-error dr-batch-problem">{problem}</div>}
          {show && rule && <div className="dr-batch-detail">
            {existing && <div className="dr-import-overwrite">{t('importOverwrite', { name: discoveryName(existing), version: existing.version })}</div>}
            {details(rule)}
          </div>}
        </div>
      })}
    </div>
  </div>
}
