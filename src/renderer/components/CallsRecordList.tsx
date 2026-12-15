import { settingsT as t } from '../messages/settings'
import type { CallRecord, KnowledgeOperation } from '../../shared/activity'
import { isProjectIconUrl, type Project } from '../../shared/models'
import { ACTION_LABELS } from './CallRecordStats.labels'

/** 与明细列表、项目抽屉共用的显示标签，业务值保持不变。 */
export const SUBJECT_LABELS: Record<string, string> = {
  get vault() { return t('knowledgeBase') }, get folder() { return t('folder') }, get document() { return t('documents') }, get version() { return t('version') }, get build() { return t('testBuild') },
  get task() { return t('requirementsBugs') }, get inspiration() { return t('ideas') }, get project() { return t('project') }, get other() { return t('other') },
}

export const PHASE_LABELS: Record<string, string> = {
  get started() { return t('inProgress') }, get succeeded() { return t('succeeded') }, get failed() { return t('failed') }, get partial() { return t('partiallySucceeded') }, get unknown() { return t('interrupted') },
}

export const KNOWLEDGE_LABELS: Record<KnowledgeOperation, string> = {
  get read_document() { return t('readDocument') },
  get list_documents() { return t('listDocuments') },
  get search_documents() { return t('searchDocuments') },
}

export function canOpenRecord(item: CallRecord): boolean {
  if (item.phase !== 'succeeded' || item.action === 'delete') return false
  if (item.subject === 'project') return Boolean(item.projectId)
  if (item.subject === 'task' || item.subject === 'inspiration' || item.subject === 'version') return Boolean(item.resourceId)
  if (item.subject === 'document') return Boolean(item.documentPath || item.resourceId)
  return false
}

export function formatCallTime(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 动作短语：知识库操作显示具体操作，其他按「动作 + 对象」 */
export function callActionLabel(item: CallRecord): string {
  return item.knowledgeOperation
    ? KNOWLEDGE_LABELS[item.knowledgeOperation]
    : t('actionSubject', { action: ACTION_LABELS[item.action] ?? item.action, subject: SUBJECT_LABELS[item.subject] ?? '' })
}

interface Props {
  items: CallRecord[]
  projects: Project[]
  /** 显示「项目」列（明细页有，项目抽屉里整列都是同一项目，可省） */
  showProject?: boolean
  /** 点可打开的流水条目 */
  onOpenRecord?: (record: CallRecord) => void
  /** 空态文案 */
  emptyText?: string
  /** 加载中 */
  loading?: boolean
  /** 追加到列表容器的类名（抽屉里用窄版布局） */
  variantClass?: string
  /** 列表底部分页区（加载更多 / 总数提示），仅明细页使用 */
  footer?: React.ReactNode
}

/**
 * 调用流水列表（公共）：明细页与项目抽屉共用同一套行渲染与样式，
 * 差异只通过 props 表达——是否显示项目列、点条目行为、空态文案。
 */
export function CallsRecordList({ items, projects, showProject = true, onOpenRecord, emptyText = t('noCallRecordsMatchTheCurrentFilters2'), loading = false, variantClass, footer }: Props) {
  const projectsById = new Map(projects.map((project) => [project.id, project]))
  /* 表头：复用 calls-row 的 grid 保证列对齐，列随 showProject 增减「项目」列（文案与项目抽屉表头一致） */
  const head = (
    <div className="calls-row calls-table-head" role="presentation">
      <span className="calls-time">{t('time')}</span>
      <span className="calls-phase">{t('status')}</span>
      <span className="calls-client">{t('credential')}</span>
      <span className="calls-action">{t('action')}</span>
      {showProject && <span className="calls-project">{t('project')}</span>}
    </div>
  )
  const shellClass = `calls-list${variantClass ? ` ${variantClass}` : ''}`
  if (loading && items.length === 0) {
    return <div className={shellClass}>{head}<p className="calls-empty" role="status">{t('loadingCallRecords')}</p></div>
  }
  if (items.length === 0) {
    return <div className={shellClass}>{head}<p className="calls-empty">{emptyText}</p></div>
  }
  return (
    <div className={shellClass}>
      {head}
      <div role="list">
      {items.map((item) => {
        const project = item.projectId ? projectsById.get(item.projectId) : undefined
        return (
          <div className="calls-row" role="listitem" key={item.id}>
            <span className="calls-time">{formatCallTime(item.updatedAt)}</span>
            <span className={`calls-phase ${item.phase}`}>{PHASE_LABELS[item.phase]}</span>
            <span className="calls-client" title={item.client ?? t('unknownSource')}>{item.client ?? (item.source === 'gui' ? t('desktop') : t('unknownSource'))}</span>
            {(() => {
              const label = callActionLabel(item)
              const openable = Boolean(onOpenRecord) && canOpenRecord(item)
              if (!openable) {
                return (
                  <span className="calls-action">
                    {label}
                    {item.documentPath && <span className="calls-document" title={item.documentPath}>{item.documentPath}</span>}
                  </span>
                )
              }
              return (
                <button
                  type="button"
                  className="calls-action calls-action-link"
                  title={t('openTheItemAssociatedWithThisRecord')}
                  aria-label={t('open', { label: label })}
                  onClick={() => onOpenRecord?.(item)}
                >
                  <span className="calls-action-label">{label}<span className="calls-open" aria-hidden="true">↗</span></span>
                  {item.documentPath && <span className="calls-document" title={item.documentPath}>{item.documentPath}</span>}
                </button>
              )
            })()}
            {showProject && (
              <span className="calls-project" title={project?.name}>
                {project && (
                  <span className="p-icon" aria-hidden="true">
                    {isProjectIconUrl(project.icon)
                      ? <img src={project.icon} alt="" />
                      : project.icon?.trim() || project.name.slice(0, 1) || t('items')}
                  </span>
                )}
                <span className="calls-project-name">{project?.name || '—'}</span>
              </span>
            )}
          </div>
        )
      })}
      </div>
      {footer}
    </div>
  )
}

/**
 * 项目抽屉里的流水列表：任务清单行视觉。
 * 左侧类型徽标（读取 / 新建…按领域着色），中间动作 + 文档路径两行，右侧状态胶囊 + 时间；
 * 可打开的条目整行可点（悬浮变底色），行为与任务清单行一致。
 */
export function CallsTodoList({ items, onOpenRecord }: {
  items: CallRecord[]
  onOpenRecord?: (record: CallRecord) => void
}) {
  if (items.length === 0) {
    return <p className="calls-empty">{t('noCallRecordsForThisProjectMatchTheCurrent')}</p>
  }
  return (
    <div className="calls-todo-list" role="list">
      {items.map((item) => {
        const openable = Boolean(onOpenRecord) && canOpenRecord(item)
        const action = callActionLabel(item)
        return (
          <button
            type="button"
            className={`calls-todo${openable ? ' openable' : ''}`}
            role="listitem"
            key={item.id}
            title={openable ? t('openTheItemAssociatedWithThisRecord') : undefined}
            onClick={() => { if (openable) onOpenRecord?.(item) }}
          >
            <span className={`calls-todo-icon ${item.domain}`}>{action.slice(0, 2)}</span>
            <span className="calls-todo-body">
              <span className="calls-todo-title">{action}</span>
              <span className="calls-todo-meta">
                <span className="pdot" />{item.client ?? (item.source === 'gui' ? t('desktop') : t('unknownSource'))}
                {item.documentPath && (
                  <>
                    <span className="sep">·</span>
                    <span className="calls-todo-doc" title={item.documentPath}>{item.documentPath}</span>
                  </>
                )}
              </span>
            </span>
            <span className="calls-todo-right">
              <span className={`calls-todo-status ${item.phase}`}>{PHASE_LABELS[item.phase]}</span>
              <span className="calls-todo-time">{formatCallTime(item.updatedAt)}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
