import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconAdjustmentsHorizontal } from '@tabler/icons-react'
import { useLocale } from '../../../use-locale'
import { savedAppsMessages as t } from '../../../messages/savedApps'
import { DrawerShell } from '../../common/DrawerShell'
import { useDrawerResize } from '../../common/useDrawerResize'
import { useDrawerTabReporter } from '../../common/DrawerTabContext'
import { confirmDialog } from '../../common/confirm'
import { toast } from '../../common/Toast'
import { APP_STORE_COMMON_COUNTRIES, APP_STORE_PINNED_COUNTRIES } from '../../../../shared/appstore-storefronts'
import type {
  SavedAppDetail, SavedAppRank, SavedAppSource, SavedAppStorefrontSnapshot,
} from '../../../../shared/saved-apps'
import type { DiscoveryParam, DiscoveryParamValues, DiscoveryQueryFn, DiscoveryRule } from '../../../../shared/discovery'
import { AppIcon } from './AppIcon'
import { CountryPicker } from './CountryPicker'
import { SavedAppReviewsTab } from './SavedAppReviewsTab'
import { SavedAppVersionsTab } from './SavedAppVersionsTab'
import { pickTranslated, useTranslatedTexts } from './useTranslatedTexts'
import {
  appStoreUrl, chartLabel, countryChips, countryFlag, countryName, countryParamLabel, dayText, formatBytes, formatCount, formatDate, formatDateTime,
  formatRating, genreLabel, includesChinese, openStoreUrl, priceLabel, relativeTime, savedAppsError,
  snapshotGenre, sortCountries, sourceLabel, summaryUpdatedAt,
} from './helpers'
import { SaIcon, SaSpinner } from './icons'

export type SavedAppDrawerTarget =
  | { kind: 'saved'; id: string; initialCountry?: string }
  | { kind: 'preview'; appleId: string; country: string; source: SavedAppSource }

type DrawerTab = 'overview' | 'compare' | 'rank' | 'reviews' | 'versions' | 'revenue'
type ShotDevice = 'iphone' | 'ipad'

interface DrawerTabItem {
  key: string
  kind: DrawerTab | 'custom'
  label: string
  index?: number
  content?: ReactNode
}

export interface SavedAppDrawerTabs {
  rule?: DiscoveryRule
  params?: DiscoveryParamValues
  query?: DiscoveryQueryFn
  build: (detail: SavedAppDetail, country: string, snapshot: SavedAppStorefrontSnapshot | null, saved: boolean) => DrawerTabItem[]
  edit: (index?: number) => void
}

/** App 详情抽屉：概览 / 多国对比 / 榜单 / 评价 / 收入；已收藏走 detail(id)，未收藏走 previewApp(appleId, country)。 */
export function SavedAppDrawer({ target, tabs, onClose, onSwitchToSaved, onRemoved, onListChanged, countryParam, defaultCountry }: {
  target: SavedAppDrawerTarget
  tabs?: SavedAppDrawerTabs
  onClose: () => void
  onSwitchToSaved: (savedId: string, appleId: string, country: string) => void
  onRemoved: (savedId: string) => void
  onListChanged: () => Promise<void> | void
  countryParam?: DiscoveryParam
  defaultCountry?: string
}) {
  useLocale()
  const countryOptions = countryParam?.options
  const nameOf = (code: string) => countryName(code, countryOptions)
  const { width: drawerWidth, resizing, startResize } = useDrawerResize({
    storageKey: 'fb.savedAppDrawerWidth',
    defaultWidth: 620,
    min: 460,
  })

  const [detail, setDetail] = useState<SavedAppDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notFound, setNotFound] = useState(false)
  const [tabKey, setTab] = useState<string | null>(null)
  const [country, setCountry] = useState<string | null>(null)
  const [shotDevice, setShotDevice] = useState<ShotDevice>('iphone')
  const [shotFailures, setShotFailures] = useState<Set<string>>(() => new Set())
  const [descOpen, setDescOpen] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [tagDraft, setTagDraft] = useState('')
  const [tagInput, setTagInput] = useState(false)
  const [tags, setTags] = useState<string[]>([])
  const [savingTags, setSavingTags] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')
  const [noteState, setNoteState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [refreshing, setRefreshing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [fetchingCountry, setFetchingCountry] = useState<string | null>(null)
  const [fetchingCommon, setFetchingCommon] = useState(false)
  const [savingPreview, setSavingPreview] = useState(false)
  const [countryPickerOpen, setCountryPickerOpen] = useState(false)
  const [countryAnchor, setCountryAnchor] = useState<HTMLElement | null>(null)
  /** 翻译开关：开启后概览的简介 / 更新日志与评价列表显示当前界面语言的译文。 */
  const [translateOn, setTranslateOn] = useState(false)

  const loadSeqRef = useRef(0)
  const noteSavingRef = useRef(false)
  const savingTagsRef = useRef(false)
  const lastSyncedNoteRef = useRef('')
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const listChangedRef = useRef(onListChanged)
  listChangedRef.current = onListChanged

  const isSaved = target.kind === 'saved'
  const sourceId = tabs?.rule?.id
  // 收藏通知会重建规则对象。仅内容变化时刷新线上结果，不重置本地详情与草稿。
  const scope = useMemo(() => JSON.stringify([tabs?.rule, tabs?.params]), [tabs?.rule, tabs?.params])
  const paramsFor = useCallback((country: string) => {
    if (!tabs?.rule && !tabs?.params) return undefined
    const params = { ...tabs?.params }
    if (tabs.rule?.params?.some(param => param.name === 'country')) params.country = country
    else delete params.country
    return params
  }, [scope])
  const previewParams = useMemo(() => target.kind === 'preview' ? paramsFor(target.country) : undefined, [target, paramsFor])

  const loadDetail = useCallback(async () => {
    const seq = ++loadSeqRef.current
    const api = window.desktopApi?.savedApps
    setLoading(true)
    setError(null)
    setNotFound(false)
    if (!api) { setError(t('detailFailed')); setLoading(false); return }
    try {
      const next = target.kind === 'saved'
        ? await api.detail(target.id)
        : await api.previewApp(target.appleId, target.country, previewParams, sourceId)
      if (seq !== loadSeqRef.current) return
      if (!next) {
        if (target.kind === 'preview') { setError(t('previewLoadFailed')); toast(t('previewLoadFailed')) }
        else setNotFound(true)
        setLoading(false)
        return
      }
      setDetail(next)
      setLoading(false)
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setError(savedAppsError(err, t('detailFailed')))
      setLoading(false)
    }
  }, [target, previewParams, sourceId])

  useEffect(() => {
    setDetail(null)
    setCountry(null)
    setTab(null)
    setShotDevice('iphone')
    setShotFailures(new Set())
    setDescOpen(false)
    setNotesOpen(false)
    setLightbox(null)
    setTagInput(false)
    setTagDraft('')
    setTags([])
    setNoteDraft('')
    setNoteState('idle')
    lastSyncedNoteRef.current = ''
  }, [target])

  useEffect(() => {
    void loadDetail()
    return () => { loadSeqRef.current += 1 }
  }, [loadDetail])

  /* 外部（onChanged）推送后重读 detail：刷新、后台抓取完成、标签备注更新都能跟上。 */
  useEffect(() => {
    if (target.kind !== 'saved') return
    const api = window.desktopApi?.savedApps
    if (!api?.onChanged) return
    let timer = 0
    const off = api.onChanged(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        api.detail(target.id).then((next) => {
          if (next) setDetail(next)
          else setNotFound(true)
        }).catch(() => undefined)
      }, 250)
    })
    return () => { window.clearTimeout(timer); off?.() }
  }, [target])

  /* 详情里的标签 / 备注同步到编辑态；正在输入时不覆盖草稿。 */
  useEffect(() => {
    if (!detail || savingTagsRef.current) return
    setTags(detail.tags ?? [])
  }, [detail?.tags])

  useEffect(() => {
    if (!detail) return
    const serverNote = detail.note ?? ''
    if (serverNote === lastSyncedNoteRef.current) return
    lastSyncedNoteRef.current = serverNote
    if (document.activeElement === noteRef.current) return
    setNoteDraft(serverNote)
  }, [detail?.note])

  const saveNote = useCallback(async (value: string) => {
    if (!detail || target.kind !== 'saved' || noteSavingRef.current) return
    if (value === (detail.note ?? '')) { setNoteState('idle'); return }
    noteSavingRef.current = true
    setNoteState('saving')
    try {
      const next = await window.desktopApi.savedApps.update(detail.id, { note: value })
      if (next) {
        lastSyncedNoteRef.current = next.note ?? ''
        setDetail((prev) => prev ? { ...prev, note: next.note, tags: next.tags } : prev)
      } else {
        lastSyncedNoteRef.current = value
      }
      setNoteState('saved')
      void listChangedRef.current()
    } catch (err) {
      setNoteState('error')
      toast(savedAppsError(err, t('noteSaveFailed')))
    } finally {
      noteSavingRef.current = false
    }
  }, [detail, target])

  /* 备注：停止输入 700ms 自动保存；失焦时也立即保存。 */
  useEffect(() => {
    if (!detail || target.kind !== 'saved') return
    if (noteDraft === (detail.note ?? '')) return
    const timer = window.setTimeout(() => { void saveNote(noteDraft) }, 700)
    return () => window.clearTimeout(timer)
  }, [noteDraft, detail, target, saveNote])

  const commitTags = async (nextTags: string[]) => {
    if (!detail || target.kind !== 'saved' || savingTagsRef.current) return
    const prevTags = tags
    savingTagsRef.current = true
    setSavingTags(true)
    setTags(nextTags)
    try {
      const next = await window.desktopApi.savedApps.update(detail.id, { tags: nextTags })
      if (next) {
        setDetail((prev) => prev ? { ...prev, tags: next.tags } : prev)
        setTags(next.tags)
      }
      void listChangedRef.current()
    } catch (err) {
      setTags(prevTags)
      toast(savedAppsError(err, t('tagSaveFailed')))
    } finally {
      savingTagsRef.current = false
      setSavingTags(false)
    }
  }

  const addTag = () => {
    const raw = tagDraft.trim().replace(/^#+/, '')
    if (!raw) { setTagDraft(''); setTagInput(false); return }
    if (raw.length > 24) toast(t('tagTooLong', { count: 24 }))
    const name = raw.slice(0, 24)
    setTagDraft('')
    setTagInput(false)
    if (tags.includes(name)) return
    void commitTags([...tags, name])
  }

  const removeTag = (name: string) => {
    if (savingTagsRef.current) return
    void commitTags(tags.filter((item) => item !== name))
  }

  const savePreview = async () => {
    if (savingPreview || target.kind !== 'preview') return
    setSavingPreview(true)
    try {
      const api = window.desktopApi.savedApps
      await api.addMany([{ appleId: target.appleId, country: target.country, source: target.source }])
      toast(t('savedToast'))
      const list = await api.list()
      const found = list.find((item) => item.appleId === target.appleId)
      await listChangedRef.current()
      if (found) onSwitchToSaved(found.id, target.appleId, target.country)
      else onClose()
    } catch (err) {
      toast(savedAppsError(err, t('importFailed')))
    } finally {
      setSavingPreview(false)
    }
  }

  const fetchCountries = async (codes: string[], switchTo?: string) => {
    if (!detail || target.kind !== 'saved' || codes.length === 0) return
    if (codes.length === 1) setFetchingCountry(codes[0])
    else setFetchingCommon(true)
    try {
      const next = await window.desktopApi.savedApps.refresh(detail.id, codes, sourceId, tabs?.params)
      if (next) setDetail(next)
      await listChangedRef.current()
      if (switchTo) {
        setCountry(switchTo)
        setTab('overview')
        setDescOpen(false)
        setNotesOpen(false)
        setShotDevice('iphone')
        setLightbox(null)
      }
      if (codes.length === 1) toast(t('fetchCountryDone', { country: nameOf(codes[0]) }))
      else toast(t('fetchCommonDone', { count: codes.length }))
    } catch (err) {
      toast(savedAppsError(err, codes.length === 1
        ? t('fetchCountryFailed', { country: nameOf(codes[0]) })
        : t('fetchCommonFailed')))
    } finally {
      setFetchingCountry(null)
      setFetchingCommon(false)
    }
  }

  const switchCountry = async (code: string) => {
    if (!detail) return
    const attempted = detail.attemptedCountries.includes(code)
      || detail.storefronts.includes(code)
      || detail.snapshots.some((item) => item.country === code)
    if (attempted) {
      setCountry(code)
      setTab('overview')
      setDescOpen(false)
      setNotesOpen(false)
      setShotDevice('iphone')
      setLightbox(null)
      return
    }
    if (target.kind === 'preview') { toast(t('previewHint')); return }
    await fetchCountries([code], code)
  }

  const refreshAll = async () => {
    if (!detail || target.kind !== 'saved' || refreshing) return
    setRefreshing(true)
    try {
      const targets = countryOptions ? [...new Set([...attemptedList, currentCountry])] : undefined
      const next = await window.desktopApi.savedApps.refresh(detail.id, targets, sourceId, tabs?.params)
      if (next) setDetail(next)
      await listChangedRef.current()
      toast(t('refreshDone'))
    } catch (err) {
      toast(savedAppsError(err, t('refreshFailed')))
    } finally {
      setRefreshing(false)
    }
  }

  const removeApp = async () => {
    if (!detail || target.kind !== 'saved' || removing) return
    const ok = await confirmDialog({
      title: t('removeConfirmTitle', { name: detail.name }),
      message: t('removeConfirmBody', { count: detail.storefronts.length }),
      confirmLabel: t('removeConfirmAction'),
      cancelLabel: t('cancel'),
      danger: true,
    })
    if (!ok) return
    setRemoving(true)
    try {
      await window.desktopApi.savedApps.remove(detail.id)
      toast(t('removedToast', { name: detail.name }))
      onRemoved(detail.id)
    } catch (err) {
      toast(savedAppsError(err, t('removeFailed')))
    } finally {
      setRemoving(false)
    }
  }

  // 仅限制当前视图与手动补抓的范围，不改收藏里的地区和快照。
  const allowed = useMemo(() => countryOptions && new Set(countryOptions.map(option => option.value)), [countryOptions])
  const inScope = (code: string) => !allowed || allowed.has(code)
  const snapshots = (detail?.snapshots ?? []).filter(item => inScope(item.country))
  const attemptedList = (detail?.attemptedCountries ?? []).filter(inScope)
  const storefronts = (detail?.storefronts ?? []).filter(inScope)
  const attemptedSet = new Set(attemptedList)
  const primary = detail?.primaryStorefront && inScope(detail.primaryStorefront) ? detail.primaryStorefront : undefined
  const wanted = target.kind === 'saved' ? target.initialCountry : target.country
  const known = new Set([...attemptedList, ...storefronts, primary])
  const currentCountry = [country, wanted].find(code => code && known.has(code))
    || primary || storefronts[0] || attemptedList[0]
    || (defaultCountry && allowed?.has(defaultCountry) ? defaultCountry : countryOptions?.[0]?.value) || 'us'
  const snapshot = snapshots.find((item) => item.country === currentCountry && item.available) ?? null
  const attemptedSnapshot = snapshots.find((item) => item.country === currentCountry) ?? null
  const availableSnapshots = snapshots.filter((item) => item.available)
  const display = snapshot ?? availableSnapshots[0] ?? snapshots[0] ?? null
  const displayName = display?.name || detail?.name || t('appDetails')
  const storeUrl = display?.trackViewUrl || (detail ? appStoreUrl(detail.appleId, currentCountry) : '')
  const fallbackCountry = availableSnapshots[0]?.country

  useDrawerTabReporter({ label: detail ? displayName : t('appDetails'), close: onClose }, drawerWidth)

  const chipCodes = !isSaved ? [currentCountry] : countryOptions
    ? countryChips(countryOptions, [...attemptedList, currentCountry])
    : [...sortCountries(attemptedList, APP_STORE_PINNED_COUNTRIES), ...APP_STORE_PINNED_COUNTRIES.filter(code => !attemptedSet.has(code))]
  const common = countryOptions ? countryChips(countryOptions, [...APP_STORE_COMMON_COUNTRIES]) : APP_STORE_COMMON_COUNTRIES
  const missingCommon = common.filter(code => !attemptedSet.has(code))
  const hasIpad = (snapshot?.ipadScreenshotUrls?.length ?? 0) > 0
  const effectiveDevice: ShotDevice = shotDevice === 'ipad' && hasIpad ? 'ipad' : 'iphone'
  const shots = effectiveDevice === 'ipad' ? (snapshot?.ipadScreenshotUrls ?? []) : (snapshot?.screenshotUrls ?? [])
  const visibleShots = shots.filter((url) => !shotFailures.has(url))

  useEffect(() => {
    setShotFailures(new Set())
  }, [currentCountry, effectiveDevice])

  const customTabs = useMemo(() => detail && tabs ? tabs.build(detail, currentCountry, snapshot, isSaved) : null,
    [tabs, detail, currentCountry, snapshot, isSaved])
  const tabItems: DrawerTabItem[] = customTabs ?? [
    { key: 'overview', kind: 'overview', label: t('tabOverview') },
    { key: 'compare', kind: 'compare', label: t('tabCompare') },
    { key: 'rank', kind: 'rank', label: t('tabRank') },
    { key: 'reviews', kind: 'reviews', label: t('tabReviews') },
    { key: 'versions', kind: 'versions', label: t('tabVersions') },
    { key: 'revenue', kind: 'revenue', label: t('tabRevenue') },
  ]
  const activeTab = tabItems.find((item) => item.key === tabKey) ?? tabItems[0]
  const tab = activeTab?.kind
  // 显示名可能已本地化；请求需传原始规则中的页签名。
  const tabLabel = activeTab?.index == null ? undefined : tabs?.rule?.tabs[activeTab.index]?.label
  const tabParams = useMemo(() => paramsFor(currentCountry), [paramsFor, currentCountry])

  /* 切换 tab / 国家后回到详情顶部。 */
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [activeTab?.key, currentCountry])

  /* Esc：先关截图放大，再关国家选择器 / 标签输入，最后关抽屉。 */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (lightbox) { event.preventDefault(); setLightbox(null); return }
      if (document.querySelector('.popover-layer, .overlay')) return
      if (tagInput) { setTagInput(false); return }
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox, tagInput, onClose])

  /* 点抽屉外（保留顶栏标签、浮层、弹窗、截图预览）关闭，与素材抽屉行为一致。 */
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const targetEl = event.target
      if (!(targetEl instanceof Element)) return
      if (event.detail > 1) return
      if (targetEl.closest('.task-drawer, .topbar-task-wrap, .popover-layer, .modal, .overlay, .ins-lightbox, .sa-lightbox')) return
      onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onClose])

  /* ── 多国对比派生数据 ── */
  const compareCodes = isSaved && countryOptions
    ? countryChips(countryOptions, [...attemptedList, ...snapshots.map(item => item.country), currentCountry])
    : sortCountries([...attemptedList, ...snapshots.map(item => item.country), ...(isSaved ? APP_STORE_PINNED_COUNTRIES : [])], APP_STORE_COMMON_COUNTRIES)
  const unavailableCount = compareCodes.filter((code) => snapshots.some((item) => item.country === code && !item.available)).length
  const ratedSnapshots = availableSnapshots.filter((item) => item.rating > 0)
  const highest = ratedSnapshots.reduce<SavedAppStorefrontSnapshot | null>((best, item) => (!best || item.rating > best.rating ? item : best), null)
  const lowest = ratedSnapshots.reduce<SavedAppStorefrontSnapshot | null>((best, item) => (!best || item.rating < best.rating ? item : best), null)

  const chooseCompareRow = (code: string) => {
    const snap = snapshots.find((item) => item.country === code)
    if (snap) {
      setCountry(code)
      setTab('overview')
      setDescOpen(false)
      setNotesOpen(false)
      setShotDevice('iphone')
      setLightbox(null)
    } else if (isSaved) {
      void fetchCountries([code], code)
    } else {
      toast(t('previewHint'))
    }
  }

  /* ── 榜单 tab 派生数据 ── */
  const groupedRanks = new Map<string, SavedAppRank[]>()
  for (const rank of detail?.ranks ?? []) {
    const arr = groupedRanks.get(rank.country) ?? []
    arr.push(rank)
    groupedRanks.set(rank.country, arr)
  }
  const rankCodes = sortCountries([...groupedRanks.keys()], APP_STORE_PINNED_COUNTRIES)
  const grossRank = [...(detail?.ranks ?? [])]
    .filter((rank) => rank.chart === 'top-grossing')
    .sort((a, b) => a.rank - b.rank)[0]
  const source: SavedAppSource | null = isSaved
    ? (detail?.source ?? null)
    : (target.kind === 'preview' ? target.source : null)

  /* ── 翻译：概览的简介 / 更新日志 ── */
  const overviewTexts = useMemo(
    () => (snapshot ? [snapshot.description, snapshot.releaseNotes].filter((text) => text && text.length > 1) : []),
    [snapshot?.country, snapshot?.description, snapshot?.releaseNotes],
  )
  const overviewTr = useTranslatedTexts(overviewTexts, translateOn && tab === 'overview', 1)
  const [overviewOriginal, setOverviewOriginal] = useState<Set<string>>(() => new Set())
  useEffect(() => { setOverviewOriginal(new Set()) }, [currentCountry, translateOn])
  const showOriginalOf = (key: string) => overviewOriginal.has(key)
  const flipOriginal = (key: string) => setOverviewOriginal((prev) => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const descTranslated = snapshot ? pickTranslated(overviewTr.map, snapshot.description, translateOn) : ''
  const notesTranslated = snapshot ? pickTranslated(overviewTr.map, snapshot.releaseNotes, translateOn) : ''
  const descIsTranslated = translateOn && !!snapshot?.description && descTranslated !== snapshot.description
  const notesIsTranslated = translateOn && !!snapshot?.releaseNotes && notesTranslated !== snapshot.releaseNotes
  const [translatingReviews, setTranslatingReviews] = useState(false)
  const translating = overviewTr.busy || (tab === 'reviews' && translatingReviews)

  const sourceText = sourceLabel(source, detail?.primaryStorefront, countryOptions)
  const infoRows: Array<{ label: string; value: string; mono?: boolean }> = snapshot ? [
    { label: t('appStoreId'), value: detail?.appleId ?? '—', mono: true },
    { label: t('bundleId'), value: detail?.bundleId || '—', mono: true },
    {
      label: t('category'),
      value: (() => {
        const raw = snapshotGenre(snapshot)
        const localized = genreLabel(raw)
        return raw && localized !== raw ? `${localized} / ${raw}` : (localized || '—')
      })(),
    },
    { label: t('ageRating'), value: snapshot.ageRating || '—' },
    { label: t('currentVersion'), value: snapshot.version || '—' },
    { label: t('size'), value: formatBytes(snapshot.sizeBytes) },
    {
      label: t('minSystem'),
      value: snapshot.minOS
        ? (snapshot.minOS.toLowerCase().startsWith('ios') ? snapshot.minOS : `iOS ${snapshot.minOS}`)
        : '—',
    },
    { label: t('firstRelease'), value: formatDate(snapshot.releaseDate) },
    { label: t('lastUpdated'), value: formatDate(snapshot.updatedAt) },
    {
      label: t('supportedLanguages'),
      value: snapshot.languageCodes.length
        ? `${t('languageCount', { count: snapshot.languageCodes.length })}${includesChinese(snapshot.languageCodes) ? ` · ${t('includesChinese')}` : ''}`
        : '—',
    },
    { label: t('developer'), value: snapshot.developer || detail?.developer || '—' },
    { label: t('seller'), value: snapshot.sellerName || '—' },
  ] : []

  const noteHint = noteState === 'saving'
    ? t('noteSaving')
    : noteState === 'saved'
      ? t('noteSaved')
      : noteState === 'error'
        ? t('noteSaveFailed')
        : t('noteAutoSave')

  const detailLoading = loading && !detail

  return (
    <>
      <DrawerShell width={drawerWidth} resizing={resizing} onResizeStart={startResize} className="sa-drawer">
        <div className="sa-drawer-bar">
          <span className="sa-drawer-kicker">{t('appDetails')}</span>
          <span className="sa-spacer" />
          {detail && isSaved && <span className="sa-badge sa-badge-ok">{t('savedBadge')}</span>}
          {tabs && (
            <button type="button" className="sa-icon-btn sa-edit-tabs" aria-label={t('editTabs')} title={t('editTabs')} onClick={() => tabs.edit(activeTab?.index)}>
              <IconAdjustmentsHorizontal size={16} />
            </button>
          )}
          <button type="button" className="sa-icon-btn" aria-label={t('closeDetails')} title={t('closeDetails')} onClick={onClose}>
            <SaIcon name="x" size={14} />
          </button>
        </div>

        {detailLoading ? (
          <div className="task-drawer-body sa-drawer-body" aria-busy="true" role="status" aria-label={t('detailLoading')}>
            <div className="sa-drawer-skel">
              <div className="sa-skel-top">
                <span className="sa-skel sa-skel-icon-lg" />
                <div className="sa-skel-col">
                  <span className="sa-skel sa-skel-name-lg" />
                  <span className="sa-skel sa-skel-dev" />
                  <span className="sa-skel sa-skel-rating" />
                </div>
              </div>
              <div className="sa-skel-tabs">
                <span className="sa-skel sa-skel-tab" /><span className="sa-skel sa-skel-tab" /><span className="sa-skel sa-skel-tab" />
              </div>
              <div className="sa-skel-shots">
                <span className="sa-skel sa-skel-shot" /><span className="sa-skel sa-skel-shot" /><span className="sa-skel sa-skel-shot" />
              </div>
              <span className="sa-skel sa-skel-line" />
              <span className="sa-skel sa-skel-line short" />
            </div>
          </div>
        ) : error ? (
          <div className="task-drawer-body sa-drawer-body">
            <div className="sa-state-card" role="alert">
              <span className="sa-state-ico"><SaIcon name="alert" size={22} /></span>
              <h3>{t('detailFailed')}</h3>
              <p>{error}</p>
              <div className="sa-empty-actions">
                <button type="button" className="sa-btn sa-btn-primary" onClick={() => void loadDetail()}>{t('retry')}</button>
                <button type="button" className="sa-btn" onClick={onClose}>{t('close')}</button>
              </div>
            </div>
          </div>
        ) : notFound || !detail ? (
          <div className="task-drawer-body sa-drawer-body">
            <div className="sa-state-card">
              <span className="sa-state-ico"><SaIcon name="alert" size={22} /></span>
              <h3>{t('detailNotFound')}</h3>
              <div className="sa-empty-actions">
                <button type="button" className="sa-btn" onClick={onClose}>{t('close')}</button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="task-drawer-body sa-drawer-body" ref={bodyRef}>
              <div className="sa-detail-top">
                <AppIcon src={display?.artworkUrl || detail.iconUrl} name={displayName} size={64} />
                <div className="sa-detail-title-block">
                  <h2 className="sa-detail-name">{displayName}</h2>
                  <div className="sa-detail-dev">
                    <span className="sa-detail-country">
                      <span aria-hidden="true">{countryFlag(currentCountry)}</span> {nameOf(currentCountry)}
                    </span>
                    {display && <><span className="sa-dotsep">·</span><span>{display.developer || detail.developer}</span></>}
                    {display && snapshotGenre(display) && <><span className="sa-dotsep">·</span><span>{genreLabel(snapshotGenre(display))}</span></>}
                    {display?.ageRating && <><span className="sa-dotsep">·</span><span>{display.ageRating}</span></>}
                  </div>
                  {display && (
                    <div className="sa-detail-statline">
                      <span className="sa-star"><SaIcon name="star" size={11} /></span>
                      <span>{formatRating(display.rating)} · {t('ratingsCount', { count: formatCount(display.ratingCount) })}</span>
                      <span className="sa-sep">|</span>
                      <span>{priceLabel(display.price, display.priceText)}</span>
                      <span className="sa-sep">|</span>
                      <span>v{display.version || '—'}</span>
                      <span className="sa-sep">|</span>
                      <span>{t('updatedOn', { date: dayText(display.updatedAt) })}</span>
                      {!snapshot && (
                        <>
                          <span className="sa-sep">|</span>
                          <span className="sa-warn">{t('unavailableInShort', { country: nameOf(currentCountry) })}</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="sa-detail-actions">
                  <button
                    type="button"
                    className="sa-btn sa-btn-ghost sa-btn-icon"
                    title={t('openInAppStore')}
                    aria-label={t('openInAppStore')}
                    onClick={() => void openStoreUrl(storeUrl)}
                  >
                    <SaIcon name="external" size={14} />
                  </button>
                </div>
              </div>

              <div className="sa-country-chips">
                <span className="sa-cc-label">{countryParamLabel(countryParam) || t('countryLabel')}</span>
                {chipCodes.map((code) => {
                  const available = detail.storefronts.includes(code) || snapshots.some((item) => item.country === code && item.available)
                  const attempted = attemptedSet.has(code)
                  const fetching = fetchingCountry === code
                  const cls = [
                    'sa-country-chip',
                    code === currentCountry ? 'active' : '',
                    attempted && !available ? 'unavail' : '',
                    !attempted ? 'untried' : '',
                  ].filter(Boolean).join(' ')
                  return (
                    <button
                      key={code}
                      type="button"
                      className={cls}
                      title={available ? t('countryChipAvailable') : attempted ? t('countryChipUnavailable') : t('countryChipUntried')}
                      aria-pressed={code === currentCountry}
                      disabled={fetchingCountry !== null || fetchingCommon}
                      onClick={() => void switchCountry(code)}
                    >
                      {fetching ? <SaSpinner size={11} /> : <span className="sa-country-dot" aria-hidden="true" />}
                      <span aria-hidden="true">{countryFlag(code)}</span>
                      <span>{nameOf(code)}</span>
                    </button>
                  )
                })}
                {isSaved && (
                  <button
                    type="button"
                    className="sa-country-chip sa-country-add"
                    onClick={(event) => {
                      setCountryAnchor(event.currentTarget)
                      setCountryPickerOpen(true)
                    }}
                  >
                    <SaIcon name="plus" size={11} />{t('addCountry')}
                  </button>
                )}
                {isSaved && (
                  <CountryPicker
                    open={countryPickerOpen}
                    anchor={countryAnchor}
                    selected={currentCountry}
                    attempted={attemptedList}
                    options={countryOptions}
                    onSelect={(code) => { void switchCountry(code) }}
                    onClose={() => setCountryPickerOpen(false)}
                    width={320}
                  />
                )}
              </div>
              {fetchingCountry && (
                <div className="sa-country-fetching"><SaSpinner size={12} />{t('countryFetching', { country: nameOf(fetchingCountry) })}</div>
              )}
              {!isSaved && <div className="sa-preview-hint">{t('previewHint')}</div>}

              <div className={tabs ? 'sa-detail-tabs sa-configurable-tabs' : 'sa-detail-tabs'} role="tablist">
                {tabItems.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === item}
                    className={`sa-detail-tab${activeTab === item ? ' active' : ''}`}
                    onClick={() => setTab(item.key)}
                  >
                    {item.label}
                    {item.kind === 'revenue' && <span className="sa-lock-tag">{t('reserved')}</span>}
                  </button>
                ))}
              </div>

              <div className="sa-detail-body">
                {!activeTab && tabs && (
                  <div className="sa-state-card">
                    <h3>{t('noDetailTabs')}</h3>
                    <button type="button" className="sa-btn" onClick={() => tabs.edit()}>{t('editTabs')}</button>
                  </div>
                )}
                {tab === 'custom' && activeTab.content}
                {tab === 'overview' && (
                  snapshot ? (
                    <>
                      <div className="sa-sec">
                        <div className="sa-shot-toolbar">
                          <div className="sa-seg" role="group" aria-label={t('shotDeviceLabel')}>
                            <button type="button" className={effectiveDevice === 'iphone' ? 'on' : ''} aria-pressed={effectiveDevice === 'iphone'} onClick={() => setShotDevice('iphone')}>iPhone</button>
                            {hasIpad && <button type="button" className={effectiveDevice === 'ipad' ? 'on' : ''} aria-pressed={effectiveDevice === 'ipad'} onClick={() => setShotDevice('ipad')}>iPad</button>}
                          </div>
                          <span className="sa-sec-label">{t('shots')}</span>
                        </div>
                        {visibleShots.length > 0 ? (
                          <div className="sa-shots">
                            {visibleShots.map((url, index) => (
                              <button
                                key={url}
                                type="button"
                                className={`sa-shot${effectiveDevice === 'ipad' ? ' ipad' : ''}`}
                                aria-label={t('enlargeScreenshot')}
                                onClick={() => setLightbox(url)}
                              >
                                <img
                                  src={url}
                                  alt={t('screenshotAlt', { name: displayName, index: index + 1 })}
                                  loading="lazy"
                                  onError={() => setShotFailures((prev) => new Set(prev).add(url))}
                                />
                              </button>
                            ))}
                          </div>
                        ) : (
                          <div className="sa-shot-missing">{t('noShots')}</div>
                        )}
                      </div>

                      <div className="sa-sec">
                        <div className="sa-sec-label">{t('description')}</div>
                        {descIsTranslated && <span className="sa-translated-badge">{t('translatedBadge')}</span>}
                        <div className={`sa-desc-text${descOpen ? '' : ' clamp'}`}>
                          {descIsTranslated && !showOriginalOf('desc') ? descTranslated : (snapshot.description || t('noDescription'))}
                        </div>
                        {descIsTranslated && (
                          <button type="button" className="sa-more-link" onClick={() => flipOriginal('desc')}>
                            {showOriginalOf('desc') ? t('showTranslated') : t('showOriginal')}
                          </button>
                        )}
                        {snapshot.description.length > 180 && (
                          <button type="button" className="sa-more-link" onClick={() => setDescOpen((open) => !open)}>
                            {descOpen ? t('collapse') : t('expandAll')}
                          </button>
                        )}
                      </div>

                      <div className="sa-sec">
                        <div className="sa-sec-label">
                          {t('releaseNotes')}
                          <span className="sa-sec-count">· {snapshot.version} · {dayText(snapshot.updatedAt)}</span>
                        </div>
                        <div className={`sa-notes-text${notesOpen ? '' : ' clamp'}`}>{snapshot.releaseNotes || t('noReleaseNotes')}</div>
                        {notesIsTranslated && !showOriginalOf('notes') && (
                          <div className={`sa-notes-text translated${notesOpen ? '' : ' clamp'}`}>{notesTranslated}</div>
                        )}
                        {notesIsTranslated && (
                          <button type="button" className="sa-more-link" onClick={() => flipOriginal('notes')}>
                            {showOriginalOf('notes') ? t('showTranslated') : t('showOriginal')}
                          </button>
                        )}
                        {snapshot.releaseNotes.length > 110 && (
                          <button type="button" className="sa-more-link" onClick={() => setNotesOpen((open) => !open)}>
                            {notesOpen ? t('collapse') : t('expand')}
                          </button>
                        )}
                      </div>

                      <div className="sa-sec">
                        <div className="sa-sec-label">{t('appInfo')}</div>
                        <dl className="sa-info-grid">
                          {infoRows.map((row) => (
                            <div className="sa-kv" key={row.label}>
                              <dt>{row.label}</dt>
                              <dd className={row.mono ? 'mono' : undefined}>{row.value}</dd>
                            </div>
                          ))}
                        </dl>
                      </div>

                      <div className="sa-sec">
                        <div className="sa-sec-label">{t('myTagsAndNotes')}</div>
                        {isSaved ? (
                          <>
                            <div className="sa-tag-editor">
                              {tags.map((name) => (
                                <span className="sa-tag-chip" key={name}>
                                  {name}
                                  <button
                                    type="button"
                                    aria-label={t('removeTag', { tag: name })}
                                    title={t('removeTag', { tag: name })}
                                    disabled={savingTags}
                                    onClick={() => removeTag(name)}
                                  >
                                    <SaIcon name="x" size={11} />
                                  </button>
                                </span>
                              ))}
                              {tagInput ? (
                                <input
                                  className="sa-tag-input"
                                  autoFocus
                                  value={tagDraft}
                                  placeholder={t('tagInputPlaceholder')}
                                  aria-label={t('tagInputPlaceholder')}
                                  autoComplete="off"
                                  onChange={(event) => setTagDraft(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); addTag() }
                                    if (event.key === 'Escape') { event.stopPropagation(); setTagInput(false); setTagDraft('') }
                                  }}
                                  onBlur={() => addTag()}
                                />
                              ) : (
                                <button type="button" className="sa-tag-add-btn" disabled={savingTags} onClick={() => setTagInput(true)}>
                                  <SaIcon name="plus" size={11} /> {t('addTag')}
                                </button>
                              )}
                            </div>
                            <textarea
                              ref={noteRef}
                              className="sa-note-area"
                              value={noteDraft}
                              placeholder={t('notePlaceholder')}
                              aria-label={t('notePlaceholder')}
                              onChange={(event) => {
                                setNoteDraft(event.target.value)
                                if (noteState === 'saved' || noteState === 'error') setNoteState('idle')
                              }}
                              onBlur={() => {
                                if (noteDraft !== (detail.note ?? '')) void saveNote(noteDraft)
                              }}
                            />
                            <div className="sa-note-hint">
                              <span>{t('noteAutoSave')}</span>
                              <span className={`sa-note-state ${noteState}`}>{noteHint}</span>
                            </div>
                            <div className="sa-saved-meta-line">
                              {t('savedAtSource', { time: formatDateTime(detail.addedAt), source: sourceText })}
                            </div>
                          </>
                        ) : (
                          <div className="sa-unsaved-callout">
                            <span>{t('savedAfterHint')}</span>
                          </div>
                        )}
                      </div>
                    </>
                  ) : attemptedSnapshot && !attemptedSnapshot.available ? (
                    <div className="sa-unavailable">
                      <div className="sa-unavailable-flag" aria-hidden="true">{countryFlag(currentCountry)}</div>
                      <h3>{t('unavailableTitle', { country: nameOf(currentCountry) })}</h3>
                      {fallbackCountry && fallbackCountry !== currentCountry && (
                        <>
                          <p>{t('unavailableBody', { country: nameOf(currentCountry), fallback: nameOf(fallbackCountry) })}</p>
                          <button
                            type="button"
                            className="sa-btn sa-btn-primary"
                            onClick={() => { setCountry(fallbackCountry); setTab('overview') }}
                          >
                            {t('switchBackTo', { country: nameOf(fallbackCountry) })}
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="sa-state-card">
                      <span className="sa-state-ico"><SaIcon name="alert" size={22} /></span>
                      <h3>{t('noSnapshots')}</h3>
                      {isSaved && (
                        <button type="button" className="sa-btn sa-btn-primary" disabled={refreshing} onClick={() => void refreshAll()}>
                          {refreshing ? <SaSpinner size={12} /> : <SaIcon name="refresh" size={12} />}{t('refresh')}
                        </button>
                      )}
                    </div>
                  )
                )}

                {tab === 'compare' && (
                  <>
                    <div className="sa-compare-toolbar">
                      <div className="sa-compare-summary">
                        <span className="sa-summary-pill">
                          {t('compareFetchedAttempted', { available: storefronts.length, attempted: attemptedList.length })}
                        </span>
                        {unavailableCount > 0 && (
                          <span className="sa-summary-pill">{t('compareUnavailable', { count: unavailableCount })}</span>
                        )}
                        {highest && lowest && highest.country !== lowest.country && (
                          <>
                            <span className="sa-summary-pill">{t('compareHighest', { country: nameOf(highest.country), rating: formatRating(highest.rating) })}</span>
                            <span className="sa-summary-pill">{t('compareLowest', { country: nameOf(lowest.country), rating: formatRating(lowest.rating) })}</span>
                          </>
                        )}
                      </div>
                      {isSaved && (
                        <button
                          type="button"
                          className="sa-btn sa-btn-sm"
                          disabled={fetchingCommon || missingCommon.length === 0}
                          onClick={() => void fetchCountries(missingCommon)}
                        >
                          {fetchingCommon ? <SaSpinner size={12} /> : <SaIcon name="refresh" size={12} />}
                          {missingCommon.length === 0
                            ? t('allCommonFetched')
                            : fetchingCommon
                              ? t('fetchingMarkets', { count: missingCommon.length })
                              : t('fetchCommonMarkets')}
                        </button>
                      )}
                    </div>

                    <div className="sa-compare-wrap">
                      <table className="sa-compare-table">
                        <thead>
                          <tr>
                            <th>{t('compareCountry')}</th>
                            <th>{t('compareName')}</th>
                            <th>{t('compareRating')}</th>
                            <th>{t('compareRatingCount')}</th>
                            <th>{t('comparePrice')}</th>
                            <th>{t('compareVersion')}</th>
                            <th>{t('compareUpdated')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {compareCodes.map((code) => {
                            const snap = snapshots.find((item) => item.country === code)
                            if (!snap || !snap.available) {
                              return (
                                <tr key={code} className="sa-compare-missing" onClick={() => chooseCompareRow(code)}>
                                  <td className="sa-c-country">
                                    <span className="sa-c-flag" aria-hidden="true">{countryFlag(code)}</span>{nameOf(code)}
                                  </td>
                                  <td className="sa-c-missing" colSpan={6}>
                                    {snap ? t('compareNotAvailable') : t('compareNotFetched')}
                                    {!snap && isSaved && <span className="sa-c-fetch-hint"> · {t('compareFetchHint')}</span>}
                                  </td>
                                </tr>
                              )
                            }
                            const diff = snap.name !== detail.name
                            return (
                              <tr key={code} onClick={() => chooseCompareRow(code)}>
                                <td className="sa-c-country">
                                  <span className="sa-c-flag" aria-hidden="true">{countryFlag(code)}</span>{nameOf(code)}
                                </td>
                                <td className="sa-c-name">
                                  <span className={`sa-cn${diff ? ' diff' : ''}`} title={diff ? t('compareNameDiff') : undefined}>
                                    {diff && <span className="sa-diff-dot" aria-hidden="true" />}
                                    {snap.name}
                                  </span>
                                </td>
                                <td className="sa-c-num">{formatRating(snap.rating)}</td>
                                <td className="sa-c-num">{formatCount(snap.ratingCount)}</td>
                                <td className="sa-c-num">{priceLabel(snap.price, snap.priceText)}</td>
                                <td className="sa-c-num">{snap.version || '—'}</td>
                                <td className="sa-c-num">{dayText(snap.updatedAt)}</td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="sa-compare-note">
                      <span className="sa-legend-dot" aria-hidden="true" />
                      <span>{t('compareNote')}</span>
                    </div>
                  </>
                )}

                {tab === 'rank' && (
                  <>
                    <div className="sa-sec">
                      <div className="sa-sec-label">{t('rankSource')}</div>
                      <div className="sa-source-card">
                        <div className="sa-src-ico"><SaIcon name="star" size={14} /></div>
                        <div className="sa-src-main">
                          <b>{sourceText}</b>
                          <div className="sa-src-sub">
                            {isSaved ? t('savedAtOnly', { time: formatDateTime(detail.addedAt) }) : t('notSavedYet')}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="sa-sec">
                      <div className="sa-sec-label">
                        {t('currentRanks')}
                        {rankCodes.length > 0 && <span className="sa-sec-count">{t('currentRanksMeta', { count: rankCodes.length })}</span>}
                      </div>
                      {rankCodes.length === 0 ? (
                        <div className="sa-rank-empty">{t('noRanks')}</div>
                      ) : (
                        <div className="sa-rank-country-list">
                          {rankCodes.map((code) => (
                            <div className="sa-rank-country-row" key={code}>
                              <span className="sa-rc-name">
                                <span aria-hidden="true">{countryFlag(code)}</span> {nameOf(code)}
                              </span>
                              {(groupedRanks.get(code) ?? []).slice().sort((a, b) => a.rank - b.rank).map((rank) => (
                                <span className="sa-rc-pill" key={`${code}:${rank.chart}`}>
                                  {chartLabel(rank.chart)} <b>#{rank.rank}</b>
                                </span>
                              ))}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="sa-p1-card">
                      <h5><SaIcon name="lock" size={12} />{t('p1Title')}</h5>
                      <p>{t('p1Body')}</p>
                    </div>
                  </>
                )}

                {tab === 'reviews' && (
                  <SavedAppReviewsTab
                    key={`${detail.appleId}:${currentCountry}:${activeTab.key}`}
                    sourceId={sourceId}
                    appleId={detail.appleId}
                    country={currentCountry}
                    tab={tabLabel}
                    params={tabParams}
                    countryLabel={nameOf(currentCountry)}
                    snapshot={snapshot}
                    translateOn={translateOn}
                    onTranslatingChange={setTranslatingReviews}
                  />
                )}

                {tab === 'versions' && (
                  <SavedAppVersionsTab
                    key={`${detail.appleId}:${currentCountry}:${activeTab.key}`}
                    sourceId={sourceId}
                    appleId={detail.appleId}
                    country={currentCountry}
                    tab={tabLabel}
                    params={tabParams}
                  />
                )}

                {tab === 'revenue' && (
                  <>
                    <div className="sa-rev-hero">
                      <div className="sa-rh-top">
                        <div className="sa-rh-ico"><SaIcon name="coin" size={16} /></div>
                        <div>
                          <h4>{t('revTitle')}</h4>
                          <div className="sa-rh-sub">{t('revSub')}</div>
                        </div>
                      </div>
                      <div className="sa-rev-stats">
                        <div className="sa-rev-stat">
                          <div className="sa-rev-k">{t('revDevEstimate')}</div>
                          <div className="sa-rev-v dash">—</div>
                        </div>
                        <div className="sa-rev-stat">
                          <div className="sa-rev-k">{t('revSales')}</div>
                          <div className="sa-rev-v dash">—</div>
                        </div>
                        <div className="sa-rev-stat">
                          <div className="sa-rev-k">{t('revGross')}</div>
                          <div className="sa-rev-v">{grossRank ? `#${grossRank.rank}` : '—'}</div>
                        </div>
                      </div>
                    </div>
                    <div className="sa-rev-path">
                      <div className="sa-rev-path-item">
                        <span className="sa-rev-num">1</span>
                        <div><b>{t('revStep1Title')}</b><span>{t('revStep1Body')}</span></div>
                      </div>
                      <div className="sa-rev-path-item">
                        <span className="sa-rev-num">2</span>
                        <div><b>{t('revStep2Title')}</b><span>{t('revStep2Body')}</span></div>
                      </div>
                      <div className="sa-rev-path-item">
                        <span className="sa-rev-num">3</span>
                        <div><b>{t('revStep3Title')}</b><span>{t('revStep3Body')}</span></div>
                      </div>
                    </div>
                    <div className="sa-rev-boundary">
                      <SaIcon name="info" size={13} />
                      <span>{t('revBoundary')}</span>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="task-drawer-foot sa-drawer-foot">
              <span className="sa-foot-note">
                {isSaved
                  ? t('footSaved', {
                    savedAt: formatDateTime(detail.addedAt),
                    updatedAt: detail.lastSyncedAt ? relativeTime(detail.lastSyncedAt) : relativeTime(summaryUpdatedAt(detail)),
                  })
                  : t('footUnsaved')}
              </span>
              {isSaved ? (
                <>
                  <button
                    type="button"
                    className="sa-btn"
                    aria-pressed={translateOn}
                    aria-busy={translating}
                    onClick={() => setTranslateOn((open) => !open)}
                    title={translating ? t('translateDisable') : undefined}
                  >
                    {translating ? <SaSpinner size={13} /> : <SaIcon name="globe" size={13} />}
                    {translateOn ? t('translateDisable') : t('translateEnable')}
                  </button>
                  <button
                    type="button"
                    className="sa-btn"
                    disabled={refreshing || detail.syncing}
                    onClick={() => void refreshAll()}
                  >
                    {refreshing || detail.syncing ? <SaSpinner size={13} /> : <SaIcon name="refresh" size={13} />}
                    {refreshing || detail.syncing ? t('refreshingDetail') : t('refresh')}
                  </button>
                  <button type="button" className="sa-btn sa-btn-danger-ghost" disabled={removing} onClick={() => void removeApp()}>
                    <SaIcon name="trash" size={13} />{t('remove')}
                  </button>
                </>
              ) : (
                <button type="button" className="sa-btn sa-btn-primary" disabled={savingPreview} onClick={() => void savePreview()}>
                  {savingPreview ? <SaSpinner size={13} /> : <SaIcon name="plus" size={13} />}
                  {savingPreview ? t('savingApp') : t('saveApp')}
                </button>
              )}
            </div>
          </>
        )}
      </DrawerShell>

      {lightbox && createPortal(
        <div
          className="sa-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={t('closeLightbox')}
          onClick={() => setLightbox(null)}
        >
          <button
            type="button"
            className="sa-lightbox-close"
            aria-label={t('closeLightbox')}
            title={t('closeLightbox')}
            onClick={(event) => { event.stopPropagation(); setLightbox(null) }}
          >
            <SaIcon name="x" size={16} />
          </button>
          <img
            src={lightbox}
            alt={t('screenshotAlt', { name: displayName, index: Math.max(1, shots.indexOf(lightbox) + 1) })}
            onClick={(event) => event.stopPropagation()}
          />
          <div className="sa-lightbox-cap">{t('lightboxCaption')}</div>
        </div>,
        document.body,
      )}
    </>
  )
}
