import { assetsMessages as t } from '../../messages/assets'
import { getLocale } from '../../i18n'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Material, MaterialDetails, MaterialFolder, MaterialKind, MaterialMetadata } from '../../../shared/models'
import { MATERIAL_STATUS_ARCHIVED, MATERIAL_STATUS_DEFAULT, MATERIAL_STATUS_SELECTED, MATERIAL_STATUS_TODO } from '../../../shared/models'
import { extName } from '../knowledge/format'
import { useArmedAction } from '../common/useArmedAction'
import { Dropdown } from '../common/Dropdown'
import { DrawerShell } from '../common/DrawerShell'
import { useDrawerResize } from '../common/useDrawerResize'
import { useDrawerTabReporter } from '../common/DrawerTabContext'
import { toast } from '../common/Toast'
import { MediaLightbox } from '../inspirations/pendingMedia'
import { emitMaterialsChanged, MATERIALS_CHANGED_EVENT, MATERIAL_TREE_EVENT } from './CollectionsSidebar'
import { COVER_RATIO_CSS, loadPrefs, SIZE_COLUMNS, type MaterialViewPrefs } from './MaterialPrefsPanel'
import { MaterialPrefsPanel } from './MaterialPrefsPanel'

/** 网格卡片与抽屉里按类型显示的小图标（不依赖 Icon 注册表，避免漏注册） */
const KIND_GLYPH: Record<Exclude<MaterialKind, 'image'>, { label: string; path: string }> = {
  video: { get label() { return t('video') }, path: 'M8 5.5v13l11-6.5-11-6.5z' },
  audio: { get label() { return t('audio') }, path: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z' },
  pdf: { label: 'PDF', path: 'M6 2h9l5 5v15H6V2zm8 1.5V8h4.5L14 3.5zM8 12h8v2H8v-2zm0 4h8v2H8v-2z' },
  other: { get label() { return t('file') }, path: 'M6 2h9l5 5v15H6V2zm8 1.5V8h4.5L14 3.5z' },
}

/** 类型值保持原样，标签读取时翻译，避免模块加载时固定成首次语言。 */
const KIND_LABEL: Record<MaterialKind, string> = {
  get image() { return t('image') }, get video() { return t('video') }, get audio() { return t('audio') }, get pdf() { return t('pDFDocument') }, get other() { return t('file') },
}

const DAY = 86400000

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 / 日期 */
function relativeTime(ts?: number): string {
  if (!ts) return '—'
  const diff = Date.now() - ts
  if (diff < 60_000) return t('justNow')
  if (diff < 3600_000) return t('minutesAgo', { count: Math.floor(diff / 60_000) })
  if (diff < 86400_000) return t('hoursAgo', { count: Math.floor(diff / 3600_000) })
  if (diff < 2 * DAY) return t('yesterday')
  const d = new Date(ts)
  return d.toLocaleDateString(getLocale())
}

const pad2 = (value: number) => String(value).padStart(2, '0')

/** 固定格式时间：2026-08-07 22:31:19（本地时区） */
function fullTime(value?: number | string): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

/** 素材抽屉的体积显示（两位小数，对齐参考稿 949.55 KB） */
function detailSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function detailDuration(seconds?: number): string | undefined {
  if (!seconds || seconds <= 0) return undefined
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${pad2(h)}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`
}

function detailBitrate(bitsPerSecond?: number): string | undefined {
  if (!bitsPerSecond || bitsPerSecond <= 0) return undefined
  if (bitsPerSecond >= 1_000_000) return `${(bitsPerSecond / 1_000_000).toFixed(2)} Mbps`
  return `${(bitsPerSecond / 1000).toFixed(1)} Kbps`
}

function detailFrameRate(value?: number): string | undefined {
  if (!value || value <= 0) return undefined
  return `${value.toFixed(2).replace(/\.?0+$/, '')} fps`
}

function detailSampleRate(value?: number): string | undefined {
  if (!value || value <= 0) return undefined
  if (value >= 1000) return `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)} kHz`
  return `${value} Hz`
}

function detailCount(value?: number): string | undefined {
  if (value === undefined || value <= 0) return undefined
  return Math.round(value).toLocaleString('en-US')
}

const KIND_LABEL_EVENT = 'fb:material-tag-pick'
const EMPTY_ART = './branding/empty-state.png'

/**
 * 收藏板块主内容区（参考云盘布局）：
 * - 上：文件夹卡片流（点进入该夹；夹卡显示封面拼图与数量）
 * - 下：素材瀑布流（选中文件夹时只显示夹内素材；未选显示全部未分组 + 夹内）
 * - 点击素材开详情抽屉：居中预览 + 基础信息（评分/状态）+ 标签 + 描述
 */
export function CollectionsPanel({ projectId, view, tag, onTag, activeFolder, onFolder, foldersOut, allCountOut, materialsOut }: {
  projectId: string | null
  view: 'materials' | 'projects'
  /** 侧栏选中的标签筛选（null = 全部） */
  tag: string | null
  onTag: (tag: string | null) => void
  /** 当前文件夹 id；null = 所有素材 */
  activeFolder: string | null
  onFolder: (id: string | null) => void
  /** 文件夹列表 / 总数 / 全部素材回传侧栏（两栏同源） */
  foldersOut: (folders: MaterialFolder[]) => void
  allCountOut: (count: number) => void
  materialsOut: (materials: Material[]) => void
}) {
  const [materials, setMaterials] = useState<Material[]>([])
  const [folders, setFolders] = useState<MaterialFolder[]>([])
  const [loading, setLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [mediaUrls, setMediaUrls] = useState<Record<string, string | null>>({})
  /** 导入反馈保留原始计数与文件名；语言切换时重新生成文案，避免重新导入。 */
  const [importResult, setImportResult] = useState<{ added: number; skipped: string[] } | null>(null)
  const importNote = importResult
    ? importResult.added > 0
      ? t('importSummary', { count: importResult.added, skipped: importResult.skipped.length > 0 ? t('skippedCount', { count: importResult.skipped.length }) : '' })
      : importResult.skipped.length > 0 ? t('skippedFiles', { names: importResult.skipped.join(', ') }) : ''
    : ''
  const [libraryRoot, setLibraryRoot] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  /* 视图偏好（筛选面板）：网格/列表、填充方式、卡片大小、扩展名标签 */
  const [prefs, setPrefs] = useState<MaterialViewPrefs>(loadPrefs)
  const [prefsAnchor, setPrefsAnchor] = useState<HTMLElement | null>(null)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const [lightbox, setLightbox] = useState<{ src: string; kind: 'image'; name: string } | null>(null)
  const selectTimerRef = useRef<number | null>(null)

  const cancelPendingSelect = useCallback(() => {
    if (selectTimerRef.current === null) return
    window.clearTimeout(selectTimerRef.current)
    selectTimerRef.current = null
  }, [])

  useEffect(() => {
    /* 另一处按下就取消待定的单击：比如单击图片后立刻点侧栏，不让迟到的详情抽屉再弹出 */
    window.addEventListener('pointerdown', cancelPendingSelect, true)
    return () => {
      window.removeEventListener('pointerdown', cancelPendingSelect, true)
      cancelPendingSelect()
    }
  }, [cancelPendingSelect])

  useEffect(() => {
    if (!lightbox) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setLightbox(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [lightbox])

  const reload = useCallback(() => {
    if (!projectId) { setMaterials([]); setFolders([]); return }
    setLoading(true)
    Promise.all([
      window.desktopApi?.materials.list(projectId),
      window.desktopApi?.materials.folders(projectId),
    ]).then(([rows, flds]) => {
      setMaterials(rows ?? [])
      setFolders(flds ?? [])
    }).catch(() => undefined).finally(() => setLoading(false))
  }, [projectId])

  useEffect(() => {
    reload()
    if (!projectId) { setLibraryRoot(null); return }
    window.desktopApi?.materials.libraryRoot(projectId)
      .then((info) => setLibraryRoot(info.root))
      .catch(() => undefined)
    const onChanged = () => reload()
    window.addEventListener(MATERIALS_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(MATERIALS_CHANGED_EVENT, onChanged)
  }, [reload, projectId])

  /* 文件夹列表 / 全部素材数回传侧栏；新建文件夹信号由面板执行 */
  useEffect(() => { foldersOut(folders) }, [folders, foldersOut])
  useEffect(() => { allCountOut(materials.length) }, [materials, allCountOut])
  useEffect(() => { materialsOut(materials) }, [materials, materialsOut])

  /* 侧栏标签点击 → 透传成标签筛选 */
  useEffect(() => {
    const onPick = (event: Event) => {
      const name = (event as CustomEvent<string>).detail
      onTag(tag === name ? null : name)
    }
    window.addEventListener(KIND_LABEL_EVENT, onPick)
    return () => window.removeEventListener(KIND_LABEL_EVENT, onPick)
  }, [tag, onTag])

  const selected = useMemo(() => materials.find((item) => item.id === selectedId) ?? null, [materials, selectedId])

  /* 需要媒体 URL 的素材异步补 URL（抽屉的音频预览与「资产链接」复制也要用） */
  useEffect(() => {
    for (const item of materials) {
      if (mediaUrls[item.id] !== undefined) continue
      window.desktopApi?.materials.mediaUrl(item.id)
        .then(({ url }) => setMediaUrls((prev) => ({ ...prev, [item.id]: url })))
        .catch(() => undefined)
    }
  }, [materials, mediaUrls])

  /* 当前视图素材：文件夹 + 标签 + 关键词过滤 */
  const visible = useMemo(() => {
    let items = materials
    if (activeFolder) items = items.filter((item) => item.folderId === activeFolder)
    if (tag) items = items.filter((item) => item.tags.includes(tag))
    const kw = keyword.trim().toLowerCase()
    if (kw) {
      items = items.filter((item) =>
        item.name.toLowerCase().includes(kw)
        || (item.note ?? '').toLowerCase().includes(kw)
        || item.tags.some((t) => t.toLowerCase().includes(kw)))
    }
    return items
  }, [materials, activeFolder, tag, keyword])

  /* 文件夹卡片显示的素材（全部素材视图才显示文件夹区） */
  const visibleFolders = useMemo(() => {
    if (activeFolder || tag) return []
    const kw = keyword.trim().toLowerCase()
    return kw ? folders.filter((f) => f.name.toLowerCase().includes(kw)) : folders
  }, [folders, activeFolder, tag, keyword])

  const mergeAdded = (added: Material[], skipped: Array<{ name: string; reason: string }>) => {
    if (added.length > 0) {
      setMaterials((prev) => [...added, ...prev])
      emitMaterialsChanged()
    }
    setImportResult({ added: added.length, skipped: skipped.map((item) => item.name) })
  }

  const pickImport = async () => {
    if (!projectId) return
    const result = await window.desktopApi?.materials.pickImport(projectId, undefined, activeFolder)
    if (result?.ok) mergeAdded(result.added, result.skipped)
  }

  /* 侧栏树「上传文件 / 上传文件夹」：file.filter 主进程按需选择后导入 */
  useEffect(() => {
    const onTree = async (event: Event) => {
      const { action, folderId } = (event as CustomEvent<{ action: string; folderId: string | null }>).detail
      if (!projectId) return
      if (action === 'upload-files' || action === 'upload-folder') {
        const result = await window.desktopApi?.materials.pickImportInto(projectId, action === 'upload-folder', folderId)
        if (result?.ok) mergeAdded(result.added, result.skipped)
      }
    }
    window.addEventListener(MATERIAL_TREE_EVENT, onTree)
    return () => window.removeEventListener(MATERIAL_TREE_EVENT, onTree)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, activeFolder])

  const [dragOver, setDragOver] = useState(false)
  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault()
    setDragOver(false)
    if (!projectId || view !== 'materials') return
    const paths = [...event.dataTransfer.files]
      .map((file) => window.desktopApi?.file.pathFor(file) ?? null)
      .filter((p): p is string => Boolean(p))
    if (paths.length === 0) return
    const result = await window.desktopApi?.materials.importPaths(projectId, paths, undefined, activeFolder)
    if (result?.ok) mergeAdded(result.added, result.skipped)
  }

  const removeMaterial = async (id: string) => {
    const result = await window.desktopApi?.materials.remove(id)
    if (result?.ok) {
      setMaterials((prev) => prev.filter((item) => item.id !== id))
      if (selectedId === id) setSelectedId(null)
      emitMaterialsChanged()
    }
  }


  const deleteFolder = async (id: string) => {
    await window.desktopApi?.materials.foldersDelete(id)
    if (activeFolder === id) onFolder(null)
    reload()
    emitMaterialsChanged()
  }

  /* ── 项目收藏占位 ── */
  if (view === 'projects') {
    return (
      <div className="collections">
        <header className="calls-head cockpit-head-row">
          <div className="cockpit-head-text">
            <div className="cockpit-date">{t('savedApps')}</div>
            <h1>{t('competitorsAndMarketInsights')}</h1>
            <p className="cockpit-sub">{t('saveAppsAndCompareNamesScreenshotsAndRatings')}</p>
          </div>
        </header>
        <section className="dash-panel collections-planned">
          <span className="collections-planned-star" aria-hidden="true">
            <svg width="42" height="40" viewBox="0 0 567.876 544" fill="currentColor">
              <path d="M537.261 177.984L399.723 143.511C397.18 142.875 394.99 141.251 393.578 139.061L318.345 18.971C315.095 13.814 310.716 9.435 305.559 6.185C286.627 -5.683 261.62 0.039 249.752 18.971L174.379 139.131C172.966 141.321 170.776 142.946 168.233 143.582L30.695 178.055C24.761 179.538 19.251 182.364 14.518 186.32C-2.648 200.66 -4.908 226.232 9.432 243.397L33.167 271.795L63.26 274.479C205.673 287.195 331.272 375.92 391.034 506.111L404.386 535.145L419.22 541.079C424.871 543.339 431.017 544.328 437.163 543.904C459.486 542.35 476.298 523.065 474.815 500.742L465.066 359.319C464.854 356.706 465.702 354.162 467.397 352.114L558.383 243.397C562.339 238.735 565.094 233.154 566.648 227.221C572.087 205.393 558.948 183.423 537.261 177.984Z" />
            </svg>
          </span>
          <h3>{t('planned')}</h3>
          <p>{t('theFirstReleaseWillSupportAppStoreSearch')}</p>
          <p className="collections-planned-hint">{t('startSavingAssetsNowSavedAppsAreComing')}</p>
        </section>
      </div>
    )
  }

  /* ── 素材收藏 ── */
  const noProject = !projectId
  const noDirectory = Boolean(projectId) && libraryRoot === null
  const activeFolderName = activeFolder ? folders.find((f) => f.id === activeFolder)?.name : null

  return (
    <div
      className={`collections${dragOver ? ' drag-over' : ''}`}
      data-drop-label={t('dropToImport')}
      onDragOver={(event) => {
        if (view !== 'materials' || noProject) return
        event.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragOver(false)
      }}
      onDrop={onDrop}
    >
      <header className="calls-head cockpit-head-row">
        <div className="calls-actions collections-toolbar">
          <input
            className="collections-search"
            type="search"
            placeholder={t('searchNamesNotesAndTags')}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
          <button
            type="button"
            className="set-btn"
            onClick={(event) => setPrefsAnchor(event.currentTarget)}
            title={t('viewAndFilterPreferences')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ marginRight: 4 }}>
              <path d="M4 6h16M7 12h10M10 18h4" />
            </svg>{t('filter')}</button>
          <Dropdown
            triggerClassName="collections-new-wrap"
            trigger={(
              <button
                type="button"
                className="set-btn collections-new-btn"
                disabled={noProject || noDirectory}
                title={noDirectory ? t('thisProjectHasNoStorageFolder') : t('newAssetFolder')}
                aria-haspopup="menu"
                aria-expanded={newMenuOpen}
              >
                {t('newAction')}
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            )}
            open={newMenuOpen}
            onOpenChange={setNewMenuOpen}
            align="right"
            width={196}
            items={[
              {
                key: 'new-folder',
                label: t('newFolder'),
                disabled: noProject || noDirectory,
                icon: (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                    <path d="M12 10.5v5M9.5 13h5" strokeLinecap="round" />
                  </svg>
                ),
                onSelect: () => window.dispatchEvent(new Event('fb:material-folder-create')),
              },
              {
                key: 'import-assets',
                label: t('importAssets'),
                disabled: noProject || noDirectory,
                title: activeFolderName ? t('importIntoFolder', { name: activeFolderName }) : t('chooseFilesToImportIntoTheAssetLibrary'),
                icon: (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path d="M12 16V5m0 0L7.5 9.5M12 5l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" strokeLinecap="round" />
                  </svg>
                ),
                onSelect: () => void pickImport(),
              },
            ]}
          />
        </div>
      </header>

      {noProject && (
        <div className="collections-empty">
          <img className="collections-empty-art" src={EMPTY_ART} alt="" aria-hidden="true" draggable={false} />
          <h3>{t('selectAProjectFirst')}</h3>
          <p>{t('assetsBelongToAProjectSelectAProject')}</p>
        </div>
      )}
      {!noProject && noDirectory && (
        <div className="collections-empty">
          <img className="collections-empty-art" src={EMPTY_ART} alt="" aria-hidden="true" draggable={false} />
          <h3>{t('thisProjectHasNoStorageFolder')}</h3>
          <p>{t('theAssetLibraryIsStoredInsideTheProject')}</p>
        </div>
      )}

      {!noProject && !noDirectory && (
        prefs.layout === 'list' ? (
          visible.length > 0 || visibleFolders.length > 0 ? (
            <MaterialList
              items={visible}
              folders={visibleFolders}
              materials={materials}
              mediaUrls={mediaUrls}
              selectedId={selectedId}
              onSelect={(id) => { cancelPendingSelect(); setSelectedId(id) }}
              onOpenFolder={onFolder}
              extLabel={prefs.extLabel}
            />
          ) : materials.length === 0 ? (
            <div className="collections-empty">
              <img className="collections-empty-art" src={EMPTY_ART} alt="" aria-hidden="true" draggable={false} />
              <h3>{t('yourAssetLibraryIsEmpty')}</h3>
              <p>{t('dropDesignsScreenshotsReferenceImagesOrVideosHere')}</p>
            </div>
          ) : visibleFolders.length === 0 && (
            <div className="collections-empty">
              <img className="collections-empty-art" src={EMPTY_ART} alt="" aria-hidden="true" draggable={false} />
              <h3>{t('noMatchingAssets')}</h3>
              <p>{tag ? t('emptyTag', { tag: tag }) : t('tryAnotherKeyword')}</p>
            </div>
          )
        ) : (
        <>
          {/* ── 文件夹卡片流：只在「所有素材」且无标签筛选时显示 ── */}
          {visibleFolders.length > 0 && (
            <section className="mat-folders-section">
              <h4 className="mat-section-title">{t('folders')}{visibleFolders.length}</h4>
              <div className="mat-folder-grid" role="list" aria-label={t('assetFolders')}>
                {visibleFolders.map((folder) => {
                  const coverUrl = folder.coverMediaId ? mediaUrls[folder.coverMediaId] : null
                  return (
                    <button key={folder.id} type="button" role="listitem" className="mat-folder-card" onClick={() => onFolder(folder.id)} title={t('openFolder', { name: folder.name })}>
                      <span className="mat-folder-cover">
                        {coverUrl
                          ? <img src={coverUrl} alt="" loading="lazy" draggable={false} />
                          : (
                            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                            </svg>
                          )}
                      </span>
                      <span className="mat-folder-meta">
                        <strong>{folder.name}</strong>
                        <em>{t(folder.count === 1 ? 'singleItem' : 'itemCount', { count: folder.count ?? 0 })}</em>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          {/* ── 素材瀑布流 ── */}
          {visible.length > 0 ? (
            <section>
              {!activeFolder && !tag && visibleFolders.length > 0 && (
                <h4 className="mat-section-title">{t('assets')}{visible.length}</h4>
              )}
              <div className="mat-grid" role="list" aria-label={t('assetGrid')} style={{ columns: SIZE_COLUMNS[prefs.size], '--mat-cover-ratio': COVER_RATIO_CSS[prefs.coverRatio] } as CSSProperties}>
                {visible.map((item) => {
                  const url = mediaUrls[item.id]
                  const glyph = item.kind !== 'image' ? KIND_GLYPH[item.kind] : null
                  const ext = extName(item.name).slice(1)
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="listitem"
                      className={`mat-card${selectedId === item.id ? ' selected' : ''}`}
                      onClick={() => {
                        cancelPendingSelect()
                        setSelectedId(item.id)
                      }}
                    >
                      <span className={`mat-thumb${item.kind === 'image' && prefs.fill === 'fit' ? ' natural' : ' cover-mode'}`}>
                        {item.kind === 'image' && url
                          ? <img
                            src={url}
                            alt=""
                            loading="lazy"
                            draggable={false}
                            onClick={(event) => {
                              event.stopPropagation()
                              if (event.detail > 1) return
                              cancelPendingSelect()
                              selectTimerRef.current = window.setTimeout(() => {
                                selectTimerRef.current = null
                                setSelectedId(item.id)
                              }, 260)
                            }}
                            onDoubleClick={(event) => {
                              event.preventDefault()
                              event.stopPropagation()
                              cancelPendingSelect()
                              setLightbox({ src: url, kind: 'image', name: item.name })
                            }}
                          />
                          : item.kind === 'video' && url
                            ? <video src={url} muted preload="metadata" />
                            : glyph
                              ? (
                                <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <path d={glyph.path} />
                                </svg>
                              )
                              : <span className="mat-thumb-loading">…</span>}
                        {glyph && <em className="mat-kind-label">{glyph.label}</em>}
                        {prefs.extLabel && ext && <em className="mat-ext-label">{ext.toUpperCase()}</em>}
                      </span>
                      <span className="mat-meta">
                        <span className="mat-name">{item.name}</span>
                        <span className="mat-sub">
                          {item.tags.length > 0 && (
                            <>{item.tags.slice(0, 2).map((t) => `#${t}`).join(' ')} · </>
                          )}
                          {relativeTime(item.mtimeMs)}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          ) : (materials.length === 0 ? (
            <div className="collections-empty">
              <img className="collections-empty-art" src={EMPTY_ART} alt="" aria-hidden="true" draggable={false} />
              <h3>{t('yourAssetLibraryIsEmpty')}</h3>
              <p>{t('dropDesignsScreenshotsReferenceImagesOrVideosHere')}</p>
            </div>
          ) : visibleFolders.length === 0 && (
            <div className="collections-empty">
              <img className="collections-empty-art" src={EMPTY_ART} alt="" aria-hidden="true" draggable={false} />
              <h3>{t('noMatchingAssets')}</h3>
              <p>{tag ? t('emptyTag', { tag: tag }) : t('tryAnotherKeyword')}</p>
            </div>
          ))}
        </>
        )
      )}

      {prefsAnchor && (
        <MaterialPrefsPanel
          anchor={prefsAnchor}
          prefs={prefs}
          onChange={setPrefs}
          onClose={() => setPrefsAnchor(null)}
        />
      )}

      {selected && (
        <MaterialDrawer
          material={selected}
          url={mediaUrls[selected.id] ?? null}
          folders={folders}
          onClose={() => setSelectedId(null)}
          onSaved={(next) => {
            setMaterials((prev) => prev.map((item) => (item.id === next.id ? next : item)))
            emitMaterialsChanged()
          }}
          onReveal={() => { window.desktopApi?.materials.reveal(selected.id) }}
          onRemove={() => removeMaterial(selected.id)}
          onZoomImage={() => { if (mediaUrls[selected.id]) setLightbox({ src: mediaUrls[selected.id]!, kind: 'image', name: selected.name }) }}
        />
      )}

      {lightbox && <MediaLightbox media={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  )
}

type MaterialListSortKey = 'name' | 'size' | 'note' | 'created' | 'updated'

/** 列表布局：表头 + 可折叠的「文件夹 / 文件」分组 + 表格行 */
function MaterialList({ items, folders, materials, mediaUrls, selectedId, onSelect, onOpenFolder, extLabel }: {
  items: Material[]
  folders: MaterialFolder[]
  materials: Material[]
  mediaUrls: Record<string, string | null>
  selectedId: string | null
  onSelect: (id: string) => void
  onOpenFolder: (id: string) => void
  extLabel: boolean
}) {
  const [sort, setSort] = useState<{ key: MaterialListSortKey; dir: 'asc' | 'desc' }>({ key: 'name', dir: 'asc' })
  const [closed, setClosed] = useState<{ folders: boolean; files: boolean }>({ folders: false, files: false })

  /* 文件夹行显示总大小：把子文件夹的素材也算进去 */
  const folderSizes = useMemo(() => {
    const parentOf = new Map(folders.map((folder) => [folder.id, folder.parentId ?? null]))
    const totals = new Map<string, number>()
    for (const material of materials) {
      let id = material.folderId ?? null
      const seen = new Set<string>()
      while (id && !seen.has(id)) {
        seen.add(id)
        totals.set(id, (totals.get(id) ?? 0) + material.size)
        id = parentOf.get(id) ?? null
      }
    }
    return totals
  }, [folders, materials])

  const sorted = useMemo(() => {
    const dir = sort.dir === 'asc' ? 1 : -1
    const valueOf = (item: Material): string | number => {
      switch (sort.key) {
        case 'size': return item.size
        case 'note': return (item.note ?? '').toLocaleLowerCase()
        case 'created': return item.createdAt
        case 'updated': return item.updatedAt
        default: return item.name.toLocaleLowerCase()
      }
    }
    return [...items].sort((a, b) => {
      const va = valueOf(a)
      const vb = valueOf(b)
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir
      return String(va).localeCompare(String(vb), getLocale()) * dir
    })
  }, [items, sort])

  const toggleSort = (key: MaterialListSortKey) => {
    setSort((prev) => prev.key === key
      ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
      : { key, dir: 'asc' })
  }

  const columns: Array<{ key: MaterialListSortKey; label: string }> = [
    { key: 'name', label: t('columnName') },
    { key: 'size', label: t('fileSize') },
    { key: 'note', label: t('description') },
    { key: 'created', label: t('created') },
    { key: 'updated', label: t('modified') },
  ]

  return (
    <div className="mat-list" role="table" aria-label={t('assetGrid')}>
      <div className="mat-list-head" role="row">
        {columns.map((column) => (
          <button
            key={column.key}
            type="button"
            role="columnheader"
            className={`mat-list-col mat-list-col-${column.key}`}
            aria-label={column.label}
            aria-sort={sort.key === column.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
            onClick={() => toggleSort(column.key)}
          >
            <span className="mat-list-col-label">{column.label}</span>
            <span className="mat-list-sort" aria-hidden="true">{sort.key === column.key ? (sort.dir === 'asc' ? '↑' : '↓') : ''}</span>
          </button>
        ))}
      </div>

      {folders.length > 0 && (
        <>
          <button
            type="button"
            className="mat-list-group"
            aria-expanded={!closed.folders}
            onClick={() => setClosed((prev) => ({ ...prev, folders: !prev.folders }))}
          >
            <svg className={`mat-list-caret${closed.folders ? '' : ' open'}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
            {t('folders')}{folders.length}
          </button>
          {!closed.folders && folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              className="mat-list-row mat-list-folder-row"
              title={t('openFolder', { name: folder.name })}
              onClick={() => onOpenFolder(folder.id)}
            >
              <span className="mat-list-name">
                <span className="mat-list-thumb mat-list-folder-glyph" aria-hidden="true">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                  </svg>
                </span>
                <span className="mat-list-name-text">{folder.name}</span>
              </span>
              <span className="mat-list-size">{detailSize(folderSizes.get(folder.id))}</span>
              <span className="mat-list-note">—</span>
              <span className="mat-list-created">{fullTime(folder.createdAt)}</span>
              <span className="mat-list-updated">—</span>
            </button>
          ))}
        </>
      )}

      <button
        type="button"
        className="mat-list-group"
        aria-expanded={!closed.files}
        onClick={() => setClosed((prev) => ({ ...prev, files: !prev.files }))}
      >
        <svg className={`mat-list-caret${closed.files ? '' : ' open'}`} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
        {t('filesGroup')} · {sorted.length}
      </button>
      {!closed.files && sorted.map((item) => {
        const url = mediaUrls[item.id]
        const glyph = item.kind !== 'image' ? KIND_GLYPH[item.kind] : null
        const ext = extName(item.name).slice(1)
        return (
          <button
            key={item.id}
            type="button"
            className={`mat-list-row${selectedId === item.id ? ' selected' : ''}`}
            onClick={() => onSelect(item.id)}
          >
            <span className="mat-list-name">
              <span className="mat-list-thumb">
                {item.kind === 'image' && url
                  ? <img src={url} alt="" loading="lazy" draggable={false} />
                  : item.kind === 'video' && url
                    ? <video src={url} muted preload="metadata" />
                    : glyph
                      ? (
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <path d={glyph.path} />
                        </svg>
                      )
                      : <span className="mat-thumb-loading">…</span>}
                {extLabel && ext && <em className="mat-ext-label">{ext.toUpperCase()}</em>}
              </span>
              <span className="mat-list-name-text">{item.name}</span>
            </span>
            <span className="mat-list-size">{detailSize(item.size)}</span>
            <span className="mat-list-note" title={item.note ?? ''}>{item.note || '—'}</span>
            <span className="mat-list-created">{fullTime(item.createdAt)}</span>
            <span className="mat-list-updated">{fullTime(item.updatedAt)}</span>
          </button>
        )
      })}
    </div>
  )
}

/** 评分星条：点击写 1-5，再点同星清零 */
function RatingStars({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  return (
    <span className="mat-rating" role="radiogroup" aria-label={t('rating')}>
      {[1, 2, 3, 4, 5].map((star) => (
        <button
          key={star}
          type="button"
          role="radio"
          aria-checked={value >= star}
          className={`mat-star${value >= star ? ' on' : ''}`}
          onClick={() => onChange(value === star ? 0 : star)}
          title={t('starRating', { count: star })}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 2.5l2.9 6.2 6.6.8-4.9 4.6 1.3 6.5L12 17.3l-5.9 3.3 1.3-6.5L2.5 9.5l6.6-.8L12 2.5z" />
          </svg>
        </button>
      ))}
    </span>
  )
}

type MetaTab = 'basic' | 'video' | 'audio'

/** 素材抽屉分区：标题行 + 可折叠内容（标题行右侧箭头，收起后只剩标题） */
function DrawerSection({ title, collapsed, onToggle, children }: {
  title: string
  collapsed: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <section className={`mat-section${collapsed ? ' collapsed' : ''}`}>
      <button
        type="button"
        className="mat-section-head"
        aria-expanded={!collapsed}
        aria-label={collapsed ? t('expandSection', { name: title }) : t('collapseSection', { name: title })}
        onClick={onToggle}
      >
        <span>{title}</span>
        <svg className="mat-section-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {!collapsed && <div className="mat-section-body">{children}</div>}
    </section>
  )
}

/** 素材详情抽屉：预览 + 配色 + 基础信息 / 标签 / 描述 / 元数据（按文件格式显示不同字段） */
function MaterialDrawer({ material, url, folders, onClose, onSaved, onReveal, onRemove, onZoomImage }: {
  material: Material
  url: string | null
  folders: MaterialFolder[]
  onClose: () => void
  onSaved: (next: Material) => void
  onReveal: () => void
  onRemove: () => void
  onZoomImage: () => void
}) {
  const { width: drawerWidth, resizing, startResize } = useDrawerResize({
    storageKey: 'fb.materialDrawerWidth',
    defaultWidth: 480,
    min: 380,
  })
  useDrawerTabReporter({ label: material.name, close: onClose }, drawerWidth)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      /* 放大预览在最上层：Esc 先由放大预览处理，不能顺带关闭下面的素材抽屉 */
      if (document.querySelector('.ins-lightbox')) return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (event.detail > 1) return
      if (target.closest('.task-drawer, .topbar-task-wrap, .popover-layer, [data-popover], .modal, .overlay, .ins-lightbox')) return
      onClose()
    }
    document.addEventListener('mousedown', onDown, true)
    return () => document.removeEventListener('mousedown', onDown, true)
  }, [onClose])

  const [tags, setTags] = useState<string[]>(material.tags)
  const [note, setNote] = useState(material.note ?? '')
  const [rating, setRating] = useState(material.rating ?? 0)
  const [status, setStatus] = useState(material.status || MATERIAL_STATUS_DEFAULT)
  const [tagDraft, setTagDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const removeArm = useArmedAction(material.id)
  const [details, setDetails] = useState<MaterialDetails | null>(null)
  const [metaTab, setMetaTab] = useState<MetaTab>('basic')
  const [collapsed, setCollapsed] = useState<Record<'basic' | 'tags' | 'description' | 'metadata', boolean>>({
    basic: false,
    tags: true,
    description: false,
    metadata: false,
  })

  /* 元数据按需从主进程探测（ffprobe + 图片主色）；切换素材时重新取 */
  useEffect(() => {
    let alive = true
    setDetails(null)
    setMetaTab('basic')
    window.desktopApi?.materials.details(material.id)
      .then((next) => { if (alive) setDetails(next) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [material.id])

  const toggleSection = (key: keyof typeof collapsed) => {
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const folderPath = useMemo(() => {
    if (!material.folderId) return ''
    const byId = new Map(folders.map((folder) => [folder.id, folder]))
    const names: string[] = []
    const seen = new Set<string>()
    let cur = byId.get(material.folderId)
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      names.unshift(cur.name)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    return names.join(' / ')
  }, [folders, material.folderId])

  useEffect(() => {
    setTags(material.tags)
    setNote(material.note ?? '')
    setRating(material.rating ?? 0)
    setStatus(material.status || MATERIAL_STATUS_DEFAULT)
  }, [material.id, material.tags, material.note, material.rating, material.status])

  const addTag = () => {
    const name = tagDraft.trim().replace(/^#/, '')
    if (!name || tags.includes(name)) { setTagDraft(''); return }
    setTags((prev) => [...prev, name])
    setTagDraft('')
  }

  const save = async (patch?: { rating?: number; status?: string }) => {
    setSaving(true)
    const next = await window.desktopApi?.materials.update(material.id, {
      tags,
      note: note.trim() || undefined,
      rating: patch?.rating ?? rating,
      status: patch?.status ?? status,
    })
    setSaving(false)
    if (next) { onSaved(next); setSavedAt(Date.now()) }
  }

  const dirty = JSON.stringify(tags) !== JSON.stringify(material.tags)
    || (note.trim() || '') !== (material.note ?? '')
    || rating !== (material.rating ?? 0)
    || status !== (material.status || MATERIAL_STATUS_DEFAULT)

  /* ── 元数据：按文件类型（图片 / 视频 / 音频）给不同的字段表 ── */
  const meta: MaterialMetadata | undefined = details?.metadata
  const hasVideoMeta = Boolean(meta?.videoCodec)
  const hasAudioMeta = Boolean(meta?.audioCodec)
  const tabs: MetaTab[] = ['basic']
  if (hasVideoMeta) tabs.push('video')
  if (hasAudioMeta) tabs.push('audio')
  const activeTab: MetaTab = tabs.includes(metaTab) ? metaTab : 'basic'

  const alphaText = meta?.hasAlpha === undefined ? undefined : meta.hasAlpha ? t('supported') : t('unsupported')
  const resolutionText = meta?.width && meta?.height ? `${meta.width} × ${meta.height}` : undefined
  const videoBitDepthText = meta?.videoBitDepth ? `${meta.videoBitDepth}-bit` : undefined
  const audioBitDepthText = meta?.audioBitDepth ? `${meta.audioBitDepth}-bit` : undefined
  const compressionText = meta?.compressionMode ? t(meta.compressionMode) : undefined

  const basicMetaRows: Array<[string, string | undefined]> = material.kind === 'image'
    ? [
        [t('fileFormat'), meta?.format],
        [t('resolution'), resolutionText],
        [t('aspectRatio'), meta?.aspectRatio],
        [t('dynamicRange'), meta?.dynamicRange],
        [t('alphaChannel'), alphaText],
      ]
    : material.kind === 'video'
      ? [
          [t('fileFormat'), meta?.format],
          [t('duration'), detailDuration(meta?.durationSec)],
          [t('overallBitrate'), detailBitrate(meta?.overallBitrate)],
          [t('videoCodec'), meta?.videoCodec],
          [t('audioCodec'), meta?.audioCodec],
          [t('resolution'), resolutionText],
          [t('frameRate'), detailFrameRate(meta?.frameRate)],
          [t('colorSpace'), meta?.colorSpace],
          [t('dynamicRange'), meta?.dynamicRange],
          [t('alphaChannel'), alphaText],
        ]
      : material.kind === 'audio'
        ? [
            [t('fileFormat'), meta?.format],
            [t('duration'), detailDuration(meta?.durationSec)],
            [t('overallBitrate'), detailBitrate(meta?.overallBitrate)],
            [t('audioCodec'), meta?.audioCodec],
            [t('sampleRate'), detailSampleRate(meta?.sampleRate)],
            [t('channelCount'), meta?.channels ? String(meta.channels) : undefined],
            [t('bitDepth'), audioBitDepthText],
            [t('audioBitrate'), detailBitrate(meta?.audioBitrate)],
            [t('sampleFormat'), meta?.sampleFormat],
            [t('compressionMode'), compressionText],
            [t('totalSamples'), detailCount(meta?.totalSamples)],
          ]
        : [[t('fileFormat'), meta?.format]]

  const videoMetaRows: Array<[string, string | undefined]> = [
    [t('videoCodec'), meta?.videoCodec],
    [t('encodingProfile'), meta?.videoProfile],
    [t('formatLevel'), meta?.videoLevel],
    [t('resolution'), resolutionText],
    [t('frameRate'), detailFrameRate(meta?.frameRate)],
    [t('displayAspectRatio'), meta?.displayAspectRatio],
    [t('chromaSubsampling'), meta?.chromaSubsampling],
    [t('colorSpace'), meta?.colorSpace],
    [t('colorRange'), meta?.colorRange],
    [t('bitDepth'), videoBitDepthText],
    [t('videoBitrate'), detailBitrate(meta?.videoBitrate)],
    [t('totalFrames'), detailCount(meta?.frameCount)],
    [t('alphaChannel'), alphaText],
    [t('streamable'), meta?.streamable === undefined ? undefined : meta.streamable ? t('yes') : t('no')],
  ]

  const audioMetaRows: Array<[string, string | undefined]> = [
    [t('audioCodec'), meta?.audioCodec],
    [t('encodingProfile'), meta?.audioProfile],
    [t('sampleRate'), detailSampleRate(meta?.sampleRate)],
    [t('channelCount'), meta?.channels ? String(meta.channels) : undefined],
    [t('bitDepth'), audioBitDepthText],
    [t('sampleFormat'), meta?.sampleFormat],
    [t('compressionMode'), compressionText],
    [t('audioBitrate'), detailBitrate(meta?.audioBitrate)],
    [t('totalSamples'), detailCount(meta?.totalSamples)],
  ]

  const activeMetaRows = activeTab === 'video' ? videoMetaRows : activeTab === 'audio' ? audioMetaRows : basicMetaRows
  const statusChoices = [
    { value: MATERIAL_STATUS_TODO, label: t('statusToOrganize') },
    { value: MATERIAL_STATUS_SELECTED, label: t('statusSelected') },
    { value: MATERIAL_STATUS_ARCHIVED, label: t('statusArchived') },
  ]
  const statusTabs = status && !statusChoices.some((option) => option.value === status)
    ? [...statusChoices, { value: status, label: status }]
    : statusChoices

  const copyAssetLink = () => {
    if (!url) return
    const api = window.desktopApi
    if (!api) return
    api.copyText(url).then(() => toast(t('linkCopied'))).catch(() => toast(t('copyFailed')))
  }

  return (
    <DrawerShell width={drawerWidth} resizing={resizing} onResizeStart={startResize}>
        <div className="task-drawer-body mat-drawer-body">
          {/* 居中预览：图片按原比例完整显示 */}
          <div className={`mat-preview${material.kind === 'image' ? ' natural' : ''}`}>
            {material.kind === 'image' && url && <img src={url} alt={material.name} draggable={false} onDoubleClick={onZoomImage} />}
            {material.kind === 'video' && url && <video src={url} controls playsInline />}
            {material.kind === 'audio' && url && <audio src={url} controls style={{ width: '90%' }} />}
            {['image', 'video', 'audio'].includes(material.kind) && !url && (
              <span className="mat-preview-missing">{t('fileNoLongerExistsOnDisk')}</span>
            )}
            {(material.kind === 'pdf' || material.kind === 'other') && (
              <span className="mat-preview-file">
                <svg width="44" height="44" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d={KIND_GLYPH[material.kind].path} />
                </svg>
                {KIND_LABEL[material.kind]}
              </span>
            )}
          </div>
          <h4 className="mat-drawer-name" title={material.name}>{material.name}</h4>

          {details && details.palette.length > 0 && (
            <div className="mat-palette" role="group" aria-label={t('colorPalette')}>
              {details.palette.map((color, index) => (
                <span
                  key={`${color}-${index}`}
                  className="mat-swatch"
                  style={{ background: color }}
                  title={color}
                  aria-label={color}
                />
              ))}
            </div>
          )}

          {/* 基础信息 */}
          <DrawerSection title={t('basicInformation')} collapsed={collapsed.basic} onToggle={() => toggleSection('basic')}>
            <dl className="mat-info-list">
              <div className="mat-info-row"><dt>{t('created')}</dt><dd>{fullTime(material.createdAt)}</dd></div>
              <div className="mat-info-row"><dt>{t('modified')}</dt><dd>{fullTime(material.updatedAt)}</dd></div>
              <div className="mat-info-row"><dt>{t('type')}</dt><dd>{KIND_LABEL[material.kind]}</dd></div>
              <div className="mat-info-row"><dt>{t('fileSize')}</dt><dd>{detailSize(material.size)}</dd></div>
              <div className="mat-info-row"><dt>{t('filePath')}</dt><dd title={folderPath || t('assetLibrary')}>{folderPath || t('assetLibrary')}</dd></div>
              <div className="mat-info-row">
                <dt>{t('assetLink')}</dt>
                <dd>
                  <button type="button" className="mat-link-copy" onClick={copyAssetLink} title={t('copyAssetLink')} aria-label={t('copyAssetLink')}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="9" y="9" width="11" height="11" rx="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                  </button>
                </dd>
              </div>
              <div className="mat-info-row"><dt>{t('rating')}</dt><dd><RatingStars value={rating} onChange={setRating} /></dd></div>
              <div className="mat-info-row"><dt>{t('status')}</dt><dd className="mat-status-cell">
                <div className="seg-tabs mat-status-tabs" role="group" aria-label={t('status')}>
                  {statusTabs.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={status === option.value ? 'active' : ''}
                      aria-pressed={status === option.value}
                      onClick={() => setStatus(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </dd></div>
            </dl>
          </DrawerSection>

          {/* 标签 */}
          <DrawerSection title={t('tags')} collapsed={collapsed.tags} onToggle={() => toggleSection('tags')}>
            <div className="mat-tags">
              {tags.map((name) => (
                <span key={name} className="mat-tag-chip">
                  #{name}
                  <button type="button" aria-label={t('removeTag', { name: name })} onClick={() => setTags((prev) => prev.filter((t) => t !== name))}>×</button>
                </span>
              ))}
              <input
                className="mat-tag-input"
                placeholder={t('addATagAndPressEnter')}
                value={tagDraft}
                onChange={(event) => setTagDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); addTag() }
                  if (event.key === 'Backspace' && !tagDraft && tags.length > 0) setTags((prev) => prev.slice(0, -1))
                }}
                onBlur={addTag}
              />
            </div>
          </DrawerSection>

          {/* 描述 */}
          <DrawerSection title={t('description')} collapsed={collapsed.description} onToggle={() => toggleSection('description')}>
            <textarea
              className="mat-note"
              placeholder={t('describeThisAssetAndWhyYouSavedIt')}
              value={note}
              rows={1}
              onChange={(event) => setNote(event.target.value)}
            />
          </DrawerSection>

          {/* 元数据：基础 / 视频 / 音频 三个 tab，只有存在的轨道才有对应 tab */}
          <DrawerSection title={t('metadata')} collapsed={collapsed.metadata} onToggle={() => toggleSection('metadata')}>
            {details ? (
              <>
                {tabs.length > 1 && (
                  <div className="mat-meta-tabs" role="tablist" aria-label={t('metadata')}>
                    {tabs.map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        role="tab"
                        aria-selected={activeTab === tab}
                        className={`mat-meta-tab${activeTab === tab ? ' active' : ''}`}
                        onClick={() => setMetaTab(tab)}
                      >
                        {tab === 'basic' ? t('metadataBasic') : tab === 'video' ? t('video') : t('audio')}
                      </button>
                    ))}
                  </div>
                )}
                <dl className="mat-meta-list">
                  {activeMetaRows.filter(([, value]) => value).map(([label, value]) => (
                    <div key={label} className="mat-meta-row">
                      <dt>{label}</dt>
                      <dd title={value}>{value}</dd>
                    </div>
                  ))}
                </dl>
              </>
            ) : <p className="mat-meta-empty">{t('metadataEmpty')}</p>}
          </DrawerSection>
        </div>

        <footer className="task-drawer-foot">
          <button type="button" className="set-btn" onClick={onReveal}>{t('showInFileManager')}</button>
          <button
            type="button"
            className={`set-btn danger${removeArm.armedKey ? ' armed' : ''}`}
            onClick={() => { if (removeArm.confirm('remove')) onRemove() }}
            title={t('clickAgainToDeleteMovesTheFileTo')}
          >
            {removeArm.armedKey ? t('confirmDeletion') : t('delete')}
          </button>
          <span className="mat-drawer-gap" />
          {savedAt > 0 && !dirty && <em className="mat-saved">{t('saved')}</em>}
          <button type="button" className="set-btn primary" onClick={() => save()} disabled={!dirty || saving}>
            {saving ? t('saving') : t('save')}
          </button>
        </footer>
    </DrawerShell>
  )
}
