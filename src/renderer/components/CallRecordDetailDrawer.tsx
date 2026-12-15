import { settingsT as t } from '../messages/settings'
import { deviceLabel, enumLabel, getLocale } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import type {
  Bug, Inspiration, Project, ReleaseVersionWithBuilds, Requirement, VaultDocument,
} from '../../shared/models'
import { INSPIRATION_STATUS_LABELS, VERSION_STATUS_LABELS } from '../../shared/models'
import { BUG_SEVERITY_OPTIONS, REQUIREMENT_PRIORITY_OPTIONS, optionLabel } from '../../shared/task-enums'
import type { CallRecord } from '../../shared/activity'
import { BUG_STATUS, REQUIREMENT_STATUS, type TaskKind, type TaskRow } from './tasks/TaskEditor'
import { useDrawerTabReporter } from './common/DrawerTabContext'
import { renderMarkdown } from './markdown'

type Detail =
  | { kind: 'task'; taskKind: TaskKind; row: TaskRow }
  | { kind: 'inspiration'; row: Inspiration }
  | { kind: 'version'; row: ReleaseVersionWithBuilds }
  | { kind: 'document'; doc: VaultDocument }
  | { kind: 'project'; project: Project }

const DRAWER_WIDTH = 520

const KIND_LABELS: Record<Detail['kind'], string> = {
  get task() { return t('requirementsBugs') },
  get inspiration() { return t('ideas') },
  get version() { return t('version') },
  get document() { return t('documents') },
  get project() { return t('project') },
}

function fmtDate(value?: string | number | null): string {
  if (value === undefined || value === null || value === '') return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString(getLocale(), { hour12: false })
}

function statusLabel(kind: TaskKind, status?: string): string {
  const table = kind === 'requirements' ? REQUIREMENT_STATUS : BUG_STATUS
  return enumLabel(status ?? '', table.find(([value]) => value === status)?.[1] ?? status ?? '—')
}

function Field({ label, value, markdown = false }: {
  label: string
  value?: React.ReactNode
  /** 长文本按 Markdown 渲染（描述 / 验收条件 / 更新内容 / 文档正文等） */
  markdown?: boolean
}): React.JSX.Element | null {
  if (value === undefined || value === null || value === '') return null
  return (
    <div className="calls-detail-field">
      <div className="calls-detail-label">{label}</div>
      {markdown ? <MarkdownText text={String(value)} /> : <div className="calls-detail-value">{value}</div>}
    </div>
  )
}

/**
 * 详情正文：按 Markdown 渲染。
 * 单换行保留为换行（运行环境这类键值行不会被拼成一段）；链接交给系统浏览器，
 * 渲染器里直接 window.open 会另开一个 Electron 窗口。
 */
function MarkdownText({ text }: { text: string }): React.JSX.Element {
  return (
    <div
      className="md-body calls-detail-md"
      onClickCapture={(event) => {
        const anchor = (event.target as HTMLElement).closest('a.md-link')
        const href = anchor?.getAttribute('href')
        if (!href) return
        event.preventDefault()
        event.stopPropagation()
        void window.desktopApi?.app.openUrl(href)
      }}
    >
      {renderMarkdown(text, { softBreaks: true })}
    </div>
  )
}

function titleOf(detail: Detail | null): string {
  if (!detail) return t('callRecordDetails')
  if (detail.kind === 'task') return detail.row.title
  if (detail.kind === 'inspiration') {
    const first = detail.row.content.split('\n').map((line) => line.trim()).find(Boolean) ?? t('ideas')
    return first.length > 48 ? `${first.slice(0, 48)}…` : first
  }
  if (detail.kind === 'version') return detail.row.version
  if (detail.kind === 'document') return detail.doc.title || detail.doc.path
  return detail.project.name
}

/** 调用记录详情抽屉：只显示对象，不切换当前页面。 */
export function CallRecordDetailDrawer({ record, projects, onClose }: {
  record: CallRecord
  projects: Project[]
  onClose: () => void
}) {
  const [detail, setDetail] = useState<Detail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const drawerRef = useRef<HTMLElement | null>(null)
  const project = record.projectId ? projects.find((item) => item.id === record.projectId) : undefined

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    setDetail(null)
    const load = async (): Promise<Detail> => {
      const api = window.desktopApi
      if (!api) throw new Error(t('desktopApiIsUnavailable'))
      if (record.subject === 'task') {
        if (!record.projectId || !record.resourceId) throw new Error(t('thisRecordHasNoTaskId'))
        const [requirements, bugs] = await Promise.all([
          api.requirements.list(record.projectId).catch(() => []),
          api.bugs.list(record.projectId).catch(() => []),
        ])
        const requirement = requirements.find((row) => row.id === record.resourceId)
        const bug = requirement ? undefined : bugs.find((row) => row.id === record.resourceId)
        if (!requirement && !bug) throw new Error(t('thisRequirementOrBugMayHaveBeenDeleted'))
        return { kind: 'task', taskKind: requirement ? 'requirements' : 'bugs', row: (requirement ?? bug) as TaskRow }
      }
      if (record.subject === 'inspiration') {
        if (!record.resourceId) throw new Error(t('thisRecordHasNoIdeaId'))
        const rows = await api.inspirations.list()
        const row = rows.find((item) => item.id === record.resourceId)
        if (!row) throw new Error(t('thisIdeaMayHaveBeenDeleted'))
        return { kind: 'inspiration', row }
      }
      if (record.subject === 'version') {
        if (!record.projectId || !record.resourceId) throw new Error(t('thisRecordHasNoVersionId'))
        const rows = await api.versions.list(record.projectId)
        const row = rows.find((item) => item.id === record.resourceId)
        if (!row) throw new Error(t('thisVersionMayHaveBeenDeleted'))
        return { kind: 'version', row }
      }
      if (record.subject === 'document') {
        const path = record.documentPath ?? record.resourceId
        if (!record.projectId || !path) throw new Error(t('thisRecordHasNoDocumentPath'))
        const doc = await api.vault.read(record.projectId, path)
        return { kind: 'document', doc }
      }
      if (record.subject === 'project') {
        if (!project) throw new Error(t('projectNotFound'))
        return { kind: 'project', project }
      }
      throw new Error(t('thisRecordHasNoItemToOpen'))
    }
    void load()
      .then((next) => { if (alive) setDetail(next) })
      .catch((reason: unknown) => { if (alive) setError(reason instanceof Error ? reason.message : String(reason)) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [record.id, record.subject, record.projectId, record.resourceId, record.documentPath, project])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /* 记录入口可以直接切换详情，抽屉标签和浮层各自处理点击。 */
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target
      if (event.button !== 0 || !(target instanceof Element) || drawerRef.current?.contains(target)) return
      if (target.closest('.calls-action-link, .topbar-task-wrap, .overlay, .modal, .menu, .popover-layer, [data-popover]')) return
      onClose()
    }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [onClose])

  const heading = titleOf(detail)
  const kindLabel = detail
    ? detail.kind === 'task'
      ? detail.taskKind === 'bugs' ? t('bug') : t('requirement')
      : KIND_LABELS[detail.kind]
    : t('callRecords')
  useDrawerTabReporter({ label: heading, kind: kindLabel, close: onClose }, DRAWER_WIDTH)

  return (
    <aside ref={drawerRef} className="task-drawer calls-detail-drawer" style={{ width: `min(${DRAWER_WIDTH}px, 92vw)` }} role="dialog" aria-label={t('callRecordDetails')}>
      <div className="calls-detail-head">
        <div className="calls-detail-heading">
          <div className="calls-detail-kind">{kindLabel}</div>
          <div className="calls-detail-sub">
            {project?.name ?? '—'}{record.client ? ` · ${record.client}` : ''} · {fmtDate(record.updatedAt)}
          </div>
        </div>
        <button className="calls-detail-close" type="button" aria-label={t('close')} onClick={onClose}>×</button>
      </div>

      <div className="task-drawer-body calls-detail-body">
        {loading ? <p className="calls-empty">{t('loadingDetails')}</p>
          : error ? <p className="calls-detail-error">{error}</p>
            : detail === null ? null
              : detail.kind === 'task' ? (
                <>
                  <div className="calls-detail-grid">
                    <Field label={t('status')} value={statusLabel(detail.taskKind, detail.row.status)} />
                    <Field
                      label={detail.taskKind === 'requirements' ? t('priority') : t('severity')}
                      value={detail.taskKind === 'requirements'
                        ? enumLabel((detail.row as Requirement).priority ?? '', optionLabel(REQUIREMENT_PRIORITY_OPTIONS, (detail.row as Requirement).priority ?? ''))
                        : enumLabel((detail.row as Bug).severity ?? '', optionLabel(BUG_SEVERITY_OPTIONS, (detail.row as Bug).severity ?? ''))}
                    />
                    <Field label={t('source')} value={detail.row.source} />
                    <Field label={t('category')} value={detail.row.category} />
                    <Field label={t('tags')} value={detail.row.tags?.length ? detail.row.tags.join(' · ') : undefined} />
                    <Field label={t('updated')} value={fmtDate(detail.row.updatedAt)} />
                  </div>
                  <Field label={t('description')} markdown value={detail.row.description} />
                  {detail.taskKind === 'requirements'
                    ? <Field label={t('acceptanceCriteria')} markdown value={(detail.row as Requirement).acceptance} />
                    : <>
                      <Field label={t('stepsToReproduce')} markdown value={(detail.row as Bug).reproSteps} />
                      <Field label={t('environment')} markdown value={(detail.row as Bug).environment} />
                      <Field label={t('expectedResult')} markdown value={(detail.row as Bug).expected} />
                      <Field label={t('actualResult')} markdown value={(detail.row as Bug).actual} />
                    </>}
                </>
              ) : detail.kind === 'inspiration' ? (
                <>
                  <div className="calls-detail-grid">
                    <Field label={t('status')} value={enumLabel(detail.row.status, INSPIRATION_STATUS_LABELS[detail.row.status] ?? detail.row.status)} />
                    <Field label={t('time')} value={fmtDate(detail.row.updatedAt ?? detail.row.createdAt)} />
                    <Field label={t('tags')} value={detail.row.tags?.length ? detail.row.tags.join(' · ') : undefined} />
                  </div>
                  <Field label={t('content')} markdown value={detail.row.content} />
                </>
              ) : detail.kind === 'version' ? (
                <>
                  <div className="calls-detail-grid">
                    <Field label={t('status')} value={enumLabel(detail.row.status, VERSION_STATUS_LABELS[detail.row.status] ?? detail.row.status)} />
                    <Field label={t('plannedRelease')} value={fmtDate(detail.row.plannedAt)} />
                    <Field label={t('released')} value={fmtDate(detail.row.releaseAt)} />
                    <Field label={t('releases')} value={t('releases2', { count: detail.row.builds?.length ?? 0 })} />
                    <Field label={t('deviceTypes')} value={detail.row.deviceTypes?.length ? detail.row.deviceTypes.map(deviceLabel).join(' · ') : undefined} />
                    <Field label={t('channel')} value={detail.row.channelType} />
                  </div>
                  <Field label={t('releaseNotes')} markdown value={detail.row.notes} />
                </>
              ) : detail.kind === 'document' ? (
                <>
                  <div className="calls-detail-grid">
                    <Field label={t('path')} value={detail.doc.path} />
                    <Field label={t('updated')} value={fmtDate(detail.doc.updatedAt)} />
                    <Field label={t('size')} value={detail.doc.size === undefined ? undefined : `${detail.doc.size} B`} />
                  </div>
                  {detail.doc.content.trim()
                    ? <Field label={t('body')} markdown value={detail.doc.content} />
                    : <Field label={t('body')} value={t('emptyDocument')} />}
                </>
              ) : (
                <>
                  <div className="calls-detail-grid">
                    <Field label={t('category')} value={detail.project.category} />
                    <Field label={t('type')} value={detail.project.types?.length ? detail.project.types.map(deviceLabel).join(' · ') : undefined} />
                  </div>
                  <Field label={t('description2')} markdown value={detail.project.description} />
                </>
              )}
      </div>

      <footer className="task-drawer-foot">
        <button className="btn-soft" type="button" onClick={onClose}>{t('close')}</button>
      </footer>
    </aside>
  )
}
