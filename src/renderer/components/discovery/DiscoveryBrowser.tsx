import { cloneElement, Fragment, isValidElement, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  IconArrowUp, IconArrowsSort, IconBell, IconBellFilled, IconBookmark,
  IconCheck, IconChecks, IconCloudDownload, IconDots, IconEye,
  IconFilter, IconFolder, IconHeart, IconInbox, IconLink, IconPlayerPlay, IconPlus,
  IconRefresh, IconSearch, IconStar, IconStarFilled, IconTrash, IconX,
} from '@tabler/icons-react'
import type {
  DiscoveryBrowserProps, DiscoveryChart, DiscoveryEvent, DiscoveryGroup, DiscoveryItem, DiscoveryQuery, DiscoveryQueryFn,
  DiscoveryParam, DiscoveryParamValues, DiscoveryPage, DiscoveryPageBlock, DiscoveryPageColumn, DiscoveryResult, DiscoveryRule, DiscoveryType,
} from '../../../shared/discovery'
import { getLocale } from '../../i18n'
import { isGooglePlayRule } from '../../../shared/discovery'
import { discoveryParamValue } from '../../../shared/discovery-params'
import { discoveryChartEnabled, discoveryPage, discoveryPageRequest } from '../../../shared/discovery-page'
import { fieldLabel } from '../../messages/discoveryRules'
import { SourcePageHeader, SourceCategoryControl, SourceChartControl, SourceLayoutControl } from './SourcePage'
import { blockTool, chartKeyOf, resolveDiscoveryBlocks } from '../../../shared/discovery-filters'
import { AppleWorkspace } from './AppleWorkspace'
import { ParamChoice } from './ParamChoice'
import { useLocale } from '../../use-locale'
import { discoveryBrowserT as t, discoveryChartLabel, discoveryName, playPrice } from '../../messages/discoveryBrowser'
import { Dropdown, type DropdownItem } from '../common/Dropdown'
import { toast } from '../common/Toast'
import { DiscoveryIcon } from './DiscoveryIcon'
import { isAlbumItem, matchesSource, storeRule } from './sourceIdentity'
import type { AccountControlProps } from './AccountControl'
import './browser.css'

const order = ['newest', 'recent', 'name', 'oldest'] as const
type Sort = typeof order[number]
const itemTypes: DiscoveryType[] = ['app', 'repo', 'note', 'post', 'article']
type Layout = 'list' | 'grid'
type NameOf = (src: string) => string
type RuleOf = (src: string) => DiscoveryRule | undefined

function dayLabel(date: Date) {
  const today = new Date()
  const year = today.getFullYear()
  if (date.toDateString() === today.toDateString()) return t('today')
  today.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return t('yesterday')
  return date.toLocaleDateString(getLocale(), { month: 'short', day: 'numeric', year: date.getFullYear() === year ? undefined : 'numeric' })
}

function timeLabel(value?: string, clock = false) {
  if (!value) return '–'
  const date = new Date(value)
  if (isNaN(date.getTime())) return value
  if (clock) return date.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' })
  const mins = Math.floor((Date.now() - date.getTime()) / 60000)
  if (mins >= 0 && mins < 1) return t('justNow')
  if (mins > 0 && mins < 1440) {
    const relative = new Intl.RelativeTimeFormat(getLocale(), { style: 'short' })
    return mins < 60 ? relative.format(-mins, 'minute') : relative.format(-Math.floor(mins / 60), 'hour')
  }
  return dayLabel(date)
}

function option(key: string, label: string, checked: boolean, onSelect: () => void): DropdownItem {
  return { key, label, title: label, checked, checkRight: true, onSelect }
}

function SourceTag({ item, name, rule }: { item: DiscoveryItem; name: string; rule?: DiscoveryRule }) {
  return <span className="db-source" title={name}><DiscoveryIcon source={item.src} rule={rule} size={17} /><span className="db-clip">{name}</span></span>
}

function ItemActions({ item, saved, enabled, groups, play, onOpen, onRefresh, mutate }: Pick<DiscoveryBrowserProps, 'onOpen' | 'onRefresh' | 'mutate'> & {
  item: DiscoveryItem; saved?: DiscoveryItem; enabled: boolean; groups: DiscoveryGroup[]; play?: boolean
}) {
  const [busy, setBusy] = useState(false)
  if (isAlbumItem(item)) return null
  const run = async (operation: () => Promise<void>, success?: string) => {
    if (busy) return
    setBusy(true)
    try {
      await operation()
      if (success) toast(success)
    } catch { /* The parent reports mutation and refresh errors. */ }
    finally { setBusy(false) }
  }
  const uid = item.uid
  const subscribed = saved?.subscribed
  const label = !saved ? t('saveItem') : subscribed ? t('unsubscribe') : t('subscribe')
  const Primary = !saved ? IconBookmark : subscribed ? IconBellFilled : IconBell
  const toggle = () => saved
    ? run(() => mutate({ type: 'edit', uid, patch: { subscribed: !subscribed } }))
    : run(() => mutate({ type: 'save', item }), t('saved'))
  const groupIds = saved?.groupIds ?? []
  const noSubscription = saved?.snapshot || ((saved?.linkOnly || !enabled) && !subscribed)
  const items: DropdownItem[] = [
    { key: 'details', label: t('details'), icon: <IconEye size={15} />, onSelect: () => onOpen(item) },
    { key: 'copy', label: t('copy'), icon: <IconLink size={15} />, disabled: !item.url, onSelect: () => {
      void window.desktopApi.copyText(item.url).then(() => toast(t('copied'))).catch(() => toast(t('copyFailed')))
    } },
    { key: 'toggle', label, icon: <Primary size={15} />, hidden: noSubscription, disabled: busy, onSelect: toggle },
  ]
  if (saved) {
    if (enabled && (play || !saved.linkOnly) && !saved.snapshot && saved.raw?.guest !== true) items.push({ key: 'refresh', label: t('refresh'), icon: <IconRefresh size={15} />, disabled: busy,
      onSelect: () => run(() => onRefresh(saved)) })
    groups.forEach((group, index) => {
      const checked = groupIds.includes(group.id)
      items.push({
        key: `group:${group.id}`, label: group.name, title: group.name, checked, keepOpen: true, disabled: busy,
        sectionLabel: index === 0 ? t('groups') : undefined, dividerBefore: index === 0,
        icon: checked ? <IconCheck size={15} /> : <IconFolder size={15} style={{ color: group.color }} />,
        onSelect: () => run(() => mutate({ type: 'edit', uid, patch: {
          groupIds: checked ? groupIds.filter(id => id !== group.id) : [...groupIds, group.id],
        } })),
      })
    })
    items.push({ key: 'remove', label: t('remove'), icon: <IconTrash size={15} />, danger: true, dividerBefore: true,
      confirmLabel: t('confirmRemove'), disabled: busy, onSelect: () => run(() => mutate({ type: 'remove', uid }), t('removed')) })
  }
  return (
    <span className="db-actions">
      {!noSubscription && <button type="button" className={`db-icon-btn${subscribed ? ' db-accent' : ''}`} title={label}
        aria-label={label} aria-pressed={!!subscribed} disabled={busy} onClick={toggle}><Primary size={16} /></button>}
      <Dropdown align="right" width={205} maxHeight={320} items={items} trigger={(
        <button type="button" className="db-icon-btn" title={t('more')} aria-label={t('more')}><IconDots size={17} /></button>
      )} />
    </span>
  )
}

function updatedAt(item: DiscoveryItem) {
  return item.updatedAt || (item.src === 'github' && typeof item.raw?.updated_at === 'string' ? item.raw.updated_at : undefined)
}

function Metric({ item, play }: { item: DiscoveryItem; play?: boolean }) {
  const count = play ? item.raw?.ratings : item.type === 'app' ? item.raw?.ratingCount : undefined
  const Glyph = item.type === 'app' ? IconStarFilled : item.type === 'repo' ? IconStar : item.type === 'note' ? IconHeart : item.type === 'post' ? IconArrowUp : IconEye
  return item.metric ? (
    <span className="db-metric" title={item.metric}>
      <Glyph size={14} /><span className="db-clip">{item.metric}</span>
      {typeof count === 'number' && <small className="db-clip" title={String(count)}>· {count.toLocaleString(getLocale(), { notation: 'compact' })}</small>}
    </span>
  ) : <span className="db-muted">{item.linkOnly ? t('linkOnly') : '–'}</span>
}

function columnTitle(column: DiscoveryPageColumn, source?: DiscoveryRule) {
  if (getLocale() === 'en' && column.labelEn) return column.labelEn
  if (column.label) return column.label
  switch (column.field) {
    case 'title': return t(source ? 'name' : 'content')
    case 'category': return t(source ? 'category' : 'source')
    case 'updatedAt': return t('updated')
    case 'actions': return t('actions')
    case 'tags': return t('tags')
    default: return source?.parser?.fields.find(f => f.key === column.field)?.label || fieldLabel(column.field)
  }
}

function columnSize(field: string) {
  if (field === 'title') return 'minmax(185px, 2.5fr)'
  if (field === 'actions') return '72px'
  if (field === 'rank') return '52px'
  return 'minmax(86px, 1fr)'
}

function columnValue(item: DiscoveryItem, field: string) {
  const value = item.extra?.find(f => f.key === field)?.value ?? item[field as keyof DiscoveryItem]
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' ? String(value) : '–'
}

const libraryColumns = ['title', 'category', 'metric', 'tags', 'updatedAt', 'actions'].map(field => ({ field }))

function noteCoverAspect(item: DiscoveryItem): string | number {
  const card = item.raw?.note_card as Record<string, unknown> | undefined
  const cover = (card?.cover ?? item.raw?.cover) as Record<string, unknown> | undefined
  const width = Number(cover?.width), height = Number(cover?.height)
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return Math.min(1.9, Math.max(0.62, width / height))
  }
  return '3 / 4'
}

function NoteAuthorAvatar({ item }: { item: DiscoveryItem }) {
  const [failed, setFailed] = useState('')
  useEffect(() => setFailed(''), [item.authorAvatar])
  const src = item.authorAvatar && item.authorAvatar !== failed ? item.authorAvatar : ''
  return <span className="db-xhs-avatar" aria-hidden="true">
    {src ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
      : (item.author || '?').trim().slice(0, 1).toUpperCase()}
  </span>
}

function Items({ items, byUid, enabled, source, page, ranking, nameOf, ruleOf, layout, groups, onOpen, onRefresh, mutate }: Pick<DiscoveryBrowserProps, 'onOpen' | 'onRefresh' | 'mutate'> & {
  items: DiscoveryItem[]; byUid: Map<string, DiscoveryItem>; enabled: Set<string>; source?: DiscoveryRule; page?: DiscoveryPage; ranking?: DiscoveryItem[]
  nameOf: NameOf; ruleOf: RuleOf; layout: Layout; groups: DiscoveryGroup[]
}) {
  const grid = layout === 'grid'
  const fields = page?.columns.filter(c => c.field !== 'rank' || ranking) ?? libraryColumns
  // Local filters must not renumber a market's chart.
  const ranks = ranking && ranking.length !== items.length ? new Map(ranking.map((item, i) => [item.uid, i + 1])) : undefined
  const columns = fields.map(c => ({ field: c.field, title: columnTitle(c, source) }))
  const shown = new Set(fields.map(c => c.field))
  const style = page && !grid ? { gridTemplateColumns: columns.map(c => columnSize(c.field)).join(' ') } : undefined
  const headerClass: Record<string, string> = { category: 'db-origin', tags: 'db-tags', updatedAt: 'db-date', actions: 'db-actions' }
  if (source?.card === 'note' && !isGooglePlayRule(source) && grid && page) return (
    <div className="db-xhs-grid">
      {items.map(item => {
        const saved = byUid.get(item.uid)
        const card = item.raw?.note_card as Record<string, unknown> | undefined
        const album = isAlbumItem(item)
        const video = card?.type === 'video' || item.raw?.type === 'video'
        return <article key={item.uid} className={`db-xhs-card${album ? ' db-xhs-album' : ''}`}>
          <div className="db-xhs-cover" style={{ aspectRatio: noteCoverAspect(item) }}>
            <span className="db-xhs-cover-fallback"><DiscoveryIcon source={item.src} rule={source} size={56} /></span>
            {item.iconUrl && <img src={item.iconUrl} alt="" loading="lazy" draggable={false} onError={event => { event.currentTarget.style.display = 'none' }} />}
            {video && !album && <span className="db-xhs-play" aria-hidden="true"><IconPlayerPlay size={14} /></span>}
            {!album && <div className="db-xhs-actions"><ItemActions item={item} saved={saved} enabled={enabled.has(item.src)} groups={groups} onOpen={onOpen} onRefresh={onRefresh} mutate={mutate} /></div>}
          </div>
          <button type="button" className="db-open db-xhs-title" title={item.title} aria-label={t('open', { name: item.title })} onClick={() => onOpen(item)}>{item.title}</button>
          <div className="db-xhs-meta">
            <span className="db-xhs-author">{album ? <span className="db-xhs-avatar" aria-hidden="true"><IconFolder size={14} /></span> : <NoteAuthorAvatar item={item} />}<span className="db-clip" title={item.author}>{item.author}</span></span>
            {item.metric && (album
              ? <span className="db-xhs-likes" title={t('albumNoteCount', { count: item.metric })}><span>{t('albumNoteCount', { count: item.metric })}</span></span>
              : <span className="db-xhs-likes" title={item.metric}><IconHeart size={14} /><span>{item.metric}</span></span>)}
          </div>
        </article>
      })}
    </div>
  )
  return (
    <div className={`${grid ? 'db-grid' : 'db-list'}${page ? ' source-results' : ''}`} style={style}>
      {!grid && <div className="db-row db-row-head">
        {columns.map(({ field, title }) => <span key={field} title={title} className={page ? undefined : headerClass[field]}
          data-page-column={page && field}>{title}</span>)}
      </div>}
      {items.map((item, index) => {
        const saved = byUid.get(item.uid)
        const tags = [...(saved?.tags ?? []).map(tag => `#${tag}`), ...groups.filter(g => saved?.groupIds?.includes(g.id)).map(g => g.name)]
        const subtitle = [!shown.has('author') && item.author, !shown.has('version') && item.version]
          .filter(Boolean).join(' · ') || (!item.author && !shown.has('url') ? item.url : '')
        const extras = !page && item.extra?.map(field => `${field.label || field.key}: ${field.value}`).join(' · ')
        const updated = updatedAt(item)
        const rule = ruleOf(item.src)
        const play = isGooglePlayRule(rule)
        const cover = (item.card ?? rule?.card) === 'note' && item.iconUrl
        function cell(field: string) {
          if (play && field === 'price') {
            const price = playPrice(item.raw?.price)
            return <span className="db-clip" title={price}>{price || '–'}</span>
          }
          if (play && field === 'rating') return <Metric item={item} play />
          switch (field) {
            case 'title': return <div className="db-identity">
              <span className={`db-avatar${cover ? ' db-avatar-cover' : ''}`}><DiscoveryIcon source={item.src} item={item} rule={rule} size={cover ? (grid ? 64 : 52) : 40} />
                <span className="db-corner"><DiscoveryIcon source={item.src} rule={rule} size={14} /></span>
              </span>
              <div className="db-text">
                <button type="button" className="db-open db-clip" title={item.title} aria-label={t('open', { name: item.title })}
                  onClick={() => onOpen(item)}>{item.title}</button>
                {subtitle && <span className="db-clip" title={subtitle}>{subtitle}</span>}
                {extras && <span className="db-clip" title={extras}>{extras}</span>}
              </div>
            </div>
            case 'category': return source ? <span className="db-clip">{(!play && item.lang) || item.category || t(item.type)}</span>
              : grid ? <p>{saved?.note || item.description || item.url}</p> : <span className="db-origin db-clip"><SourceTag item={item} name={nameOf(item.src)} rule={rule} /></span>
            case 'metric': return <Metric item={item} play={play} />
            case 'tags': return <span className="db-tags" title={tags.join(' · ')}>
              {tags.length ? tags.map((tag, i) => <span className="db-clip" key={i}>{tag}</span>) : (!grid || page) && '–'}
            </span>
            case 'updatedAt': return (!grid || page) && <time className="db-clip db-date" dateTime={updated} title={updated}>{timeLabel(updated)}</time>
            case 'actions': return <ItemActions item={item} saved={saved} play={play} enabled={enabled.has(item.src)} groups={groups} onOpen={onOpen} onRefresh={onRefresh} mutate={mutate} />
            case 'rank': return ranks?.get(item.uid) ?? index + 1
            default: {
              const value = columnValue(item, field)
              return <span className="db-clip" title={value}>{value}</span>
            }
          }
        }
        return <article key={item.uid} className={grid ? 'db-card' : 'db-row'}>
          {columns.map(({ field, title }) => page ? <div key={field} data-page-column={field}>
            {grid && field !== 'title' && field !== 'actions' && <span className="source-field-label db-clip">{title}</span>}
            {cell(field)}
          </div> : <Fragment key={field}>{cell(field)}</Fragment>)}
        </article>
      })}
    </div>
  )
}

function Events({ events, byUid, nameOf, ruleOf, onOpen, mutate }: Pick<DiscoveryBrowserProps, 'onOpen' | 'mutate'> & {
  events: DiscoveryEvent[]; byUid: Map<string, DiscoveryItem>; nameOf: NameOf; ruleOf: RuleOf
}) {
  let previous = ''
  return events.map(event => {
    const item = byUid.get(event.uid)
    if (!item) return null
    const stamp = dayLabel(new Date(event.at))
    const start = stamp !== previous
    previous = stamp
    return (
      <Fragment key={event.id}>
        {start && <h3 className="db-day">{stamp}</h3>}
        <button type="button" className="db-event" onClick={() => {
          if (!event.read) void mutate({ type: 'read', uid: event.uid }).catch(() => {})
          onOpen(item)
        }}>
          <DiscoveryIcon source={item.src} item={item} rule={ruleOf(item.src)} size={38} />
          <span className="db-text">
            <strong>{!event.read && <i aria-label={t('unread')} />}{event.title || item.title}</strong>
            <span>{event.detail}</span>
          </span>
          <span className="db-event-meta"><SourceTag item={item} name={nameOf(item.src)} rule={ruleOf(item.src)} />
            <time dateTime={event.at}>{timeLabel(event.at, true)}</time>
          </span>
        </button>
      </Fragment>
    )
  })
}

// Keep the submitted request separate from the search draft. A slow response (even after
// cancellation) must never append to a newer chart or a different keyword.
function useSourcePages(query: DiscoveryQueryFn) {
  const pending = useRef('')
  const [request, setRequest] = useState<DiscoveryQuery>()
  const [result, setResult] = useState<DiscoveryResult>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const cancel = () => {
    const id = pending.current
    pending.current = ''
    if (id) void window.desktopApi?.discovery?.cancel(id).catch(() => {})
  }
  useEffect(() => cancel, [])
  const reset = () => {
    cancel()
    setLoading(false)
    setError('')
    setRequest(undefined)
    setResult(undefined)
  }
  const load = async (params: DiscoveryQuery) => {
    cancel()
    const id = crypto.randomUUID()
    pending.current = id
    setLoading(true)
    setError('')
    setRequest(params)
    // Keep the parent selector when opening a collection, never the previous chart's items.
    const parent = request?.source === params.source && request.chart === params.chart && request.accountId === params.accountId
      && request.category === params.category && (params.collectionId || params.cursor) ? result?.collections : undefined
    if (!params.cursor) setResult(parent?.length ? { items: [], collections: parent } : undefined)
    try {
      const page = await query({ ...params, requestId: id })
      if (pending.current !== id) return
      const items = new Map((params.cursor ? result?.items : [])?.map(item => [item.uid, item]))
      for (const item of page.items) items.set(item.uid, item)
      const collections = parent?.length ? parent : page.collections
      setResult({ ...page, collections, items: [...items.values()], filtered: (params.cursor ? result?.filtered ?? 0 : 0) + (page.filtered ?? 0) })
    } catch (reason) {
      if (pending.current === id) setError(reason instanceof Error && reason.message ? reason.message : t('failed'))
    } finally {
      if (pending.current === id) { pending.current = ''; setLoading(false) }
    }
  }
  const more = () => {
    if (request && result?.next && !loading) void load({ ...request, cursor: result.next, page: (request.page ?? 1) + 1 })
  }
  return { request, result, loading, error, load, more, reset }
}

type ParamProps = {
  paramValues: DiscoveryParamValues
  selectParam: (name: string, value: string | string[]) => DiscoveryParamValues
}
type AccountProps = { accountControl?: ReactNode; accountVersion?: string; accountActive?: boolean }

export function ParamControl({ param, value, onChange }: {
  param: DiscoveryParam; value: string | string[]; onChange: (value: string | string[]) => void
}) {
  const id = useId()
  const label = getLocale() === 'en' ? param.labelEn || param.label : param.label
  const [draft, setDraft] = useState<string>()
  function commit(input: HTMLInputElement) {
    setDraft(undefined)
    if (draft === undefined) return
    if (!input.validity.valid) { toast(t('invalidParam', { name: label })); return }
    try {
      const next = discoveryParamValue(param, draft)
      if (next !== value) onChange(next)
    } catch { toast(t('invalidParam', { name: label })) }
  }
  return <div className="db-param" data-param={param.name}>
    <label htmlFor={id} title={label} className="db-clip">{label}</label>
    {param.type === 'select' || param.type === 'multi-select'
      ? <ParamChoice id={id} param={param} value={value} onChange={onChange} />
      : <input className="db-param-input" id={id} value={draft ?? value} type={param.type} autoComplete="off" maxLength={128} step={param.type === 'number' ? 'any' : undefined}
          onChange={e => setDraft(e.target.value)} onBlur={e => commit(e.currentTarget)} onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget) }
            if (e.key === 'Escape') setDraft(undefined)
          }} />}
  </div>
}

// An adapter can supply native data operations, but it receives the same resolved page as every other source.
const sourceAdapters = new Map([['app-store', AppleWorkspace]])

function sourceParams(rule: DiscoveryRule, values: DiscoveryParamValues, onChange: (name: string, value: string | string[]) => void, except?: string, hide?: string[]) {
  const params = rule.params?.filter(param => param.name !== except && !hide?.includes(param.name))
  if (!params?.length) return null
  return <div className="db-params">
    {params.map(param => <ParamControl key={param.name} param={param} value={values[param.name]}
      onChange={value => onChange(param.name, value)} />)}
  </div>
}

export function DiscoveryBrowser(props: DiscoveryBrowserProps & ParamProps & AccountProps) {
  useLocale()
  const { state, view, paramValues, selectParam } = props
  const source = view.kind === 'source' ? state.rules.find(rule => rule.id === view.id && rule.enabled) : undefined
  const page = useMemo(() => source && discoveryPage(source), [source])
  if (view.kind === 'rules' || (view.kind === 'source' && !source)) return null
  if (source && page) {
    const Adapter = source.provider && sourceAdapters.get(source.provider)
    if (Adapter) return <Adapter key={source.id} {...props} rule={source} page={page}
      paramControls={page.toolbar.includes('params') && sourceParams(source, paramValues, selectParam, 'country')} />
  }
  const browserScope = source?.browser && [source.domain, source.browser, source.auth, props.accountVersion, props.accountActive]
  const key = JSON.stringify([view.kind, view.id, browserScope, source?.version, source?.apiDomain, source?.charts, source?.categories,
    source?.parser, source?.searchRequest, source?.params, page?.blocks, page?.categories,
    page?.toolbar.filter(tool => ['params','search','charts','categories','filter','sort'].includes(tool)).sort()])
  return <BrowserPage key={key} {...props} source={source} page={page} />
}

function BrowserPage({ state, view, source, page, onView, onRefresh, onRule, onAdd, mutate, query, onOpen, paramValues, selectParam, accountControl, accountVersion, accountActive }: DiscoveryBrowserProps & ParamProps & AccountProps & { source?: DiscoveryRule; page?: DiscoveryPage }) {
  const pageBlocks = page?.blocks ?? []
  const [layoutChoice, setLayout] = useState<Layout>()
  const layout = (page && !pageBlocks.some(block => block.kind === 'utility' && block.tool === 'layout') ? undefined : layoutChoice) ?? page?.layout ?? 'list'
  const [sort, setSort] = useState<Sort>('newest')
  const [kind, setKind] = useState<DiscoveryType | 'all'>('all')
  const [filter, setFilter] = useState('')
  const [text, setText] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [category, setCategory] = useState('')
  const [chartChoice, setChartChoice] = useState('')
  const { request, result, error, loading, load, more, reset } = useSourcePages(query)
  const browser = !!source?.browser
  const play = isGooglePlayRule(source)
  const accountVersionRef = useRef(accountVersion)
  useEffect(() => {
    if (browser || accountVersionRef.current === accountVersion) return
    accountVersionRef.current = accountVersion
    if (request && (!request.chart || charts.some(c => c.label === request.chart))) {
      const context = request.kind === 'search' ? 'search' : request.kind === 'tab' ? 'tab' : 'list'
      void load({ ...request, page: 1, cursor: undefined, params: visibleParamValues(context, request.chart || activeChart) })
    } else if (!request && charts.length) {
      // Signing in on a guest-search view restores the default logged-in chart.
      setText(''); setChartChoice(charts[0].label)
      void load({ source: source!.id, kind: 'list', chart: charts[0].label, params: visibleParamValues('list', charts[0].label) })
    }
  }, [accountVersion])
  const scroller = useRef<HTMLDivElement>(null)
  const guestExplore = source?.guest === 'explore' && !accountActive
  const group = state.groups.find(g => view.kind === 'group' && g.id === view.id)
  const updates = view.kind === 'updates'
  const watching = view.kind === 'watching'
  const hasViewBlock = pageBlocks.some(block => block.kind === 'filter' && block.filter.widget === 'view')
  const charts = source && hasViewBlock
    ? source.charts.filter(c => discoveryChartEnabled(source, c) && (!c.requiresAccount || accountActive))
    : []
  const tabCharts = browser ? [] : charts.filter(c => !c.requiresAccount)
  const activeChart = request?.chart || (browser ? '' : chartChoice || charts[0]?.label || '')
  const activeChartDef = source?.charts.find(chart => chart.label === activeChart)
  const collection = activeChartDef?.browser?.collection
  const collectionLabel = collection && (getLocale() === 'en' ? collection.labelEn || collection.label : collection.label)
  const resolvedBlocks = resolveDiscoveryBlocks(pageBlocks, {
    context: request?.kind === 'search' ? 'search' : request?.kind === 'tab' ? 'tab' : 'list',
    chartKey: activeChartDef ? chartKeyOf(activeChartDef) : activeChart, chartLabel: activeChart, signedIn: !!accountActive,
  })
  const hasFilterBlock = (widget: 'view' | 'category' | 'search' | 'param' | 'local') =>
    resolvedBlocks.some(block => block.kind === 'filter' && block.filter.widget === widget)
  // Only currently visible param filters may affect the next request. Visibility is evaluated for the
  // target context (e.g. search filters before the search request exists).
  const visibleParamValues = (context: 'list' | 'search' | 'tab', chart = activeChart, values = paramValues): DiscoveryParamValues => {
    const chartDef = source?.charts.find(item => item.label === chart)
    const shown = resolveDiscoveryBlocks(pageBlocks, { context, chartKey: chartDef ? chartKeyOf(chartDef) : chart, chartLabel: chart, signedIn: !!accountActive })
    const names = new Set(shown.flatMap(block => block.kind === 'filter' && block.filter.widget === 'param' ? [block.filter.ref] : []))
    return Object.fromEntries(Object.entries(values).filter(([name]) => names.has(name))) as DiscoveryParamValues
  }
  const canSearch = !!source && !browser && hasFilterBlock('search') && discoveryPageRequest(source, source.searchRequest)
  const linkOnly = browser ? !request : !!source && !discoveryPageRequest(source, source.request) && charts.length === 0 && !canSearch
  const categories = source && hasFilterBlock('category')
    ? source.categories.filter(c => c.enabled && (!c.chart || c.chart === activeChart)
      && (c.kind !== 'list' || discoveryPageRequest(source, c.request))) : []
  const byUid = useMemo(() => new Map(state.items.map(item => [item.uid, item])), [state.items])
  const names = new Map(state.rules.map(rule => [rule.id, discoveryName(rule)]))
  const rules = new Map(state.rules.map(rule => [rule.id, rule]))
  const ruleOf = (src: string) => rules.get(src)
  const enabled = new Set(state.rules.filter(rule => rule.enabled).map(rule => rule.id))
  const store = storeRule(state.rules)
  if (store) for (const rule of state.rules) if (rule.provider === store.provider) enabled.add(rule.id)
  const nameOf = (src: string) => names.get(src) ?? src
  const title = source ? nameOf(source.id) : group?.name || t(updates ? 'updates' : watching ? 'watching' : 'library')
  const types = itemTypes.filter(type => !['post', 'article'].includes(type) || state.items.some(item => item.type === type))
  const keyword = text.trim()
  const needle = request && canSearch ? '' : keyword.toLowerCase()
  const matches = (item: DiscoveryItem, event?: DiscoveryEvent) => {
    if (!needle) return true
    const saved = byUid.get(item.uid)
    return [item.title, item.author, item.id, item.url, item.lang, item.category, nameOf(item.src), saved?.note, item.snapshot ? item.description : '',
      saved?.tags?.join(' '), item.extra?.map(f => `${f.label} ${f.value}`).join(' '), event?.title, event?.detail]
      .join(' ').toLowerCase().includes(needle)
  }
  const events = updates ? state.events.filter(event => {
    const item = byUid.get(event.uid)
    return item && matches(item, event)
  }).sort((a, b) => b.at.localeCompare(a.at)) : []
  const unread = updates ? state.events.filter(e => byUid.has(e.uid) && !e.read).length : 0
  const browsing = !!source && !linkOnly
  const sourceFilter = filter.startsWith('src:') ? filter.slice(4) : ''
  const filteredRule = rules.get(sourceFilter)
  const items = updates ? [] : (browsing ? result?.items ?? [] : state.items).filter(item => {
    if (source && item.src !== source.id || watching && !item.subscribed || group && !item.groupIds?.includes(group.id)) return false
    if (kind !== 'all' && item.type !== kind) return false
    if (filter === 'watch' && !byUid.get(item.uid)?.subscribed || filter === 'saved' && !byUid.has(item.uid)) return false
    if (sourceFilter && !(filteredRule ? matchesSource(item, filteredRule) : item.src === sourceFilter)) return false
    return matches(item)
  })
  if (!request) {
    if (sort === 'name') items.sort((a, b) => a.title.localeCompare(b.title, getLocale()))
    else if (sort === 'recent') items.sort((a, b) => (updatedAt(b) ?? '').localeCompare(updatedAt(a) ?? ''))
    else if (sort === 'oldest') items.reverse()
  }
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [sort, filter, kind, needle, category, request?.chart, request?.collectionId, request?.keyword, request?.params, layout])

  const runList = (chart: string, nextCategory = category) => {
    if (browser && !chart) { reset(); setText(''); setChartChoice(''); setCategory(''); setFilter(''); return }
    if (!source || !charts.some(c => c.label === chart)) return
    setText('')
    if (browser) { setSort('newest'); setFilter('') }
    setChartChoice(chart)
    void load({ source: source.id, kind: 'list', chart, category: nextCategory || undefined, params: visibleParamValues('list', chart) })
  }
  const requestUnavailable = !!request?.chart && !charts.some(c => c.label === request.chart)
  useEffect(() => {
    if (!requestUnavailable) return
    if (charts[0] && !browser) runList(charts[0].label, '')
    else { reset(); setChartChoice(''); setCategory('') }
  }, [requestUnavailable, charts.length])
  const accountMenu = isValidElement(accountControl)
    ? cloneElement(accountControl as ReactElement<AccountControlProps>, {
        modules: charts.filter(c => c.requiresAccount).map(c => ({
          key: c.label,
          label: discoveryChartLabel(source!, c),
          active: request?.chart === c.label,
          onSelect: () => runList(c.label, ''),
        })),
      })
    : accountControl
  // Browser views always open local favorites first, including after account switches.
  useEffect(() => {
    if (!browser && charts.length) runList(charts[0].label, '')
  }, [])
  useEffect(() => setLayout(undefined), [page?.layout])
  const clear = () => {
    if (browser) {
      setText(''); setFilter('')
    } else if (linkOnly) {
      reset(); setText(''); setFilter(''); setCategory('')
    } else {
      setText(''); setFilter(''); setCategory('')
      if (activeChart) runList(activeChart, '')
      else reset()
    }
    setKind('all'); setSort('newest')
  }
  const chooseChart = (chart: string) => {
    const keep = !!category && !!source?.categories.some(c => c.enabled && c.label === category && (!c.chart || c.chart === chart))
    if (!keep) setCategory('')
    runList(chart, keep ? category : '')
  }
  const runSearch = () => {
    if (!keyword || !source || !canSearch) return
    const scope = play ? {} : { chart: activeChart || undefined, category: category || undefined }
    void load({ source: source.id, kind: 'search', ...scope, keyword, params: visibleParamValues('search', activeChart) })
  }
  const clearSearch = () => {
    setText('')
    if (request?.kind !== 'search') return
    if (activeChart) runList(activeChart)
    else reset()
  }
  const changeParam = (name: string, value: string | string[]) => {
    const next = selectParam(name, value)
    const context = request?.kind === 'search' ? 'search' : request?.kind === 'tab' ? 'tab' : 'list'
    if (request) void load({ ...request, page: 1, cursor: undefined, params: visibleParamValues(context, request.chart || activeChart, next) })
  }
  const selectCategory = (label: string) => {
    setCategory(label)
    if (request) void load({ ...request, page: 1, cursor: undefined, category: label || undefined })
    else if (charts.length) runList(activeChart || charts[0].label, label)
  }
  const refresh = async () => {
    if (request) return load({ ...request, page: 1, cursor: undefined, force: true })
    setRefreshing(true)
    try { await onRefresh() } catch { /* Already reported. */ } finally { setRefreshing(false) }
  }
  const markRead = () => {
    void mutate({ type: 'read' }).then(() => toast(t('readDone'))).catch(() => {})
  }
  const filters: DropdownItem[] = [option('', t('any'), !filter, () => setFilter(''))]
  if (!watching && !linkOnly) filters.push(option('watch', t('onlyWatching'), filter === 'watch', () => setFilter('watch')))
  if (request) filters.push(option('saved', t('onlySaved'), filter === 'saved', () => setFilter('saved')))
  if (!source) {
    const ids = new Set([...names.keys(), ...state.items.map(item => item.src)])
    Array.from(ids).forEach((id, i) => filters.push({
      ...option(`src:${id}`, nameOf(id), filter === `src:${id}`, () => setFilter(`src:${id}`)),
      dividerBefore: i === 0, sectionLabel: i === 0 ? t('sources') : undefined,
    }))
  }
  const filterName = filters.find(f => f.key === filter)?.label
  const ranked = request?.kind === 'list' && (play || !categories.some(c => c.label === category && c.kind === 'list'))
  const ranking = ranked ? (play ? result?.items : items) : undefined
  const searchHint = browser && request ? t('browserLoadedSearch') : updates ? t('searchUpdates') : guestExplore ? t('searchGuest', { source: title }) : source ? !canSearch ? t('searchLocal') : play ? t('searchPlay') : source.type === 'repo' ? t('searchRepos') : t('searchSource') : t('search')
  const search = (
    <form className="db-search" role="search" onSubmit={e => { e.preventDefault(); runSearch() }}>
      <div className="task-search">
        <IconSearch size={15} />
        <input aria-label={searchHint} placeholder={searchHint} value={text}
          onChange={e => { if (!e.target.value) clearSearch(); else setText(e.target.value) }} />
        {text && <button className="task-search-clear" type="button" aria-label={t('clear')} title={t('clear')}
          onClick={clearSearch}><IconX size={13} /></button>}
      </div>
      {canSearch && <button className="db-btn" type="submit" disabled={!keyword}>{t('searchOnline')}</button>}
    </form>
  )
  const refreshButton = <button type="button" className="db-icon-btn" title={t('refresh')} aria-label={t('refresh')}
    disabled={loading || refreshing} onClick={() => void refresh()}><IconRefresh className={refreshing || loading ? 'db-spin' : ''} size={17} /></button>
  const filterButton = filters.length > 1 && <Dropdown width={190} align="right" maxHeight={310} items={filters} trigger={(
    <button type="button" title={t('filter')} aria-label={t('filter')} className={`db-icon-btn${filter ? ' db-accent' : ''}`}><IconFilter size={16} /></button>
  )} />
  const sortButton = !request && <Dropdown width={176} align="right" items={order.map(o => option(o, t(o), o === sort, () => setSort(o)))} trigger={(
    <button type="button" title={t('sort', { name: t(sort) })} aria-label={t('sort', { name: t(sort) })}
      className={`db-icon-btn${sort !== 'newest' ? ' db-accent' : ''}`}><IconArrowsSort size={16} /></button>
  )} />
  const layoutButton = <SourceLayoutControl value={layout} onChange={setLayout} />
  const displayDomain = browser ? source.domain : source?.apiDomain
  const status = request && source && <div className="db-status" role="status">
    <IconCloudDownload size={15} /><strong className="db-clip" title={displayDomain}>{displayDomain}</strong>
    {result && <span>{t('fetched', { count: result.items.length })}</span>}
    {result?.cached && <span>{t(result.status === 'stale' ? 'stale' : 'cached')}</span>}
    {!!result?.filtered && <span>{t('filtered', { count: result.filtered })}</span>}
    {loading && <><span>{t('loading')}</span><button type="button" onClick={() => reset()}>{t('cancel')}</button></>}
  </div>
  const filtered = !!(needle || filter || kind !== 'all' || (request && !browser))
  const noItems = !loading && !error && !(updates ? events.length : items.length)
  const guestSearchOnly = guestExplore && !request
  const collectionIndex = collection?.indexOnly && !request?.collectionId
  const emptyTitle = filtered ? t('noMatch') : collectionIndex ? (result?.collections?.length ? collectionLabel : t('browserNoCollections'))
    : browser && request ? t('browserEmpty') : updates ? t('noUpdates') : watching ? t('noSubscriptions') : guestSearchOnly ? searchHint : t('empty')
  const addLabel = linkOnly ? t('addLink') : t('add')
  const last = result?.fetchedAt || (!browser && state.logs.find(entry => entry.ok && (!source || entry.source === source.id))?.at)
  const headerTools = resolvedBlocks.filter(block => block.kind === 'utility' && (block.tool === 'status' || block.tool === 'refresh'))
    .map(block => (block as { kind: 'utility'; tool: 'status' | 'refresh' }).tool)
  const isRowBlock = (block: DiscoveryPageBlock) => block.kind === 'filter' && (block.filter.zone === 'row'
    || (block.filter.widget === 'category' && (block.filter.control ?? page?.categories) === 'tabs'))
  const blockNode = (block: DiscoveryPageBlock): ReactNode => {
    if (block.kind === 'utility') {
      if (block.tool === 'status' || block.tool === 'refresh') return null
      if (block.tool === 'layout') return layoutButton
      if (block.tool === 'sort') return sortButton
      return null
    }
    const filter = block.filter
    if (filter.widget === 'view') return tabCharts.length ? <SourceChartControl value={request?.chart ?? ''} onChange={chooseChart} control={filter.control}
      items={tabCharts.map(c => ({ value: c.label, label: discoveryChartLabel(source!, c) }))} /> : null
    if (filter.widget === 'category') {
      const style = filter.control === 'tabs' ? 'tabs' : filter.control && filter.control !== 'auto' ? 'menu' : page!.categories
      const allLabel = activeChartDef && filter.allLabel === activeChartDef.label ? discoveryChartLabel(source!, activeChartDef) : filter.allLabel
      return categories.length ? <SourceCategoryControl page={{ ...page!, categories: style }} value={category} onChange={selectCategory} allLabel={allLabel}
        items={categories.map(c => ({ value: c.label, label: play && getLocale() === 'en' && c.labelEn ? c.labelEn : c.label }))} /> : null
    }
    if (filter.widget === 'search') return search
    if (filter.widget === 'local') return filterButton
    if (filter.widget === 'param') {
      const current = source?.params?.find(param => param.name === filter.ref)
      if (!current) return null
      const param = filter.label || filter.labelEn ? { ...current, ...(filter.label ? { label: filter.label } : {}), ...(filter.labelEn ? { labelEn: filter.labelEn } : {}) } : current
      return <ParamControl key={param.name} param={param} value={paramValues[param.name]} onChange={value => changeParam(param.name, value)} />
    }
    return null
  }
  const renderedBlocks = resolvedBlocks.flatMap((block, index) => {
    const node = blockNode(block)
    return node ? [{ block, node, key: (block.kind === 'filter' ? block.filter.id : block.tool) + ':' + index }] : []
  })
  const rowBlocks = renderedBlocks.filter(({ block }) => isRowBlock(block))
  const inlineBlocks = renderedBlocks.filter(({ block }) => !isRowBlock(block))
  const headerControls = browser ? (request ? <>{status}{headerTools.includes('refresh') && refreshButton}</> : undefined) : headerTools.length
    ? headerTools.map(tool => <Fragment key={tool}>{tool === 'status' ? status : refreshButton}</Fragment>)
    : undefined
  return (
    <section className="db-page" data-provider={play ? source?.provider : undefined} aria-label={title}>
      {source && page ? <>
        <SourcePageHeader rule={source} page={page}
          onEdit={() => onRule(source)} onAdd={onAdd} addLabel={addLabel} accountControl={accountMenu} controls={headerControls} />
        {inlineBlocks.length > 0 && <div className="source-tools db-tools">
          {inlineBlocks.map(({ block, node, key }) => <div key={key} data-page-tool={blockTool(block)}>{node}</div>)}
        </div>}
        {browser && hasFilterBlock('view') && charts.length > 0 && <div className="source-category-row" data-browser-views>
          <SourceCategoryControl page={{ ...page, categories: 'tabs' }} value={activeChart} allLabel={t('local')}
            items={charts.map(c => ({ value: c.label, label: discoveryChartLabel(source, c) }))} onChange={chooseChart} />
          {collection && !!result?.collections?.length && request && <SourceCategoryControl page={{ ...page, categories: 'menu' }}
            items={result.collections.map(row => ({ value: row.id, label: row.label }))} value={request.collectionId || ''}
            allLabel={collectionLabel}
            onChange={id => { setText(''); void load({ ...request, collectionId: id || undefined, page: 1, cursor: undefined }) }} />}
        </div>}
        {rowBlocks.length > 0 && <div className="source-category-row" data-page-tool="categories">
          {rowBlocks.map(({ node, key }) => <Fragment key={key}>{node}</Fragment>)}
        </div>}
      </> : <>
        <header className="db-header">
          <h1 className="db-title"><span className="db-clip" title={title}>{title}</span><span className="db-count">{updates ? unread : items.length}</span></h1>
          {updates && <button type="button" className="db-btn" onClick={markRead} disabled={!unread} title={t('markRead')} aria-label={t('markRead')}>
            <IconChecks size={16} /><span>{t('markRead')}</span>
          </button>}
          {refreshButton}
          <button type="button" className="btn-primary db-btn" title={addLabel} aria-label={addLabel} onClick={onAdd}><IconPlus size={15} /><span>{addLabel}</span></button>
        </header>
        <div className={`db-tools${updates ? ' db-updates' : ''}`}>
          {!updates && <div className="task-tabs db-types" role="group" aria-label={t('types')}>
            {(['all', ...types] as const).map(k => <button key={k} type="button" className={kind === k ? 'active' : ''}
              aria-pressed={kind === k} onClick={() => setKind(k)}>{t(k)}</button>)}
          </div>}
          {search}
          {!updates && <div className="db-view-controls">{filterButton}{sortButton}{layoutButton}</div>}
        </div>
      </>}
      {(filter || (!request && sort !== 'newest')) && <div className="db-chips">
        {filter && <button type="button" onClick={() => setFilter('')}><IconX size={13} /><span className="db-clip">{filterName}</span></button>}
        {!request && sort !== 'newest' && <button type="button" onClick={() => setSort('newest')}><IconX size={13} />{t('sort', { name: t(sort) })}</button>}
      </div>}
      <div ref={scroller} className="db-scroller" aria-busy={loading}>
        {updates && <Events events={events} byUid={byUid} nameOf={nameOf} ruleOf={ruleOf} onOpen={onOpen} mutate={mutate} />}
        {items.length > 0 && <Items items={items} byUid={byUid} enabled={enabled} nameOf={nameOf} ruleOf={ruleOf} layout={layout} groups={state.groups}
          source={source} page={page} ranking={ranking} mutate={mutate} onOpen={onOpen} onRefresh={onRefresh} />}
        {error && request && <div className="db-error" role="alert">{error}
          <button type="button" className="db-btn" onClick={() => void load({ ...request, force: true })}>{t('retry')}</button>
        </div>}
        {noItems && <div className="db-empty">
          {source ? <span className="db-empty-source-icon" aria-hidden="true"><DiscoveryIcon source={source.id} rule={source} size={40} /></span> : <IconInbox size={32} stroke={1.5} />}<strong>{emptyTitle}</strong>
          {guestSearchOnly && <p className="db-empty-hint">{t('guestHint')}</p>}
          {filtered ? <button type="button" className="db-btn" onClick={clear}>{t('reset')}</button>
            : updates || watching || group ? <button type="button" className="db-btn" onClick={() => onView({ kind: 'library' })}>{t('browse')}</button>
            : guestSearchOnly || (browser && request) ? null
            : (!page || page.actions.includes('add')) && <button type="button" className="db-btn" onClick={onAdd}><IconPlus size={15} />{addLabel}</button>}
        </div>}
        {result?.next && !error && <button type="button" className="db-btn db-more" disabled={loading} onClick={more}>{loading ? t('loading') : t('next')}</button>}
      </div>
      <footer className="db-footer">
        <span className="db-clip">{linkOnly && !browser ? t('fromLinks') : last ? t('lastFetch', { time: timeLabel(last) }) : t('local')}</span>
        <button type="button" className="db-clip" onClick={() => onView({ kind: 'rules' })}>
          {t('enabled', { count: enabled.size })}
        </button>
      </footer>
    </section>
  )
}
