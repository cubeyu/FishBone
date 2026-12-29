import { useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IconArrowBackUp, IconBraces,
  IconCheck, IconCircleCheckFilled, IconLayoutList, IconPlayerPlay, IconPlus, IconTrash,
} from '@tabler/icons-react'
import type {
  DiscoveryCategory, DiscoveryChart, DiscoveryField, DiscoveryItem, DiscoveryMode,
  DiscoveryParser, DiscoveryRequest, DiscoveryRule, DiscoveryRuleFocus, DiscoveryTab, DiscoveryTabKind,
} from '../../../shared/discovery'
import { buildRequestPlan, matchLink, normalizeRule, parseResponse, readMapped } from '../../../shared/discovery-engine'
import { cleanDiscoveryIcon, RULE_ICON_BYTES } from '../../../shared/discovery-icon'
import { syncParamFilterBlocks } from '../../../shared/discovery-filters'
import { DiscoveryTransferError, discoveryRuleConflict, importDiscoveryRule, trialDiscoveryRule } from '../../../shared/discovery-transfer'
import {
  defaultDiscoveryParser, discoveryPresets, discoverySample, discoveryTestVars, exampleDiscoveryUrl,
} from '../../../shared/discovery-presets'
import { fieldLabel, intervalKey, intervals, ruleT as t } from '../../messages/discoveryRules'
import { discoveryChartLabel, discoveryName } from '../../messages/discoveryBrowser'
import { shellT } from '../../messages/shell'
import { Select } from '../common/Select'
import { Modal } from '../Modal'
import { DiscoveryIcon } from './DiscoveryIcon'
import { FieldParserInline } from './FieldParserInline'
import { JsonCodeEditor } from './JsonCodeEditor'
import { RequestEditor } from './RequestEditor'
import { OrderButtons, RulePageEditor } from './RulePageEditor'
import { RuleParamsEditor } from './RuleParamsEditor'
import { RuleAuthEditor } from './RuleAuthEditor'
import { ruleSamples } from './sourceIdentity'
import './rules.css'

interface RuleEditorProps {
  rule: DiscoveryRule
  rules: DiscoveryRule[]
  creating: boolean
  focus?: DiscoveryRuleFocus
  items: DiscoveryItem[]
  onClose: () => void
  onSave: (rule: DiscoveryRule) => Promise<void>
}

type Section = NonNullable<DiscoveryRuleFocus['section']> | 'page'
type Layout = Exclude<Section, 'base' | 'list' | 'page'>
type Row = DiscoveryChart | DiscoveryCategory | DiscoveryTab
type Trial = ReturnType<typeof trialDiscoveryRule>

const layoutText = {
  charts: { title: 'chartList', add: 'addChart', label: 'newChart', settings: 'chartSettings' },
  categories: { title: 'filterList', add: 'addFilter', label: 'newFilter', settings: 'filterSettings' },
  tabs: { title: 'tabList', add: 'addTab', label: 'newTab', settings: 'tabSettings' },
} as const
const modes: DiscoveryMode[] = ['source', 'free', 'paid', 'rating', 'count', 'metric', 'recent', 'name']
const kinds: DiscoveryTabKind[] = [
  'overview', 'compare', 'ranking', 'reviews', 'versions', 'revenue', 'readme', 'release', 'issues',
  'body', 'article', 'comments', 'author', 'gallery', 'video', 'trend', 'text', 'fields', 'json',
]
const pretty = (value: unknown) => JSON.stringify(value, null, 2)
const reason = (e: unknown) => e instanceof DiscoveryTransferError ? t(e.code) : e instanceof SyntaxError ? t('badJson') : e instanceof Error ? e.message : t('failed')
const fieldName = (f: DiscoveryField) => f.label || fieldLabel(f.key)

function newRow(section: Layout, rows: Row[]): Row {
  let n = 1
  while (rows.some(row => row.label === t(layoutText[section].label, { n }))) n++
  const block = { label: t(layoutText[section].label, { n }), enabled: true }
  if (section === 'charts') return { ...block, mode: 'source', path: '/list?limit={limit}', limit: 100 }
  if (section === 'categories') return { ...block, kind: 'filter', field: 'category', value: '', param: '' }
  return { ...block, kind: 'text', field: 'description', path: '' }
}

function requestFor(row: Row): DiscoveryRequest {
  return { method: 'GET', ...row.request, path: 'path' in row ? row.path : row.request?.path ?? '' }
}

function variables(rule: DiscoveryRule, row?: Row, item?: DiscoveryItem) {
  const vars = discoveryTestVars(rule, item)
  return { ...vars,
    limit: row?.request?.pagination?.size ?? (row && 'limit' in row ? row.limit : vars.limit),
    category: row && 'param' in row ? row.param || row.value : vars.category,
  }
}

function Results({ parser, values }: { parser: DiscoveryParser; values: Record<string, unknown> }) {
  return <div className="dr-results">
    {parser.fields.map(f => {
      const v = values[f.key]
      if (v == null || v === '') return null
      const label = typeof v === 'object' ? JSON.stringify(v) : String(v)
      return <div key={f.key}><span>{fieldName(f)}</span><span title={label}>{label}</span></div>
    })}
  </div>
}

function previewRows(rule: DiscoveryRule, row: Row, parser: DiscoveryParser, sample: unknown, vars: Record<string, unknown>) {
  const scope = 'param' in row ? rule.charts[0] : row
  const request = scope ? requestFor(scope) : rule.request
  const plan = request.path ? buildRequestPlan(scope?.apiDomain || rule.apiDomain, request, vars) : null
  const { output } = parseResponse(parser, parser.sample ?? sample)
  if ('param' in row) {
    const needle = row.value.trim().toLowerCase()
    return { plan, output: output.filter(r => String(r.match ?? '').toLowerCase().includes(needle)) }
  }
  if (!('mode' in row)) return { plan, output }
  const { mode, limit } = row
  if (mode === 'name') output.sort((a, b) => String(a.title).localeCompare(String(b.title)))
  if (mode === 'recent') output.sort((a, b) => String(b.updatedAt ?? b.date).localeCompare(String(a.updatedAt ?? a.date)))
  if (mode === 'free' || mode === 'paid') {
    return { plan, output: output.filter(r => r.price == null || (Number(r.price) > 0) === (mode === 'paid')).slice(0, limit) }
  }
  if (mode === 'metric' || mode === 'count' || mode === 'rating') output.sort((a, b) => Number(b[mode]) - Number(a[mode]))
  return { plan, output: output.slice(0, limit) }
}

function Preview({ rule, section, row, sample, parser, items, item, vars, onSelect, onPick }: {
  rule: DiscoveryRule; section: Layout; row: Row; sample: unknown; parser: DiscoveryParser
  vars: Record<string, unknown>
  items: DiscoveryItem[]; item?: DiscoveryItem; onSelect: (uid: string) => void; onPick?: (index: number) => void
}) {
  const shown = (block: Row) => {
    if (!('when' in block) || !block.when) return true
    try {
      const data = item ? { ...item.raw, ...item } : rule.parser ? parseResponse(rule.parser, rule.sample).output[0] : rule.sample
      const value = readMapped(data, block.when) ?? readMapped(sample, block.when)
      return Array.isArray(value) ? value.length > 0 : value != null && value !== false && value !== ''
    } catch { return false }
  }
  let content: ReactNode
  if (!shown(row)) content = <small>{t('hidden')}</small>
  else {
    try {
      const { plan, output } = previewRows(rule, row, parser, sample, vars)
      content = <>
        {plan && <code className="dr-plan">{plan.method} {plan.url}</code>}
        {!output.length && <small>{t('noRows')}</small>}
        {output.slice(0, 3).map((values, i) => <Results key={i} values={values} parser={parser} />)}
      </>
    } catch (e) { content = <div className="dr-error">{reason(e)}</div> }
  }
  return <div className="dr-preview">
    <div className="dr-bar dr-spread">
      <strong>{t(section === 'tabs' ? 'tabPreview' : 'listPreview')}</strong>
      {section === 'tabs' && items.length ? <Select aria-label={t('tabPreview')} value={item?.uid ?? ''}
        options={[{ value: '', label: t('offline') }, ...items.map(x => ({ value: x.uid, label: x.title }))]}
        onChange={onSelect} menuWidth={160} align="left" menuClassName="project-modal-menu" /> : <span className="dr-count">{t('offline')}</span>}
    </div>
    <div className="dr-chips" role={onPick ? 'tablist' : undefined}>
      {rule[section].map((r, i) => ({ r, i })).filter(({ r }) => shown(r)).map(({ r, i }) => onPick
        ? <button key={i} type="button" role="tab" aria-selected={r === row} className={r === row ? 'selected' : ''} onClick={() => onPick(i)}>{('mode' in r ? discoveryChartLabel(rule, r) : r.label) || t('untitled')}</button>
        : <span key={i} className={r === row ? 'selected' : ''}>{('mode' in r ? discoveryChartLabel(rule, r) : r.label) || t('untitled')}</span>)}
    </div>
    {content}
  </div>
}

function RowSettings({ row, fields, onChange }: { row: Row; fields: string[]; onChange: (row: Row) => void }) {
  const name = <label>{t('display')}<input value={row.label} maxLength={24} onChange={e => onChange({ ...row, label: e.target.value })} /></label>
  function changeField(field: string) {
    if (!('field' in row)) return
    const key = 'param' in row ? 'match' : 'value'
    const parser = row.parser && { ...row.parser,
      fields: row.parser.fields.map(f => f.key === key ? { ...f, path: field || '$' } : f),
    }
    onChange({ ...row, field, parser })
  }
  return <>
    <datalist id="dr-paths">{fields.map(k => <option key={k} value={k} />)}</datalist>
    {'mode' in row ? <>
      {name}
      <div className="dr-pair">
        <label>{t('mode')}<Select aria-label={t('mode')} value={row.mode}
          options={modes.map(m => ({ value: m, label: t(m === 'name' ? 'nameSort' : m) }))}
          onChange={value => onChange({ ...row, mode: value as DiscoveryMode })} menuWidth={160} align="left" menuClassName="project-modal-menu" /></label>
        <label>{t('limit')}<input type="number" min={1} max={5000} value={row.limit || ''}
          onChange={e => onChange({ ...row, limit: Number(e.target.value) })} /></label>
      </div>
      <label className="dr-check dr-chart-account">
        <input type="checkbox" data-chart-requires-account checked={row.requiresAccount === true}
          onChange={e => onChange({ ...row, requiresAccount: e.target.checked ? true : undefined })} />
        <span>{t('chartRequiresAccount')}</span>
      </label>
      <p className="dr-request-hint">{t('chartRequiresAccountHint')}</p>
    </> : 'param' in row && row.kind === 'list' ? <>
      {name}
      <label>{t('limit')}<input type="number" min={1} max={200} value={row.limit || ''}
        onChange={e => onChange({ ...row, limit: Number(e.target.value) })} /></label>
    </> : 'param' in row ? <>
      {name}
      <div className="dr-pair">
        <label>{t('matchField')}<input list="dr-paths" value={row.field} onChange={e => changeField(e.target.value)} /></label>
        <label>{t('includes')}<input value={row.value} onChange={e => onChange({ ...row, value: e.target.value })} /></label>
      </div>
      <label>{t('param')}<input value={row.param} placeholder={t('matchDefault')} onChange={e => onChange({ ...row, param: e.target.value })} /></label>
    </> : <>
      <div className="dr-pair">{name}
        <label>{t('kind')}<Select aria-label={t('kind')} value={row.kind}
          options={kinds.map(k => ({ value: k, label: t(k === 'json' ? 'rawJson' : k) }))}
          onChange={value => {
            const kind = value as DiscoveryTabKind
            const field = kind === 'text' ? 'description' : kind === 'fields' ? 'data' : ''
            onChange({ ...row, kind, field, parser: undefined })
          }} menuWidth={170} align="left" menuClassName="project-modal-menu" /></label>
      </div>
      <label>{t('dataField')}<input list="dr-paths" value={row.field} onChange={e => changeField(e.target.value)} /></label>
      <label>{t('when')}<input list="dr-paths" placeholder={t('always')} value={row.when ?? ''}
        onChange={e => onChange({ ...row, when: e.target.value })} /></label>
    </>}
  </>
}

export function RuleEditor({ rule, rules, creating, focus, items, onClose, onSave }: RuleEditorProps) {
  // The signed media URL belongs only to the installed source, never the portable JSON.
  const [draft, setDraft] = useState<DiscoveryRule>(() => ({ ...rule, iconPreview: undefined }))
  const [section, setSection] = useState<Section>(focus?.section ?? 'base')
  const [indices, setIndices] = useState<Partial<Record<Section, number>>>({ [section]: focus?.index ?? 0 })
  const [trial, setTrial] = useState<Trial | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [previewId, setPreviewId] = useState('')
  const [iconDragOver, setIconDragOver] = useState(false)
  const iconRead = useRef(0)
  const iconInput = useMemo(() => {
    try { return { icon: cleanDiscoveryIcon(draft.icon), invalid: false } }
    catch { return { icon: undefined, invalid: true } }
  }, [draft.icon])
  const iconRule = { ...draft, icon: iconInput.icon,
    iconPreview: draft.id === rule.id && draft.icon === rule.icon ? rule.iconPreview : undefined }
  const [requestKind, setRequestKind] = useState<'base' | 'search'>('base')
  const [rightTab, setRightTab] = useState<'info' | 'verify' | 'result'>('info')
  const [pageTab, setPageTab] = useState<'filters' | 'list'>('filters')
  const [sampleText, setSampleText] = useState(() => pretty(rule.sample))
  const [customLink, setCustomLink] = useState<string>()
  const link = customLink ?? exampleDiscoveryUrl(draft)
  const paramNames = draft.params?.map(p => p.name).filter(Boolean)
  const [json, setJson] = useState<string | null>(null)
  const isBlock = section === 'charts' || section === 'categories' || section === 'tabs'
  const rows: Row[] = isBlock ? draft[section] : []
  const index = Math.max(0, Math.min(indices[section] ?? 0, rows.length - 1))
  const row = rows[index]
  const parser = !isBlock ? draft.parser ?? defaultDiscoveryParser('base', draft)
    : row?.parser ?? (row && defaultDiscoveryParser(section, draft, index))
  const samples = useMemo(() => ruleSamples(draft, items), [items, draft.id, draft.provider])
  const previewItem = section === 'tabs' ? samples.find(i => i.uid === previewId) : undefined
  const sample = useMemo(() => {
    if (!isBlock) return draft.sample
    if (!row) return null
    // Pass the default fixture separately so re-applying a custom sample does not discard it.
    const source = row.parser?.sample === undefined ? draft : { ...draft,
      [section]: rows.map((r, i) => i === index ? { ...r, parser: undefined } : r),
    }
    return discoverySample(source, section, index, previewItem)
  }, [draft, section, row, index, previewItem])

  function dirty() {
    setTrial(null)
    setError('')
  }
  function update(patch: Partial<DiscoveryRule>) {
    dirty()
    const next = { ...draft, ...patch }
    if ('params' in patch && next.page) next.page = syncParamFilterBlocks(next, next.page)
    setDraft(next)
  }
  function select(i: number) {
    setIndices({ ...indices, [section]: i })
  }
  function writeRows(target: Layout, next: Row[], pick = 0, base: DiscoveryRule = draft) {
    dirty()
    setDraft({ ...base, [target]: next } as DiscoveryRule)
    setIndices(prev => ({ ...prev, [target]: pick }))
  }
  function replaceRows(next: Row[], pick = index) {
    if (!isBlock) return
    writeRows(section, next, pick)
  }
  function chooseRequest(kind: 'base' | 'search') {
    if (json !== null && !exitJson()) return
    setSection('list')
    setRequestKind(kind)
    setRightTab('info')
    setError('')
  }
  function selectBlock(target: Layout, i: number) {
    setSection(target)
    setIndices(prev => ({ ...prev, [target]: i }))
    setRightTab('info')
    setError('')
  }
  function chooseBlock(target: Layout, i: number) {
    if (json !== null && !exitJson()) return
    selectBlock(target, i)
  }
  function addBlock(target: Layout, chartLabel?: string) {
    const base = json !== null ? exitJson() : draft
    if (!base) return
    const list = base[target] as Row[]
    if (list.length >= 60) return
    const next = newRow(target, list)
    if (base.browser && 'mode' in next) next.path = '/'
    if (target === 'categories' && chartLabel) (next as DiscoveryCategory).chart = chartLabel
    writeRows(target, [...list, next], list.length, base)
    selectBlock(target, list.length)
  }
  function addListCategory(chartLabel: string) {
    const chart = draft.charts.find(c => c.label === chartLabel)
    if (!chart || draft.categories.length >= 60) return
    let n = 1
    while (draft.categories.some(c => c.label === t('newListCategory', { n }))) n++
    const list: DiscoveryCategory = {
      label: t('newListCategory', { n }), enabled: true, kind: 'list', chart: chartLabel,
      field: '', value: '', param: '', limit: chart.limit ?? 100,
      request: structuredClone(requestFor(chart)),
      ...(chart.parser ? { parser: structuredClone(chart.parser) } : {}),
    }
    writeRows('categories', [...draft.categories, list], draft.categories.length)
    chooseBlock('categories', draft.categories.length)
  }
  function resetBlock(target: Layout) {
    const preset = discoveryPresets().find(r => r.id === rule.id) ?? rule
    if (target === 'categories' && row && 'chart' in row) {
      const fresh = (preset.categories ?? []).filter(c => c.chart === row.chart)
      if (fresh.length) {
        const rest = draft.categories.filter(c => c.chart !== row.chart)
        writeRows('categories', [...rest, ...fresh], rest.length)
        chooseBlock('categories', rest.length)
      }
      return
    }
    writeRows(target, preset[target] as Row[], 0)
    chooseBlock(target, 0)
  }
  function removeBlock() {
    if (!row) return
    const next = rows.filter((_, i) => i !== index)
    if (section === 'charts' && 'label' in row) {
      const nextCharts = next as DiscoveryChart[]
      update({ charts: nextCharts, categories: draft.categories.filter(c => c.chart !== row.label) })
      setIndices(prev => ({ ...prev, charts: Math.max(0, Math.min(index, nextCharts.length - 1)) }))
      return
    }
    if (section === 'categories' && 'chart' in row) {
      const same = next.map((r, i) => ({ r, i })).filter(({ r }) => 'chart' in r && r.chart === row.chart)
      const pick = same.find(x => x.i >= index)?.i ?? same[same.length - 1]?.i ?? Math.max(0, index - 1)
      writeRows('categories', next, pick)
      return
    }
    writeRows(section as Layout, next, Math.max(0, Math.min(index, next.length - 1)))
  }
  function setRow(next: Row) {
    if (section === 'charts' && row && 'label' in row && 'label' in next && next.label !== row.label) {
      const nextCharts = rows.map((r, i) => i === index ? next : r) as DiscoveryChart[]
      const nextCategories = draft.categories.map(c => c.chart === row.label ? { ...c, chart: next.label } : c)
      update({ charts: nextCharts, categories: nextCategories })
      return
    }
    replaceRows(rows.map((r, i) => i === index ? next : r))
  }
  function changeCategoryKind(kind: 'filter' | 'list') {
    if (section !== 'categories' || !row || !('chart' in row)) return
    if (kind === 'list') {
      const chart = draft.charts.find(c => c.label === row.chart)
      const parser = row.parser && row.parser.fields.some(f => f.key === 'id') && row.parser.fields.some(f => f.key === 'title') ? row.parser : chart?.parser
      setRow({ ...row, kind: 'list', field: '', value: '', param: '', limit: row.limit ?? chart?.limit ?? 100,
        request: row.request ?? (chart ? requestFor(chart) : undefined), parser })
    } else {
      setRow({ ...row, kind: 'filter', field: 'category', value: '', param: '', parser: undefined, request: undefined, limit: undefined })
    }
  }
  function editSample(value: string) {
    setSampleText(value)
    dirty()
    try {
      const sample = JSON.parse(value)
      const parser = draft.parser && { ...draft.parser, sample: undefined }
      setDraft({ ...draft, sample, parser })
    } catch { /* Keep the last valid fixture while typing. */ }
  }

  function changeIcon(icon?: string) {
    iconRead.current++
    dirty()
    setDraft(current => ({ ...current, icon: icon || undefined, iconPreview: undefined }))
  }
  function pickRuleIcon() {
    const ticket = ++iconRead.current
    window.desktopApi?.dialog.pickImage().then(res => {
      if (!res || ticket !== iconRead.current) return
      if ('error' in res && res.error) { setError(res.error); return }
      if ('dataUrl' in res && res.dataUrl) changeIcon(res.dataUrl)
    }).catch(() => { if (ticket === iconRead.current) setError(shellT('dropImage')) })
  }
  function dropRuleIcon(file?: File) {
    if (!file) return
    const ticket = ++iconRead.current
    if (!file.type.startsWith('image/')) { setError(shellT('dropImage')); return }
    if (file.size > RULE_ICON_BYTES) { setError(shellT('imageTooLarge')); return }
    const reader = new FileReader()
    reader.onload = () => { if (ticket === iconRead.current) changeIcon(String(reader.result)) }
    reader.onerror = () => { if (ticket === iconRead.current) setError(shellT('dropImage')) }
    reader.readAsDataURL(file)
  }

  function candidate() {
    const next = json === null ? normalizeRule({ ...draft, sample: JSON.parse(sampleText) }) : importDiscoveryRule(json, [draft])
    if (!creating && next.id !== rule.id) throw new Error(t('lockedId'))
    return next
  }
  function exitJson(): DiscoveryRule | null {
    if (json === null) return draft
    try {
      const next = json !== pretty(draft) ? candidate() : draft
      if (next !== draft) {
        setDraft(next)
        setSampleText(pretty(next.sample))
      }
      setJson(null)
      setError('')
      return next
    } catch (e) {
      setError(reason(e))
      return null
    }
  }
  function navigate(target: Section | null) {
    try {
      if (target === null && json === null) {
        iconRead.current++
        setJson(pretty({ ...draft, icon: iconInput.invalid ? draft.icon : iconInput.icon, sample: JSON.parse(sampleText) }))
        return
      }
      if (json !== null && !exitJson()) return
      if (target !== null) setSection(target)
      if (target === 'page') setRightTab('info')
      setError('')
    } catch (e) { setError(reason(e)) }
  }

  function buildTrial(): Trial {
    const next = candidate()
    if (creating && rules.some(r => r.id === next.id)) throw new Error(t('duplicate', { id: next.id }))
    const conflict = discoveryRuleConflict(next, rules)
    if (conflict) throw new Error(t(conflict.code, { id: conflict.existing.id, domain: conflict.existing.domain }))
    return trialDiscoveryRule(next, json === null ? customLink : undefined)
  }
  function validate() {
    dirty()
    try {
      setTrial(buildTrial())
      setRightTab('result')
    } catch (e) { setError(reason(e)) }
  }
  const validateOnSave = section === 'base' || section === 'page' || json !== null
  async function save() {
    if (saving) return
    let ready = trial
    if (validateOnSave) {
      dirty()
      try { ready = buildTrial(); setTrial(ready) } catch (e) { setError(reason(e)); return }
    }
    if (!ready) return
    setSaving(true)
    try { await onSave(ready.rule) }
    catch (e) { setError(reason(e)) }
    finally { setSaving(false) }
  }

  function changeParser(next: DiscoveryParser, fixture?: unknown) {
    if (section === 'base' || section === 'list') {
      const map = { ...draft.map }
      for (const f of next.fields) if (Object.hasOwn(map, f.key) || ['title', 'author', 'metric'].includes(f.key)) map[f.key] = f.path
      if (fixture !== undefined) {
        setSampleText(pretty(fixture))
        update({ map, sample: fixture, parser: { ...next, sample: undefined } })
      } else update({ parser: next, map })
    } else {
      if ('param' in row || ('kind' in row && ['fields', 'json', 'text'].includes(row.kind))) {
        const field = next.fields.find(f => f.key === ('param' in row ? 'match' : 'value'))?.path ?? row.field
        setRow({ ...row, parser: next, field })
      } else setRow({ ...row, parser: next })
    }
  }

  function requestVars() {
    const vars = variables(draft, row, previewItem)
    const captures = !previewItem && matchLink(draft, link)
    return { ...vars, ...(captures || {}) }
  }

  function applyRequest(request: DiscoveryRequest) {
    if (section === 'list') update(requestKind === 'search' ? { searchRequest: request } : { request })
    else if (section === 'categories' && row && 'kind' in row && row.kind === 'list') setRow({ ...row, request })
    else if (row && 'path' in row) setRow({ ...row, path: request.path, request })
  }
  const title = <div className="dr-bar dr-title">
    <DiscoveryIcon source={draft.id} rule={iconRule} size={18} /><h3>{t(creating ? 'newRule' : 'editRule')}</h3>
    <span>/</span><span>{discoveryName(draft)}</span>
  </div>
  const footer = <>
    <span role="status" className={error ? 'dr-error' : trial ? 'dr-success' : ''} title={error}>
      {error || t(trial ? 'passed' : 'pending')}
    </span>
    <button className="dr-btn" disabled={saving} onClick={onClose}>{t('cancel')}</button>
    <button className="dr-btn primary" disabled={saving || (!trial && !validateOnSave) || (json === null && iconInput.invalid)} onClick={save}>
      <IconCheck size={15} />{t(saving ? 'saving' : creating ? 'saveRule' : 'save')}
    </button>
  </>

  function baseForm() {
    return <div className="dr-pane dr-stack dr-base-pane">
      <div className="dr-base-head"><strong>{t('baseInfo')}</strong></div>
      <div className="field">
        <label>{t('sourceIcon')}</label>
        <div className="icon-drop-row">
          <div
            className={`icon-drop${iconDragOver ? ' over' : ''}`}
            data-rule-icon-preview
            role="button"
            tabIndex={0}
            aria-label={t('sourceIcon')}
            title={shellT('dropOrClick')}
            onClick={pickRuleIcon}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickRuleIcon() } }}
            onDragOver={e => { e.preventDefault(); setIconDragOver(true) }}
            onDragLeave={() => setIconDragOver(false)}
            onDrop={e => { e.preventDefault(); setIconDragOver(false); dropRuleIcon(e.dataTransfer.files?.[0]) }}
          >
            <DiscoveryIcon source={draft.id} rule={iconRule} size={42} />
          </div>
          <div className="icon-drop-hint dr-icon-fields">
            <div className="dr-bar dr-spread">
              <strong>{shellT('dropOrClick')}</strong>
              {draft.icon && <button type="button" data-rule-icon-remove className="btn-soft" onClick={() => changeIcon()}><IconTrash size={14} />{shellT('removeImage')}</button>}
            </div>
            <input className="dr-icon-input" data-rule-icon-input value={draft.icon ?? ''} spellCheck={false} autoComplete="off"
              aria-label={t('sourceIconInput')} placeholder={t('sourceIconInput')} aria-invalid={iconInput.invalid}
              onChange={event => changeIcon(event.currentTarget.value)} />
            {iconInput.invalid ? <span className="dr-error" role="alert">{t('sourceIconInvalid')}</span>
              : <span>{iconInput.icon?.startsWith('https://') && !iconRule.iconPreview ? t('sourceIconHint') : t('sourceIconFormats')}</span>}
          </div>
        </div>
      </div>
      <div className="form-row form-row-2">
        <div className="field">
          <label>{t('name')}</label>
          <input value={draft.name} maxLength={32} onChange={e => update({ name: e.target.value })} />
        </div>
        <div className="field">
          <label>{t('id')}</label>
          <input disabled={!creating} value={draft.id} maxLength={31} onChange={e => update({ id: e.target.value })} />
        </div>
      </div>
      <div className="form-row form-row-2">
        <div className="field">
          <label>{t('domain')}</label>
          <input value={draft.domain} placeholder="example.org" onChange={e => update({ domain: e.target.value })} />
        </div>
        <div className="field">
          <label>{t('apiDomain')}</label>
          <input value={draft.apiDomain} placeholder="api.example.org" onChange={e => update({ apiDomain: e.target.value })} />
        </div>
      </div>
      <div className="field">
        <label>{t('patterns')}</label>
        <textarea rows={3} className="dr-mono" spellCheck={false} value={draft.linkPatterns.join('\n')}
          placeholder="/item/{id}" onChange={e => {
            const linkPatterns = e.target.value.split('\n')
            update({ linkPatterns, path: linkPatterns[0] })
          }} />
      </div>
      <div className="form-row form-row-2">
        <div className="field">
          <label>{t('type')}</label>
          <div className="task-tabs dr-base-tabs" role="tablist" aria-label={t('type')}>
            {(['app', 'repo', 'note', 'post', 'article'] as const).map(k =>
              <button key={k} type="button" role="tab" aria-selected={draft.type === k} className={draft.type === k ? 'active' : ''} onClick={() => update({ type: k })}>{t(k)}</button>)}
          </div>
        </div>
        <div className="field">
          <label>{t('interval')}</label>
          <div className="task-tabs dr-base-tabs" role="tablist" aria-label={t('interval')}>
            {intervals.map(k =>
              <button key={k} type="button" role="tab" aria-selected={intervalKey(draft.interval) === k} className={intervalKey(draft.interval) === k ? 'active' : ''} onClick={() => update({ interval: k })}>{t(k)}</button>)}
          </div>
        </div>
      </div>
      <RuleParamsEditor params={draft.params ?? []} onChange={params => update({ params })} />
      <RuleAuthEditor key={`${draft.id}:${draft.auth?.type ?? 'none'}`} rule={draft} auth={draft.auth} onChange={auth => update({ auth })} />
    </div>
  }

  function ruleRail(chart: DiscoveryChart) {
    const chartIndex = draft.charts.findIndex(c => c.label === chart.label)
    const cats = draft.categories.map((c, ci) => ({ c, ci })).filter(({ c }) => !c.chart || c.chart === chart.label)
    const mainActive = section === 'charts' && index === chartIndex
    return <aside className="dr-rule-rail" aria-label={t('ruleRail')}>
      <div className="dr-rule-rail-section">
        <div className="dr-rule-rail-head">{t('mainRule')}</div>
        <button className={`dr-rail-main${mainActive ? ' selected' : ''}`} aria-pressed={mainActive} data-kind="chart-main"
          onClick={() => chooseBlock('charts', chartIndex)}><span>{chart.label || t('untitled')}</span></button>
      </div>
      <div className="dr-rule-rail-section" data-rail="categories">
        <div className="dr-rule-rail-head"><span>{t('categoryListTitle')}</span><span className="dr-count">{cats.length}</span></div>
        <p className="dr-rule-rail-hint">{t('categoryListHint')}</p>
        <div className="dr-rule-rail-actions">
          <button className="dr-btn small" disabled={draft.categories.length >= 60} onClick={() => addBlock('categories', chart.label)}><IconPlus size={14} />{t('addFilter')}</button>
          <button className="dr-btn small" disabled={draft.categories.length >= 60} onClick={() => addListCategory(chart.label)}><IconPlus size={14} />{t('addListCategory')}</button>
        </div>
        {cats.length > 0 ? <div className="dr-rule-rail-list">
          {cats.map(({ c, ci }) => {
            const selected = section === 'categories' && index === ci
            return <div key={ci} className={`dr-rail-item${selected ? ' selected' : ''}`} data-category={c.label} data-cat-kind={c.kind === 'list' ? 'list' : 'filter'}>
              <span className={`dr-cat-kind${c.kind === 'list' ? ' is-list' : ''}`}>{t(c.kind === 'list' ? 'kindListShort' : 'kindFilterShort')}</span>
              <button className="dr-rail-name" title={c.label || t('untitled')} aria-pressed={selected} onClick={() => chooseBlock('categories', ci)}>{c.label || t('untitled')}</button>
            </div>
          })}
        </div> : <p className="dr-request-hint">{t('noFilters')}</p>}
      </div>
    </aside>
  }

  function infoPane() {
    if (section === 'charts' || section === 'categories') {
      const chart = section === 'charts' ? row as DiscoveryChart | undefined : row && 'chart' in row ? draft.charts.find(c => c.label === row.chart) : undefined
      if (chart) return <div className="dr-rule-split">
        <div className="dr-rule-content">{infoPaneBody()}</div>
        {ruleRail(chart)}
      </div>
    }
    return infoPaneBody()
  }

  function infoPaneBody() {
    if (section === 'page') return <RulePageEditor rule={draft} onChange={page => update({ page })} />
    if (section === 'list') {
      const search = requestKind === 'search'
      const request = search ? draft.searchRequest ?? { method: 'GET', path: '' } : draft.request
      return <div className="dr-workbench-pane dr-stack dr-requests">
        <div>
          <strong>{t('requestInfo')}</strong>
          <p className="dr-request-hint">{search ? t('searchRequestHint') : t('baseRequestHint')}</p>
        </div>
        <RequestEditor key={`request-${requestKind}`} inline title={search ? t('searchRequest') : t('baseRequest')}
          request={request} domain={row?.apiDomain || draft.apiDomain || draft.domain}
          vars={requestVars()} paramNames={paramNames} onApply={applyRequest} onClose={() => {}} />
        {search && <p className="dr-request-hint">{t('searchParserShared')}</p>}
        {fieldParser}
      </div>
    }
    if (!row) {
      const target = section as Layout
      return <div className="dr-workbench-pane dr-stack">
        <div className="dr-empty"><IconLayoutList size={28} />
          <button className="dr-btn small" onClick={() => addBlock(target)}><IconPlus size={14} />{t(layoutText[target].add)}</button>
        </div>
      </div>
    }
    const labels = layoutText[section as Layout]
    const options = ['category', 'lang', 'title', 'author', 'description', 'version', 'data', 'raw', 'url', 'video']
    const paths = Array.from(new Set([...options, ...Object.keys(draft.map), ...(draft.parser?.fields.map(f => f.key) ?? [])]))
    const categoryKind = section === 'categories' && 'param' in row ? (row.kind === 'list' ? 'list' : 'filter') : undefined
    const categoryChart = categoryKind && 'chart' in row ? draft.charts.find(c => c.label === row.chart) : undefined
    const settingsTitle = categoryKind === 'list' ? t('listSettings') : categoryKind === 'filter' ? t('filterSettings') : t(labels.settings)
    return <div className="dr-workbench-pane dr-stack">
      <div className="dr-bar dr-spread">
        <strong>{categoryKind && 'chart' in row && row.chart ? `${row.chart} · ${settingsTitle}` : settingsTitle}</strong>
        <div className="dr-bar">
          <button className="dr-btn small" onClick={() => resetBlock(section as Layout)}><IconArrowBackUp size={14} />{t('reset')}</button>
          <OrderButtons name={row.label || t('untitled')} items={rows} index={index} onChange={replaceRows} />
          <button className="dr-icon danger" data-action="remove-block" title={t('remove', { name: row.label })} onClick={removeBlock}><IconTrash size={16} /></button>
        </div>
      </div>
      {categoryKind && 'chart' in row && <div className="dr-cat-kind-row">
        <div className="field">
          <label>{t('categoryKind')}</label>
          <Select aria-label={t('categoryKind')} value={categoryKind}
            options={[{ value: 'filter', label: t('categoryKindFilter') }, { value: 'list', label: t('categoryKindList') }]}
            onChange={value => changeCategoryKind(value as 'filter' | 'list')} menuWidth={280} align="left" menuClassName="project-modal-menu" />
        </div>
        <p className="dr-request-hint">{t(categoryKind === 'list' ? 'categoryKindListHint' : 'categoryKindFilterHint', { chart: row.chart || '' })}</p>
      </div>}
      <RowSettings row={row} fields={paths} onChange={setRow} />
      {('path' in row || categoryKind === 'list') && <RequestEditor key={`request-${section}-${index}`} inline title={t('request')}
        request={requestFor(row)} domain={row.apiDomain || categoryChart?.apiDomain || draft.apiDomain || draft.domain}
        vars={requestVars()} paramNames={paramNames} onApply={applyRequest} onClose={() => {}} />}
      {fieldParser}
    </div>
  }

  function verifyPane() {
    return <div className="dr-workbench-pane dr-stack dr-verify-pane">
      <div className="dr-bar dr-spread"><strong>{t('verify')}</strong><span className="dr-count">{t('offline')}</span></div>
      <label>{t('link')}<input spellCheck={false} value={link} onChange={e => { dirty(); setCustomLink(e.target.value) }} /></label>
      <p className="dr-request-hint">{t('verifyHint')}</p>
      {json === null && <label className="dr-verify-response">{t('response')}<textarea spellCheck={false} className="dr-mono" value={sampleText} rows={7} onChange={e => editSample(e.target.value)} /></label>}
      {error && <span className="dr-error">{error}</span>}
    </div>
  }

  function resultPane() {
    return <div className="dr-workbench-pane dr-stack">
      {row && <Preview rule={draft} section={section as Layout} row={row} sample={sample} parser={parser} items={samples} item={previewItem} vars={requestVars()} onSelect={setPreviewId} onPick={i => { setIndices(prev => ({ ...prev, [section]: i })); setError('') }} />}
      {trial && <div className="dr-trial dr-well" aria-live="polite">
        <div className="dr-bar dr-success"><IconCircleCheckFilled size={16} />{t('matched')}</div>
        <code className="dr-plan">{trial.rule.request.method} {trial.url}</code>
        <div className="dr-results">{Object.entries(trial.vars).map(([key, value]) =>
          <div key={key}><span>{`{${key}}`}</span><span>{value}</span></div>)}</div>
        <Results parser={trial.rule.parser ?? defaultDiscoveryParser('base', trial.rule)} values={trial.fields} />
      </div>}
      {!trial && !row && <div className="dr-empty"><IconBraces size={24} />{t('waiting')}</div>}
    </div>
  }

  function sidebar() {
    return <aside className={`dr-workbench-side${json !== null ? ' dr-json-active' : ''}`} aria-label={t('ruleConfig')}>
      <div className="dr-side-group" data-group="base">
        <div className="dr-side-head"><strong>{t('baseGroup')}</strong></div>
        <div className="dr-options dr-side-options">
          <div className={`dr-option${section === 'base' ? ' selected' : ''}`} data-kind="base">
            <button className="dr-pick" aria-pressed={section === 'base'} title={t('base')} onClick={() => navigate('base')}>
              <span>{t('base')}</span>
            </button>
          </div>
          <div className={`dr-option${json !== null ? ' selected' : ''}`} data-kind="json">
            <button className="dr-pick" aria-pressed={json !== null} title="JSON" onClick={() => navigate(null)}>
              <span>JSON</span>
            </button>
          </div>
          <div data-kind="page">
            <button className={`dr-pick dr-rail-main${section === 'page' && json === null ? ' selected' : ''}`}
              aria-pressed={section === 'page' && json === null} title={t('pageLayout')} onClick={() => navigate('page')}>
              <span>{t('pageLayout')}</span>
            </button>
          </div>
        </div>
      </div>
      <div className="dr-side-group" data-group="list">
        <div className="dr-side-head"><strong>{t('listRules')}</strong></div>
        <div className="dr-options dr-side-options">
          {([['base', t('baseRequest'), draft.request.method], ['search', t('searchRequest'), draft.searchRequest?.method ?? 'GET']] as const).map(([kind, label, method]) => {
            const active = section === 'list' && requestKind === kind
            return <div className={`dr-option${active ? ' selected' : ''}`} key={kind} data-request={kind}>
              <button className="dr-pick" aria-pressed={active} title={label} onClick={() => chooseRequest(kind)}>
                <span>{label}</span><small>{method}</small>
              </button>
            </div>
          })}
        </div>
      </div>
      <div className="dr-side-group" data-group="charts">
        <div className="dr-side-head">
          <strong>{t('chartsRulesGroup')}<span className="dr-count">{draft.charts.length}</span></strong>
          <button className="dr-side-add" data-action="add-chart" disabled={draft.charts.length >= 60} title={t('addChart')} aria-label={t('addChart')} onClick={() => addBlock('charts')}><IconPlus size={15} /></button>
        </div>
        <div className="dr-options dr-side-options">
          {draft.charts.map((r, i) => {
            const chartActive = (section === 'charts' && index === i) || (section === 'categories' && row !== undefined && 'chart' in row && row.chart === r.label)
            return <div key={i} className={`dr-option${chartActive ? ' selected' : ''}`} data-kind="chart" data-chart={r.label}>
              <button className="dr-pick" aria-pressed={chartActive} title={r.label || t('untitled')} onClick={() => chooseBlock('charts', i)}>
                <span>{r.label || t('untitled')}</span>
              </button>
            </div>
          })}
        </div>
      </div>
      <div className="dr-side-group" data-group="tabs">
        <div className="dr-side-head">
          <strong>{t('tabsRulesGroup')}<span className="dr-count">{draft.tabs.length}</span></strong>
          <button className="dr-side-add" data-action="add-tab" disabled={draft.tabs.length >= 60} title={t('addTab')} aria-label={t('addTab')} onClick={() => addBlock('tabs')}><IconPlus size={15} /></button>
        </div>
        <div className="dr-options dr-side-options">
          {draft.tabs.map((r, i) => <div key={i} className={`dr-option${section === 'tabs' && index === i ? ' selected' : ''}`} data-kind="tab">
            <button className="dr-pick" aria-pressed={section === 'tabs' && index === i} title={r.label || t('untitled')} onClick={() => chooseBlock('tabs', i)}>
              <span>{r.label || t('untitled')}</span>
            </button>
          </div>)}
        </div>
      </div>
    </aside>
  }

  function ruleConfigView() {
    const pageMode = section === 'page'
    const tabs: Array<[string, string]> = pageMode
      ? [['filters', t('pageFilterLayout')], ['list', t('pageListLayout')]]
      : [['info', t('ruleInfo')], ['verify', t('verify')], ['result', t('testResult')]]
    if (json !== null) {
      return <div className="dr-workbench">
        {sidebar()}
        <div className="dr-workbench-main">
          <div className="dr-workbench-body dr-json-body">
            <div className="dr-json-view">
              <div className="dr-base-head dr-spread"><strong>JSON</strong>
                <button type="button" className="dr-btn small dr-json-validate" disabled={saving} onClick={validate}><IconPlayerPlay size={15} />{t('validateJson')}</button>
              </div>
              <JsonCodeEditor ariaLabel={t('ruleJson')} value={json} onChange={next => { dirty(); setJson(next) }} />
            </div>
          </div>
        </div>
      </div>
    }
    const splitInfo = !pageMode && rightTab === 'info' && (section === 'charts' || (section === 'categories' && row !== undefined && 'chart' in row))
    return <div className="dr-workbench">
      {sidebar()}
      <div className="dr-workbench-main">
        {pageMode && <div className="dr-page-layout-head">
          <strong>{t('pageLayout')}</strong>
        </div>}
        {section !== 'base' && <div className="dr-workbench-topline">
          <div className="dr-workbench-tabs">
            <div className="task-tabs" role="tablist" aria-label={pageMode ? t('pageLayout') : t('ruleConfig')}>
              {pageMode
                ? tabs.map(([key, label]) => <button key={key} role="tab" data-page-tab={key} aria-selected={pageTab === key} className={pageTab === key ? 'active' : ''} onClick={() => setPageTab(key as 'filters' | 'list')}>{label}</button>)
                : tabs.map(([key, label]) => <button key={key} role="tab" aria-selected={rightTab === key} className={rightTab === key ? 'active' : ''} onClick={() => setRightTab(key as 'info' | 'verify' | 'result')}>{label}</button>)}
            </div>
          </div>
          {pageMode
            ? <button type="button" className="dr-btn small" data-action="reset-page" onClick={() => update({ page: undefined })}>
              <IconArrowBackUp size={14} />{t('reset')}
            </button>
            : rightTab === 'info' && <button className="dr-btn test dr-top-test" disabled={saving} onClick={validate}><IconPlayerPlay size={15} />{t('run')}</button>}
        </div>}
        <div className={`dr-workbench-body${splitInfo ? ' dr-rule-split-body' : ''}`} onScroll={e => { if (e.currentTarget.scrollLeft) e.currentTarget.scrollLeft = 0 }}>
          {section === 'base' ? baseForm()
            : pageMode ? <RulePageEditor rule={draft} view={pageTab} onChange={page => update({ page })} />
            : rightTab === 'info' ? infoPane() : rightTab === 'verify' ? verifyPane() : resultPane()}
        </div>
      </div>
    </div>
  }


  const fieldParser = parser ? <div className="dr-inline-field-section">
    <div className="dr-inline-field-head"><strong>{section === 'categories' && row && 'param' in row && row.kind !== 'list' ? t('matchParser') : t('parse')}</strong><span className="dr-count">{parser.fields.length}</span></div>
    <p className="dr-request-hint">{t('parseHint')}</p>
    <FieldParserInline key={`${section}-${index}`} parser={parser} sample={sample} onChange={changeParser} />
  </div> : null

  return <Modal open width={1160} fixedHeight={800} className="dr-editor" title={title} footer={footer} onClose={() => { if (!saving) onClose() }}>
    {ruleConfigView()}
  </Modal>
}
