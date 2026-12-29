import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocale } from '../../../use-locale'
import { savedAppsMessages as t } from '../../../messages/savedApps'
import { confirmDialog } from '../../common/confirm'
import { Popover } from '../../common/Popover'
import { toast } from '../../common/Toast'
import { APP_STORE_COMMON_COUNTRIES } from '../../../../shared/appstore-storefronts'
import type { SavedAppSummary } from '../../../../shared/saved-apps'
import type { DiscoveryPage, DiscoveryParamOption } from '../../../../shared/discovery'
import type { RankingOptions } from './RankingView'
import { AppIcon } from './AppIcon'
import { AppResults, RuleChartColumns, appColumns } from './RuleChartColumns'
import {
  appStoreUrl, chartLabel, chartShortLabel, countryFlag, countryName, formatCount, formatRating,
  genreLabel, openStoreUrl, parseTime, priceLabel, relativeTime, savedAppsError, sortCountries,
  sourceTypeLabel, summaryUpdatedAt,
} from './helpers'
import { SaIcon, SaSpinner } from './icons'
import { setSavedAppsTag, useSavedAppsStore } from './store'

type SortKey = 'recent' | 'rating' | 'ratingCount' | 'updated' | 'name'
type RatingFilter = '' | '4.0' | '4.5' | '4.8'
type PriceFilter = '' | 'free' | 'paid'
type SourceFilter = '' | 'chart' | 'link' | 'search'

interface SavedFilters {
  cats: string[]
  rating: RatingFilter
  price: PriceFilter
  country: string
  source: SourceFilter
  onChart: boolean
}

const EMPTY_FILTERS: SavedFilters = { cats: [], rating: '', price: '', country: '', source: '', onChart: false }

function countFilters(filters: SavedFilters, tag: string | null): number {
  return (filters.cats.length ? 1 : 0) + (filters.rating ? 1 : 0) + (filters.price ? 1 : 0)
    + (filters.country ? 1 : 0) + (filters.source ? 1 : 0) + (tag ? 1 : 0) + (filters.onChart ? 1 : 0)
}

export function SavedView({ header, options, layout, layoutControl, onBrowse, countryOptions, saved, loading, loaded, error, onRetry, onOpenDetail, onOpenImport, onListChanged }: {
  header: ReactNode
  options?: RankingOptions
  layout: DiscoveryPage['layout']
  layoutControl: ReactNode
  onBrowse?: () => void
  countryOptions?: DiscoveryParamOption[]
  saved: SavedAppSummary[]
  loading: boolean
  loaded: boolean
  error: string | null
  onRetry: () => void
  onOpenDetail: (id: string) => void
  onOpenImport: () => void
  onListChanged: () => Promise<void> | void
}) {
  const locale = useLocale()
  const page = options?.page
  const { tag: storedTag, resetTick } = useSavedAppsStore()
  const [input, setQuery] = useState('')
  const [selectedFilters, setFilters] = useState<SavedFilters>(EMPTY_FILTERS)
  const [selectedSort, setSort] = useState<SortKey>('recent')
  // Saved apps are managed independently of the ranking page's toolbar now that source views are gone.
  const query = input
  const canFilter = true
  const filters = selectedFilters
  const tag = storedTag
  const sort = selectedSort
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null)
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null)
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const resetRef = useRef(resetTick)

  useEffect(() => {
    if (resetRef.current === resetTick) return
    resetRef.current = resetTick
    setQuery('')
    setFilters(EMPTY_FILTERS)
    setFilterAnchor(null)
    setSortAnchor(null)
    setMenu(null)
  }, [resetTick])

  const sortOptions: Array<{ key: SortKey; label: string }> = [
    { key: 'recent', label: t('sortRecent') },
    { key: 'rating', label: t('sortRating') },
    { key: 'ratingCount', label: t('sortRatingCount') },
    { key: 'updated', label: t('sortUpdated') },
    { key: 'name', label: t('sortName') },
  ]
  const sortLabel = sortOptions.find((option) => option.key === sort)?.label ?? t('sortRecent')

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const app of saved) if (app.primaryGenre) counts.set(app.primaryGenre, (counts.get(app.primaryGenre) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [saved])

  const allTags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const app of saved) for (const name of app.tags ?? []) counts.set(name, (counts.get(name) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [saved])

  const countries = useMemo(
    () => sortCountries(saved.flatMap((app) => app.storefronts ?? []), APP_STORE_COMMON_COUNTRIES),
    [saved],
  )

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = saved.filter((app) => {
      if (q) {
        const hay = [app.name, app.developer, app.bundleId, app.appleId, app.note, ...(app.tags ?? []), ...(app.names ?? [])]
          .join(' ').toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (filters.cats.length > 0 && !filters.cats.includes(app.primaryGenre)) return false
      if (filters.rating && app.rating < Number(filters.rating)) return false
      if (filters.price === 'free' && app.price > 0) return false
      if (filters.price === 'paid' && app.price <= 0) return false
      if (filters.country && !(app.storefronts ?? []).includes(filters.country)) return false
      if (filters.source && app.source?.type !== filters.source) return false
      if (tag && !(app.tags ?? []).includes(tag)) return false
      if (filters.onChart && (app.ranks ?? []).length === 0) return false
      return true
    })
    const compareLocale = locale === 'en' ? 'en' : 'zh-CN'
    return [...list].sort((a, b) => {
      switch (sort) {
        case 'rating': return b.rating - a.rating || b.ratingCount - a.ratingCount
        case 'ratingCount': return b.ratingCount - a.ratingCount
        case 'updated': return (b.primaryUpdatedAt || '').localeCompare(a.primaryUpdatedAt || '') || parseTime(b.updatedAt) - parseTime(a.updatedAt)
        case 'name': return a.name.localeCompare(b.name, compareLocale)
        default: return parseTime(b.addedAt) - parseTime(a.addedAt)
      }
    })
  }, [saved, query, filters, tag, sort, locale])

  const filterCount = countFilters(filters, tag)
  const filtering = query.trim().length > 0 || filterCount > 0

  const toggleCat = (cat: string) => {
    setFilters((prev) => ({ ...prev, cats: prev.cats.includes(cat) ? prev.cats.filter((item) => item !== cat) : [...prev.cats, cat] }))
  }
  const setSingle = <K extends 'rating' | 'price' | 'country' | 'source'>(key: K, value: SavedFilters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: prev[key] === value ? '' : value }))
  }
  const clearFilters = () => {
    setFilters(EMPTY_FILTERS)
    setSavedAppsTag(null)
  }
  const clearSearchAndFilters = () => {
    setQuery('')
    setFilters(EMPTY_FILTERS)
    setSavedAppsTag(null)
    setFilterAnchor(null)
  }

  const refreshOne = async (app: SavedAppSummary) => {
    if (busyId) return
    setBusyId(app.id)
    try {
      await window.desktopApi.savedApps.refresh(app.id, undefined, options?.rule.id, options?.params)
      toast(t('refreshOneDone', { name: app.name }))
      await onListChanged()
    } catch (err) {
      toast(savedAppsError(err, t('refreshOneFailed')))
    } finally {
      setBusyId(null)
    }
  }

  const askRemove = async (app: SavedAppSummary) => {
    if (removingId) return
    const ok = await confirmDialog({
      title: t('removeConfirmTitle', { name: app.name }),
      message: t('removeConfirmBody', { count: app.storefronts?.length ?? 0 }),
      confirmLabel: t('removeConfirmAction'),
      cancelLabel: t('cancel'),
      danger: true,
    })
    if (!ok) return
    setRemovingId(app.id)
    try {
      await window.desktopApi.savedApps.remove(app.id)
      toast(t('removedToast', { name: app.name }))
      await onListChanged()
    } catch (err) {
      toast(savedAppsError(err, t('removeFailed')))
    } finally {
      setRemovingId(null)
    }
  }

  const activeChips: Array<{ key: string; label: string; remove: () => void }> = []
  for (const cat of filters.cats) activeChips.push({ key: `cat:${cat}`, label: genreLabel(cat), remove: () => toggleCat(cat) })
  if (filters.rating) activeChips.push({ key: 'rating', label: t('ratingAtLeast', { rating: filters.rating }), remove: () => setSingle('rating', filters.rating) })
  if (filters.price) activeChips.push({ key: 'price', label: filters.price === 'free' ? t('priceFree') : t('pricePaid'), remove: () => setSingle('price', filters.price) })
  if (filters.country) activeChips.push({ key: 'country', label: t('filterCountryChip', { country: countryName(filters.country, countryOptions) }), remove: () => setSingle('country', filters.country) })
  if (filters.source) activeChips.push({ key: 'source', label: t('sourceChartPrefix', { label: sourceTypeLabel(filters.source) }), remove: () => setSingle('source', filters.source) })
  if (tag) activeChips.push({ key: 'tag', label: t('filterTagChip', { tag }), remove: () => setSavedAppsTag(null) })
  if (filters.onChart) activeChips.push({ key: 'onChart', label: t('currentOnChart'), remove: () => setFilters((prev) => ({ ...prev, onChart: false })) })

  const showSkeleton = !loaded || (loading && saved.length === 0)

  const searchControl = (
    <div className="sa-search-box">
      <SaIcon name="search" size={14} />
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('searchSavedPlaceholder')}
        aria-label={t('searchSavedLabel')}
        autoComplete="off"
      />
      {query && (
        <button type="button" className="sa-search-clear" aria-label={t('clearSearch')} title={t('clearSearch')} onClick={() => setQuery('')}>
          <SaIcon name="x" size={12} />
        </button>
      )}
    </div>
  )
  const filterControl = (
    <div className="sa-ctrl-wrap">
      <button
        type="button"
        className={`sa-btn sa-filter-btn${filterCount > 0 ? ' active' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={filterAnchor != null}
        title={t('filterTitle')}
        onClick={(event) => {
          setSortAnchor(null)
          setFilterAnchor(filterAnchor ? null : event.currentTarget)
        }}
      >
        <SaIcon name="filter" size={14} />{t('filter')}
        {filterCount > 0 && <span className="sa-filter-badge">{filterCount}</span>}
      </button>
      <Popover
        open={filterAnchor != null}
        anchor={filterAnchor}
        width={390}
        maxHeight={560}
        estimatedHeight={520}
        onOutsideClick={() => setFilterAnchor(null)}
        className="sa-pop-layer sa-filter-layer"
      >
        <div className="sa-filter-pop" onClick={(event) => event.stopPropagation()}>
          <div className="sa-filter-head">
            <h4>{t('filter')}</h4>
            <span>{t('filterHeadHint')}</span>
          </div>
          <div className="sa-filter-body">
            <div className="sa-fgroup">
              <div className="sa-fgroup-label">{t('filterCategory')}</div>
              <div className="sa-fchips">
                {categories.length === 0
                  ? <span className="sa-fgroup-empty">{t('noCategories')}</span>
                  : categories.map(([cat, count]) => (
                    <button key={cat} type="button" className={`sa-fchip${filters.cats.includes(cat) ? ' on' : ''}`} aria-pressed={filters.cats.includes(cat)} onClick={() => toggleCat(cat)}>
                      {genreLabel(cat)}<em>{count}</em>
                    </button>
                  ))}
              </div>
            </div>
            <div className="sa-fgroup">
              <div className="sa-fgroup-label">{t('filterRating')}</div>
              <div className="sa-fchips">
                {(['4.0', '4.5', '4.8'] as const).map((value) => (
                  <button key={value} type="button" className={`sa-fchip${filters.rating === value ? ' on' : ''}`} aria-pressed={filters.rating === value} onClick={() => setSingle('rating', value)}>
                    {t('ratingAtLeast', { rating: value })}
                  </button>
                ))}
              </div>
            </div>
            <div className="sa-fgroup">
              <div className="sa-fgroup-label">{t('filterPrice')}</div>
              <div className="sa-fchips">
                {(['free', 'paid'] as const).map((value) => (
                  <button key={value} type="button" className={`sa-fchip${filters.price === value ? ' on' : ''}`} aria-pressed={filters.price === value} onClick={() => setSingle('price', value)}>
                    {value === 'free' ? t('priceFree') : t('pricePaid')}
                  </button>
                ))}
              </div>
            </div>
            <div className="sa-fgroup">
              <div className="sa-fgroup-label">{t('filterCountry')}</div>
              <div className="sa-fchips">
                {countries.length === 0
                  ? <span className="sa-fgroup-empty">{t('noCountries')}</span>
                  : countries.map((code) => (
                    <button key={code} type="button" className={`sa-fchip${filters.country === code ? ' on' : ''}`} aria-pressed={filters.country === code} onClick={() => setSingle('country', code)}>
                      <span aria-hidden="true">{countryFlag(code)}</span> {countryName(code, countryOptions)}
                    </button>
                  ))}
              </div>
            </div>
            <div className="sa-fgroup">
              <div className="sa-fgroup-label">{t('filterSource')}</div>
              <div className="sa-fchips">
                {(['chart', 'link', 'search'] as const).map((value) => (
                  <button key={value} type="button" className={`sa-fchip${filters.source === value ? ' on' : ''}`} aria-pressed={filters.source === value} onClick={() => setSingle('source', value)}>
                    {sourceTypeLabel(value)}
                  </button>
                ))}
              </div>
            </div>
            <div className="sa-fgroup">
              <div className="sa-fgroup-label">{t('filterTag')}</div>
              <div className="sa-fchips">
                {allTags.length === 0
                  ? <span className="sa-fgroup-empty">{t('noTags')}</span>
                  : allTags.map(([name, count]) => (
                    <button key={name} type="button" className={`sa-fchip${tag === name ? ' on' : ''}`} aria-pressed={tag === name} onClick={() => setSavedAppsTag(tag === name ? null : name)}>
                      #{name}<em>{count}</em>
                    </button>
                  ))}
              </div>
            </div>
            <div className="sa-fgroup">
              <button type="button" className="sa-ftoggle" aria-pressed={filters.onChart} onClick={() => setFilters((prev) => ({ ...prev, onChart: !prev.onChart }))}>
                <span className={`sa-cbx${filters.onChart ? ' on' : ''}`}>{filters.onChart && <SaIcon name="check" size={11} />}</span>
                {t('filterOnChart')}
              </button>
            </div>
          </div>
          <div className="sa-filter-foot">
            <span className="sa-filter-result">{t('filterResultHint', { count: visible.length })}</span>
            <button type="button" className="sa-linklike" onClick={clearFilters}>{t('clearFilters')}</button>
            <button type="button" className="sa-btn sa-btn-primary sa-btn-sm" onClick={() => setFilterAnchor(null)}>{t('done')}</button>
          </div>
        </div>
      </Popover>
    </div>
  )
  const sortControl = (
    <div className="sa-ctrl-wrap">
      <button
        type="button"
        className="sa-btn sa-sort-btn"
        aria-haspopup="menu"
        aria-expanded={sortAnchor != null}
        onClick={(event) => {
          setFilterAnchor(null)
          setSortAnchor(sortAnchor ? null : event.currentTarget)
        }}
      >
        <SaIcon name="sort" size={14} />{t('sortPrefix', { label: sortLabel })}
        <span className="sa-chev"><SaIcon name="chevron" size={11} /></span>
      </button>
      <Popover
        open={sortAnchor != null}
        anchor={sortAnchor}
        width={200}
        maxHeight={280}
        estimatedHeight={230}
        onOutsideClick={() => setSortAnchor(null)}
        className="sa-pop-layer sa-sort-layer"
      >
        <div className="sa-menu-pop" onClick={(event) => event.stopPropagation()}>
          {sortOptions.map((option) => (
            <button
              key={option.key}
              type="button"
              className={`sa-pop-item${sort === option.key ? ' active' : ''}`}
              onClick={() => { setSort(option.key); setSortAnchor(null) }}
            >
              <span>{option.label}</span>
              {sort === option.key && <span className="sa-pop-check"><SaIcon name="check" size={12} /></span>}
            </button>
          ))}
        </div>
      </Popover>
    </div>
  )
  const count = (
    <span className="sa-toolbar-count">
      {filtering ? t('foundApps', { count: visible.length }) : t('totalApps', { count: saved.length })}
    </span>
  )

  const columns = page && appColumns(page.columns.filter(col => col.field !== 'rank'), true, options?.rule.parser)
  const showRanks = !page || (!query.trim() && page.columns.some(col => col.field === 'rank'))
  const renderRow = (app: SavedAppSummary) => {
    const ranks = [...(app.ranks ?? [])].sort((a, b) => a.rank - b.rank || a.country.localeCompare(b.country))
    const tags = app.tags ?? []
    const syncing = app.syncing || busyId === app.id
    const removing = removingId === app.id
    const menuOpen = menu?.id === app.id
    const rankBadges = showRanks && (
      <div className={page ? 'sa-saved-ranks' : 'sa-saved-ranks sa-col-ranks'}>
        {!page && syncing && (
          <span className="sa-rank-pill muted"><SaSpinner size={11} />{t('syncing')}</span>
        )}
        {ranks.slice(0, 2).map((rank) => (
          <span
            key={`${rank.country}:${rank.chart}`}
            className={`sa-rank-pill${rank.rank <= 3 ? ' hot' : ''}`}
            title={t('rankPillTitle', { country: countryName(rank.country, countryOptions), chart: chartLabel(rank.chart), rank: rank.rank })}
          >
            {t('rankPill', { code: rank.country.toUpperCase(), chart: chartShortLabel(rank.chart), rank: rank.rank })}
          </span>
        ))}
        {ranks.length > 2 && <span className="sa-rank-pill muted">{t('plusCount', { count: ranks.length - 2 })}</span>}
        {ranks.length === 0 && !syncing && <span className="sa-rank-pill muted">{t('noRank')}</span>}
      </div>
    )
    const metadata = (
      <div className={page ? 'sa-saved-meta' : 'sa-saved-meta sa-col-meta'}>
        {syncing
          ? <span className="sa-sync"><SaSpinner size={11} />{t('syncing')}</span>
          : !page && <span>{t('updatedTime', { time: relativeTime(summaryUpdatedAt(app)) })}</span>}
        {!page && <br />}
        <span>{t('fetchedCountries', { count: app.storefronts?.length ?? 0 })}</span>
        {app.syncError && (
          <>
            {!page && <br />}
            <span className="sa-sync-error" title={app.syncError}>{t('syncError')}</span>
          </>
        )}
      </div>
    )
    const title = <>
      <AppIcon src={app.iconUrl} name={app.name} size={44} />
      <div className="sa-saved-main">
        <div className="sa-saved-title-line">
          <span className="sa-saved-name" title={app.name}>{app.name}</span>
          {!page && <>
            {tags.slice(0, 2).map((name) => <span className="sa-tag-mini" key={name}>{name}</span>)}
            {tags.length > 2 && <span className="sa-tag-mini">{t('plusCount', { count: tags.length - 2 })}</span>}
          </>}
        </div>
        <div className="sa-saved-sub">
          <span>{app.developer || '—'}</span>
          {!page && <>
            {app.primaryGenre && <><span className="sa-dotsep">·</span><span>{genreLabel(app.primaryGenre)}</span></>}
            {app.rating > 0 && (
              <>
                <span className="sa-dotsep">·</span>
                <span className="sa-star"><SaIcon name="star" size={11} /></span>{' '}
                {formatRating(app.rating)} <span className="sa-saved-count">({formatCount(app.ratingCount)})</span>
              </>
            )}
            <span className="sa-dotsep">·</span>
            <span>{priceLabel(app.price, app.priceText)}</span>
          </>}
        </div>
        <div className={`sa-saved-note${app.note ? '' : ' placeholder'}`}>
          {app.note || t('savedNotePlaceholder')}
        </div>
        {page && <div className="sa-saved-context">{rankBadges}{metadata}</div>}
      </div>
    </>
    const actions = (
      <div className="sa-row-more-wrap">
        <button
          type="button"
          className={`sa-saved-more${menuOpen ? ' on' : ''}`}
          aria-label={t('moreActions')}
          title={t('moreActions')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation()
            setMenu(menuOpen ? null : { id: app.id, anchor: event.currentTarget })
          }}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <SaIcon name="more" size={16} />
        </button>
        <Popover
          open={menuOpen}
          anchor={menu?.anchor ?? null}
          align="right"
          width={206}
          estimatedHeight={210}
          maxHeight={280}
          onOutsideClick={() => setMenu(null)}
          className="sa-pop-layer sa-row-layer"
        >
          <div className="sa-menu-pop" onClick={(event) => event.stopPropagation()}>
            <button type="button" className="sa-pop-item" onClick={() => { setMenu(null); onOpenDetail(app.id) }}>
              <SaIcon name="info" size={13} />{t('viewDetail')}
            </button>
            <button type="button" className="sa-pop-item" disabled={busyId === app.id} onClick={() => { setMenu(null); void refreshOne(app) }}>
              {busyId === app.id ? <SaSpinner size={13} /> : <SaIcon name="refresh" size={13} />}{t('refreshStoreInfo')}
            </button>
            <button type="button" className="sa-pop-item" onClick={() => { setMenu(null); void openStoreUrl(appStoreUrl(app.appleId, app.primaryStorefront)) }}>
              <SaIcon name="external" size={13} />{t('openInAppStore')}
            </button>
            <div className="sa-pop-sep" />
            <button type="button" className="sa-pop-item danger" disabled={removing} onClick={() => { setMenu(null); void askRemove(app) }}>
              <SaIcon name="trash" size={13} />{t('removeSaved')}
            </button>
          </div>
        </Popover>
      </div>
    )
    return (
      <div
        key={app.id}
        className="sa-saved-row"
        role="button"
        tabIndex={0}
        aria-label={t('savedRowAria', { name: app.name })}
        onClick={() => onOpenDetail(app.id)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpenDetail(app.id) }
        }}
      >
        {columns ? <RuleChartColumns columns={columns} app={app} title={title} actions={actions} />
          : <>{title}{rankBadges}{metadata}{actions}</>}
      </div>
    )
  }

  return (
    <div className="sa-scroll">
      <section className="sa-page sa-saved-page" aria-label={t('mySavedTitle')}>
        {header}
        <div className="sa-saved-toolbar">{searchControl}{filterControl}{sortControl}{layoutControl}{count}</div>

        {activeChips.length > 0 && (
          <div className="sa-active-chips">
            {activeChips.map((chip) => (
              <span key={chip.key} className="sa-filter-chip">
                {chip.label}
                <button type="button" aria-label={t('removeFilter')} title={t('removeFilter')} onClick={chip.remove}>
                  <SaIcon name="x" size={11} />
                </button>
              </span>
            ))}
            <button type="button" className="sa-clear-all" onClick={clearFilters}>{t('clearAll')}</button>
          </div>
        )}

        {showSkeleton && columns ? (
          <AppResults columns={columns} layout={layout} label={t('savedLoadingHint')} saved loading />
        ) : showSkeleton ? (
          <div className="sa-saved-list sa-saved-skeleton" aria-busy="true" aria-label={t('savedLoadingHint')} role="status">
            {Array.from({ length: 5 }).map((_, index) => (
              <div className="sa-saved-row sa-skel-row" key={index}>
                <span className="sa-skel sa-skel-icon" />
                <span className="sa-skel-col">
                  <span className="sa-skel sa-skel-name" />
                  <span className="sa-skel sa-skel-dev" />
                  <span className="sa-skel sa-skel-note" />
                </span>
                <span className="sa-skel sa-skel-pill sa-col-ranks" />
                <span className="sa-skel sa-skel-meta sa-col-meta" />
                <span />
              </div>
            ))}
          </div>
        ) : error && saved.length === 0 ? (
          <div className="sa-state-card" role="alert">
            <span className="sa-state-ico"><SaIcon name="alert" size={22} /></span>
            <h3>{t('savedLoadFailed')}</h3>
            <p>{error}</p>
            <button type="button" className="sa-btn sa-btn-primary" onClick={onRetry}>{t('retry')}</button>
          </div>
        ) : saved.length === 0 ? (
          <div className="sa-state-card sa-empty-state">
            <span className="sa-state-ico"><SaIcon name="star" size={26} /></span>
            <h3>{t('noSavedApps')}</h3>
            {(!page || (onBrowse && page.actions.includes('add'))) && <p>{t('noSavedHint')}</p>}
            <div className="sa-empty-actions">
              {onBrowse && <button type="button" className="sa-btn sa-btn-primary" onClick={onBrowse}>{t('browseRankings')}</button>}
              {(!page || page.actions.includes('add')) && <button type="button" className="sa-btn" onClick={onOpenImport}>{t('importApp')}</button>}
            </div>
          </div>
        ) : visible.length === 0 ? (
          <div className="sa-state-card sa-empty-state">
            <span className="sa-state-ico"><SaIcon name="search" size={24} /></span>
            <h3>{t('noMatchingApps')}</h3>
            <p>{t('noMatchingHint')}</p>
            <div className="sa-empty-actions">
              <button type="button" className="sa-btn" onClick={clearSearchAndFilters}>{t('clearSearchAndFilters')}</button>
            </div>
          </div>
        ) : (
          <>
            {error && (
              <div className="sa-inline-error" role="alert">
                <SaIcon name="alert" size={14} />
                <span>{error}</span>
                <button type="button" className="sa-linklike" onClick={onRetry}>{t('retry')}</button>
              </div>
            )}
            {columns ? (
              <AppResults columns={columns} layout={layout} label={t('savedListLabel')} saved>
                {visible.map(renderRow)}
              </AppResults>
            ) : <>
              <div className="sa-saved-head" aria-hidden="true">
                <span />
                <span>{t('colApp')}</span>
                <span className="sa-col-ranks">{t('colCurrentRank')}</span>
                <span className="sa-col-meta">{t('colUpdated')}</span>
                <span />
              </div>
              <div className="sa-saved-list" role="list" aria-label={t('savedListLabel')}>
                {visible.map(renderRow)}
              </div>
            </>}
          </>
        )}

        <div className="sa-data-note">
          <SaIcon name="info" size={13} />
          <span>{t('dataNoteSaved')}</span>
        </div>
      </section>
    </div>
  )
}
