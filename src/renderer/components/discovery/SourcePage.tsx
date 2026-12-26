import type { ReactNode } from 'react'
import { IconAdjustmentsHorizontal, IconChevronDown, IconLayoutGrid, IconLayoutList, IconPlus } from '@tabler/icons-react'
import type { DiscoveryFilterControl, DiscoveryPage, DiscoveryPageTool, DiscoveryRule } from '../../../shared/discovery'
import { discoveryBrowserT as t, discoveryLabel } from '../../messages/discoveryBrowser'
import { Dropdown } from '../common/Dropdown'
import { DiscoveryIcon } from './DiscoveryIcon'
import './source-page.css'

interface HeaderProps {
  rule: DiscoveryRule; page: DiscoveryPage
  onEdit: () => void; onAdd: () => void; addLabel: string
  accountControl?: ReactNode
  /** Page tools such as the fetch status and refresh button, placed right before the add action. */
  controls?: ReactNode
}

export function SourcePageHeader({ rule, page, onEdit, onAdd, addLabel, accountControl, controls }: HeaderProps) {
  const title = discoveryLabel(rule.id, rule.name)
  return <header className="source-page-head sa-page-head db-header" data-page-source={rule.id}>
    <h1 className="sa-page-title db-title">
      <DiscoveryIcon source={rule.id} icon={rule.icon} size={24} />
      <span className="db-clip" title={title}>{title}</span>
    </h1>
    <div className="sa-page-actions source-actions">
      {page.actions.includes('configure') && <button data-page-action="configure" type="button" title={t('configure')} aria-label={t('configure')}
        className="db-icon-btn sa-icon-btn apple-edit-rule" onClick={onEdit}><IconAdjustmentsHorizontal size={17} /></button>}
      {controls && <div className="source-page-controls">{controls}</div>}
      {accountControl && <div className="source-account-slot">{accountControl}</div>}
      {page.actions.includes('add') && <button data-page-action="add" type="button" title={addLabel} aria-label={addLabel}
        className="db-btn btn-primary sa-btn sa-btn-primary" onClick={onAdd}><IconPlus size={15} /><span>{addLabel}</span></button>}
    </div>
  </header>
}

type PageSlots = Partial<Record<DiscoveryPageTool, ReactNode>>

export function SourcePageToolbar({ page, slots, className = '', zones }: {
  page: DiscoveryPage; slots: PageSlots; className?: string; zones?: Partial<Record<DiscoveryPageTool, 'toolbar' | 'row'>>
}) {
  const active = page.toolbar.filter(tool => slots[tool] != null && slots[tool] !== false)
  const rowTools = zones
    ? active.filter(tool => zones[tool] === 'row')
    : page.categories === 'tabs' && active.includes('categories') ? ['categories' as DiscoveryPageTool] : []
  const inline = active.filter(tool => !rowTools.includes(tool))
  return <>
    {!!inline.length && <div className={`source-tools ${className}`}>
      {inline.map(tool => <div key={tool} data-page-tool={tool}>{slots[tool]}</div>)}
    </div>}
    {!!rowTools.length && <div className="source-category-row">
      {rowTools.map(tool => <div key={tool} data-page-tool={tool}>{slots[tool]}</div>)}
    </div>}
  </>
}

export function SourceLayoutControl({ value, onChange }: { value: 'list' | 'grid'; onChange: (mode: 'list' | 'grid') => void }) {
  return <div className="task-tabs db-layout" role="group" aria-label={t('view')}>
    {(['list', 'grid'] as const).map(mode => <button key={mode} className={value === mode ? 'active' : ''} type="button"
      title={t(mode)} aria-label={t(mode)} aria-pressed={value === mode} onClick={() => onChange(mode)}>
      {mode === 'list' ? <IconLayoutList size={15} /> : <IconLayoutGrid size={15} />}
    </button>)}
  </div>
}

interface ChoiceProps {
  items: Array<{ value: string; label: string; badge?: string }>
  value: string
  onChange: (value: string) => void
}

function ChoiceMenu({ items, value, onChange, categories }: ChoiceProps & { categories?: boolean }) {
  const label = items.find(item => item.value === value)?.label || t(categories ? 'categories' : 'charts')
  return <Dropdown width={210} maxHeight={320} items={items.map(item => ({
    key: item.value, label: item.label, checked: item.value === value, checkRight: true, title: item.label,
    onSelect: () => onChange(item.value),
  }))} trigger={<button type="button" title={label} className="db-btn source-choice-menu">
    {categories && <IconLayoutGrid size={14} />}<span className="db-clip">{label}</span><IconChevronDown size={14} />
  </button>} />
}

export function SourceCategoryControl({ page, items, value, onChange, allLabel }: ChoiceProps & { page: DiscoveryPage; allLabel?: string }) {
  const choices = [{ value: '', label: allLabel ?? t('categories') }, ...items]
  if (page.categories === 'menu') return <ChoiceMenu categories items={choices} value={value} onChange={onChange} />
  return <div className="apple-categories source-categories" role="group" aria-label={t('category')}>
    {choices.map(item => <button type="button" key={item.value} aria-pressed={value === item.value} onClick={() => onChange(item.value)}>
      {item.label}
    </button>)}
  </div>
}

export function SourceChartControl({ items, value, onChange, control = 'auto' }: ChoiceProps & { control?: DiscoveryFilterControl }) {
  if (control === 'select' || (control !== 'tabs' && items.length > 4)) return <ChoiceMenu items={items} value={value} onChange={onChange} />
  return <div className="sa-chart-tabs db-types" role="tablist" aria-label={t('charts')}>
    {items.map(item => <button key={item.value} type="button" role="tab" aria-selected={item.value === value} title={item.label}
      className={`sa-chart-tab${item.value === value ? ' active' : ''}`} onClick={() => onChange(item.value)}>
      <span className="db-clip">{item.label}</span>
      {item.badge && <span className="sa-mini-tag">{item.badge}</span>}
    </button>)}
  </div>
}
