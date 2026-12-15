import { formatIdeaDate, ideasT as t } from '../../messages/ideas'
import { enumLabel } from '../../i18n'
import React, { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { INSPIRATION_STATUS, INSPIRATION_STATUS_LABELS, type Inspiration, type InspirationStatus, type Project, type TaskAttachment } from '../../../shared/models'
import { Select, ComboBox } from '../common/Select'
import { Popover } from '../common/Popover'
import { Dropdown } from '../common/Dropdown'
import { useDrawerResize } from '../common/useDrawerResize'
import { DrawerShell } from '../common/DrawerShell'
import { useDrawerTabReporter } from '../common/DrawerTabContext'
import { InspirationEditable, type InspirationEditableHandle } from './InspirationEditable'
import { MediaLightbox, MediaThumb, pendingMediaFromPicker, readPendingMedia, type PendingMedia } from './pendingMedia'
import { orderInspirations } from './order'
import { TABLER_CATEGORIES, TABLER_ICON_MAP, TABLER_ICON_BY_KEY } from './tabler-categories.gen'
import { Empty, Icon } from '../common/ui'
import { alertLines, alertDialog } from '../common/confirm'
import { toast } from '../common/Toast'
import {
  IconBulb, IconSparkles, IconBookmark, IconStar, IconHeart, IconBolt,
  IconBook, IconPencil, IconTarget, IconFlag, IconGift, IconCoffee,
} from '@tabler/icons-react'
import type { ComponentType } from 'react'

/** 图标组件通用类型（Tabler 图标 props：size / strokeWidth / className） */
type TablerIconComponent = ComponentType<{ size?: number | string; strokeWidth?: number; className?: string; style?: React.CSSProperties }>

/** 灵感卡片可选图标（名字 → Tabler 组件），icon 字段存名字 */
export const INSPIRATION_ICONS: Record<string, TablerIconComponent> = {
  bulb: IconBulb,
  sparkles: IconSparkles,
  bookmark: IconBookmark,
  star: IconStar,
  heart: IconHeart,
  bolt: IconBolt,
  book: IconBook,
  pencil: IconPencil,
  target: IconTarget,
  flag: IconFlag,
  gift: IconGift,
  coffee: IconCoffee,
}

/* 早期 lucide 命名兼容（lightbulb/zap/pen → tabler key） */
const ICON_NAME_ALIAS: Record<string, string> = { lightbulb: 'bulb', zap: 'bolt', pen: 'pencil' }

export function normalizeIconName(name?: string): string {
  const n = name ?? 'bulb'
  return ICON_NAME_ALIAS[n] ?? n
}

export function inspirationIcon(name?: string): TablerIconComponent {
  const n = normalizeIconName(name)
  return INSPIRATION_ICONS[n] ?? TABLER_ICON_BY_KEY[n] ?? IconBulb
}

/** 图标选择器（随手发/抽屉共用）：当前图标按钮 + 类别分组菜单（Tabler 全库分类） */
export function InspirationIconPicker({
  value, onChange, btnRef, open, setOpen,
}: {
  value: string
  onChange: (name: string) => void
  btnRef: MutableRefObject<HTMLButtonElement | null>
  open: boolean
  setOpen: (v: boolean) => void
}) {
  const [cat, setCat] = useState('General')
  const Cur = inspirationIcon(value)
  const activeCat = TABLER_CATEGORIES.find((c) => c.name === cat) ?? TABLER_CATEGORIES[0]
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="ins-composer-more"
        title={t('ideaIcon')}
        onClick={(e) => { e.stopPropagation(); setOpen(!open) }}
      >
        <Cur size={15} strokeWidth={1.8} />
      </button>
      <Popover
        open={open}
        anchor={btnRef.current}
        width={380}
        maxHeight={320}
        align="left"
        onOutsideClick={() => setOpen(false)}
      >
        <div className="ins-icon-menu">
          <div className="ins-icon-cats">
            {TABLER_CATEGORIES.map((c) => (
              <button
                key={c.name}
                type="button"
                className={`ins-icon-cat${c.name === cat ? ' active' : ''}`}
                onClick={() => setCat(c.name)}
              >
                {c.nameZh}
              </button>
            ))}
          </div>
          <div className="ins-icon-grid">
            {activeCat.icons.map((name) => {
              const Ic = TABLER_ICON_MAP[name] ?? IconBulb
              const key = name.replace(/^Icon/, '').toLowerCase()
              return (
                <button
                  key={name}
                  type="button"
                  className={`ins-icon-cell${key === value ? ' active' : ''}`}
                  title={key}
                  onClick={() => { onChange(key); setOpen(false) }}
                >
                  <Ic size={20} strokeWidth={1.8} />
                </button>
              )
            })}
          </div>
        </div>
      </Popover>
    </>
  )
}

/**
 * 灵感模块图标（用户提供的小红书风格灯泡 SVG）。
 * fill 跟随 currentColor，浅色/深色主题自动适配。
 */
export function InspirationIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1024 1024" fill="currentColor" aria-hidden="true">
      <path d="M512 149.333c-129.603 0-234.667 105.064-234.667 234.667 0 51.021 16.234 98.125 43.824 136.593 2.249 3.135 4.551 6.325 6.893 9.57 30.091 41.692 66.773 92.516 80.476 152.994l9.555 42.176h187.838l9.555-42.176c13.702-60.479 50.384-111.302 80.475-152.994 2.343-3.246 4.645-6.435 6.893-9.57 27.591-38.468 43.825-85.572 43.825-136.593 0-129.603-105.064-234.667-234.667-234.667zM192 384c0-176.731 143.269-320 320-320s320 143.269 320 320c0 69.447-22.172 133.842-59.816 186.327l-4.268 5.946c-32.642 45.456-59.503 82.863-69.218 125.74l-13.321 58.795c-6.606 29.159-32.52 49.859-62.418 49.859H401.04c-29.897 0-55.811-20.7-62.418-49.859l-13.321-58.795c-9.714-42.877-36.576-80.284-69.217-125.74l-4.268-5.946C214.172 517.842 192 453.447 192 384z m469.333 469.333v85.334H362.666v-85.334h298.667z" />
    </svg>
  )
}

interface EditorState {
  row: Inspiration | null
}

/** 状态徽标配色键：新想法/评估中/已采纳/已搁置/已放弃 */
const statusKey = (status?: string): string => status ?? 'storage'

/** 从随手记正文里解析 #标签（Memos 风格），标签同时保留在正文中；侧栏 mini composer 复用 */
export const parseInlineTags = (raw: string): string[] =>
  [...new Set(
    [...raw.matchAll(/#([^\s#.,，。;；!！?？]+)/g)].map((m) => m[1].trim()).filter(Boolean),
  )]

/** HH:mm 时间（卡片行首） */
const timeOf = (iso?: string | null): string => {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  const md = t('monthDay', { month: date.getMonth() + 1, day: date.getDate() })
  const hm = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return `${md} ${hm}`
}

/** YYYY-MM-DD（本地时区），侧栏日历共用同一口径 */
const dateKeyOf = (iso?: string | null): string => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 全局灵感池：Memos 式随手发 + 时间线卡片流；可关联项目获得归属，也可转成需求 */
export function InspirationPanel({
  projects, rows, dateFilter, tagFilter: activeTag, onChanged, onSelectDate, onSelectTag, onDrawerChange, onOpenProject, onOpenRequirement, requirementTitleOf, hasMore, loadingMore, onLoadMore,
  /** 会话内新建的灵感标签（保存前也展示在侧栏） */
  extraTags,
  /** 新建标签回调（向上同步到侧栏） */
  onTagCreated,
}: {
  projects: Project[]
  /** 全部灵感（由外层统一加载，侧栏日历共用） */
  rows: Inspiration[]
  /** 侧栏日历选中的日期（YYYY-MM-DD，null = 不限） */
  dateFilter: string | null
  /** 灵感变化后通知外层刷新（转为需求会给项目新增需求记录） */
  onChanged?: () => void
  /** 清除侧栏标签筛选（筛选条「清空」用） */
  onSelectTag?: (tag: string | null) => void
  /** 清除侧栏日期筛选（筛选条「清空」用） */
  onSelectDate?: (date: string | null) => void
  /** 侧栏选中的灵感标签（null = 不限） */
  tagFilter: string | null
  /** 跳转到关联项目 */
  onOpenProject?: (projectId: string) => void
  /** 跳转到关联需求 */
  onOpenRequirement?: (projectId: string, requirementId: string) => void
  /** 需求 id → 标题（跨项目查表，用于菜单显示 @需求名） */
  requirementTitleOf?: (id: string) => string
  /** 是否还有更多灵感（分页） */
  hasMore?: boolean
  /** 正在加载更多 */
  loadingMore?: boolean
  /** 滚动触底加载更多 */
  onLoadMore?: () => void
  /** 会话内新建的灵感标签 */
  extraTags?: string[]
  /** 新建标签回调（向上同步到侧栏） */
  onTagCreated?: (tag: string) => void
  /** 编辑抽屉开合变化：外层据此挤压内容区 */
  onDrawerChange?: (open: boolean) => void
}) {
  const api = window.desktopApi
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [pendingFiles, setPendingFiles] = useState<PendingMedia[]>([])
  const [composerProjectId, setComposerProjectId] = useState('')
  const [projOpen, setProjOpen] = useState(false)
  const projBtnRef = useRef<HTMLButtonElement>(null)
  const [tagOpen, setTagOpen] = useState(false)
  const tagBtnRef = useRef<HTMLButtonElement>(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [menuQuery, setMenuQuery] = useState('')
  const [tagActiveIdx, setTagActiveIdx] = useState(0)
  const tagArrowUsedRef = useRef(false)
  const composerApi = useRef<InspirationEditableHandle>(null)
  const composerMenuAnchorRef = useRef<HTMLSpanElement>(null)
  const composerComposingRef = useRef(false)
  const [composerIcon, setComposerIcon] = useState('bulb')
  const composerIconBtnRef = useRef<HTMLButtonElement | null>(null)
  const [composerIconOpen, setComposerIconOpen] = useState(false)
  /* 点选标签候选：由共享组件替换光标处草稿 */
  const pickTag = (tag: string): void => {
    composerApi.current?.pickTag(tag)
  }

  /* ＋ 打开系统文件选择器：多选图片/媒体/文件，读取为 base64 并入待发附件 */
  const pickFiles = async (): Promise<void> => {
    if (!api) return
    const r = await api.inspirations.pickFiles()
    if (!r.ok) return
    if (r.skipped.length > 0) {
      void alertDialog({
        title: t('someFilesWereSkipped'),
        message: (
          <div className="modal-text">
            <p style={{ margin: 0 }}>{t('theseFilesExceed20MbAndWereNotImported')}</p>
            <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--muted)' }}>
              {r.skipped.map((name) => <li key={name}>{name}</li>)}
            </ul>
          </div>
        ),
      })
    }
    if (r.files.length === 0) return
    setPendingFiles((current) => [...current, ...pendingMediaFromPicker(r.files)])
  }

  /* 拖入/选择的文件读取为 base64（图片、视频生成预览），单文件上限 20MB */
  const readFiles = (files: FileList | File[]): void => {
    void readPendingMedia(files).then(({ items, skipped }) => {
      if (skipped.length > 0) alertLines(t('someFilesWereSkipped'), skipped, t('theseFilesExceed20MbAndWereNotImported'))
      if (items.length > 0) setPendingFiles((current) => [...current, ...items])
    }).catch(() => undefined)
  }

  const searchRef = useRef<HTMLInputElement>(null)

  const notify = (changed: boolean) => {
    if (changed) onChanged?.()
  }

  const projectNameOf = (projectId?: string): string => {
    if (!projectId) return ''
    return projects.find((p) => p.id === projectId)?.name ?? ''
  }

  /* 滚动触底加载更多（滚动容器为外层 .module-body） */
  useEffect(() => {
    if (!onLoadMore) return
    const scroller = document.querySelector('.module-body') as HTMLElement | null
    if (!scroller) return
    const onScroll = () => {
      if (!hasMore || loadingMore) return
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 400) onLoadMore()
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => scroller.removeEventListener('scroll', onScroll)
  }, [hasMore, loadingMore, onLoadMore])

  const remove = (row: Inspiration) => {
    if (!api) return
    api.inspirations.remove(row.id)
      .then(() => notify(true))
      .catch((err: Error) => toast(err.message || t('couldNotDelete')))
  }

  /** 随手发：回车/按钮直接发布，正文里的 #标签 自动识别；附件随发布落盘 */
  const publish = () => {
    const raw = draft.trim()
    if (!raw || !api || publishing) return
    setPublishing(true)
    const files = pendingFiles
    const tags = parseInlineTags(raw)
    /* 选中日历日期时：新灵感归属到选中那天（保留当前时分秒） */
    const occurredAt = dateFilter ? `${dateFilter}T${new Date().toTimeString().slice(0, 8)}` : undefined
    api.inspirations.create({ content: raw, status: 'storage', tags, projectId: composerProjectId, occurredAt, icon: composerIcon })
      .then(async (ins) => {
        const saved: TaskAttachment[] = []
        for (const f of files) {
          const r = await api.inspirations.addAttachment({ inspirationId: ins.id, fileName: f.name, dataBase64: f.dataBase64 })
          if (r.ok) saved.push(r.attachment)
          else toast(t('couldNotSaveAttachment', { name: f.name, error: r.error }))
        }
        if (saved.length > 0) {
          await api.inspirations.update(ins.id, {
            content: raw, tags, status: 'storage',
            projectId: composerProjectId, attachments: saved,
          })
        }
        setDraft(''); setMenuQuery(''); setPendingFiles([]); onChanged?.()
        composerApi.current?.clear()
        composerApi.current?.focus()
      })
      .catch((err: Error) => toast(err.message || t('couldNotPost')))
      .finally(() => setPublishing(false))
  }

  const tagOptions = useMemo(
    () => [...new Set([...rows.flatMap((row) => row.tags ?? []), ...parseInlineTags(draft), ...(extraTags ?? [])])].sort() as string[],
    [rows, draft, extraTags],
  )
  const composerTagList = useMemo(
    () => tagOptions.filter((t) => !menuQuery || t.toLowerCase().includes(menuQuery.toLowerCase())),
    [tagOptions, menuQuery],
  )
  const projectOptions = useMemo(() => projects.map((p) => p.name), [projects])
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  )

  const filtered = rows.filter((row) => {
    if (search && !(row.content ?? '').toLowerCase().includes(search.trim().toLowerCase())) return false
    if (statusFilter && row.status !== statusFilter) return false
    if (activeTag && !(row.tags ?? []).includes(activeTag)) return false
    if (projectFilter && projectNameById.get(row.projectId) !== projectFilter) return false
    if (dateFilter && dateKeyOf(row.updatedAt ?? row.createdAt) !== dateFilter) return false
    return true
  })

  /* 已放弃的沉底，其余按最后编辑时间倒序 */
  const sorted = orderInspirations(filtered)

  const hasFilter = Boolean(search || statusFilter || projectFilter || activeTag || dateFilter)


  return (
    <>
      {/* ── 随手发布：卡片输入，支持拖入图片/媒体 ── */}
      <div
        className={`ins-composer${dragOver ? ' drag' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false) }}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer.files.length > 0) readFiles(e.dataTransfer.files) }}
      >
        <InspirationEditable
          ref={composerApi}
          text={draft}
          onTextChange={(v) => setDraft(v)}
          placeholder={t('writeAnIdeaTagsAreDetectedAutomaticallyEnterTo')}
          minHeight={66}
          onSubmit={() => publish()}
          composingRef={composerComposingRef}
          onHashTrigger={(query) => { setMenuQuery(query); setTagActiveIdx(0); setTagOpen(true) }}
          onMenuInput={(query) => { setMenuQuery(query); if (!query) setTagOpen(false) }}
          onTagPicked={(tag) => onTagCreated?.(tag)}
          menuAnchorRef={composerMenuAnchorRef}
          onNavigationKeys={(e) => {
            if (!tagOpen || composerTagList.length === 0) return false
            if (e.key === 'ArrowDown') { tagArrowUsedRef.current = true; setTagActiveIdx((i) => (i + 1) % composerTagList.length); return true }
            if (e.key === 'ArrowUp') { tagArrowUsedRef.current = true; setTagActiveIdx((i) => (i - 1 + composerTagList.length) % composerTagList.length); return true }
            if (e.key === 'Enter') {
              /* Enter 默认选第一个候选；↑/↓ 后选当前高亮 */
              const tag = composerTagList[Math.min(tagActiveIdx, composerTagList.length - 1)]
              if (tag) pickTag(tag)
              tagArrowUsedRef.current = false
              setTagOpen(false); setMenuQuery('')
              return true
            }
            return false
          }}
        />
        {pendingFiles.length > 0 && (
          <div className="ins-attach-strip">
            {pendingFiles.map((f, i) => (
              <span className="ins-attach" key={`${f.name}-${i}`}>
                <MediaThumb src={f.preview} kind={f.kind} name={f.name} />
                <button className="ins-attach-x" title={t('remove')} onClick={() => setPendingFiles((cur) => cur.filter((_, idx) => idx !== i))}>×</button>
              </span>
            ))}
          </div>
        )}
        <div className="ins-composer-foot">
          <InspirationIconPicker
            value={composerIcon}
            onChange={setComposerIcon}
            btnRef={composerIconBtnRef}
            open={composerIconOpen}
            setOpen={setComposerIconOpen}
          />
          <button
            className="ins-composer-more"
            title={t('addAttachmentsImagesMediaFiles')}
            onClick={() => void pickFiles()}
          >
            <Icon name="plus" size={15} />
          </button>
          <button
            ref={projBtnRef}
            className={`ins-proj-dd${projOpen ? ' open' : ''}`}
            title={t('linkProject')}
            onClick={() => setProjOpen(v => !v)}
          >
            {projectNameById.get(composerProjectId) ?? t('notLinked')}
            <span className="ical-caret" />
          </button>
          <button
            ref={tagBtnRef}
            className={`ins-proj-dd${tagOpen ? ' open' : ''}`}
            title={t('tagsClickToInsertIntoText')}
            onClick={() => { setMenuQuery(''); setTagOpen(v => !v) }}
          >
            <span>{t('tags')}</span>
          </button>
          {dateFilter && (
            <button
              className="ins-date-chip"
              title={t('calendarDateSelectedNewIdeasWillUseThisDate')}
              onClick={() => onSelectDate?.(null)}
            >
              {t('saveForDate', { date: formatIdeaDate(dateFilter) })}</button>
          )}
          <button className="ins-composer-send" disabled={!draft.trim() || publishing} onClick={publish}>{t('saveIdea')}</button>

          <Popover
            open={tagOpen}
            anchor={tagOpen && menuQuery !== undefined ? composerMenuAnchorRef.current : tagBtnRef.current}
            width={190}
            maxHeight={280}
            onOutsideClick={() => setTagOpen(false)}
          >
            <div className="ical-dd-list">
              {composerTagList.length === 0 && tagOptions.length === 0 && <div className="ins-tags-empty">{t('tagsFromYourIdeasAppearHere')}</div>}
              {composerTagList.map((tag, i) => (
                <button
                  key={tag}
                  className={`ical-dd-item${i === tagActiveIdx ? ' active' : ''}`}
                  onClick={() => { pickTag(tag); setTagOpen(false); setMenuQuery('') }}
                >
                  <span>#{tag}</span>
                </button>
              ))}
            </div>
          </Popover>

          <Popover
            open={projOpen}
            anchor={projBtnRef.current}
            width={180}
            maxHeight={280}
            align="left"
            onOutsideClick={() => setProjOpen(false)}
          >
            <div className="ical-dd-list">
              <button
                className={`ical-dd-item${composerProjectId === '' ? ' active' : ''}`}
                onClick={() => { setComposerProjectId(''); setProjOpen(false) }}
              >
                <span>{t('notLinked')}</span>
              </button>
              {projects.map((p) => (
                <button
                  key={p.id}
                  className={`ical-dd-item${composerProjectId === p.id ? ' active' : ''}`}
                  onClick={() => { setComposerProjectId(p.id); setProjOpen(false) }}
                >
                  <span>{p.name}</span>
                </button>
              ))}
            </div>
          </Popover>
        </div>
      </div>

      {/* ── 筛选条 ── */}
      <div className="ins-filters">
        <Select
          value={statusFilter}
          align="left"
          clearable
          options={[{ value: '', label: t('allStatuses') }, ...INSPIRATION_STATUS.map(([value, label]) => ({ value, label: enumLabel(value, label) }))]}
          onChange={setStatusFilter}
        />
        <ComboBox value={projectFilter} options={projectOptions} onChange={setProjectFilter} freeText={false} placeholder={t('project')} menuWidth={140} clearable />
        <div className="task-search ins-search">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('searchIdeas')} />
          {search && (
            <button type="button" className="task-search-clear" title={t('clear')} onClick={() => setSearch('')}>×</button>
          )}
        </div>
        {hasFilter && (
          <button
            type="button"
            className="task-filter-clear"
            onClick={() => { setSearch(''); setStatusFilter(''); setProjectFilter(''); onSelectTag?.(null); onSelectDate?.(null) }}
          >{t('clear')}</button>
        )}
        <span className="ins-filter-spacer" />
      </div>

      {/* ── 时间线卡片流 ── */}
      {rows.length === 0 ? (
        <Empty title={t('noIdeasYet')} hint={t('writeAnIdeaAboveWheneverInspirationStrikes')} />
      ) : sorted.length === 0 ? (
        <Empty title={t('noIdeasMatchTheFilters')} hint={t('adjustOrClearTheFilters')} />
      ) : (
        <div className="ins-timeline">
          <div className="ins-date-group">
            {sorted.map((row) => (
              <InspirationCard
                key={row.id}
                row={row}
                projectName={projectNameOf(row.projectId)}
                busy={busy}
                active={editor?.row?.id === row.id}
                onEdit={() => setEditor({ row })}
                onDelete={() => remove(row)}
                  onOpenProject={onOpenProject}
                  onOpenRequirement={onOpenRequirement}
                  requirementTitleOf={requirementTitleOf}
              />
            ))}
          </div>
          <div className="task-end">
            <i />
            <span>{hasMore ? (loadingMore ? t('loading') : t('scrollToLoadMore')) : t('youHaveReachedTheEnd')}</span>
            <i />
          </div>
        </div>
      )}

      {editor && (
        <InspirationEditor
          key={editor.row?.id ?? 'new'}
          projects={projects}
          tagCandidates={tagOptions}
          row={editor.row}
          onTagCreated={onTagCreated}
          onDrawerChange={onDrawerChange ?? (() => {})}
          onClose={() => setEditor(null)}
          onSaved={(changed) => { setEditor(null); if (changed) onChanged?.() }}
          busy={busy}
        />
      )}
    </>
  )
}

/* ── 单张灵感卡片：时间 + 状态 + 归属 + 正文 + 标签 + 行菜单 ── */
/** 灵感 icon 颜色：按灵感 id 稳定散列到色环（柔和饱和度） */
function iconTone(id: string): { color: string; backgroundColor: string } {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return { color: `hsl(${h} 52% 42%)`, backgroundColor: `hsl(${h} 52% 42% / 0.12)` }
}

export function InspirationCard({
  row, projectName, busy, active, onEdit, onDelete, onOpenProject, onOpenRequirement, requirementTitleOf,
}: {
  row: Inspiration
  projectName: string
  busy: boolean
  /** 抽屉正打开着这条：卡片保持选中底色，鼠标移开也不消失 */
  active?: boolean
  onEdit: () => void
  onDelete: () => void
  onOpenProject?: (projectId: string) => void
  onOpenRequirement?: (projectId: string, requirementId: string) => void
  requirementTitleOf?: (id: string) => string
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [arming, setArming] = useState(false)
  /** 卡片内素材放大预览：图片看大图，视频直接播放 */
  const [mediaPreview, setMediaPreview] = useState<{ src: string; kind: 'image' | 'video'; name: string } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) { setMenuOpen(false); setArming(false) }
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setMenuOpen(false); setArming(false) } }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const IconComp = inspirationIcon(row.icon)
  const cardTags = (row.tags ?? []).slice(0, 3)
  const visibleAtt = (row.attachments ?? []).slice(0, 3)
  const extraAtt = Math.max((row.attachments?.length ?? 0) - 3, 0)
  return (
    <article
      className={`ins-card${active ? ' is-active' : ''}`}
      onClick={onEdit}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => { if (event.key === 'Enter') onEdit() }}
    >
      <div className="ins-card-head">
        <IconComp
          className="ins-card-ic"
          size={20}
          strokeWidth={2}
          aria-hidden
          style={iconTone(row.id)}
        />
        <span className="ins-card-time">{timeOf(row.updatedAt ?? row.createdAt)}</span>
        <span className="ins-card-spacer" />
        <span className="ins-status" data-status={statusKey(row.status)}>
          {enumLabel(row.status, INSPIRATION_STATUS_LABELS[row.status as InspirationStatus] ?? row.status)}
        </span>
      </div>
      {/* 有图就把图放正文前面：卡片先看到画面，正文退为说明 */}
      {visibleAtt.length > 0 && (
        <div className="ins-card-attach ins-card-attach-lead">
          {visibleAtt.map((a) => {
            if (a.kind === 'file') return <span className="ins-attach-file" key={a.id}>{a.name}</span>
            const src = `fishbone-media://file?path=${encodeURIComponent(a.path)}`
            const kind = a.kind === 'video' ? 'video' : 'image'
            return (
              <MediaThumb
                key={a.id}
                src={src}
                kind={kind}
                name={a.name}
                className="ins-attach-thumb ins-card-thumb"
                loading="lazy"
                onClick={(event) => {
                  event.stopPropagation()
                  setMediaPreview({ src, kind, name: a.name })
                }}
              />
            )
          })}
          {extraAtt > 0 && <span className="ins-attach-more">+{extraAtt}</span>}
        </div>
      )}
      <div className="ins-card-body">{row.content}</div>
      <div className="ins-card-foot">
        {cardTags.length > 0 ? (
          <div className="ins-card-tags">
            {cardTags.map((tag) => (
              <span key={tag} className="ins-chip">#{tag}</span>
            ))}
          </div>
        ) : (
          <span className="ins-no-tags">{t('noTags')}</span>
        )}
        <span className="ins-card-spacer" />
        {projectName && <span className="ins-card-project" title={t('assignedTo', { name: projectName })}>@{projectName}</span>}
      </div>
      <MediaLightbox media={mediaPreview} onClose={() => setMediaPreview(null)} stopPropagation />
      <Dropdown
        trigger={
          <button className="task-more" title={t('more')} onClick={(event) => event.stopPropagation()}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
            </svg>
          </button>
        }
        triggerTitle={t('more')}
        triggerClassName="ins-card-more"
        anchorRef={wrapRef}
        onOpenChange={(v) => { if (!v) setArming(false) }}
        width={160}
        items={[
          projectName && onOpenProject
            ? {
                key: 'project',
                label: '@' + (projectName.length > 5 ? `${projectName.slice(0, 5)}…` : projectName),
                onSelect: () => onOpenProject(row.projectId),
              }
            : null,
          row.requirementId && onOpenRequirement
            ? (() => {
                const rid = row.requirementId as string
                const reqName = requirementTitleOf?.(rid) ?? ''
                const shortName = reqName.length > 5 ? `${reqName.slice(0, 5)}…` : reqName
                return {
                  key: 'req', label: '@' + (shortName || t('requirement')),
                  onSelect: () => onOpenRequirement(row.projectId, rid),
                }
              })()
            : null,
          { key: 'edit', label: t('editIdea'), onSelect: onEdit },
          {
            key: 'del', label: arming ? t('confirmIdeaDeletion') : t('deleteIdea'), danger: true, keepOpen: !arming, dividerBefore: true,
            onSelect: () => { if (!arming) { setArming(true); return } onDelete() },
          },
        ]}
      />
    </article>
  )
}

/* ── 灵感编辑抽屉：标题 / 内容 / 关联项目 / 关联需求 / 标签 / 状态 ── */
export function InspirationEditor({
  projects, tagCandidates, row, onClose, onSaved, busy, onDrawerChange, onTagCreated,
}: {
  projects: Project[]
  /** 灵感标签候选（灵感池现有标签 + 正文 #解析） */
  tagCandidates: string[]
  row: Inspiration | null
  onClose: () => void
  onSaved: (changed: boolean) => void
  busy: boolean
  onDrawerChange: (open: boolean) => void
  /** 新建标签时回调（同步到侧栏灵感标签区） */
  onTagCreated?: (tag: string) => void
}) {
  const api = window.desktopApi
  /* 抽屉宽度：公共 hook（拖拽 + 持久化） */
  const { width: inspDrawerWidth, resizing: inspResizing, startResize: startInspResize } = useDrawerResize({
    storageKey: 'fb.inspirationDrawerWidth',
    defaultWidth: 480,
    min: 380,
  })
  /* 顶栏抽屉标签 */
  useDrawerTabReporter(
    {
      label: (row?.content ?? '').replace(/\n/g, ' ').trim().slice(0, 24) || t('ideas2'),
      close: onClose,
    },
    inspDrawerWidth,
  )
  const drawerApi = useRef<InspirationEditableHandle>(null)
  const drawerAnchorRef = useRef<HTMLSpanElement>(null)
  const drawerBodyRef = useRef<HTMLDivElement>(null)
  const [drawerTagActiveIdx, setDrawerTagActiveIdx] = useState(0)
  const [drawerIcon, setDrawerIcon] = useState(normalizeIconName(row?.icon))
  const drawerIconBtnRef = useRef<HTMLButtonElement | null>(null)
  const [drawerIconOpen, setDrawerIconOpen] = useState(false)
  const [menuQuery, setMenuQueryDrawer] = useState('')
  const tagPickerRef = useRef<HTMLButtonElement>(null)
  const [content, setContent] = useState(row?.content ?? '')
  const [projectId, setProjectId] = useState(row?.projectId ?? '')
  const [requirementId, setRequirementId] = useState(row?.requirementId ?? '')
  const [tagPickerOpen, setTagPickerOpen] = useState(false)
  const [drawerReqOptions, setDrawerReqOptions] = useState<Array<{ id: string; title: string }>>([])
  const [status, setStatus] = useState<string>(row?.status ?? 'storage')
  const [error, setError] = useState('')
  /* 素材：已存附件（可移除）+ 待落盘的新素材（拖入/选文件） */
  const [attachments, setAttachments] = useState<TaskAttachment[]>(row?.attachments ?? [])
  const [pendingFiles, setPendingFiles] = useState<PendingMedia[]>([])
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  /* 点击缩略图放大预览：图片看大图，视频直接播放 */
  const [preview, setPreview] = useState<{ src: string; kind: 'image' | 'video'; name: string } | null>(null)
  /* contentEditable：光标/选区由浏览器原生处理（共享 InspirationEditable 组件） */
  const composingRef = useRef(false)
  const drawerArrowUsedRef = useRef(false)

  /* 系统文件选择：多选图片/媒体/文件 */
  const pickDrawerFiles = async (): Promise<void> => {
    if (!api) return
    const r = await api.inspirations.pickFiles()
    if (!r.ok) return
    if (r.skipped.length > 0) alertLines(t('someFilesWereSkipped'), r.skipped, t('theseFilesExceed20MbAndWereNotImported'))
    if (r.files.length === 0) return
    setPendingFiles((cur) => [...cur, ...pendingMediaFromPicker(r.files)])
  }

  /* 拖入文件：读取为 base64（图片、视频生成预览），上限 20MB */
  const readDrawerFiles = (files: FileList | File[]): void => {
    void readPendingMedia(files).then(({ items, skipped }) => {
      if (skipped.length > 0) alertLines(t('someFilesWereSkipped'), skipped, t('theseFilesExceed20MbAndWereNotImported'))
      if (items.length > 0) setPendingFiles((cur) => [...cur, ...items])
    }).catch(() => undefined)
  }

  useEffect(() => {
    setTimeout(() => drawerApi.current?.focus(), 40)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 抽屉开合通知外层（挤压内容区） */
  useEffect(() => {
    onDrawerChange?.(true)
    return () => onDrawerChange?.(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 关联项目变化：拉取该项目需求作为「关联需求」候选 */
  useEffect(() => {
    if (!api || !projectId) { setDrawerReqOptions([]); return }
    let cancelled = false
    api.requirements.list(projectId).then((reqs) => {
      if (cancelled) return
      setDrawerReqOptions(reqs.map(r => ({ id: r.id, title: r.title })))
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [projectId, api])

  /* 点击抽屉与灵感卡片以外区域 → 关闭抽屉（点击其他卡片交给卡片 click 打开新的） */
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      /* 预览层开着时一律不关抽屉：遮罩 portal 到 body，不在抽屉 DOM 内，
         靠 closest 判断在卸载时序里会漏（点遮罩关预览会连带把抽屉关掉） */
      if (preview) return
      const t = e.target as HTMLElement
      if (t.closest('.task-drawer')) return
      if (t.closest('.ins-card')) return
      if (t.closest('.popover-layer') || t.closest('[data-popover]')) return
      if (t.closest('.ins-lightbox')) return
      onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview])

  /* 抽屉标签菜单候选：灵感池 + 正文 # 解析，按 menuQuery 过滤（键盘选择共用） */
  const drawerTagList = useMemo(
    () => [...new Set([...tagCandidates, ...parseInlineTags(content)])]
      .filter((tag) => !menuQuery || tag.toLowerCase().includes(menuQuery.toLowerCase())),
    [tagCandidates, content, menuQuery],
  )

  const submit = async () => {
    const trimmed = content.trim()
    if (!trimmed) { setError(t('enterYourIdea')); return }
    if (!api) return
    /* 关联需求后状态锁定为已采纳 */
    const lockedStatus = requirementId ? 'adopted' : status
    const payload = {
      content: trimmed,
      projectId,
      status: lockedStatus,
      tags: parseInlineTags(trimmed),
      attachments: row?.attachments,
      requirementId: requirementId || undefined,
      icon: drawerIcon,
    }
    setUploading(true)
    setError('')
    try {
      if (row) {
        /* 编辑：先落盘新素材，再连同剩余附件一起保存 */
        const saved = [...attachments]
        for (const f of pendingFiles) {
          const r = await api.inspirations.addAttachment({ inspirationId: row.id, fileName: f.name, dataBase64: f.dataBase64 })
          if (!r.ok) throw new Error(r.error)
          saved.push(r.attachment)
        }
        await api.inspirations.update(row.id, { ...payload, attachments: saved })
      } else {
        /* 新建：create 拿 id → 逐个落盘素材 → 回填附件 */
        const ins = await api.inspirations.create(payload)
        const saved: TaskAttachment[] = []
        for (const f of pendingFiles) {
          const r = await api.inspirations.addAttachment({ inspirationId: ins.id, fileName: f.name, dataBase64: f.dataBase64 })
          if (!r.ok) throw new Error(r.error)
          saved.push(r.attachment)
        }
        if (saved.length > 0) {
          await api.inspirations.update(ins.id, { ...payload, attachments: saved })
        }
      }
      onSaved(true)
    } catch (err) {
      setError((err as Error).message || t('couldNotSave'))
    } finally {
      setUploading(false)
    }
  }

  return (
    <>
      <DrawerShell width={inspDrawerWidth} resizing={inspResizing} onResizeStart={startInspResize}>
        <div
          className={`task-drawer-body${dragging ? ' dragging' : ''}`}
          ref={drawerBodyRef}
          onDragEnter={(e) => { e.preventDefault(); setDragging(true) }}
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
          onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length > 0) readDrawerFiles(e.dataTransfer.files) }}
        >
          <div className="ins-fields">
          <div className="field">
            <label>{t('ideas2')}</label>
            <div className="ins-content-wrap">
            <InspirationEditable
              ref={drawerApi}
              text={content}
              onTextChange={(v) => setContent(v)}
              placeholder={t('writeWhateverComesToMindDropImagesOrMedia')}
              minHeight={232}
              composingRef={composingRef}
              onSubmit={() => submit()}
              onHashTrigger={(query) => { setMenuQueryDrawer(query); setDrawerTagActiveIdx(0); setTagPickerOpen(true) }}
              onMenuInput={(query) => { setMenuQueryDrawer(query); if (!query) setTagPickerOpen(false) }}
              menuAnchorRef={drawerAnchorRef}
              onNavigationKeys={(e) => {
                if (!tagPickerOpen || drawerTagList.length === 0) return false
                if (e.key === 'ArrowDown') { drawerArrowUsedRef.current = true; setDrawerTagActiveIdx((i) => (i + 1) % drawerTagList.length); return true }
                if (e.key === 'ArrowUp') { drawerArrowUsedRef.current = true; setDrawerTagActiveIdx((i) => (i - 1 + drawerTagList.length) % drawerTagList.length); return true }
                if (e.key === 'Enter') {
                  /* Enter 默认选第一个候选；↑/↓ 后选当前高亮 */
                  const tag = drawerTagList[Math.min(drawerTagActiveIdx, drawerTagList.length - 1)]
                  if (tag) drawerApi.current?.pickTag(tag)
                  drawerArrowUsedRef.current = false
                  setTagPickerOpen(false)
                  return true
                }
                return false
              }}
            >
              {tagPickerOpen && (
                <div className="ins-content-hitfix" />
              )}
              {(attachments.length > 0 || pendingFiles.length > 0) && (
                <div className="ins-drawer-strip">
                  {attachments.map((a) => {
                    const src = `fishbone-media://file?path=${encodeURIComponent(a.path)}`
                    const kind = a.kind === 'video' ? 'video' : a.kind === 'image' ? 'image' : 'file'
                    return (
                      <span className="ins-attach" key={a.id}>
                        {kind === 'file'
                          ? <MediaThumb kind="file" name={a.name} />
                          : (
                            <button type="button" className="ins-attach-thumb-btn" title={t('clickToPreview')} onClick={() => setPreview({ src, kind, name: a.name })}>
                              <MediaThumb src={src} kind={kind} name={a.name} />
                            </button>
                          )}
                        <span
                          className="ins-attach-x"
                          title={t('removeAttachmentRecord')}
                          onClick={() => setAttachments((cur) => cur.filter((x) => x.id !== a.id))}
                        >×</span>
                      </span>
                    )
                  })}
                  {pendingFiles.map((f, i) => {
                    const kind = f.kind === 'video' ? 'video' : 'image'
                    return (
                      <span className="ins-attach" key={`p-${f.name}-${i}`}>
                        {f.kind === 'file' || !f.preview
                          ? <MediaThumb kind="file" name={f.name} />
                          : (
                            <button type="button" className="ins-attach-thumb-btn" title={t('clickToPreview')} onClick={() => setPreview({ src: f.preview ?? '', kind, name: f.name })}>
                              <MediaThumb src={f.preview} kind={kind} name={f.name} />
                            </button>
                          )}
                        <span
                          className="ins-attach-x"
                          title={t('removePendingAttachment')}
                          onClick={() => setPendingFiles((cur) => cur.filter((_, idx) => idx !== i))}
                        >×</span>
                      </span>
                    )
                  })}
                </div>
              )}
              <div className="ins-content-inline">
                <InspirationIconPicker
                  value={drawerIcon}
                  onChange={setDrawerIcon}
                  btnRef={drawerIconBtnRef}
                  open={drawerIconOpen}
                  setOpen={setDrawerIconOpen}
                />
                <button
                  type="button"
                  className="ins-composer-more"
                  title={t('addAttachmentsImagesMediaFiles')}
                  onClick={() => void pickDrawerFiles()}
                >
                  <Icon name="plus" size={15} />
                </button>
                <button
                  ref={tagPickerRef}
                  type="button"
                  className={`ins-proj-dd${tagPickerOpen ? ' open' : ''}`}
                  title={t('insertTagIntoText')}
                  onClick={() => setTagPickerOpen(v => !v)}
                >
                  <span>{t('tags')}</span>
                </button>
                <Popover
                  open={tagPickerOpen}
                  anchor={(menuQuery !== undefined ? drawerAnchorRef : tagPickerRef).current}
                  width={190}
                  maxHeight={280}
                  onOutsideClick={() => setTagPickerOpen(false)}
                >
                  <div className="ical-dd-list">
                    {drawerTagList.length === 0 && tagCandidates.length === 0 && parseInlineTags(content).length === 0 && <div className="ins-tags-empty">{t('tagsFromYourIdeasAppearHere')}</div>}
                    {drawerTagList.map((tag, i) => (
                      <button
                        key={tag}
                        className={`ical-dd-item${i === drawerTagActiveIdx ? ' active' : ''}`}
                        onClick={() => { drawerApi.current?.pickTag(tag); setTagPickerOpen(false) }}
                      >
                        <span>#{tag}</span>
                      </button>
                    ))}
                  </div>
                </Popover>
              </div>
            </InspirationEditable>
          </div>
          </div>
          <div className="ins-field-row">
            <div className="field">
              <label>{t('project')}</label>
              <Select
                value={projectId}
                align="left"
                clearable
                menuMaxWidth={220}
                title={t('linkToAssignAProjectOtherwiseItStaysIn')}
                options={[
                  { value: '', label: t('notLinked') },
                  ...projects.map((p) => ({ value: p.id, label: p.name })),
                ]}
                onChange={(v) => { setProjectId(v); setRequirementId(''); setDrawerReqOptions([]) }}
              />
            </div>
            <div className="field">
              <label>{t('requirement')}</label>
              <Select
                value={requirementId}
                align="left"
                clearable
                searchable
                menuMaxWidth={220}
                disabled={!projectId}
                title={projectId ? t('selectARequirementInThisProjectToLink') : t('linkAProjectBeforeSelectingARequirement')}
                options={[
                  { value: '', label: t('noLinkedRequirement') },
                  ...drawerReqOptions.map((r) => ({ value: r.id, label: r.title })),
                ]}
                onChange={(v) => {
                  setRequirementId(v)
                  if (v) setStatus('adopted')  /* 关联需求后状态置为已采纳（锁定） */
                }}
              />
            </div>
          </div>
          <div className="field">
            <label>{t('status')}{requirementId ? t('lockedToAdoptedWhenLinkedToARequirement') : ''}</label>
            <Select
              value={requirementId ? 'adopted' : status}
              align="left"
              disabled={!!requirementId}
              menuMaxWidth={260}
              options={INSPIRATION_STATUS.map(([value, label]) => ({ value, label: enumLabel(value, label) }))}
              onChange={setStatus}
            />
          </div>
          {error && <div className="form-error">{error}</div>}
          </div>
        </div>
        <footer className="task-drawer-foot">
          <button className="btn-ghost" onClick={onClose}>{t('cancel')}</button>
          <button className="btn-primary" disabled={!content.trim() || busy || uploading} onClick={() => void submit()}>
            {row ? t('save') : t('saveThisIdea')}
          </button>
        </footer>
        <MediaLightbox media={preview} onClose={() => setPreview(null)} />
      </DrawerShell>
    </>
  )
}
