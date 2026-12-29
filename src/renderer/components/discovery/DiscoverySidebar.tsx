import { useState, type ReactNode } from 'react'
import {
  IconAdjustmentsHorizontal, IconBell, IconBookmark, IconCheck, IconClock, IconDots, IconFolder,
  IconPencil, IconPlus, IconTrash, IconX,
} from '@tabler/icons-react'
import type { DiscoveryGroup, DiscoveryMutate, DiscoveryState, DiscoveryView } from '../../../shared/discovery'
import { isAppStoreRule } from '../../../shared/discovery'
import { discoveryBrowserT as t, discoveryName } from '../../messages/discoveryBrowser'
import { useLocale } from '../../use-locale'
import { Dropdown } from '../common/Dropdown'
import { DiscoveryIcon } from './DiscoveryIcon'
import { DiscoveryMark } from './DiscoveryMark'
import { isStoreApp } from './sourceIdentity'
import './browser.css'

const colors = ['#6a68c6', '#df9053', '#3c94c4', '#168962', '#c64b70']

interface SidebarProps {
  state: DiscoveryState
  view: DiscoveryView
  onView: (view: DiscoveryView) => void
  onNewRule: () => void
  mutate: DiscoveryMutate
}

function GroupEditor({ group, groups, mutate, onClose }: {
  group?: DiscoveryGroup; groups: DiscoveryGroup[]; mutate: DiscoveryMutate; onClose: () => void
}) {
  const [name, setName] = useState(group?.name ?? '')
  const [color, setColor] = useState(group?.color ?? colors[groups.length % colors.length])
  const [saving, setSaving] = useState(false)
  const duplicate = groups.some(g => g.id !== group?.id && g.name.toLowerCase() === name.trim().toLowerCase())
  const valid = !saving && !duplicate && !!name.trim()
  const save = async () => {
    if (!valid) return
    setSaving(true)
    try {
      await mutate({ type: 'saveGroup', group: { id: group?.id ?? crypto.randomUUID(), name: name.trim(), color } })
      onClose()
    } catch { setSaving(false) }
  }
  return (
    <form className="db-group-editor" onSubmit={e => { e.preventDefault(); void save() }}
      onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing && !saving) onClose() }}>
      <input autoFocus maxLength={24} disabled={saving} value={name} onChange={e => setName(e.target.value)}
        aria-label={t('groupName')} placeholder={t('groupName')} aria-invalid={duplicate} />
      {duplicate && <span role="alert">{t('duplicate')}</span>}
      <div className="db-swatches">
        {colors.map(c => <button key={c} type="button" disabled={saving} aria-pressed={c === color} title={c}
          style={{ backgroundColor: c }} aria-label={t('color', { color: c })} onClick={() => setColor(c)}>
          {color === c && <IconCheck size={13} />}
        </button>)}
        <button type="button" className="db-icon-btn" disabled={saving} title={t('cancel')} aria-label={t('cancel')} onClick={onClose}><IconX size={15} /></button>
        <button type="submit" className="db-icon-btn" disabled={!valid} title={t('save')} aria-label={t('save')}><IconCheck size={16} /></button>
      </div>
    </form>
  )
}

export function DiscoverySidebar({ state, view, onView, onNewRule, mutate }: SidebarProps) {
  useLocale()
  const [editing, setEditing] = useState<string | null>(null)
  const sources = new Map<string, number>()
  const groups = new Map<string, number>()
  const saved = new Set(state.items.map(item => item.uid))
  let savedApps = 0
  for (const item of state.items) {
    if (isStoreApp(item)) savedApps++
    sources.set(item.src, (sources.get(item.src) ?? 0) + 1)
    for (const id of item.groupIds ?? []) groups.set(id, (groups.get(id) ?? 0) + 1)
  }
  const unread = state.events.filter(e => !e.read && saved.has(e.uid)).length
  const nav = (kind: DiscoveryView['kind'], label: string, icon: ReactNode, count = 0, id?: string) => {
    const active = view.kind === kind && view.id === id
    return (
      <button type="button" key={id ?? kind} className="db-nav" title={label} aria-current={active ? 'page' : undefined}
        onClick={() => { setEditing(null); onView(id ? { kind, id } : { kind }) }}>
        {icon}<span className="db-clip">{label}</span>
        {count > 0 && <span className={`db-nav-count${kind === 'updates' ? ' db-accent' : ''}`}>{count}</span>}
      </button>
    )
  }
  const removeGroup = async (id: string) => {
    await mutate({ type: 'removeGroup', id })
    if (view.kind === 'group' && view.id === id) onView({ kind: 'library' })
  }
  const editor = (group?: DiscoveryGroup) => <GroupEditor key={group?.id ?? 'new'} group={group} groups={state.groups}
    mutate={mutate} onClose={() => setEditing(null)} />
  return (
    <aside className="db-sidebar" aria-label={t('discover')}>
      <h2><DiscoveryMark size={18} active />{t('discover')}</h2>
      <nav className="db-nav-scroll">
        {nav('library', t('library'), <IconBookmark size={17} />, state.items.length)}
        {nav('updates', t('updates'), <IconClock size={17} />, unread)}
        {nav('watching', t('watching'), <IconBell size={17} />, state.items.filter(item => item.subscribed).length)}
        <h3>{t('sources')}</h3>
        {state.rules.filter(rule => rule.enabled).map(rule => nav('source', discoveryName(rule), <DiscoveryIcon source={rule.id} rule={rule} />, isAppStoreRule(rule) ? savedApps : sources.get(rule.id), rule.id))}
        <button type="button" className="db-nav db-new-source" onClick={onNewRule}><IconPlus size={16} />{t('newSource')}</button>
        <h3>{t('myGroups')}
          <button type="button" className="db-icon-btn" title={t('newGroup')} aria-label={t('newGroup')}
            onClick={() => setEditing(editing === '' ? null : '')}><IconPlus size={15} /></button>
        </h3>
        {editing === '' && editor()}
        {state.groups.map(group => editing === group.id ? editor(group) : (
          <div className="db-group" key={group.id}>
            {nav('group', group.name, <IconFolder size={17} color={group.color} />, groups.get(group.id), group.id)}
            <Dropdown align="right" width={190} triggerClassName="db-group-actions" trigger={(
              <button type="button" className="db-icon-btn" aria-label={t('groupMenu', { name: group.name })} title={t('editGroup')}><IconDots size={16} /></button>
            )} items={[
              { key: 'edit', label: t('editGroup'), icon: <IconPencil size={15} />, onSelect: () => setEditing(group.id) },
              { key: 'delete', label: t('deleteGroup'), confirmLabel: t('confirmDeleteGroup'), icon: <IconTrash size={15} />,
                danger: true, dividerBefore: true, onSelect: () => { void removeGroup(group.id).catch(() => {}) } },
            ]} />
          </div>
        ))}
      </nav>
      <div className="db-nav-foot">{nav('rules', t('rules'), <IconAdjustmentsHorizontal size={17} />, state.rules.length)}</div>
    </aside>
  )
}
