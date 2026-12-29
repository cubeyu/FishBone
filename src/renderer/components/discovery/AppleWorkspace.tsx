import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  discoveryUid, type DiscoveryBrowserProps, type DiscoveryChart, type DiscoveryFilterWidget, type DiscoveryItem, type DiscoveryParamValues,
  type DiscoveryMutate, type DiscoveryPage, type DiscoveryQueryFn, type DiscoveryRule, type DiscoveryRuleFocus, type DiscoveryState,
} from '../../../shared/discovery'
import { discoveryPageRequest } from '../../../shared/discovery-page'
import { visibleDiscoveryTab } from '../../../shared/discovery-presets'
import { savedAppGenreLabel, type SavedAppChartType } from '../../../shared/saved-apps'
import { savedAppsMessages as t, savedAppRuleLabel } from '../../messages/savedApps'
import { useLocale } from '../../use-locale'
import { SavedAppsPanel } from '../collections/saved-apps/SavedAppsPanel'
import { SavedAppDrawer, type SavedAppDrawerTarget, type SavedAppDrawerTabs } from '../collections/saved-apps/SavedAppDrawer'
import { appStoreUrl, genreLabel, snapshotGenre } from '../collections/saved-apps/helpers'
import {
  savedAppsCountryParam, savedAppsRuleChart, savedAppsRuleCountry, setSavedAppsChart, setSavedAppsCountry,
} from '../collections/saved-apps/store'
import { DiscoveryTabContent } from './DiscoveryDrawer'
import { SourceCategoryControl } from './SourcePage'
import { rememberedParams } from './paramPreferences'
import { isStoreApp, storeRule } from './sourceIdentity'
import './apple.css'

const nativeCharts: Partial<Record<DiscoveryChart['mode'], SavedAppChartType>> = {
  free: 'top-free', paid: 'top-paid', count: 'top-grossing',
}
const chartLabels = {
  'top-free': 'chartTopFree', 'top-paid': 'chartTopPaid', 'top-grossing': 'chartTopGrossing',
} as const
const tabLabels = {
  overview: 'tabOverview', compare: 'tabCompare', rank: 'tabRank', reviews: 'tabReviews', versions: 'tabVersions', revenue: 'tabRevenue',
} as const

function isNativeTab(kind: string): kind is keyof typeof tabLabels {
  return Object.hasOwn(tabLabels, kind)
}

function withCountry(rule: DiscoveryRule | undefined, values: DiscoveryParamValues | undefined, country: string) {
  const params = { ...values }
  if (rule?.params?.some(param => param.name === 'country')) params.country = country
  else delete params.country
  return params
}

function drawerTabs(
  rule: DiscoveryRule | undefined, query: DiscoveryQueryFn, onRule: DiscoveryBrowserProps['onRule'],
  params: DiscoveryParamValues, base?: DiscoveryItem,
): SavedAppDrawerTabs | undefined {
  if (!rule) return undefined
  return {
    rule, query, params,
    edit: index => onRule(rule, { section: 'tabs', index }),
    build(detail, country, snapshot, saved) {
      const screens = [...(snapshot?.screenshotUrls ?? []), ...(snapshot?.ipadScreenshotUrls ?? [])]
      const item: DiscoveryItem = {
        ...base, uid: discoveryUid(rule.id, 'app', detail.appleId), src: rule.id, provider: rule.provider, type: 'app', id: detail.appleId,
        appleSavedId: saved ? detail.id : undefined, country, title: snapshot?.name || detail.name,
        url: snapshot?.trackViewUrl || appStoreUrl(detail.appleId, country), author: snapshot?.developer || detail.developer,
        category: snapshot ? snapshotGenre(snapshot) : detail.primaryGenre, iconUrl: snapshot?.artworkUrl || detail.iconUrl,
        description: snapshot?.description, version: snapshot?.version ?? detail.version, metric: String(snapshot?.rating ?? detail.rating),
        note: detail.note, tags: detail.tags, addedAt: detail.addedAt, updatedAt: snapshot?.updatedAt ?? detail.updatedAt,
        raw: {
          ...base?.raw, ...snapshot, appleId: detail.appleId, bundleId: detail.bundleId, screens, images: screens,
          regions: detail.storefronts, ranks: detail.ranks, trackId: detail.appleId, trackName: snapshot?.name || detail.name,
          artistName: snapshot?.developer || detail.developer, averageUserRating: snapshot?.rating ?? detail.rating,
        },
      }
      const items: ReturnType<SavedAppDrawerTabs['build']> = []
      rule.tabs.forEach((tab, index) => {
        if (!visibleDiscoveryTab(tab, item)) return
        const kind = tab.kind === 'ranking' ? 'rank' : tab.kind
        const label = isNativeTab(kind) ? savedAppRuleLabel(tab.label, tabLabels[kind]) : tab.label
        const remote = tab.request?.path || tab.path
        if (isNativeTab(kind) && (!remote || kind === 'reviews' || kind === 'versions')) {
          const key = items.some(row => row.key === kind) ? `${kind}:${index}` : kind
          items.push({ key, index, kind, label })
        } else {
          const key = `${kind}:${index}:${tab.label}`
          const tabParams = withCountry(rule, params, country)
          items.push({
            index, key, kind: 'custom', label,
            content: <DiscoveryTabContent key={JSON.stringify([key, rule.id, rule.apiDomain, tab.apiDomain, tabParams])}
              item={item} tab={tab} query={request => query({ ...request, params: tabParams })} />,
          })
        }
      })
      return items
    },
  }
}

export function AppleWorkspace(props: DiscoveryBrowserProps & { rule: DiscoveryRule; page: DiscoveryPage; paramControls?: ReactNode; accountControl?: ReactNode; accountVersion?: string; accountActive?: boolean }) {
  const locale = useLocale()
  const { rule, page, onRule, onView, query, paramValues, paramControls, accountControl, accountActive } = props
  const preferred = savedAppsRuleChart(rule)
  const [chartKey, setChartKey] = useState('')
  const [categoryKey, setCategoryKey] = useState('')
  const hasWidget = (widget: DiscoveryFilterWidget) => (page.blocks ?? []).some(block => block.kind === 'filter' && block.filter.widget === widget)
  const chartDefs = hasWidget('view')
    ? rule.charts.filter(row => row.enabled && discoveryPageRequest(rule, row.request)) : []
  const charts = chartDefs.map(definition => {
    const chart = nativeCharts[definition.mode]
    const label = locale === 'en' && definition.labelEn ? definition.labelEn
      : chart ? savedAppRuleLabel(definition.label, chartLabels[chart]) : definition.label
    return { key: definition.label, chart, definition, label }
  })
  const active = charts.find(row => row.key === chartKey) ?? charts.find(row => row.chart === preferred) ?? charts[0]
  const categories = active && hasWidget('category') ? rule.categories.filter(row =>
    row.enabled && (!row.chart || row.chart === active.key) && (row.kind !== 'list' || discoveryPageRequest(rule, row.request)),
  ) : []
  const category = categories.find(row => row.label === categoryKey)
  const showParams = hasWidget('param')
  const categoryBlock = (page.blocks ?? []).find(block => block.kind === 'filter' && block.filter.widget === 'category')
  const categoryStyle = categoryBlock?.kind === 'filter' && categoryBlock.filter.control
    ? (categoryBlock.filter.control === 'tabs' ? 'tabs' : 'menu') : page.categories
  const countryParam = savedAppsCountryParam(rule)
  const persist = countryParam?.persist === true
  // 只记本次主动选择，规则重读不重置；选项被删或记忆开关改变时立即重新取值。
  const [choice, setChoice] = useState<{ value: string; persist: boolean }>()
  const validChoice = showParams && choice?.persist === persist && countryParam?.options?.some(option => option.value === choice.value)
  // Hidden controls use the request defaults, never an invisible remembered filter.
  const country = !countryParam ? 'us' : !showParams ? String(countryParam.default || countryParam.options?.[0]?.value || 'us')
    : validChoice ? choice.value : savedAppsRuleCountry(rule)
  useEffect(() => {
    if (choice && !validChoice) setChoice(undefined)
  }, [choice, validChoice])
  const selectCountry = (value: string) => {
    if (countryParam) setChoice({ value, persist })
    if (persist) setSavedAppsCountry(value, rule.id)
  }
  const params = withCountry(rule, showParams ? paramValues : undefined, country)
  const select = (key: string) => {
    const selected = charts.find(row => row.key === key)
    if (!selected) return
    setChartKey(key)
    if (selected.chart) setSavedAppsChart(selected.chart, rule.id)
  }
  useEffect(() => {
    if (categoryKey && !category) setCategoryKey('')
  }, [category, categoryKey])
  if (!rule.enabled) return null
  return (
    <div className="apple-workspace">
      <SavedAppsPanel
        key={rule.id}
        ranking={{
          rule, page, query, params, paramControls, accountControl, charts, active, select, category, country, countryParam, selectCountry, signedIn: !!accountActive,
          edit: () => onRule(rule),
          showLibrary: () => onView({ kind: 'library' }),
          clearCategory: category ? () => setCategoryKey('') : undefined,
          categories: categories.length > 0 && (
            <SourceCategoryControl page={{ ...page, categories: categoryStyle }} value={category?.label ?? ''} onChange={setCategoryKey}
              items={categories.map(row => ({
                value: row.label, label: row.label === savedAppGenreLabel(row.value, 'zh-CN') ? genreLabel(row.value) : row.label,
              }))} />
          ),
        }}
        drawerTabs={drawerTabs(rule, query, onRule, params)}
      />
    </div>
  )
}

export function AppleDiscoveryDrawer({ item, state, query, onClose, onRule, paramValues }: {
  item: DiscoveryItem
  paramValues?: DiscoveryParamValues
  state: DiscoveryState
  mutate: DiscoveryMutate
  query: DiscoveryQueryFn
  onClose: () => void
  onRule: (rule: DiscoveryRule, focus?: DiscoveryRuleFocus) => void
}) {
  useLocale()
  const rule = storeRule(state.rules, item.src) ?? state.rules.find(r => r.id === item.src)
  const countryParam = savedAppsCountryParam(rule)
  const [added, setAdded] = useState<{ id: string; appleId: string } | null>(null)
  const savedId = state.items.find(row => isStoreApp(row) && row.id === item.id)?.appleSavedId ?? item.appleSavedId
    ?? (added?.appleId === item.id ? added.id : undefined)
  const initialCountry = countryParam && !countryParam.options?.some(option => option.value === item.country)
    ? savedAppsRuleCountry(rule) : item.country
  const country = initialCountry || savedAppsRuleCountry(rule)
  const showParams = rule?.page?.toolbar.includes('params') ?? true
  const params = withCountry(rule, showParams && rule ? paramValues ?? rememberedParams(rule) : undefined, country)
  // A discovery state update must not reset the selected country, tab or note draft.
  const target = useMemo<SavedAppDrawerTarget>(() => savedId
    ? { kind: 'saved', id: savedId, initialCountry }
    : { kind: 'preview', appleId: item.id, country, source: { type: 'link', country } },
  [savedId, item.id, initialCountry, country])
  return (
    <SavedAppDrawer
      key={savedId || item.uid}
      target={target}
      tabs={drawerTabs(rule, query, onRule, params, item)}
      onClose={onClose}
      onSwitchToSaved={(id, appleId) => setAdded({ id, appleId })}
      onRemoved={onClose}
      onListChanged={() => { /* The native savedApps.onChanged bridge publishes the new discovery state. */ }}
      countryParam={countryParam}
      defaultCountry={country}
    />
  )
}
