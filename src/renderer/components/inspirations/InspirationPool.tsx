import { formatIdeaDate, ideasT as t } from '../../messages/ideas'
import { enumLabel } from '../../i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { INSPIRATION_STATUS, type Inspiration, type InspirationStatus, type Project, type TaskAttachment } from '../../../shared/models'
import { InspirationCard, InspirationEditor, InspirationIconPicker, parseInlineTags } from './InspirationPanel'
import { InspirationEditable } from './InspirationEditable'
import { MediaThumb, pendingMediaFromPicker, readPendingMedia, type PendingMedia } from './pendingMedia'
import { InspirationSidebar } from './InspirationSidebar'
import { orderInspirations } from './order'
import { Empty, Icon } from '../common/ui'
import { alertLines } from '../common/confirm'
import { toast } from '../common/Toast'

/** 单条 tabs：状态三档 + 全部，最后一项是全局池里「未归属」的那批 */
type PoolTab = 'all' | InspirationStatus | 'inbox'

/** 读取当前语言的显示标签；业务标识保持原值。 */
function getPoolTabs(): ReadonlyArray<readonly [PoolTab, string]> { return [
  ['all', t('all')],
  ...INSPIRATION_STATUS.map(([value, label]) => [value, enumLabel(value, label)] as const),
  ['inbox', t('unassigned')],
] }

/** YYYY-MM-DD（本地时区） */
const dateKeyOf = (iso?: string | null): string => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * 灵感池（项目级）：挂在项目概况「灵感」页签里（原为二级菜单的独立模块，已并入概况）。
 * 左栏日历 + 灵感标签（与全局灵感页同一套侧栏），右栏
 * 随手记输入卡 + 一条 tabs（全部 / 存储中 / 已采纳 / 已放弃 / 未归属）+ 卡片流。
 * 切到「未归属」时展示全局池里还没归属的灵感，每张卡片下方可一键收进本项目。
 */
export function InspirationPool({
  projectId, projectName, projects, requirementTitleOf, onOpenRequirement, onDrawerChange, onChanged,
}: {
  projectId: string
  projectName: string
  /** 全部项目：编辑抽屉里可改归属 */
  projects: Project[]
  /** 需求 id → 标题（卡片菜单显示 @需求名） */
  requirementTitleOf?: (id: string) => string
  onOpenRequirement?: (projectId: string, requirementId: string) => void
  /** 编辑抽屉开合：外层据此挤压内容区 */
  onDrawerChange?: (open: boolean) => void
  /** 灵感增删改后通知外层刷新项目概况与全局池计数 */
  onChanged?: () => void
}) {
  const api = window.desktopApi
  const [rows, setRows] = useState<Inspiration[]>([])
  const [ready, setReady] = useState(false)
  const [tab, setTab] = useState<PoolTab>('all')
  const [editorRow, setEditorRow] = useState<Inspiration | null>(null)
  /** 正在收进本项目的灵感 id（按钮禁用 + 文案切换） */
  const [assigningId, setAssigningId] = useState<string | null>(null)
  /** 左栏日历选中的日期（YYYY-MM-DD）；null = 不按日期过滤 */
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  /** 左栏灵感标签选中的标签；null = 不按标签过滤 */
  const [selectedTag, setSelectedTag] = useState<string | null>(null)

  /* 随手记输入状态（与项目概况页同一套组件与提交口径） */
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  /* 拖入/选择的素材：先暂存预览，记下灵感后随记录一起落盘 */
  const [pendingFiles, setPendingFiles] = useState<PendingMedia[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [composerIcon, setComposerIcon] = useState('bulb')
  const [composerIconOpen, setComposerIconOpen] = useState(false)
  const composerIconBtnRef = useRef<HTMLButtonElement | null>(null)
  const composerComposingRef = useRef(false)
  const composerMenuAnchorRef = useRef<HTMLSpanElement>(null)

  const load = useCallback(() => {
    if (!api) return
    api.inspirations.list()
      .then((all) => { setRows(all); setReady(true) })
      .catch(() => setReady(true))
  }, [api])

  useEffect(() => { load() }, [load, projectId])

  /* 换项目时清掉上一个项目的日期 / 标签筛选：那批标签可能已不存在，留着只会筛出空列表 */
  useEffect(() => { setSelectedDate(null); setSelectedTag(null) }, [projectId])

  /* 本项目已归属 + 全局池未归属，各自按「已放弃沉底、更新时间倒序」排 */
  const mine = useMemo(
    () => orderInspirations(rows.filter((row) => row.projectId === projectId)),
    [rows, projectId],
  )
  const inbox = useMemo(
    () => orderInspirations(rows.filter((row) => !row.projectId)),
    [rows],
  )
  /** 左栏统计口径：这个页面能显示的全部灵感（本项目 + 未归属） */
  const railRows = useMemo(() => [...mine, ...inbox], [mine, inbox])
  const showingInbox = tab === 'inbox'
  /* 左栏筛选：日期按「最后活跃日」，标签按精确匹配（与全局灵感页同口径） */
  const matchesRail = (row: Inspiration): boolean =>
    (!selectedDate || dateKeyOf(row.updatedAt ?? row.createdAt) === selectedDate)
    && (!selectedTag || (row.tags ?? []).includes(selectedTag))
  const mineScoped = selectedDate || selectedTag ? mine.filter(matchesRail) : mine
  const inboxScoped = selectedDate || selectedTag ? inbox.filter(matchesRail) : inbox
  /** 当前 tabs 对应的那批灵感（未归属只看全局池，不做项目内状态筛选） */
  const visible = showingInbox
    ? inboxScoped
    : tab === 'all' ? mineScoped : mineScoped.filter((row) => row.status === tab)
  /** 左栏筛选摘要：空态文案里回显「为什么没结果」 */
  const filterDesc = selectedDate && selectedTag
    ? t('dateAndTagFilter', { date: formatIdeaDate(selectedDate), tag: selectedTag })
    : selectedDate
      ? t('dateFilter', { date: formatIdeaDate(selectedDate) })
      : selectedTag ? `#${selectedTag}` : ''

  const tagCandidates = useMemo(
    () => [...new Set([...mine, ...inbox].flatMap((row) => row.tags ?? []))].sort(),
    [mine, inbox],
  )

  /* 拖入/选择的素材读成待上传列表（图片、视频生成预览，单文件上限 20MB） */
  const readFiles = (files: FileList | File[]): void => {
    void readPendingMedia(files).then(({ items, skipped }) => {
      if (skipped.length > 0) alertLines(t('someFilesWereSkipped'), skipped, t('theseFilesExceed20MbAndWereNotImported'))
      if (items.length > 0) setPendingFiles((cur) => [...cur, ...items])
    }).catch(() => undefined)
  }

  /* ＋ 系统文件选择：图片 / 媒体 / 文件多选 */
  const pickFiles = async (): Promise<void> => {
    if (!api) return
    const r = await api.inspirations.pickFiles()
    if (!r.ok) return
    if (r.skipped.length > 0) alertLines(t('someFilesWereSkipped'), r.skipped, t('theseFilesExceed20MbAndWereNotImported'))
    if (r.files.length === 0) return
    setPendingFiles((cur) => [...cur, ...pendingMediaFromPicker(r.files)])
  }

  const submitDraft = (): void => {
    const text = draft.trim()
    if (!api || !text || saving) return
    setSaving(true)
    const files = pendingFiles
    /* 左栏选中日期时：新灵感记入那一天（保留当前时分秒），方便按日期补记 */
    const occurredAt = selectedDate ? `${selectedDate}T${new Date().toTimeString().slice(0, 8)}` : undefined
    const payload = {
      content: text,
      projectId,
      status: 'storage',
      tags: parseInlineTags(text),
      icon: composerIcon,
      occurredAt,
    }
    api.inspirations.create(payload).then(async (saved) => {
      /* 素材随灵感落盘：create 拿到 id → 逐个上传 → 回填附件 */
      const savedAttachments: TaskAttachment[] = []
      for (const file of files) {
        const result = await api.inspirations.addAttachment({
          inspirationId: saved.id,
          fileName: file.name,
          dataBase64: file.dataBase64,
        })
        if (result.ok) savedAttachments.push(result.attachment)
        else toast(t('couldNotSaveAttachment2', { name: file.name, error: result.error }))
      }
      let savedRow: Inspiration = saved
      if (savedAttachments.length > 0) {
        const updated = await api.inspirations.update(saved.id, { ...payload, attachments: savedAttachments })
          .catch((err: Error) => {
            toast(t('attachmentUploadedButTheIdeaCouldNotBeUpdated', { error: err.message }))
            return null
          })
        if (updated) savedRow = updated
      }
      setRows((prev) => [savedRow, ...prev])
      setDraft('')
      setPendingFiles([])
      onChanged?.()
    }).catch((err: Error) => toast(err.message || t('couldNotSave')))
      .finally(() => setSaving(false))
  }

  const assign = (row: Inspiration): void => {
    if (!api || assigningId) return
    setAssigningId(row.id)
    api.inspirations.update(row.id, {
      content: row.content,
      source: row.source,
      status: row.status,
      tags: row.tags,
      attachments: row.attachments,
      requirementId: row.requirementId,
      icon: row.icon,
      projectId,
    }).then(() => {
      load()
      onChanged?.()
    }).catch((err: Error) => toast(err.message || t('couldNotMoveToThisProject')))
      .finally(() => setAssigningId(null))
  }

  const remove = (row: Inspiration): void => {
    if (!api) return
    api.inspirations.remove(row.id)
      .then(() => { load(); onChanged?.() })
      .catch((err: Error) => toast(err.message || t('couldNotDelete')))
  }

  const card = (row: Inspiration) => (
    <InspirationCard
      key={row.id}
      row={row}
      /* 本项目卡不重复显示 @项目名；未归属卡没有项目可显示 */
      projectName=""
      busy={false}
      active={editorRow?.id === row.id}
      onEdit={() => setEditorRow(row)}
      onDelete={() => remove(row)}
      requirementTitleOf={requirementTitleOf}
      onOpenRequirement={onOpenRequirement}
    />
  )

  return (
    <div className="pool">
      {/* ── 左栏：月历 + 灵感标签（与全局灵感页共用同一套侧栏，点选即筛右栏卡片流） ── */}
      <InspirationSidebar
        rows={railRows}
        extraTags={parseInlineTags(draft)}
        selectedDate={selectedDate}
        selectedTag={selectedTag}
        onSelectDate={setSelectedDate}
        onSelectTag={setSelectedTag}
      />

      <div className="pool-main">
        {/* ── 随手记：与项目概况灵感页签同一套输入卡，支持拖入/选择图片、视频 ── */}
        <div
          className={`ins-composer pool-composer${dragOver ? ' drag' : ''}`}
          onDragOver={(event) => { event.preventDefault(); setDragOver(true) }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragOver(false) }}
          onDrop={(event) => {
            event.preventDefault()
            setDragOver(false)
            if (event.dataTransfer.files.length > 0) readFiles(event.dataTransfer.files)
          }}
        >
          <InspirationEditable
            text={draft}
            onTextChange={setDraft}
            placeholder={t('writeAnIdeaTagsAreDetectedAutomaticallyEnterTo2')}
            minHeight={66}
            composingRef={composerComposingRef}
            onHashTrigger={() => undefined}
            onSubmit={submitDraft}
            menuAnchorRef={composerMenuAnchorRef}
          />
          {pendingFiles.length > 0 && (
            <div className="ins-attach-strip">
              {pendingFiles.map((file, index) => (
                <span className="ins-attach" key={`${file.name}-${index}`}>
                  <MediaThumb src={file.preview} kind={file.kind} name={file.name} />
                  <button
                    type="button"
                    className="ins-attach-x"
                    title={t('remove')}
                    onClick={() => setPendingFiles((cur) => cur.filter((_, i) => i !== index))}
                  >×</button>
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
              type="button"
              className="ins-composer-more"
              title={t('addAttachmentsImagesVideosFiles')}
              onClick={() => void pickFiles()}
            >
              <Icon name="plus" size={15} />
            </button>
            {projectName && <span className="ins-card-project" title={t('saveToCurrentProject')}>@{projectName}</span>}
            {selectedDate && (
              <button
                type="button"
                className="ins-date-chip"
                title={t('calendarDateSelectedNewIdeasWillUseThisDate')}
                onClick={() => setSelectedDate(null)}
              >
                {t('saveForDate', { date: formatIdeaDate(selectedDate) })}</button>
            )}
            <span className="ins-card-spacer" style={{ flex: 1 }} />
            <button
              type="button"
              className="ins-composer-send"
              disabled={!draft.trim() || saving}
              onClick={submitDraft}
            >{saving ? t('saving') : t('saveIdea')}</button>
          </div>
        </div>

        {/* ── 一条 tabs（状态三档 + 未归属）+ 右侧清空筛选（筛选本身在左栏） ── */}
        <div className="pool-bar">
          <div className="task-tabs pool-tabs" role="tablist" aria-label={t('ideaScope')}>
            {getPoolTabs().map(([key, label]) => {
              /* 计数跟着左栏筛选走：筛到几个，tab 上就显示几个 */
              const count = key === 'all'
                ? mineScoped.length
                : key === 'inbox'
                  ? inboxScoped.length
                  : mineScoped.filter((row) => row.status === key).length
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  className={tab === key ? 'active' : ''}
                  onClick={() => setTab(key)}
                >{label}<span className="tab-count">{count}</span></button>
              )
            })}
          </div>
          {filterDesc && (
            <button
              type="button"
              className="task-filter-clear pool-filter-clear"
              title={t('clearFiltersCurrent', { filter: filterDesc })}
              onClick={() => { setSelectedDate(null); setSelectedTag(null) }}
            >{t('clear')}</button>
          )}
        </div>

        {/* ── 卡片流 ── */}
        {visible.length === 0 ? (
          <Empty
            title={!ready
              ? t('loading2')
              : filterDesc
                ? t('noIdeasMatch', { filter: filterDesc })
                : showingInbox
                  ? t('noUnassignedIdeas')
                  : mine.length === 0 ? t('noIdeasInThisProjectYet') : t('noIdeasWithThisStatus')}
            hint={!ready
              ? undefined
              : filterDesc
                ? t('chooseAnotherDateOrTagOrSelectClearTo')
                : showingInbox
                  ? t('allIdeasInTheGlobalPoolHaveAProject')
                  : mine.length === 0 ? t('writeAnIdeaAboveWheneverInspirationStrikes') : t('chooseAnotherStatusToSeeMoreIdeas')}
          />
        ) : (
          <div className="ins-timeline">
            <div className="ins-date-group">
              {visible.map((row) => (showingInbox ? (
                <div className="pool-slot" key={row.id}>
                  {card(row)}
                  <button
                    type="button"
                    className="pool-adopt"
                    disabled={assigningId !== null}
                    title={t('assignThisIdeaTo', { name: projectName })}
                    onClick={() => assign(row)}
                  >
                    <Icon name="check" size={13} />
                    {assigningId === row.id ? t('moving') : t('moveToThisProject')}
                  </button>
                </div>
              ) : card(row)))}
            </div>
          </div>
        )}
      </div>

      {editorRow && (
        <InspirationEditor
          key={editorRow.id}
          projects={projects}
          tagCandidates={tagCandidates}
          row={editorRow}
          busy={false}
          onTagCreated={() => undefined}
          onDrawerChange={onDrawerChange ?? (() => undefined)}
          onClose={() => setEditorRow(null)}
          onSaved={(changed) => {
            setEditorRow(null)
            if (changed) { load(); onChanged?.() }
          }}
        />
      )}
    </div>
  )
}
