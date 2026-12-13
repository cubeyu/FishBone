import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Material, MaterialKind } from '../../../shared/models'
import { useArmedAction } from '../common/useArmedAction'
import { emitMaterialsChanged, MATERIALS_CHANGED_EVENT } from './CollectionsSidebar'
import { formatSize } from '../knowledge/format'

/** 网格卡片与抽屉里按类型显示的小图标（不依赖 Icon 注册表，避免漏注册） */
const KIND_GLYPH: Record<Exclude<MaterialKind, 'image'>, { label: string; path: string }> = {
  video: { label: '视频', path: 'M8 5.5v13l11-6.5-11-6.5z' },
  audio: { label: '音频', path: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z' },
  pdf: { label: 'PDF', path: 'M6 2h9l5 5v15H6V2zm8 1.5V8h4.5L14 3.5zM8 12h8v2H8v-2zm0 4h8v2H8v-2z' },
  other: { label: '文件', path: 'M6 2h9l5 5v15H6V2zm8 1.5V8h4.5L14 3.5z' },
}

const DAY = 86400000

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 / 日期 */
function relativeTime(ts?: number): string {
  if (!ts) return '—'
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  if (diff < 2 * DAY) return '昨天'
  const d = new Date(ts)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

/**
 * 收藏板块主内容区：
 * - 素材收藏：网格浏览（图片缩略 / 类型图标），标签与关键词筛选，详情抽屉编辑标签与备注；
 *   拖拽或选择文件导入，文件本体拷贝进项目文件夹/素材库。
 * - 项目收藏：规划占位（App Store 全球多国商店信息，后续版本接入）。
 */
export function CollectionsPanel({ projectId, view, tag, onTag }: {
  projectId: string | null
  view: 'materials' | 'projects'
  /** 侧栏选中的标签筛选（null = 全部） */
  tag: string | null
  onTag: (tag: string | null) => void
}) {
  const [materials, setMaterials] = useState<Material[]>([])
  const [loading, setLoading] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [mediaUrls, setMediaUrls] = useState<Record<string, string | null>>({})
  const [importNote, setImportNote] = useState('')
  const [libraryRoot, setLibraryRoot] = useState<string | null>(null)
  /* 详情抽屉当前素材 id；编辑草稿放内部 */
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const reload = useCallback(() => {
    if (!projectId) { setMaterials([]); return }
    setLoading(true)
    window.desktopApi?.materials.list(projectId)
      .then((rows) => setMaterials(rows))
      .catch(() => undefined)
      .finally(() => setLoading(false))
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

  /* 抽屉里选中的素材与它的媒体 URL */
  const selected = useMemo(() => materials.find((item) => item.id === selectedId) ?? null, [materials, selectedId])
  useEffect(() => {
    for (const item of materials) {
      if (mediaUrls[item.id] !== undefined) continue
      if (item.kind !== 'image' && item.kind !== 'video') continue
      window.desktopApi?.materials.mediaUrl(item.id)
        .then(({ url }) => setMediaUrls((prev) => ({ ...prev, [item.id]: url })))
        .catch(() => undefined)
    }
  }, [materials, mediaUrls])

  /* 客户端过滤：标签来自侧栏，关键词本地匹配（素材量级小，不必走数据层查询） */
  const visible = useMemo(() => {
    let items = materials
    if (tag) items = items.filter((item) => item.tags.includes(tag))
    const kw = keyword.trim().toLowerCase()
    if (kw) {
      items = items.filter((item) =>
        item.name.toLowerCase().includes(kw)
        || (item.note ?? '').toLowerCase().includes(kw)
        || item.tags.some((t) => t.toLowerCase().includes(kw)))
    }
    return items
  }, [materials, tag, keyword])

  const mergeAdded = (added: Material[], skipped: Array<{ name: string; reason: string }>) => {
    if (added.length > 0) {
      setMaterials((prev) => [...added, ...prev])
      emitMaterialsChanged()
    }
    setImportNote(added.length > 0
      ? `导入 ${added.length} 个素材${skipped.length > 0 ? `，跳过 ${skipped.length} 个` : ''}`
      : skipped.length > 0 ? `跳过 ${skipped.map((item) => item.name).join('、')}` : '')
  }

  const pickImport = async () => {
    if (!projectId) return
    const result = await window.desktopApi?.materials.pickImport(projectId)
    if (result?.ok) mergeAdded(result.added, result.skipped)
  }

  /* 拖拽导入：文件落素材库；拖拽期间整页高亮 */
  const [dragOver, setDragOver] = useState(false)
  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault()
    setDragOver(false)
    if (!projectId || view !== 'materials') return
    const paths = [...event.dataTransfer.files]
      .map((file) => window.desktopApi?.file.pathFor(file) ?? null)
      .filter((p): p is string => Boolean(p))
    if (paths.length === 0) return
    const result = await window.desktopApi?.materials.importPaths(projectId, paths)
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

  /* ── 项目收藏占位 ── */
  if (view === 'projects') {
    return (
      <div className="collections">
        <header className="calls-head cockpit-head-row">
          <div className="cockpit-head-text">
            <div className="cockpit-date">项目收藏</div>
            <h1>竞品与市场观察</h1>
            <p className="cockpit-sub">收藏关注的 App，拉取 App Store 全球多国商店信息，对比名称、截图与评分差异</p>
          </div>
        </header>
        <section className="dash-panel collections-planned">
          <span className="collections-planned-star" aria-hidden="true">
            <svg width="42" height="40" viewBox="0 0 567.876 544" fill="currentColor">
              <path d="M537.261 177.984L399.723 143.511C397.18 142.875 394.99 141.251 393.578 139.061L318.345 18.971C315.095 13.814 310.716 9.435 305.559 6.185C286.627 -5.683 261.62 0.039 249.752 18.971L174.379 139.131C172.966 141.321 170.776 142.946 168.233 143.582L30.695 178.055C24.761 179.538 19.251 182.364 14.518 186.32C-2.648 200.66 -4.908 226.232 9.432 243.397L33.167 271.795L63.26 274.479C205.673 287.195 331.272 375.92 391.034 506.111L404.386 535.145L419.22 541.079C424.871 543.339 431.017 544.328 437.163 543.904C459.486 542.35 476.298 523.065 474.815 500.742L465.066 359.319C464.854 356.706 465.702 354.162 467.397 352.114L558.383 243.397C562.339 238.735 565.094 233.154 566.648 227.221C572.087 205.393 558.948 183.423 537.261 177.984Z" />
            </svg>
          </span>
          <h3>规划中</h3>
          <p>
            第一期先接 App Store：按名称搜索或填 app id 收藏应用，拉取多国 storefront 的名称 / 副标题 /
            描述 / 截图 / 评分 / 分类 / 价格，提供多国对比视图。
          </p>
          <p className="collections-planned-hint">先把素材收藏用起来，项目收藏随后就到。</p>
        </section>
      </div>
    )
  }

  /* ── 素材收藏 ── */
  const noProject = !projectId
  const noDirectory = Boolean(projectId) && libraryRoot === null

  return (
    <div
      className={`collections${dragOver ? ' drag-over' : ''}`}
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
        <div className="cockpit-head-text">
          <div className="cockpit-date">素材收藏</div>
          <h1>{loading && materials.length === 0 ? '正在读取素材库' : `${visible.length} 个素材`}</h1>
          <p className="cockpit-sub">
            {tag ? `按标签「${tag}」筛选` : '全部素材'}
            {libraryRoot ? ' · 文件存放在项目文件夹的素材库' : ''}
            {importNote ? ` · ${importNote}` : ''}
          </p>
        </div>
        <div className="calls-actions">
          <input
            className="collections-search"
            type="search"
            placeholder="搜索名称、备注、标签"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
          <button
            type="button"
            className="set-btn"
            onClick={pickImport}
            disabled={noProject || noDirectory}
            title={noDirectory ? '项目还没有存储目录' : '选择文件导入素材库'}
          >
            导入素材
          </button>
        </div>
      </header>

      {noProject && (
        <div className="collections-empty">
          <h3>先选择一个项目</h3>
          <p>素材收藏按项目归属：在左侧项目栏选中项目后，素材会收进它的文件夹。</p>
        </div>
      )}
      {!noProject && noDirectory && (
        <div className="collections-empty">
          <h3>项目还没有存储目录</h3>
          <p>素材库建在项目文件夹下（素材库/）。这个项目还没有目录，重新导入或编辑项目补上后即可使用。</p>
        </div>
      )}
      {!noProject && !noDirectory && visible.length === 0 && (materials.length === 0 ? (
        <div className="collections-empty">
          <h3>素材库还是空的</h3>
          <p>把设计稿、截图、参考图、视频拖到这里，或点右上角「导入素材」。</p>
          <p className="collections-empty-hint">文件会拷贝进项目文件夹的素材库，每个素材都可以打标签。</p>
        </div>
      ) : (
        <div className="collections-empty">
          <h3>没有匹配的素材</h3>
          <p>{tag ? `标签「${tag}」下没有素材，点击侧栏标签取消筛选` : '换个关键词试试'}</p>
        </div>
      ))}

      {!noProject && !noDirectory && visible.length > 0 && (
        <div className="mat-grid" role="list" aria-label="素材网格">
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
                <span className={`mat-thumb${item.kind === 'image' ? ' natural' : ''}`}>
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
                    {item.tags.length > 0 ? item.tags.slice(0, 2).map((t) => `#${t}`).join(' ') : '未打标签'}
                    · {relativeTime(item.mtimeMs)}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      )}

      {selected && (
        <MaterialDrawer
          material={selected}
          url={mediaUrls[selected.id] ?? null}
          onClose={() => setSelectedId(null)}
          onSaved={(next) => {
            setMaterials((prev) => prev.map((item) => (item.id === next.id ? next : item)))
            emitMaterialsChanged()
          }}
          onReveal={() => { window.desktopApi?.materials.reveal(selected.id) }}
          onRemove={() => removeMaterial(selected.id)}
        />
      )}

      {/* 隐藏的目录选择兜底入口：拖拽不可用（比如从压缩包拖出）时仍可走文件选择器 */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={() => { /* 选择走主进程 pickImport，保留 input 仅占位 */ }}
      />
    </div>
  )
}

/** 素材详情抽屉：大图预览、标签编辑、备注、文件信息与操作 */
function MaterialDrawer({ material, url, onClose, onSaved, onReveal, onRemove }: {
  material: Material
  url: string | null
  onClose: () => void
  onSaved: (next: Material) => void
  onReveal: () => void
  onRemove: () => void
}) {
  const [tags, setTags] = useState<string[]>(material.tags)
  const [note, setNote] = useState(material.note ?? '')
  const [tagDraft, setTagDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const removeArm = useArmedAction(material.id)
  useEffect(() => {
    setTags(material.tags)
    setNote(material.note ?? '')
  }, [material.id, material.tags, material.note])

  const addTag = () => {
    const name = tagDraft.trim().replace(/^#/, '')
    if (!name || tags.includes(name)) { setTagDraft(''); return }
    setTags((prev) => [...prev, name])
    setTagDraft('')
  }

  const save = async () => {
    setSaving(true)
    const next = await window.desktopApi?.materials.update(material.id, { tags, note: note.trim() || undefined })
    setSaving(false)
    if (next) { onSaved(next); setSavedAt(Date.now()) }
  }

  const dirty = JSON.stringify(tags) !== JSON.stringify(material.tags) || (note.trim() || '') !== (material.note ?? '')

  return (
    <div className="mat-drawer-layer" role="dialog" aria-label="素材详情">
      <button type="button" className="mat-drawer-mask" aria-label="关闭详情" onClick={onClose} />
      <aside className="mat-drawer">
        <header className="mat-drawer-head">
          <h3 title={material.name}>{material.name}</h3>
          <button type="button" className="mat-drawer-close" onClick={onClose} aria-label="关闭">×</button>
        </header>

        <div className={`mat-preview kind-${material.kind}`}>
          {material.kind === 'image' && url && <img src={url} alt={material.name} draggable={false} />}
          {material.kind === 'video' && url && <video src={url} controls playsInline />}
          {material.kind === 'audio' && url && <audio src={url} controls />}
          {['image', 'video', 'audio'].includes(material.kind) && !url && (
            <span className="mat-preview-missing">文件已不在磁盘上</span>
          )}
          {(material.kind === 'pdf' || material.kind === 'other') && (
            <span className="mat-preview-file">
              <svg width="44" height="44" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d={KIND_GLYPH[material.kind].path} />
              </svg>
              {material.kind === 'pdf' ? 'PDF 文档' : '文件'}
            </span>
          )}
        </div>

        <div className="mat-drawer-body">
          <div className="mat-field">
            <label>标签</label>
            <div className="mat-tags">
              {tags.map((name) => (
                <span key={name} className="mat-tag-chip">
                  #{name}
                  <button type="button" aria-label={`移除标签 ${name}`} onClick={() => setTags((prev) => prev.filter((t) => t !== name))}>×</button>
                </span>
              ))}
              <input
                className="mat-tag-input"
                placeholder="加标签，回车确认"
                value={tagDraft}
                onChange={(event) => setTagDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); addTag() }
                  if (event.key === 'Backspace' && !tagDraft && tags.length > 0) setTags((prev) => prev.slice(0, -1))
                }}
                onBlur={addTag}
              />
            </div>
          </div>

          <div className="mat-field">
            <label>备注</label>
            <textarea
              className="mat-note"
              placeholder="这张素材是什么、为什么收进来"
              value={note}
              rows={3}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>

          <dl className="mat-facts">
            <div><dt>类型</dt><dd>{KIND_GLYPH[material.kind as Exclude<MaterialKind, 'image'>]?.label ?? '图片'}</dd></div>
            <div><dt>大小</dt><dd>{formatSize(material.size)}</dd></div>
            <div><dt>收集于</dt><dd>{relativeTime(material.mtimeMs)}</dd></div>
            <div><dt>来源</dt><dd>{material.source === 'agent' ? 'Agent' : '手动导入'}</dd></div>
          </dl>
        </div>

        <footer className="mat-drawer-foot">
          <button type="button" className="set-btn" onClick={onReveal}>在 Finder 中显示</button>
          <button
            type="button"
            className={`set-btn danger${removeArm.armedKey ? ' armed' : ''}`}
            onClick={() => { if (removeArm.confirm('remove')) onRemove() }}
            title="再点一次确认删除（文件移入素材库/.trash）"
          >
            {removeArm.armedKey ? '确认删除' : '删除'}
          </button>
          <span className="mat-drawer-gap" />
          {savedAt > 0 && !dirty && <em className="mat-saved">已保存</em>}
          <button type="button" className="set-btn primary" onClick={save} disabled={!dirty || saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </footer>
      </aside>
    </div>
  )
}
