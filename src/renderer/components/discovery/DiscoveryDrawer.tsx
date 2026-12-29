import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IconAdjustmentsHorizontal, IconBell, IconBellFilled, IconBookmark, IconBookmarkFilled, IconCheck,
  IconChevronDown, IconCircleDot, IconDownload, IconExternalLink, IconGitBranch, IconLink, IconPhoto, IconRefresh,
  IconStar, IconTag, IconTrash, IconVideo, IconX,
} from '@tabler/icons-react'
import type {
  DiscoveryItem, DiscoveryMutate, DiscoveryQuery, DiscoveryQueryFn, DiscoveryResult, DiscoveryRule,
  DiscoveryRuleFocus, DiscoveryState, DiscoveryTab,
} from '../../../shared/discovery'
import { isGooglePlayRule } from '../../../shared/discovery'
import { isPlayTab } from '../../../shared/discovery-play'
import { parseResponse, readMapped } from '../../../shared/discovery-engine'
import { visibleDiscoveryTab } from '../../../shared/discovery-presets'
import { MarkdownReadme } from './MarkdownReadme'
import { discoveryName } from '../../messages/discoveryBrowser'
import { discoveryDetailT as t, discoveryTabLabel } from '../../messages/discoveryDetail'
import { useLocale } from '../../use-locale'
import { DrawerShell } from '../common/DrawerShell'
import { useDrawerResize } from '../common/useDrawerResize'
import { useDrawerTabReporter } from '../common/DrawerTabContext'
import { confirmDialog } from '../common/confirm'
import { useDrawerOutsideClose } from '../common/useDrawerOutsideClose'
import { toast } from '../common/Toast'
import { DiscoveryIcon, isCachedDiscoveryImage } from './DiscoveryIcon'
import { DiscoveryArticle } from './DiscoveryArticle'
import { GooglePlayDetails } from './GooglePlayDetails'
import { playMarketParams } from './sourceIdentity'
import { DiscoveryCacheContext, type DiscoveryCacheActions, type DiscoveryCacheView } from './discovery-cache-host'
import './detail.css'

type Row = Record<string, unknown>
type TabProps = { item: DiscoveryItem; tab: DiscoveryTab; query: DiscoveryQueryFn; rule?: DiscoveryRule; onOverview?: (row: Row) => void }

function itemFields(item: DiscoveryItem): Row {
  const extra = Object.fromEntries((item.extra ?? []).map(({ key, value }) => [key, value]))
  return { ...item.raw, ...item, ...extra }
}

function present(value: unknown) {
  return value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length > 0)
}

function guestArticleRow(item: DiscoveryItem): Row {
  const card = item.raw?.note_card && typeof item.raw.note_card === 'object' ? item.raw.note_card as Row : {}
  const user = card.user && typeof card.user === 'object' ? card.user as Row : {}
  const info = card.interact_info && typeof card.interact_info === 'object' ? card.interact_info as Row : {}
  const cover = card.cover && typeof card.cover === 'object' ? card.cover as Row : {}
  const time = Number(card.time)
  return {
    title: card.title, content: card.desc, author: user.nickname, authorAvatar: user.avatar,
    tags: card.tag_list, images: card.image_list, poster: cover.url_default, type: card.type,
    likes: info.liked_count, collects: info.collected_count, comments: info.comment_count, shares: info.share_count,
    ...(Number.isFinite(time) && time > 0 ? { date: new Date(time * 1000).toLocaleString() } : {}),
  }
}

function text(value: unknown): string {
  if (value == null) return ''
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)
}

function webLink(value: unknown): string {
  if (typeof value !== 'string' || !/^https?:[/][/]/i.test(value)) return ''
  try {
    const url = new URL(value)
    return url.username || url.password ? '' : url.href
  } catch { return '' }
}

async function openLink(url: string) {
  try {
    const result = await window.desktopApi.app.openUrl(url)
    if ('error' in result) toast(t('openFailed'))
  } catch { toast(t('openFailed')) }
}

function Link({ url, children }: { url: string; children?: ReactNode }) {
  const href = webLink(url)
  if (!href) return <>{children ?? url}</>
  return <button type="button" className="dd-link" title={href} onClick={() => void openLink(href)}>
    {children ?? href}<IconExternalLink size={14} />
  </button>
}

function cancelRequest(id: string | null) {
  if (id) void window.desktopApi?.discovery?.cancel(id).catch(() => undefined)
}

// Mount once per submitted search or item/tab. Never replace good pages with an error or a late reply.
export function DiscoveryPages({ request, query, children }: {
  request: DiscoveryQuery; query: DiscoveryQueryFn; children: (result: DiscoveryResult) => ReactNode
}) {
  const pending = useRef<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [result, setResult] = useState<DiscoveryResult>()
  const [page, setPage] = useState(0)
  const [retryNext, setRetryNext] = useState(false)

  async function load(more = false, force = false) {
    if (pending.current) return
    const requestId = crypto.randomUUID()
    pending.current = requestId
    setBusy(true)
    setRetryNext(more)
    setError('')
    const nextPage = more ? page + 1 : 1
    try {
      const data = await query({ ...request, requestId, page: nextPage, cursor: more ? result?.next : undefined, force })
      if (pending.current !== requestId) return
      setPage(nextPage)
      setResult(more && result ? {
        ...data,
        items: [...new Map([...result.items, ...data.items].map(item => [item.uid, item])).values()],
        rows: [...(result.rows ?? []), ...(data.rows ?? [])],
        filtered: (result.filtered ?? 0) + (data.filtered ?? 0),
      } : data)
    } catch (reason) {
      if (pending.current === requestId) setError(reason instanceof Error ? reason.message : t('failed'))
    } finally {
      if (pending.current === requestId) { pending.current = null; setBusy(false) }
    }
  }

  function cancel() {
    cancelRequest(pending.current)
    pending.current = null
    setBusy(false)
  }

  useEffect(() => {
    void load()
    return () => { cancelRequest(pending.current); pending.current = null }
  }, [])

  const status = [
    busy ? t('loading') : '', result?.cached ? t('cache') : '', result?.status === 'stale' ? t('stale') : result?.status,
    result?.fetchedAt ? new Date(result.fetchedAt).toLocaleString() : '',
    result?.filtered ? t('filtered', { count: result.filtered }) : '',
  ].filter(Boolean).join(' · ')
  return <div className="dd-pages">
    <div className="dd-line dd-query">
      <span className="dd-grow" role="status">{status}</span>
      {busy ? <button className="dd-tool" onClick={cancel}><IconX size={14} />{t('cancel')}</button>
        : <button className="dd-tool" onClick={() => void load(Boolean(error && retryNext), true)}>
          <IconRefresh size={14} />{t(error ? 'retry' : result ? 'refresh' : 'load')}
        </button>}
    </div>
    {error && <p className="dd-alert" role="alert">{error}{result && ` · ${t('stale')}`}</p>}
    {result && children(result)}
    {result?.next && !error && <button className="dd-tool dd-next" disabled={busy} onClick={() => void load(true)}>
      {t('next')}<IconChevronDown size={14} />
    </button>}
  </div>
}

function Fields({ entries }: { entries: [string, unknown][] }) {
  const values = entries.filter(([, value]) => present(value))
  if (!values.length) return null
  return <dl className="dd-fields">{values.map(([label, value], i) => (
    <div key={i}><dt>{label}</dt><dd>{webLink(value) ? <Link url={text(value)} /> : text(value)}</dd></div>
  ))}</dl>
}

function Overview({ item }: { item: DiscoveryItem }) {
  const raw = item.raw ?? {}
  const repo = item.type === 'repo'
  return <>
    {item.description && <p className="dd-prose">{item.description}</p>}
    <h4 className="dd-heading">{t(repo ? 'repository' : 'details')}</h4>
    <Fields entries={[
      [t(repo ? 'repositoryId' : 'id'), item.id], [t('author'), item.author], [t('category'), item.category],
      [t('language'), item.lang ?? raw.language], [t('version'), item.version],
      ...(repo ? [
        ['Stars', raw.stargazers_count ?? item.metric], ['Forks', raw.forks_count ?? raw.forks],
        ['Issues', raw.open_issues_count], [t('branch'), raw.default_branch],
        [t('license'), readMapped(raw, 'license.name')],
      ] as [string, unknown][] : []),
      [t('updated'), text(raw.updated_at ?? item.updatedAt).slice(0, 10)],
    ]} />
  </>
}


function RowContent({ item, tab, row, index }: { item: DiscoveryItem; tab: DiscoveryTab; row: Row; index: number }) {
  const fields = (...used: string[]) => <Fields entries={Object.entries(row).filter(([key]) => !used.includes(key))
    .map(([key, value]) => [tab.parser?.fields.find(field => field.key === key)?.label || key, value])} />
  const url = webLink(row.url ?? row.html_url)
  const date = text(row.date).slice(0, 10)
  switch (tab.kind) {
    case 'release': case 'versions': {
      const version = text(row.version ?? row.tag_name)
      const href = url || (item.src === 'github' && version ? `${item.url}/releases/tag/${encodeURIComponent(version)}` : '')
      return <>
        <div className="dd-line"><IconTag size={16} /><strong className="dd-grow"><Link url={href}>{version}</Link></strong><time>{date}</time></div>
        <p className="dd-prose">{text(row.notes ?? row.body)}</p>
        {fields('version', 'tag_name', 'date', 'notes', 'body', 'url', 'html_url')}
      </>
    }
    case 'issues': {
      const id = text(row.id ?? row.number)
      const href = url || (item.src === 'github' && /^\d+$/.test(id) ? `${item.url}/issues/${id}` : '')
      return <>
        <div className="dd-line"><IconCircleDot size={16} /><strong className="dd-grow"><Link url={href}>{text(row.title)}</Link></strong>
          {present(row.category) && <span className="dd-chip">{text(row.category)}</span>}
        </div>
        <div className="dd-meta">{[id && `#${id}`, date, present(row.count) && t('comments', { count: text(row.count) })].filter(Boolean).join(' · ')}</div>
        {fields('id', 'number', 'title', 'category', 'date', 'count', 'url', 'html_url')}
      </>
    }
    case 'gallery': case 'video': {
      const video = tab.kind === 'video'
      const media = webLink(row[video ? 'video' : 'image'] ?? row.src ?? row.url ?? row.value)
      return <>
        {media && <Link url={media}>{video ? <IconVideo size={16} /> : <IconPhoto size={16} />}
          {text(row.title) || t(video ? 'video' : 'image', { number: index + 1 })}</Link>}
        {fields(...(media ? ['image', 'video', 'src', 'url', 'title', 'value'] : []))}
      </>
    }
    case 'comments': case 'reviews': case 'body': case 'author': case 'overview': case 'text': {
      const title = text(row.title)
      const content = text(row.content ?? row.description ?? row.body ?? row.value)
      return <>
        {title && <strong><Link url={url}>{title}</Link></strong>}
        <div className="dd-meta">{[text(row.author), date, present(row.stars) && `★ ${text(row.stars)}`].filter(Boolean).join(' · ')}</div>
        {content && <p className="dd-prose">{content}</p>}
        {fields('title', 'description', 'content', 'body', 'value', 'author', 'date', 'stars', ...(title ? ['url', 'html_url'] : []))}
      </>
    }
    default:
      if (row.value && typeof row.value === 'object') return <><Fields entries={Object.entries(row.value)} />{fields('value')}</>
      return fields()
  }
}

function TabRows({ rows, tab, item }: Pick<TabProps, 'tab' | 'item'> & { rows: Row[] }) {
  if (!rows.length) return <p className="dd-meta">{t('empty')}</p>
  const first = rows[0]
  if (tab.kind === 'readme') {
    const content = text(first.description ?? first.value)
    return content ? <MarkdownReadme content={content} /> : <p className="dd-meta">{t('empty')}</p>
  }
  if (tab.kind === 'json') {
    const data = rows.length > 1 ? rows : Object.keys(first).length === 1 && 'value' in first ? first.value : first
    return <pre className="dd-code">{JSON.stringify(data, null, 2)}</pre>
  }
  if (tab.kind === 'article') return <DiscoveryArticle item={item} row={first} />
  return <>{rows.map((row, index) => <article className="dd-record" key={index}>
    <RowContent row={row} item={item} tab={tab} index={index} />
  </article>)}</>
}

function localContent(item: DiscoveryItem, tab: DiscoveryTab) {
  const data = itemFields(item)
  try {
    if (tab.parser) return <TabRows rows={parseResponse(tab.parser, data).output} item={item} tab={tab} />
    if (tab.kind === 'overview' && !tab.field) return <Overview item={item} />
    const defaults: Partial<Record<DiscoveryTab['kind'], unknown>> = {
      json: item.raw ?? data, fields: item.raw ?? data, text: item.description,
      author: item.author && { author: item.author }, body: item.description ?? data.body,
      gallery: data.images ?? data.screens, video: data.video ?? data.videos,
    }
    const value = tab.field ? readMapped(data, tab.field) : defaults[tab.kind] ?? data[tab.kind]
    if (!present(value)) return <p className="dd-meta">{tab.field ? t('notFound', { field: tab.field }) : t('empty')}</p>
    if (tab.kind === 'json') return <pre className="dd-code">{JSON.stringify(value, null, 2)}</pre>
    const rows = (Array.isArray(value) ? value : [value]).map(v => v && typeof v === 'object' ? v as Row : { value: v })
    return <TabRows rows={rows} item={item} tab={tab} />
  } catch (error) {
    return <p className="dd-alert" role="alert">{error instanceof Error ? error.message : t('failed')}</p>
  }
}

export function DiscoveryTabContent({ item, tab, query, rule, onOverview }: TabProps) {
  useLocale()
  if (!visibleDiscoveryTab(tab, item)) return null
  if (item.raw?.guest === true) return <div className="dd-content">
    <p className="dd-guest-note">{t('guestDetailNote')}</p>
    {tab.kind === 'article' && <DiscoveryArticle item={item} row={guestArticleRow(item)} />}
  </div>
  const play = isGooglePlayRule(rule)
  const playKind = play && isPlayTab(tab.kind) ? tab.kind : undefined
  const key = JSON.stringify([item.uid, item.country, play && item.lang, tab.label, tab.kind, tab.path, tab.request, { ...tab.parser, sample: undefined }])
  return <div className="dd-content">
    {item.linkOnly && !play ? <p className="dd-meta">{t('linkOnly')}</p>
      : tab.path || tab.request?.path ? <DiscoveryPages key={key} query={query}
          request={{ source: item.src, kind: 'tab', item, country: item.country, params: playMarketParams(rule, item), tab: tab.label }}>
          {result => playKind
            ? <GooglePlayDetails kind={playKind} rows={result.rows ?? []} item={item} onOverview={onOverview} />
            : <TabRows item={item} tab={tab} rows={result.rows ?? []} />}
        </DiscoveryPages>
      : localContent(item, tab)}
  </div>
}

function CacheFooterButton({ view, actions }: { view: DiscoveryCacheView; actions: { current: DiscoveryCacheActions | null } }) {
  const state = view.state
  const percent = Math.max(0, Math.min(100, view.percent))
  const disabled = state === 'checking' || state === 'caching'
  const label = state === 'cached' ? t('cacheDone')
    : state === 'caching' ? t('cacheRunningPercent', { percent }) : t('cacheNow')
  function click() {
    const target = actions.current
    if (!target || target.key !== view.key) return
    if (state === 'cached') target.open()
    else if (state === 'ready' || state === 'failed') target.start()
  }
  return <button type="button" className="dd-foot-cache-button" data-cache-state={state} disabled={disabled}
    aria-busy={state === 'caching'} title={state === 'cached' ? t('openCacheFolder') : state === 'failed' ? t('cacheFailed') : undefined}
    onClick={click}>
    {state === 'caching' && <span className="dd-foot-cache-progress" role="progressbar" aria-label={t('cacheProgressLabel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <i style={{ width: `${percent}%` }} />
    </span>}
    <span className="dd-foot-cache-label">
      {state === 'cached' ? <IconCheck size={15} /> : state === 'caching' ? null : <IconDownload size={15} />}
      {label}
    </span>
  </button>
}

interface DrawerProps {
  item: DiscoveryItem; rule: DiscoveryRule; state: DiscoveryState; mutate: DiscoveryMutate; query: DiscoveryQueryFn
  onClose: () => void; onRule: (rule: DiscoveryRule, focus?: DiscoveryRuleFocus) => void
  onRefresh: (item: DiscoveryItem) => Promise<void>
}

export function DiscoveryDrawer(props: DrawerProps) {
  const { item, rule } = props
  return <ItemDrawer key={isGooglePlayRule(rule) ? JSON.stringify([item.uid, item.country, item.lang]) : item.uid} {...props} />
}

function ItemDrawer({ item: preview, rule, state, mutate, query, onClose, onRule, onRefresh }: DrawerProps) {
  const locale = useLocale()
  const play = isGooglePlayRule(rule)
  const saved = state.items.find(entry => entry.uid === preview.uid)
  // One package has one saved record. Its annotations, but not its localized listing, follow a preview.
  const item = play && saved && !preview.addedAt && !preview.linkOnly ? {
    ...preview, tags: saved.tags, note: saved.note, groupIds: saved.groupIds, subscribed: saved.subscribed,
  } : saved ?? preview
  const [overview, setOverview] = useState<Row>()
  const hero = play && overview ? {
    ...item, title: text(overview.title) || item.title, author: text(overview.author) || item.author,
    category: text(overview.category) || item.category, iconUrl: isCachedDiscoveryImage(overview.iconUrl) ? overview.iconUrl : item.iconUrl,
    country: item.country || text(overview.country), lang: item.lang || text(overview.lang),
  } : item
  const tabName = (tab: DiscoveryTab) => play && locale === 'en' && tab.labelEn ? tab.labelEn : discoveryTabLabel(tab.label)
  const refreshLabel = t(play ? 'playRefreshSaved' : 'refresh')
  const { width, resizing, startResize } = useDrawerResize({ storageKey: 'fb.discoveryDrawerWidth', defaultWidth: 580 })
  const sourceName = discoveryName(rule)
  const guest = item.raw?.guest === true
  const tabs: DiscoveryTab[] = guest
    ? [{ label: t('guestContent'), kind: 'article', path: '', field: '', enabled: true }]
    : rule.tabs.filter(tab => visibleDiscoveryTab(tab, item))
  if (!tabs.length) tabs.push({ kind: 'overview', label: t('overview'), path: '', field: '', enabled: true })
  const stacked = rule.page?.detailLayout === 'stack'
  const articleDetail = tabs.some(tab => tab.kind === 'article')
  const [label, setLabel] = useState('')
  const active = tabs.find(tab => tab.label === label) ?? tabs[0]
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<{ note?: string; tags?: string }>({})
  const tags = item.tags?.join(', ') ?? ''
  const dirty = (draft.tags ?? tags) !== tags || (draft.note ?? item.note ?? '') !== (item.note ?? '')
  const href = guest ? '' : webLink(item.url)
  const groupIds = item.groupIds ?? []
  const scroll = useRef<HTMLDivElement>(null)
  const [cacheView, setCacheView] = useState<DiscoveryCacheView | null>(null)
  const cacheActions = useRef<DiscoveryCacheActions | null>(null)
  const reportCache = useCallback((key: string, view: DiscoveryCacheView | null) => {
    setCacheView(prev => {
      if (!view) return prev?.key === key ? null : prev
      if (prev && prev.key === view.key && prev.state === view.state && prev.percent === view.percent) return prev
      return view
    })
  }, [])
  const cacheHost = useMemo(() => ({ view: cacheView, report: reportCache, actions: cacheActions }), [cacheView, reportCache])

  async function close() {
    if (dirty && !await confirmDialog({ title: t('discard'), confirmLabel: t('discardChanges'), danger: true })) return
    onClose()
  }
  useDrawerTabReporter({ label: hero.title, kind: sourceName, close }, width)
  useDrawerOutsideClose(close)
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (!document.querySelector('.overlay, [data-popover], .ins-lightbox, .dd-play-preview[open]')) void close()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  })

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try { await action() } catch { /* The mutation owner reports errors. Keep the draft for retry. */ }
    finally { setBusy(false) }
  }

  function saveDraft() {
    void run(async () => {
      const patch = {
        note: draft.note ?? item.note,
        tags: [...new Set((draft.tags ?? tags).split(/[,\uFF0C]/).map(tag => tag.trim()).filter(Boolean))],
      }
      await mutate({ type: 'edit', uid: item.uid, patch })
      setDraft({})
      toast(t('changesSaved'))
    })
  }

  async function remove() {
    if (!await confirmDialog({ title: t('removeItem', { title: item.title }), message: t('removeHint'), confirmLabel: t('remove'), danger: true })) return
    await run(async () => {
      await mutate({ type: 'remove', uid: item.uid })
      toast(t('removed'))
      onClose()
    })
  }

  async function copy() {
    try { await window.desktopApi.copyText(item.url); toast(t('copied')) }
    catch { toast(t('copyFailed')) }
  }

  return <DiscoveryCacheContext.Provider value={cacheHost}>
    <DrawerShell width={width} resizing={resizing} onResizeStart={startResize} className="dd-drawer">
    <div className="dd-line dd-head">
      <DiscoveryIcon source={item.src} rule={rule} /><strong className="dd-grow">{sourceName} · {t('details')}</strong>
      {saved && <span className="dd-meta"><IconBookmarkFilled size={14} />{t('saved')}</span>}
      <button className="dd-tool" title={t('configure')} aria-label={t('configure')}
        onClick={() => onRule(rule, { section: 'tabs', index: Math.max(0, rule.tabs.indexOf(active)) })}><IconAdjustmentsHorizontal size={17} /></button>
      <button className="dd-tool" aria-label={t('close')} title={t('close')} onClick={close}><IconX size={17} /></button>
    </div>
    <div className="dd-scroll" ref={scroll}>
      <div className="dd-line dd-hero">
        <DiscoveryIcon source={item.src} item={hero} rule={rule} size={56} />
        <div className="dd-grow">
          <h2>{hero.title}</h2>
          <div className="dd-meta">{[hero.author, hero.category].filter(Boolean).join(' · ')}</div>
          {play ? <div className="dd-meta">{[hero.country?.toUpperCase(), hero.lang].filter(Boolean).join(' · ')}</div> : <div className="dd-meta">
            {item.lang && <><IconGitBranch size={13} />{item.lang}</>}
            {present(item.metric) && <>{item.type === 'repo' && <IconStar size={13} />}{item.metric}</>}
            {item.version}
          </div>}
        </div>
        {href && <button className="dd-tool" title={t('copy')} aria-label={t('copy')} onClick={copy}><IconLink size={18} /></button>}
      </div>
      {!!item.extra?.length && !articleDetail && !play && <Fields entries={item.extra.map(f => [f.label || f.key, f.value])} />}
      {!stacked && <div className="dd-tabs">{tabs.map(tab => <button key={tab.label} aria-pressed={tab === active} data-tab={play ? tab.kind : undefined}
        onClick={() => { setLabel(tab.label); scroll.current?.scrollTo({ top: 0 }) }}>{tabName(tab)}</button>)}</div>}
      {stacked ? <div className="dd-stack">{tabs.map(tab => <section className="dd-block" key={tab.label}>
        <h3 className="dd-block-title">{tabName(tab)}</h3>
        {!rule.enabled && (tab.path || tab.request?.path) ? <p className="dd-meta">{t('paused')}</p>
          : <DiscoveryTabContent item={item} tab={tab} rule={rule} query={query} onOverview={setOverview} />}
      </section>)}</div>
        : !rule.enabled && (active.path || active.request?.path) ? <p className="dd-meta">{t('paused')}</p>
          : <DiscoveryTabContent item={item} tab={active} rule={rule} query={query} onOverview={setOverview} />}
      {saved && (stacked || active === tabs[0]) && <section className="dd-saved">
        <h4 className="dd-heading">{t('mySaved')}</h4>
        {!!state.groups.length && <div className="dd-groups"><span>{t('groups')}</span>
          {state.groups.map(group => {
            const selected = groupIds.includes(group.id)
            const next = selected ? groupIds.filter(id => id !== group.id) : [...groupIds, group.id]
            return <button className="dd-tool" key={group.id} aria-pressed={selected} disabled={busy}
              onClick={() => void run(() => mutate({ type: 'edit', uid: item.uid, patch: { groupIds: next } }))}>
              <i style={{ backgroundColor: group.color }} />{group.name}{selected && <IconCheck size={13} />}
            </button>
          })}
        </div>}
        <label>{t('tags')}<input className="dd-input" placeholder={t('tagsHint')} value={draft.tags ?? tags} disabled={busy}
          onChange={event => setDraft({ ...draft, tags: event.target.value })} /></label>
        <label>{t('note')}<textarea className="dd-input" rows={3} placeholder={t('noteHint')} value={draft.note ?? item.note ?? ''} disabled={busy}
          onChange={event => setDraft({ ...draft, note: event.target.value })} /></label>
      </section>}
    </div>
    <footer className="dd-line dd-foot">
      {href && <Link url={href}>{t('open')}</Link>}
      {rule.enabled && (play ? saved : !item.linkOnly) && !item.snapshot && !guest && <button className="dd-tool" data-action="refresh" title={refreshLabel} aria-label={refreshLabel} disabled={busy}
        onClick={() => void run(() => onRefresh(saved ?? item))}><IconRefresh size={17} /></button>}
      <span className="dd-grow" />
      {cacheView && <CacheFooterButton view={cacheView} actions={cacheActions} />}
      {saved ? <>
        <button className="dd-tool dd-remove" title={t('remove')} aria-label={t('remove')} disabled={busy} onClick={remove}><IconTrash size={17} /></button>
        {!saved.linkOnly && !item.snapshot && (rule.enabled || item.subscribed) && <button className="dd-tool" disabled={busy} aria-pressed={!!item.subscribed}
          title={t(item.subscribed ? 'unsubscribe' : 'subscribe')}
          onClick={() => void run(() => mutate({ type: 'edit', uid: item.uid, patch: { subscribed: !item.subscribed } }))}>
          {item.subscribed ? <IconBellFilled size={16} /> : <IconBell size={16} />}{t(item.subscribed ? 'subscribed' : 'subscribe')}
        </button>}
        {dirty && <button className="btn-primary" disabled={busy} onClick={saveDraft}>{t('saveChanges')}</button>}
      </> : <button className="btn-primary" disabled={busy} onClick={() => void run(async () => {
        await mutate({ type: 'save', item })
        toast(t('savedItem', { title: item.title }))
      })}><IconBookmark size={16} />{t('save')}</button>}
    </footer>
    </DrawerShell>
  </DiscoveryCacheContext.Provider>
}
