import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLocale } from '../../../use-locale'
import { savedAppsMessages as t } from '../../../messages/savedApps'
import { confirmDialog } from '../../common/confirm'
import { Popover } from '../../common/Popover'
import { toast } from '../../common/Toast'
import type {
  SavedAppChartEntry, SavedAppChartType, SavedAppImportItem, SavedAppSource, SavedAppSummary,
} from '../../../../shared/saved-apps'
import type {
  DiscoveryCategory, DiscoveryChart, DiscoveryPage, DiscoveryPageTool, DiscoveryParam, DiscoveryParamValues, DiscoveryQueryFn, DiscoveryRule,
} from '../../../../shared/discovery'
import { SourceChartControl, SourcePageToolbar } from '../../discovery/SourcePage'
import { blockTool, chartKeyOf, resolveDiscoveryBlocks } from '../../../../shared/discovery-filters'
import { AppIcon } from './AppIcon'
import { AppResults, RuleChartColumns, appColumns } from './RuleChartColumns'
import { CountryPicker } from './CountryPicker'
import {
  chartLabel, countryFlag, countryName, countryParamLabel, genreLabel,
  relativeTime, savedAppsError,
} from './helpers'
import { SaIcon, SaSpinner } from './icons'
import { setSavedAppsChart, setSavedAppsCountry, useSavedAppsStore } from './store'
import { useRuleSearch } from './useRuleSearch'

const CHART_TABS = ['top-free', 'top-paid', 'top-grossing'] as const
const BULK_OPTIONS = [10, 20, 50, 100] as const

interface ChartTab {
  key: string
  chart?: SavedAppChartType
  definition: DiscoveryChart
  label: string
}

export interface RankingOptions {
  page: DiscoveryPage
  rule: DiscoveryRule
  query: DiscoveryQueryFn
  params: DiscoveryParamValues
  paramControls?: ReactNode
  accountControl?: ReactNode
  charts: ChartTab[]
  active?: ChartTab
  select: (key: string) => void
  category?: DiscoveryCategory
  categories?: ReactNode
  clearCategory?: () => void
  edit: () => void
  showLibrary: () => void
  country: string
  countryParam?: DiscoveryParam
  selectCountry: (code: string) => void
  signedIn?: boolean
}

const emptyEntries: SavedAppChartEntry[] = []

export function RankingView({ header, options, layout, layoutControl, saved, onOpenSaved, onOpenPreview, onViewSaved, onListChanged }: {
  header: ReactNode
  layout: DiscoveryPage['layout']
  layoutControl: ReactNode
  options?: RankingOptions
  saved: SavedAppSummary[]
  onOpenSaved: (savedId: string, country: string) => void
  onOpenPreview: (entry: SavedAppChartEntry, country: string, source: SavedAppSource) => void
  onViewSaved?: () => void
  onListChanged: () => Promise<void> | void
}) {
  useLocale()
  const { country: storedCountry, chart: storedChart } = useSavedAppsStore()
  const country = options?.country ?? storedCountry
  const countryLabel = countryName(country, options?.countryParam?.options)
  const charts = options?.charts ?? CHART_TABS.map((chart) => ({ chart, key: chart, label: chartLabel(chart) }))
  const { input, setInput, composing, setComposing, submit, keyword, canSearch, enabled, key,
    result, error, loading, refreshing, refresh } = useRuleSearch(options, country, storedChart)
  const searching = !!keyword
  const toolbarLayout = useMemo(() => {
    if (!options?.page.blocks?.length) return { page: options?.page, zones: undefined as Partial<Record<DiscoveryPageTool, 'toolbar' | 'row'>> | undefined }
    const shown = resolveDiscoveryBlocks(options.page.blocks, {
      context: searching ? 'search' : 'list',
      chartKey: options.active?.definition ? chartKeyOf(options.active.definition) : '', chartLabel: options.active?.label ?? '',
      signedIn: options.signedIn,
    })
    const category = shown.find(block => block.kind === 'filter' && block.filter.widget === 'category')
    const categories = category?.kind === 'filter' && category.filter.control
      ? (category.filter.control === 'tabs' ? 'tabs' : 'menu') : options.page.categories
    const zones: Partial<Record<DiscoveryPageTool, 'toolbar' | 'row'>> = {}
    for (const block of shown) {
      const tool = blockTool(block)
      if (tool in zones) continue
      const fallback = block.kind === 'filter' && block.filter.widget === 'category' && options.page.categories === 'tabs' ? 'row' : 'toolbar'
      zones[tool] = block.kind === 'filter' ? block.filter.zone ?? fallback : 'toolbar'
    }
    return { page: { ...options.page, toolbar: [...new Set(shown.map(blockTool))], categories }, zones }
  }, [options, searching])
  const viewBlock = options?.page.blocks?.find(block => block.kind === 'filter' && block.filter.widget === 'view')
  const viewControl = viewBlock?.kind === 'filter' ? viewBlock.filter.control : undefined
  const chart = options ? options.active?.chart : storedChart
  const ranked = !searching && !!chart && options?.category?.kind !== 'list'
  const chartKey = searching ? undefined : options ? options.active?.key : storedChart
  const chartName = searching ? t('storeSearchResults', { term: keyword })
    : options?.category?.kind === 'list' ? options.category.label : options?.active?.label ?? chartLabel(storedChart)
  const entries = result?.entries ?? emptyEntries
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [adding, setAdding] = useState(false)
  const [countryOpen, setCountryOpen] = useState(false)
  const [countryAnchor, setCountryAnchor] = useState<HTMLElement | null>(null)
  const [bulkAnchor, setBulkAnchor] = useState<HTMLElement | null>(null)

  useEffect(() => {
    setSelected(new Set())
    setBulkAnchor(null)
  }, [key])

  /* 新榜单返回后把已不存在的选择项剔掉。 */
  useEffect(() => {
    const ids = new Set(entries.map((entry) => entry.appleId))
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => ids.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [entries])

  useEffect(() => {
    if (selected.size === 0) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (document.querySelector('.popover-layer, .overlay')) return
      setSelected(new Set())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected.size])

  // Only the standalone panel filters its already loaded chart locally.
  const normalizedQuery = options ? '' : input.trim().toLowerCase()
  const visibleEntries = useMemo(() => {
    if (!normalizedQuery) return entries
    return entries.filter((entry) => {
      const genre = genreLabel(entry.genre)
      return [entry.name, entry.developer, entry.genre, genre, entry.appleId]
        .some((text) => (text || '').toLowerCase().includes(normalizedQuery))
    })
  }, [entries, normalizedQuery])
  const savedByAppleId = useMemo(() => new Map(saved.map((app) => [app.appleId, app])), [saved])
  const savedInChart = useMemo(() => entries.filter((entry) => savedByAppleId.has(entry.appleId)).length, [entries, savedByAppleId])
  const selectedEntries = useMemo(() => entries.filter((entry) => selected.has(entry.appleId)), [entries, selected])
  const selectedCount = selectedEntries.length
  const allSelected = visibleEntries.length > 0 && visibleEntries.every((entry) => selected.has(entry.appleId))
  const someSelected = visibleEntries.some((entry) => selected.has(entry.appleId)) && !allSelected

  const toggleSelect = (appleId: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(appleId)) next.delete(appleId); else next.add(appleId)
      return next
    })
  }

  const toggleAll = () => {
    if (allSelected) setSelected(new Set())
    else setSelected((prev) => {
      const next = new Set(prev)
      for (const entry of visibleEntries) next.add(entry.appleId)
      return next
    })
  }

  const sourceOf = (entry: SavedAppChartEntry): SavedAppSource => ranked && chart
    ? { type: 'chart', country, chart, rank: entry.rank }
    : { type: 'search', country }
  const importItems = (subset: SavedAppChartEntry[]): SavedAppImportItem[] =>
    subset.map((entry) => ({ appleId: entry.appleId, country, source: sourceOf(entry) }))

  const saveOne = async (entry: SavedAppChartEntry) => {
    if (adding) return
    if (savedByAppleId.has(entry.appleId)) { toast(t('alreadySavedToast')); return }
    setAdding(true)
    try {
      const res = await window.desktopApi.savedApps.addMany(importItems([entry]))
      if (res.added > 0) toast(t('savedToast'))
      else toast(t('alreadySavedToast'))
      await onListChanged()
    } catch (err) {
      toast(savedAppsError(err, t('importFailed')))
    } finally {
      setAdding(false)
    }
  }

  const saveSelected = async () => {
    if (adding || selectedCount === 0) return
    const fresh = selectedEntries.filter((entry) => !savedByAppleId.has(entry.appleId))
    const skipped = selectedCount - fresh.length
    if (fresh.length === 0) {
      toast(t('allSelectedAlreadySavedToast'))
      setSelected(new Set())
      return
    }
    setAdding(true)
    try {
      await window.desktopApi.savedApps.addMany(importItems(fresh))
      toast(t('savedSelectedToast', { count: fresh.length, skipped: skipped > 0 ? t('savedSelectedSkipped', { count: skipped }) : '' }))
      setSelected(new Set())
      await onListChanged()
    } catch (err) {
      toast(savedAppsError(err, t('importFailed')))
    } finally {
      setAdding(false)
    }
  }

  const askBulkImport = async (n: number) => {
    setBulkAnchor(null)
    const subset = entries.slice(0, n)
    if (subset.length === 0) return
    const fresh = subset.filter((entry) => !savedByAppleId.has(entry.appleId))
    const skipped = subset.length - fresh.length
    if (fresh.length === 0) { toast(t('importTopAllSavedToast', { count: n })); return }
    const ok = await confirmDialog({
      title: t('importConfirmTitle', { country: countryLabel, chart: chartName, count: n }),
      message: skipped > 0
        ? t('importConfirmBody', { newCount: fresh.length, skipped })
        : t('importConfirmBodyNoSkip', { newCount: fresh.length }),
      confirmLabel: t('importConfirmAction', { count: fresh.length }),
      cancelLabel: t('cancel'),
    })
    if (!ok) return
    setAdding(true)
    try {
      await window.desktopApi.savedApps.addMany(importItems(subset))
      toast(t('bulkImportDone', { count: fresh.length }))
      setSelected(new Set())
      await onListChanged()
      onViewSaved?.()
    } catch (err) {
      toast(savedAppsError(err, t('importFailed')))
    } finally {
      setAdding(false)
    }
  }

  const openRow = (entry: SavedAppChartEntry) => {
    const savedApp = savedByAppleId.get(entry.appleId)
    if (savedApp) onOpenSaved(savedApp.id, country)
    else onOpenPreview(entry, country, sourceOf(entry))
  }

  const bulkOptions = useMemo(() => {
    const options: number[] = BULK_OPTIONS.filter((n) => n <= entries.length)
    if (options.length === 0 && entries.length > 0) options.push(entries.length)
    return options
  }, [entries.length])

  const updated = relativeTime(result?.fetchedAt)
  const source = options?.rule.name || t('appleSource')
  const sourceNote = searching ? t('searchSource', { source })
    : result?.source === 'legacy-rss' ? t('sourceLegacyRss')
      : result?.source === 'marketing-tools' ? t('sourceMarketingTools') : source
  const refreshLabel = t(searching ? 'refreshSearch' : 'refreshChart')
  const loadingLabel = t(searching ? 'searching' : 'chartLoading')
  const parser = searching ? options?.rule.parser : options?.category?.parser ?? options?.active?.definition.parser
  const fields = options?.page.columns ?? ['rank', 'title', 'category', 'rating', 'price', 'actions'].map(field => ({ field }))
  const columns = appColumns(fields.filter(col => ranked || col.field !== 'rank'), false, parser)

  const countryControl = (!options || options.countryParam) && (
    <div className="sa-ctrl-wrap">
      <button
        type="button"
        className="sa-ctrl-country"
        aria-haspopup="listbox"
        aria-expanded={countryOpen}
        aria-label={countryParamLabel(options?.countryParam) || t('chooseCountry')}
        onClick={(event) => {
          setCountryAnchor(event.currentTarget)
          setCountryOpen((open) => !open)
        }}
      >
        <span className="sa-ctrl-flag" aria-hidden="true">{countryFlag(country)}</span>
        <span>{countryLabel}</span>
        <span className="sa-chev"><SaIcon name="chevron" size={12} /></span>
      </button>
      <CountryPicker
        open={countryOpen}
        anchor={countryAnchor}
        selected={country}
        options={options?.countryParam?.options}
        onSelect={options?.selectCountry ?? setSavedAppsCountry}
        onClose={() => setCountryOpen(false)}
      />
    </div>
  )
  const chartControl = charts.length > 0 && (
    <SourceChartControl value={chartKey ?? ''} control={viewControl}
      items={charts.map(row => ({ value: row.key, label: row.label, badge: row.chart === 'top-grossing' ? t('experiment') : undefined }))}
      onChange={key => {
        setInput('')
        if (options) options.select(key)
        else {
          const selected = charts.find(row => row.key === key)
          if (selected?.chart) setSavedAppsChart(selected.chart)
        }
      }} />
  )
  const searchControl = (!options || canSearch) && (
    <div className="sa-search-box sa-rank-search-box">
      <SaIcon name="search" size={14} />
      <input
        type="search"
        value={input}
        onChange={event => setInput(event.currentTarget.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={event => { setComposing(false); setInput(event.currentTarget.value) }}
        onKeyDown={event => {
          if (composing || event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Enter' && searching) { event.preventDefault(); submit() }
          if (event.key === 'Escape' && input) { event.preventDefault(); event.stopPropagation(); setInput('') }
        }}
        placeholder={t(canSearch ? 'storeSearchPlaceholder' : 'chartSearchPlaceholder')}
        aria-label={t(canSearch ? 'storeSearchLabel' : 'chartSearchLabel')}
        autoComplete="off"
      />
      {input && (
        <button type="button" className="sa-search-clear" aria-label={t('chartSearchClear')} title={t('chartSearchClear')} onClick={() => setInput('')}>
          <SaIcon name="x" size={12} />
        </button>
      )}
    </div>
  )
  const statusControl = enabled && (
    <span className="sa-updated" role="status">
      {refreshing ? t('refreshing') : loading ? loadingLabel : result?.fetchedAt
        ? t(options ? 'resultsUpdated' : 'updatedAgo', { time: updated }) : null}
      {options && result?.fromCache && !refreshing && ` · ${t('cachedResults')}`}
    </span>
  )
  const refreshControl = enabled && (
    <button
      type="button"
      className="sa-icon-btn"
      title={refreshLabel}
      aria-label={refreshLabel}
      disabled={refreshing || loading}
      onClick={refresh}
    >
      {refreshing ? <SaSpinner size={14} /> : <SaIcon name="refresh" size={14} />}
    </button>
  )
  const bulkControl = enabled && ranked && (
    <div className="sa-ctrl-wrap">
      <button
        type="button"
        className="sa-btn sa-btn-sm"
        aria-haspopup="menu"
        aria-expanded={bulkAnchor != null}
        disabled={entries.length === 0 || loading || adding}
        onClick={(event) => setBulkAnchor(bulkAnchor ? null : event.currentTarget)}
      >
        {t('importTopNShort')}
        <span className="sa-chev"><SaIcon name="chevron" size={11} /></span>
      </button>
      <Popover
        open={bulkAnchor != null}
        anchor={bulkAnchor}
        align="right"
        width={250}
        estimatedHeight={230}
        maxHeight={360}
        onOutsideClick={() => setBulkAnchor(null)}
        className="sa-pop-layer sa-bulk-layer"
      >
        <div className="sa-bulk-pop" onClick={(event) => event.stopPropagation()}>
          <div className="sa-pop-head">{t('importTopMenuHead')}</div>
          {bulkOptions.map((n) => {
            const subset = entries.slice(0, n)
            const freshCount = subset.filter((entry) => !savedByAppleId.has(entry.appleId)).length
            return (
              <button
                key={n}
                type="button"
                className="sa-pop-item"
                onClick={() => void askBulkImport(n)}
              >
                <span>{t('importTopNOption', { count: n })}</span>
                <span className="sa-pop-item-meta">
                  {freshCount > 0 ? t('importTopNewCount', { count: freshCount }) : t('importTopAllSaved')}
                </span>
              </button>
            )
          })}
          <div className="sa-pop-foot">{t('importTopMenuFoot')}</div>
        </div>
      </Popover>
    </div>
  )

  return (
    <div className="sa-scroll">
      <section className="sa-page sa-ranking-page" data-mode={searching ? 'search' : 'list'} aria-label={t(searching ? 'searchResultList' : 'rankingsTitle')}>
        {header}

        {options ? (
          <SourcePageToolbar page={toolbarLayout.page ?? options.page} zones={toolbarLayout.zones} className="sa-controls" slots={{
            params: (countryControl || options.paramControls) && <>{countryControl}{options.paramControls}</>,
            charts: chartControl, categories: enabled && options.categories, search: searchControl,
            status: statusControl, refresh: refreshControl, bulk: bulkControl, layout: layoutControl,
          }} />
        ) : (
          <div className="sa-controls">
            {countryControl}{chartControl}{searchControl}
            <div className="sa-controls-right">{statusControl}{refreshControl}{bulkControl}</div>
          </div>
        )}

        {enabled && <div className="sa-list-meta">
          <button
            type="button"
            className="sa-check-line"
            aria-pressed={allSelected}
            aria-label={t('selectAll')}
            disabled={visibleEntries.length === 0}
            onClick={toggleAll}
          >
            <span className={`sa-cbx${allSelected ? ' on' : someSelected ? ' partial' : ''}`}>
              {allSelected && <SaIcon name="check" size={11} />}
              {someSelected && <span className="sa-cbx-minus" aria-hidden="true" />}
            </span>
            {t('selectAll')}
          </button>
          <span className="sa-list-summary">
            <strong>{countryLabel} · {chartName}</strong>
            {result && ' · '}{result && (searching ? t('foundApps', { count: entries.length })
              : normalizedQuery ? t('chartSearchResult', { shown: visibleEntries.length, total: entries.length })
              : t('chartCount', { count: entries.length }))}
            {savedInChart > 0 && <span>{' · '}{t('chartSummarySaved', { count: savedInChart })}</span>}
          </span>
          <span className="sa-spacer" />
          <span className="sa-list-source">{sourceNote}</span>
        </div>}

        {!enabled ? (
          <div className="sa-state-card">
            <h3>{t(canSearch ? 'storeSearchPlaceholder' : 'noCharts')}</h3>
          </div>
        ) : !result && !error ? (
          <AppResults columns={columns} layout={layout} label={loadingLabel} ranked={ranked} loading />
        ) : error && !entries.length ? (
          <div className="sa-state-card" role="alert">
            <span className="sa-state-ico"><SaIcon name="alert" size={22} /></span>
            <h3>{t(searching ? 'searchFailed' : 'chartError')}</h3>
            <p>{error}</p>
            <button type="button" className="sa-btn sa-btn-primary" onClick={refresh}>{t('retry')}</button>
          </div>
        ) : searching && !entries.length ? (
          <div className="sa-state-card sa-search-empty" role="status">
            <span className="sa-state-ico"><SaIcon name="search" size={22} /></span>
            <h3>{t('searchNoResults')}</h3>
            <p>{t('searchEmpty', { country: countryLabel, term: keyword })}</p>
            <button type="button" className="sa-btn" onClick={() => setInput('')}>{t('chartSearchClear')}</button>
          </div>
        ) : entries.length === 0 && options?.clearCategory && options.category?.kind !== 'list' ? (
          <div className="sa-state-card">
            <h3>{t('noCategoryMatches')}</h3>
            <button type="button" className="sa-btn" onClick={options.clearCategory}>{t('allCategories')}</button>
          </div>
        ) : entries.length === 0 ? (
          <div className="sa-state-card">
            <span className="sa-state-ico"><SaIcon name="globe" size={22} /></span>
            <h3>{t('chartEmpty')}</h3>
            <p>{t('chartEmptyHint')}</p>
            <button type="button" className="sa-btn sa-btn-primary" onClick={refresh}>{t('retry')}</button>
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="sa-state-card sa-search-empty">
            <span className="sa-state-ico"><SaIcon name="search" size={22} /></span>
            <h3>{t('chartSearchEmpty')}</h3>
            <p>{t('chartSearchEmptyHint', { query: input.trim(), total: entries.length })}</p>
            <button type="button" className="sa-btn" onClick={() => setInput('')}>{t('chartSearchClear')}</button>
          </div>
        ) : (
          <>
            {error && (
              <div className="sa-inline-error" role="alert">
                <SaIcon name="alert" size={14} />
                <span>{error}</span>
                <button type="button" className="sa-linklike" onClick={refresh}>{t('retry')}</button>
              </div>
            )}
            <AppResults columns={columns} layout={layout} ranked={ranked}
              label={ranked ? t('chartListLabel', { country: countryLabel, chart: chartName }) : chartName}>
              {visibleEntries.map((entry) => {
                const savedApp = savedByAppleId.get(entry.appleId)
                const isSaved = Boolean(savedApp)
                const checked = selected.has(entry.appleId)
                return (
                  <div
                    key={entry.appleId}
                    className={`sa-rank-row${checked ? ' selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => openRow(entry)}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return
                      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openRow(entry) }
                    }}
                  >
                    <button
                      type="button"
                      className={`sa-cbx${checked ? ' on' : ''}`}
                      role="checkbox"
                      aria-checked={checked}
                      aria-label={t('selectRowLabel', { name: entry.name })}
                      onClick={(event) => { event.stopPropagation(); toggleSelect(entry.appleId) }}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      {checked && <SaIcon name="check" size={11} />}
                    </button>
                    <RuleChartColumns columns={columns} app={entry} saved={savedApp}
                      title={<>
                        <AppIcon src={entry.iconUrl} name={entry.name} size={42} />
                        <div className="sa-rank-app">
                          <div className="sa-rank-name" title={entry.name}>{entry.name}</div>
                          <div className="sa-rank-dev" title={entry.developer}>{entry.developer || '—'}</div>
                        </div>
                      </>}
                      actions={(
                        <span className="sa-rank-action sa-col-save">
                          <button
                            type="button"
                            className={`sa-save-btn${isSaved ? ' saved' : ''}`}
                            disabled={adding}
                            onClick={(event) => { event.stopPropagation(); void saveOne(entry) }}
                            onKeyDown={(event) => event.stopPropagation()}
                          >
                            {isSaved
                              ? <><SaIcon name="check" size={12} />{t('savedBadge')}</>
                              : <><SaIcon name="plus" size={12} />{t('save')}</>}
                          </button>
                        </span>
                      )} />
                  </div>
                )
              })}
            </AppResults>
          </>
        )}

        {selectedCount > 0 && (
          <div className="sa-selection-bar" role="status" aria-label={t('selectionBarLabel')}>
            <span className="sa-sel-count">{t('selectionCount', { count: selectedCount })}</span>
            <span className="sa-sel-hint">{t('selectionHint', { country: countryLabel, chart: chartName })}</span>
            <button type="button" className="sa-btn sa-btn-primary sa-btn-sm" disabled={adding} onClick={() => void saveSelected()}>
              {t('saveSelected')}
            </button>
            <button type="button" className="sa-btn sa-btn-ghost sa-btn-sm" disabled={adding} onClick={() => setSelected(new Set())}>
              {t('cancel')}
            </button>
          </div>
        )}

        {result && <div className="sa-data-note">
          <SaIcon name="info" size={13} />
          <span>{options ? t('resultsNote', { source, country: countryLabel, label: chartName })
            : t('dataNote', { country: countryLabel, chart: chartName, time: updated })}</span>
        </div>}
      </section>
    </div>
  )
}
