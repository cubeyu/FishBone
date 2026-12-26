import { useRef } from 'react'
import { IconArrowBackUp, IconArrowDown, IconArrowUp, IconChevronDown, IconGripVertical, IconTrash } from '@tabler/icons-react'
import type { DiscoveryFilterControl, DiscoveryFilterWhen, DiscoveryFilterWidget, DiscoveryPage, DiscoveryPageBlock, DiscoveryPageColumn, DiscoveryPageTool, DiscoveryRule } from '../../../shared/discovery'
import { defaultDiscoveryPage, discoveryPage, discoveryPageFields } from '../../../shared/discovery-page'
import { blockTool, blocksFromToolbar, chartKeyOf, toolbarFromBlocks } from '../../../shared/discovery-filters'
import { fieldLabel, fieldTitles, ruleT as t } from '../../messages/discoveryRules'
import { Select } from '../common/Select'
import { Dropdown, type DropdownItem } from '../common/Dropdown'
import { useBlockRowDrag } from './useBlockRowDrag'
import './rule-page.css'

type Labels = Pick<DiscoveryPageColumn, 'label' | 'labelEn'>
type Update = (patch: Partial<DiscoveryPage>) => void

const toolNames = {
  params: 'paramsTitle', charts: 'chartList', categories: 'pageCategory', search: 'pageSearch', status: 'pageStatus',
  refresh: 'pageRefresh', bulk: 'pageBulk', filter: 'kindFilterShort', sort: 'pageSort', layout: 'pageSwitch',
} as const satisfies Record<DiscoveryPageTool, Parameters<typeof t>[0]>
const filterWidgetNames = {
  view: 'filterWidgetView', category: 'filterWidgetCategory', search: 'filterWidgetSearch', param: 'filterWidgetParam', local: 'filterWidgetLocal',
} as const satisfies Record<DiscoveryFilterWidget, Parameters<typeof t>[0]>
const contextNames = [['list', 'filterSceneList'], ['search', 'filterSceneSearch'], ['tab', 'filterSceneTab']] as const

function toggle<T>(items: T[], item: T) {
  return items.includes(item) ? items.filter(value => value !== item) : [...items, item]
}

export function OrderButtons<T>({ name, items, index, onChange }: {
  name: string; items: T[]; index: number; onChange: (next: T[], index: number) => void
}) {
  function move(to: number) {
    const next = items.slice()
    next.splice(to, 0, ...next.splice(index, 1))
    onChange(next, to)
  }
  return <>
    <button type="button" className="dr-icon" data-move="up" title={t('up', { name })} aria-label={t('up', { name })}
      disabled={index <= 0} onClick={() => move(index - 1)}><IconArrowUp size={14} /></button>
    <button type="button" className="dr-icon" data-move="down" title={t('down', { name })} aria-label={t('down', { name })}
      disabled={index < 0 || index >= items.length - 1} onClick={() => move(index + 1)}><IconArrowDown size={14} /></button>
  </>
}

function Titles({ name, row, hints, disabled, edit }: {
  name: string; row: Labels; hints?: Labels; disabled?: boolean; edit: (patch: Labels) => void
}) {
  return <>
    <input name="label" maxLength={24} aria-label={`${name} ${t('pageTitleZh')}`} disabled={disabled}
      placeholder={hints?.label ?? t('pageTitleZh')} value={row.label ?? ''} onChange={e => edit({ label: e.target.value || undefined })} />
    <input name="labelEn" maxLength={48} aria-label={`${name} ${t('pageTitleEn')}`} disabled={disabled}
      placeholder={hints?.labelEn ?? t('pageTitleEn')} value={row.labelEn ?? ''} onChange={e => edit({ labelEn: e.target.value || undefined })} />
  </>
}

function Columns({ rule, page, effective, update }: {
  rule: DiscoveryRule; page: DiscoveryPage; effective: DiscoveryPage; update: Update
}) {
  const list = useRef<HTMLDivElement>(null)
  const drag = useBlockRowDrag(page.columns, columns => update({ columns }), {
    rowSelector: '[data-column]',
    editorSelector: '.dr-page-columns',
    scrollerSelector: '.dr-workbench-body',
  })
  const used = new Set(page.columns.map(c => c.field))
  const choices = discoveryPageFields(rule).filter(field => !used.has(field)).map(field => {
    const label = fieldLabel(field)
    return { value: field, label: label === field ? field : `${label} · ${field}` }
  })
  function add(field: string) {
    update({ columns: [...page.columns, { field }] })
    requestAnimationFrame(() => list.current?.querySelector<HTMLInputElement>('[data-column]:last-child input')?.focus())
  }
  return <div ref={list} className="dr-page-columns">
    <div className="dr-bar dr-spread">
      <strong>{t('pageColumns')}</strong>
      <div data-action="add-column">
        <Select aria-label={t('pageAddColumn')} value="" placeholder={t('pageAddColumn')} options={choices} onChange={add}
          disabled={!choices.length || used.size >= 16} menuWidth={200} searchable={choices.length > 10} menuClassName="project-modal-menu" />
      </div>
    </div>
    <div className="dr-page-row dr-page-headings">
      <span aria-hidden="true" />
      <span>{t('dataField')}</span><span>{t('pageTitleZh')}</span><span>{t('pageTitleEn')}</span>
      <span aria-hidden="true" />
    </div>
    {page.columns.map((column, i) => {
      const name = fieldLabel(column.field)
      const required = column.field === 'title'
      const title = required ? t('pageKeepTitle') : t('remove', { name })
      return <div key={column.field} data-column={column.field} className="dr-page-row">
        <button type="button" className="dr-block-grip" title={`${t('filterMoveBlock')} · ${name}`}
          aria-label={`${t('filterMoveBlock')} · ${name}`} aria-keyshortcuts="ArrowUp ArrowDown"
          onPointerDown={event => drag.begin(event, i)}
          onKeyDown={event => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            drag.step(i, event.key === 'ArrowUp' ? -1 : 1)
          }}>
          <IconGripVertical size={14} stroke={1.8} aria-hidden="true" />
        </button>
        <div className="dr-page-field" title={column.field}>
          <span>{name}</span>
          {!effective.columns.some(c => c.field === column.field) && <small>{t('pageInactive')}</small>}
        </div>
        <Titles name={name} row={column} hints={fieldTitles(column.field)}
          edit={patch => update({ columns: page.columns.map(c => c === column ? { ...c, ...patch } : c) })} />
        <button type="button" className="dr-icon danger" data-action="remove-column" title={title} aria-label={title} disabled={required}
          onClick={() => update({ columns: page.columns.filter(c => c !== column) })}><IconTrash size={14} /></button>
      </div>
    })}
  </div>
}

function Toolbar({ page, effective, update }: { page: DiscoveryPage; effective: DiscoveryPage; update: Update }) {
  return <div className="dr-page-toolbar">
    <strong>{t('pageStyleOptions')}</strong>
    <div className="dr-page-style">
      <span>{t('pageStyle')}</span>
      <div className="task-tabs" role="group" aria-label={t('pageStyle')}>
        {(['tabs', 'menu'] as const).map(categories => (
          <button key={categories} type="button" data-categories={categories} aria-pressed={page.categories === categories}
            className={page.categories === categories ? 'active' : ''} onClick={() => update({ categories })}>
            {t(categories === 'tabs' ? 'pageTabs' : 'pageMenu')}
          </button>
        ))}
      </div>
    </div>
    <div className="dr-page-style">
      <span>{t('pageDefaultLayout')}{page.layout !== effective.layout && <small>{t('pageInactive')}</small>}</span>
      <div className="task-tabs" role="group" aria-label={t('pageDefaultLayout')}>
        {(['list', 'grid'] as const).map(layout => (
          <button key={layout} type="button" data-layout={layout} aria-pressed={page.layout === layout}
            className={page.layout === layout ? 'active' : ''} onClick={() => update({ layout })}>
            {t(layout === 'list' ? 'listGroup' : 'pageGrid')}
          </button>
        ))}
      </div>
    </div>
    <div className="dr-page-style dr-page-detail-layout">
      <span>{t('detailLayout')}</span>
      <div className="task-tabs" role="group" aria-label={t('detailLayout')}>
        {(['tabs', 'stack'] as const).map(detailLayout => (
          <button key={detailLayout} type="button" data-detail-layout={detailLayout} aria-pressed={page.detailLayout === detailLayout}
            className={page.detailLayout === detailLayout ? 'active' : ''} onClick={() => update({ detailLayout })}>
            {t(detailLayout === 'tabs' ? 'detailTabs' : 'detailStack')}
          </button>
        ))}
      </div>
    </div>
    <p className="dr-request-hint dr-page-detail-hint">{t('detailLayoutHint')}</p>
  </div>
}

function blockKey(block: DiscoveryPageBlock) {
  return block.kind === 'filter' ? `filter:${block.filter.id}` : `utility:${block.tool}`
}

function blockName(rule: DiscoveryRule, block: DiscoveryPageBlock) {
  if (block.kind === 'utility') return t(toolNames[block.tool])
  const filter = block.filter
  if (filter.widget === 'param') {
    const param = rule.params?.find(item => item.name === filter.ref)
    return `${t('filterWidgetParam')} · ${param?.label ?? filter.ref ?? filter.id}`
  }
  return t(filterWidgetNames[filter.widget])
}

function FilterLayoutEditor({ rule, page, update }: { rule: DiscoveryRule; page: DiscoveryPage; update: Update }) {
  const blocks = page.blocks ?? []
  const chartOptions = rule.charts.filter(chart => chart.enabled).map(chart => ({ key: chartKeyOf(chart), label: chart.label }))
  const drag = useBlockRowDrag(blocks, next => update({ blocks: next }))

  function grip(index: number, name: string) {
    return <button type="button" className="dr-block-grip" title={`${t('filterMoveBlock')} · ${name}`}
      aria-label={`${t('filterMoveBlock')} · ${name}`} aria-keyshortcuts="ArrowUp ArrowDown"
      onPointerDown={event => drag.begin(event, index)}
      onKeyDown={event => {
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
        event.preventDefault()
        drag.step(index, event.key === 'ArrowUp' ? -1 : 1)
      }}>
      <IconGripVertical size={14} stroke={1.8} aria-hidden="true" />
    </button>
  }

  function setBlockEnabled(index: number, enabled: boolean) {
    update({ blocks: blocks.map((block, i) => i === index ? { ...block, ...(enabled ? { enabled: undefined } : { enabled: false }) } : block) })
  }
  function patchFilter(index: number, patch: Partial<DiscoveryPageBlock extends infer B ? B extends { kind: 'filter'; filter: infer F } ? F : never : never>) {
    const block = blocks[index]
    if (block.kind !== 'filter') return
    update({ blocks: blocks.map((item, i) => i === index ? { kind: 'filter' as const, filter: { ...block.filter, ...patch } } : item) })
  }
  function setWhen(index: number, patch: Partial<DiscoveryFilterWhen>) {
    const block = blocks[index]
    if (block.kind !== 'filter') return
    const when: DiscoveryFilterWhen = { ...(block.filter.when ?? {}), ...patch }
    if (!when.context?.length) delete when.context
    if (!when.chartKeys?.length) delete when.chartKeys
    if (when.account === 'any') delete when.account
    const next = blocks.map((item, i) => i === index ? { kind: 'filter' as const, filter: { ...block.filter, ...(Object.keys(when).length ? { when } : { when: undefined }) } } : item)
    update({ blocks: next })
  }

  return <div className="dr-filter-conditions dr-block-editor">
    <div className="dr-block-table-head" aria-hidden="true">
      <span />
      <span>{t('filterBlockColumn')}</span>
      <span>{t('filterControl')}</span>
      <span>{t('filterZone')}</span>
      <span>{t('filterScene')}</span>
      <span>{t('filterAccount')}</span>
      <span>{t('filterCharts')}</span>
    </div>
    {blocks.map((block, index) => {
      const name = blockName(rule, block)
      const dragHandle = grip(index, name)
      const checked = block.enabled !== false
      if (block.kind === 'utility') return <div className={`dr-filter-condition dr-block-row dr-block-utility${checked ? '' : ' dr-block-disabled'}`}
        data-tool={blockTool(block)} data-block-id={blockKey(block)} data-block-enabled={checked} key={blockKey(block) + ':' + index}>
        {dragHandle}
        <div className="dr-filter-condition-head">
          <label className="dr-page-check"><input type="checkbox" checked={checked} onChange={() => setBlockEnabled(index, !checked)} />{name}</label>
        </div>
      </div>
      const filter = block.filter
      const when = filter.when ?? {}
      const account = when.account ?? 'any'
      const control = filter.control ?? (filter.widget === 'category' ? (page.categories === 'tabs' ? 'tabs' : 'select') : 'auto')
      const controlOptions = filter.widget === 'view'
        ? [{ value: 'auto', label: t('filterControlAuto') }, { value: 'tabs', label: t('pageTabs') }, { value: 'select', label: t('pageMenu') }]
        : [{ value: 'tabs', label: t('pageTabs') }, { value: 'select', label: t('pageMenu') }]
      const selectedChartKeys = new Set((when.chartKeys ?? []).map(value => chartOptions.find(option => option.key === value || option.label === value)?.key ?? value))
      const chartSummary = selectedChartKeys.size
        ? chartOptions.filter(option => selectedChartKeys.has(option.key)).map(option => option.label).join('、')
        : t('filterChartsAny')
      const chartItems: DropdownItem[] = chartOptions.map(option => ({
        key: option.key,
        label: <span className="dropdown-item-label" data-filter-chart={option.key}>{option.label}</span>,
        checked: selectedChartKeys.has(option.key), checkRight: true, keepOpen: true,
        onSelect: () => {
          const next = new Set(selectedChartKeys)
          if (next.has(option.key)) next.delete(option.key); else next.add(option.key)
          setWhen(index, { chartKeys: next.size ? [...next] : undefined })
        },
      }))
      if (selectedChartKeys.size) chartItems.push({ key: '__clear', label: t('filterChartsClear'), dividerBefore: true, onSelect: () => setWhen(index, { chartKeys: undefined }) })
      const selectedContexts = new Set(when.context ?? [])
      const sceneSummary = selectedContexts.size
        ? contextNames.filter(([value]) => selectedContexts.has(value)).map(([, label]) => t(label)).join('、')
        : t('filterSceneAll')
      const contextItems: DropdownItem[] = contextNames.map(([value, label]) => ({
        key: value,
        label: <span className="dropdown-item-label" data-filter-scene={value}>{t(label)}</span>,
        checked: selectedContexts.has(value), checkRight: true, keepOpen: true,
        onSelect: () => {
          const next = new Set(selectedContexts)
          if (next.has(value)) next.delete(value); else next.add(value)
          setWhen(index, { context: next.size ? [...next] : undefined })
        },
      }))
      if (selectedContexts.size) contextItems.push({ key: '__clear', label: t('filterSceneClear'), dividerBefore: true, onSelect: () => setWhen(index, { context: undefined }) })
      return <div className={`dr-filter-condition dr-block-row${checked ? '' : ' dr-block-disabled'}`} data-tool={blockTool(block)} data-block-id={blockKey(block)}
        data-block-enabled={checked} data-filter-id={filter.id} key={blockKey(block) + ':' + index}>
        {dragHandle}
        <div className="dr-filter-condition-head">
          <label className="dr-page-check"><input type="checkbox" checked={checked} onChange={() => setBlockEnabled(index, !checked)} /><strong>{name}</strong></label>
          <code>{filter.id}</code>
        </div>
        <div className="dr-block-cell" data-filter-control>
          {(filter.widget === 'view' || filter.widget === 'category') && <Select aria-label={`${name} ${t('filterControl')}`} value={control} options={controlOptions}
            onChange={value => patchFilter(index, { control: value === 'auto' ? undefined : value as DiscoveryFilterControl })} menuWidth={140} menuClassName="project-modal-menu" />}
        </div>
        <div className="dr-block-cell" data-filter-zone>
          <Select aria-label={`${name} ${t('filterZone')}`} value={filter.zone ?? 'toolbar'}
            options={[{ value: 'toolbar', label: t('filterZoneToolbar') }, { value: 'row', label: t('filterZoneRow') }]}
            onChange={value => patchFilter(index, { zone: value as 'toolbar' | 'row' })} menuWidth={150} menuClassName="project-modal-menu" />
        </div>
        <div className="dr-block-cell" data-filter-scenes>
          <Dropdown width={180} align="left" maxHeight={260} menuClassName="project-modal-menu" triggerClassName="dr-chart-dropdown"
            trigger={<button type="button" className="dr-chart-trigger" data-filter-scenes-toggle title={sceneSummary} aria-label={`${name} ${t('filterScene')}`}><span className="db-clip">{sceneSummary}</span><IconChevronDown size={13} aria-hidden="true" /></button>}
            items={contextItems} />
        </div>
        <div className="dr-block-cell">
          <Select aria-label={`${name} ${t('filterAccount')}`} value={account}
            options={[['any', 'filterAccountAny'], ['signedIn', 'filterAccountSignedIn'], ['signedOut', 'filterAccountSignedOut']].map(([value, label]) => ({ value, label: t(label as Parameters<typeof t>[0]) }))}
            onChange={value => setWhen(index, { account: value === 'any' ? undefined : value as DiscoveryFilterWhen['account'] })} menuWidth={150} menuClassName="project-modal-menu" />
        </div>
        <div className="dr-block-cell" data-filter-charts>
          {chartOptions.length > 0 && <Dropdown width={220} align="left" maxHeight={320} menuClassName="project-modal-menu" triggerClassName="dr-chart-dropdown"
            trigger={<button type="button" className="dr-chart-trigger" data-filter-charts-toggle title={chartSummary} aria-label={`${name} ${t('filterCharts')}`}><span className="db-clip">{chartSummary}</span><IconChevronDown size={13} aria-hidden="true" /></button>}
            items={chartItems} />}
        </div>
      </div>
    })}
  </div>
}

export function RulePageEditor({ rule, onChange, view = 'list' }: { rule: DiscoveryRule; onChange: (page?: DiscoveryPage) => void; view?: 'filters' | 'list' }) {
  const defaults = defaultDiscoveryPage(rule)
  const page = rule.page ? { ...rule.page, blocks: rule.page.blocks ?? blocksFromToolbar(rule, rule.page) } : defaults
  const update: Update = patch => {
    const next = { ...page, ...patch }
    if ('blocks' in patch) {
      next.toolbar = toolbarFromBlocks(next.blocks ?? [])
      const categoryBlocks = (next.blocks ?? []).filter(block => block.enabled !== false && block.kind === 'filter' && block.filter.widget === 'category')
      const controls = new Set(categoryBlocks.map(block => block.kind === 'filter' ? block.filter.control ?? 'auto' : 'auto'))
      if (controls.size === 1) {
        const only = [...controls][0]
        if (only === 'tabs') next.categories = 'tabs'
        else if (only === 'select') next.categories = 'menu'
      }
    } else if ('categories' in patch) {
      next.blocks = (next.blocks ?? []).map(block => block.kind === 'filter' && block.filter.widget === 'category'
        ? { ...block, filter: { ...block.filter, control: next.categories === 'tabs' ? 'tabs' : 'select', zone: next.categories === 'tabs' ? 'row' : 'toolbar' } } : block)
      next.toolbar = toolbarFromBlocks(next.blocks)
    } else if ('toolbar' in patch) {
      next.blocks = blocksFromToolbar(rule, { toolbar: next.toolbar, categories: next.categories }, page.blocks)
      next.toolbar = toolbarFromBlocks(next.blocks)
    }
    onChange(next)
  }
  // Determine availability without validating partially typed titles until Run test.
  const effective = discoveryPage({ ...rule, page: { ...page,
    columns: page.columns.map(({ field }) => ({ field })),
  } })
  return <div className={`dr-workbench-pane dr-page-pane dr-page-${view}`}>
    {view === 'filters' ? <FilterLayoutEditor rule={rule} page={page} update={update} /> : <div className="dr-page-grid">
      <div className="dr-page-content">
        <div className="dr-page-actions">
          <strong>{t('pageActions')}</strong>
          {(['configure', 'add'] as const).map(action => (
            <label className="dr-page-check" key={action} data-page-action={action}>
              <input type="checkbox" checked={page.actions.includes(action)} onChange={() => update({ actions: toggle(page.actions, action) })} />
              {t(action === 'configure' ? 'pageConfigure' : 'pageAdd')}
            </label>
          ))}
        </div>
        <Columns rule={rule} page={page} effective={effective} update={update} />
      </div>
      <Toolbar page={page} effective={effective} update={update} />
    </div>}
  </div>
}
