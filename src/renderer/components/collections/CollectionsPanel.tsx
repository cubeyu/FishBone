import { assetsMessages as t } from '../../messages/assets'
import { getLocale } from '../../i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Material, MaterialFolder, MaterialKind } from '../../../shared/models'
import { useArmedAction } from '../common/useArmedAction'
import { emitMaterialsChanged, MATERIALS_CHANGED_EVENT, MATERIAL_TREE_EVENT } from './CollectionsSidebar'
import { loadPrefs, SIZE_COLUMNS, type MaterialViewPrefs } from './MaterialPrefsPanel'
import { MaterialPrefsPanel } from './MaterialPrefsPanel'
import { formatSize } from '../knowledge/format'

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

const fullTime = (ts?: number): string => {
  if (!ts) return '—'
  const d = new Date(ts)
  return d.toLocaleString(getLocale())
}

const KIND_LABEL_EVENT = 'fb:material-tag-pick'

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

  /* 需要媒体 URL 的素材异步补 URL */
  useEffect(() => {
    for (const item of materials) {
      if (mediaUrls[item.id] !== undefined) continue
      if (item.kind !== 'image' && item.kind !== 'video') continue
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
        <div className="calls-actions">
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
            onClick={() => window.dispatchEvent(new Event('fb:material-folder-create'))}
            disabled={noProject || noDirectory}
            title={t('newAssetFolder')}
          >{t('newFolder')}</button>
          <button
            type="button"
            className="set-btn"
            onClick={pickImport}
            disabled={noProject || noDirectory}
            title={noDirectory ? t('thisProjectHasNoStorageFolder') : activeFolderName ? t('importIntoFolder', { name: activeFolderName }) : t('chooseFilesToImportIntoTheAssetLibrary')}
          >{t('importAssets')}</button>
          <button
            type="button"
            className="set-btn"
            onClick={(event) => setPrefsAnchor(event.currentTarget)}
            title={t('viewAndFilterPreferences')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" style={{ marginRight: 4 }}>
              <path d="M4 6h16M7 12h10M10 18h4" />
            </svg>{t('filter')}</button>
        </div>
      </header>

      {noProject && (
        <div className="collections-empty">
          <h3>{t('selectAProjectFirst')}</h3>
          <p>{t('assetsBelongToAProjectSelectAProject')}</p>
        </div>
      )}
      {!noProject && noDirectory && (
        <div className="collections-empty">
          <h3>{t('thisProjectHasNoStorageFolder')}</h3>
          <p>{t('theAssetLibraryIsStoredInsideTheProject')}</p>
        </div>
      )}

      {!noProject && !noDirectory && (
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
              <div className={`mat-grid${prefs.layout === 'list' ? ' as-list' : ''}`} role="list" aria-label={t('assetGrid')} style={prefs.layout === 'grid' ? { columns: SIZE_COLUMNS[prefs.size] } : undefined}>
                {visible.map((item) => {
                  const url = mediaUrls[item.id]
                  const glyph = item.kind !== 'image' ? KIND_GLYPH[item.kind] : null
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="listitem"
                      className={`mat-card${selectedId === item.id ? ' selected' : ''}`}
                      onClick={() => setSelectedId(item.id)}
                      title={item.name}
                    >
                      <span className={`mat-thumb${item.kind === 'image' && prefs.fill === 'fit' ? ' natural' : ' cover-mode'}`}>
                        {item.kind === 'image' && url
                          ? <img src={url} alt="" loading="lazy" draggable={false} />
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
                      </span>
                      <span className="mat-meta">
                        <span className="mat-name">{item.name}</span>
                        <span className="mat-sub">
                          {prefs.extLabel && item.kind !== 'image' && (
                            <em className="mat-ext-label">{item.name.split('.').pop()?.toUpperCase()}</em>
                          )}
                          {item.tags.length > 0 ? item.tags.slice(0, 2).map((t) => `#${t}`).join(' ') : t('untagged')}
                          · {relativeTime(item.mtimeMs)}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          ) : (materials.length === 0 ? (
            <div className="collections-empty">
              <h3>{t('yourAssetLibraryIsEmpty')}</h3>
              <p>{t('dropDesignsScreenshotsReferenceImagesOrVideosHere')}</p>
            </div>
          ) : visibleFolders.length === 0 && (
            <div className="collections-empty">
              <h3>{t('noMatchingAssets')}</h3>
              <p>{tag ? t('emptyTag', { tag: tag }) : t('tryAnotherKeyword')}</p>
            </div>
          ))}
        </>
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
        />
      )}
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

/** 素材详情抽屉：居中预览 + 文件名 + 基础信息块 + 标签 + 描述（参考素材详情页布局） */
function MaterialDrawer({ material, url, folders, onClose, onSaved, onReveal, onRemove }: {
  material: Material
  url: string | null
  folders: MaterialFolder[]
  onClose: () => void
  onSaved: (next: Material) => void
  onReveal: () => void
  onRemove: () => void
}) {
  const [tags, setTags] = useState<string[]>(material.tags)
  const [note, setNote] = useState(material.note ?? '')
  const [rating, setRating] = useState(material.rating ?? 0)
  const [status, setStatus] = useState(material.status ?? '')
  const [tagDraft, setTagDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const removeArm = useArmedAction(material.id)

  useEffect(() => {
    setTags(material.tags)
    setNote(material.note ?? '')
    setRating(material.rating ?? 0)
    setStatus(material.status ?? '')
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
    || status !== (material.status ?? '')

  return (
    <div className="mat-drawer-layer" role="dialog" aria-label={t('assetDetails')}>
      <button type="button" className="mat-drawer-mask" aria-label={t('closeDetails')} onClick={onClose} />
      <aside className="mat-drawer">
        <header className="mat-drawer-head">
          <span className="mat-drawer-tabs">
            <span className="active">{t('details')}</span>
          </span>
          <button type="button" className="mat-drawer-close" onClick={onClose} aria-label={t('close')}>×</button>
        </header>

        <div className="mat-drawer-body">
          {/* 居中预览：图片按原比例完整显示 */}
          <div className={`mat-preview${material.kind === 'image' ? ' natural' : ''}`}>
            {material.kind === 'image' && url && <img src={url} alt={material.name} draggable={false} />}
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

          {/* 基础信息块 */}
          <section className="mat-facts-block">
            <h5>{t('basicInformation')}</h5>
            <dl className="mat-facts">
              <div><dt>{t('created')}</dt><dd>{fullTime(material.mtimeMs)}</dd></div>
              <div><dt>{t('type')}</dt><dd>{KIND_LABEL[material.kind]}</dd></div>
              <div><dt>{t('fileSize')}</dt><dd>{formatSize(material.size)}</dd></div>
              <div><dt>{t('rating')}</dt><dd><RatingStars value={rating} onChange={setRating} /></dd></div>
              <div><dt>{t('status')}</dt><dd>
                <input
                  className="mat-status-input"
                  placeholder={t('addAStatusEGToOrganizeIn')}
                  value={status}
                  onChange={(event) => setStatus(event.target.value)}
                />
              </dd></div>
            </dl>
          </section>

          {/* 标签块 */}
          <section className="mat-facts-block">
            <h5>{t('tags')}</h5>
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
          </section>

          {/* 描述块 */}
          <section className="mat-facts-block">
            <h5>{t('description')}</h5>
            <textarea
              className="mat-note"
              placeholder={t('describeThisAssetAndWhyYouSavedIt')}
              value={note}
              rows={4}
              onChange={(event) => setNote(event.target.value)}
            />
          </section>
        </div>

        <footer className="mat-drawer-foot">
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
      </aside>
    </div>
  )
}
