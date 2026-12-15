import { t } from '../../messages/dashboard'
import { enumLabel } from '../../i18n'
import { useLocale } from '../../use-locale'
import { IconActivity, IconAlertTriangle, IconCheck, IconChevronRight, IconCircleCheck, IconClock, IconInbox, IconLayersIntersect, IconPlus, IconRefresh, IconTag } from '@tabler/icons-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isProjectIconUrl } from '../../../shared/models'
import type { Bug, Project, ReleaseVersionWithBuilds, Requirement } from '../../../shared/models'
import { BUG_SEVERITY_OPTIONS, optionLabel } from '../../../shared/task-enums'
import { VERSION_STATUS_LABELS } from '../../../shared/models'
import { Dropdown } from '../common/Dropdown'
import { Empty } from '../common/ui'
import type { TaskKind } from '../tasks/TaskEditor'

/**
 * 控制舱：跨项目的注意力调度页。
 * 只回答三件事——现在该动哪几件、哪件事在烂掉、哪个项目被冷落；
 * 数据全部来自现有 requirements / bugs / versions，不新增存储字段。
 */

interface Props {
  projects: Project[]
  /** 打开某项目的需求/BUG 抽屉 */
  onOpenTask: (projectId: string, kind: TaskKind, row: Requirement | Bug) => void
  /** 进入项目（项目概况） */
  onOpenProject: (projectId: string) => void
  /** 进入某项目的任务清单 */
  onOpenTaskList: (projectId: string) => void
  /**
   * 后台写入（MCP / Agent）后递增，用来重拉各项目的任务与版本。
   * 本页自己按项目查数据，不共用 main.tsx 的状态，所以要单独通知。
   */
  refreshSignal?: number
}

/** 需求优先级 / BUG 严重程度换算成统一排序权重（0 最高） */
function rankOf(kind: TaskKind, row: Requirement | Bug): number {
  if (kind === 'requirements') {
    const priority = (row as Requirement).priority ?? 'P2'
    return { P0: 0, P1: 1, P2: 2, P3: 3 }[priority] ?? 2
  }
  const severity = (row as Bug).severity ?? 'major'
  return { blocker: 0, critical: 0, major: 2, minor: 3 }[severity] ?? 2
}

const REQ_CLOSED = new Set(['done', 'dropped'])
const BUG_CLOSED = new Set(['verified', 'cannot_repro', 'wontfix'])

const isClosed = (kind: TaskKind, row: Requirement | Bug) =>
  kind === 'requirements' ? REQ_CLOSED.has(row.status ?? '') : BUG_CLOSED.has(row.status ?? '')

const isVerifying = (kind: TaskKind, row: Requirement | Bug) =>
  kind === 'requirements' ? row.status === 'verifying' : row.status === 'pending_verify'

const isDoing = (kind: TaskKind, row: Requirement | Bug) =>
  kind === 'requirements' ? row.status === 'doing' : row.status === 'in_progress'

const isTodo = (kind: TaskKind, row: Requirement | Bug) => {
  if (kind === 'requirements') return ['inbox', 'evaluating', 'planned'].includes(row.status ?? '')
  return row.status === 'open'
}

/** 本地状态表只存语义键，翻译时读取当前语言。 */
const REQ_STATUS_LABEL: Record<string, Parameters<typeof t>[0]> = {
  inbox: 'inbox', evaluating: 'evaluating', planned: 'planned', doing: 'inProgress', verifying: 'verifying',
  done: 'done', dropped: 'dropped',
}
const BUG_STATUS_LABEL: Record<string, Parameters<typeof t>[0]> = {
  open: 'open', in_progress: 'fixing', pending_verify: 'verifying', verified: 'verified',
  cannot_repro: 'cannotReproduce', wontfix: 'wontFix',
}
/** 将任务种类与状态转换为展示标签，未知状态原样保留。 */
const statusLabelOf = (kind: TaskKind, row: Requirement | Bug) => {
  const key = (kind === 'requirements' ? REQ_STATUS_LABEL : BUG_STATUS_LABEL)[row.status ?? '']
  return key ? t(key) : row.status ?? ''
}

const DAY = 86_400_000
/** SQLite 任务列表保留 updateTime，内存模型返回 updatedAt；两种语言取同一时间戳。 */
function taskUpdatedAt(row: (Requirement | Bug) & { updateTime?: string }): string {
  return row.updatedAt || row.updateTime || ''
}
/** 今天 0 点（本地时区） */
const startOfToday = () => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
}
const isToday = (iso?: string) => {
  const time = iso ? new Date(iso).getTime() : NaN
  return Number.isFinite(time) && time >= startOfToday()
}
const daysSince = (iso?: string) => {
  if (!iso) return 0
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return 0
  return Math.max(0, Math.floor((Date.now() - time) / DAY))
}

interface TodoItem {
  key: string
  projectId: string
  projectName: string
  kind: TaskKind
  row: Requirement | Bug
  rank: number
  blocked: boolean
  waiting: number
  waitingLabel: string
}

interface ProjectHealth {
  project: Project
  /** 需求：已完成 / 有效总数（不含已放弃） */
  requirementsDone: number
  requirementsTotal: number
  /** BUG：已修复 / 有效总数（不含不修复、无法复现） */
  bugsDone: number
  bugsTotal: number
  /** 今天新增完成的条数，作为统计右侧的 +N 提示 */
  doneRequirementsToday: number
  doneBugsToday: number
  version: ReleaseVersionWithBuilds | null
  lastChangeDays: number | null
}

function ProgressStat({ completed, total, today, kind }: { completed: number; total: number; today: number; kind: 'requirements' | 'bugs' }) {
  return (
    <span className={`stat ${kind}`}>
      <span className="stat-value">
        <b>{completed}</b> / {total}
        {today > 0 && <em>{t('todayIncrement', { count: today })}</em>}
      </span>
      <span className="stat-track" aria-hidden="true">
        {total > 0 && <span style={{ width: `${completed / total * 100}%` }} />}
      </span>
    </span>
  )
}

const VERIFY_WARN_DAYS = 3
const STALE_DAYS = 7

export function CockpitPage({ projects, onOpenTask, onOpenProject, onOpenTaskList, refreshSignal }: Props) {
  /** 语言只使待办展示标签重新派生，不改变任务筛选和查询。 */
  const locale = useLocale()
  const [tasks, setTasks] = useState<Array<{ projectId: string; kind: TaskKind; rows: Array<Requirement | Bug> }>>([])
  const [versions, setVersions] = useState<Array<{ projectId: string; rows: ReleaseVersionWithBuilds[] }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | (() => string)>('')

  /** 已经成功加载过：后续刷新（后台写入触发）就不再进 loading 态，避免骨架屏反复闪 */
  const loadedOnceRef = useRef(false)

  /** 聚焦项目：非空时整个控制舱只看这几个项目（主力攻坚场景）；写入 localStorage，跨启动保留 */
  const [focusIds, setFocusIds] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('fb.cockpitFocus') ?? '[]')
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
    } catch { return [] }
  })
  useEffect(() => { localStorage.setItem('fb.cockpitFocus', JSON.stringify(focusIds)) }, [focusIds])
  /* 聚焦里已删除的项目自动移出，避免残留死 id 导致空态。
     项目列表是异步加载的：启动时 projects 还是 []，此时不能清理，
     否则 localStorage 恢复的选择会被当成死 id 全部清空（表现为每次启动回到全选）。 */
  useEffect(() => {
    if (!projects.length) return
    setFocusIds((current) => {
      const valid = current.filter((id) => projects.some((project) => project.id === id))
      return valid.length === current.length ? current : valid
    })
  }, [projects])

  const load = useCallback(async () => {
    const api = window.desktopApi
    if (!api) { setLoading(false); return }
    /* 首次进页面给骨架屏；之后就地替换，用户看不到闪烁 */
    if (!loadedOnceRef.current) setLoading(true)
    setError('')
    try {
      const results = await Promise.all(projects.map(async (project) => {
        const [reqs, bugs, vers] = await Promise.all([
          api.requirements.list(project.id).catch(() => []),
          api.bugs.list(project.id).catch(() => []),
          api.versions.list(project.id).catch(() => []),
        ])
        return { projectId: project.id, reqs: reqs as Requirement[], bugs: bugs as Bug[], vers }
      }))
      setTasks(results.flatMap(({ projectId, reqs, bugs }) => [
        { projectId, kind: 'requirements' as TaskKind, rows: reqs },
        { projectId, kind: 'bugs' as TaskKind, rows: bugs },
      ]))
      setVersions(results.map(({ projectId, vers }) => ({ projectId, rows: vers })))
      loadedOnceRef.current = true
    } catch (reason) {
      setError(() => () => (reason as Error).message || t('loadFailed'))
    } finally {
      setLoading(false)
    }
  }, [projects])

  useEffect(() => { void load() }, [load, refreshSignal])

  const versionById = useMemo(() => {
    const map = new Map<string, ReleaseVersionWithBuilds>()
    for (const group of versions) for (const version of group.rows) map.set(version.id, version)
    return map
  }, [versions])

  const projectNameById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])

  const all = useMemo(() => tasks.flatMap((group) => group.rows.map((row) => ({
    projectId: group.projectId, kind: group.kind, row,
  }))), [tasks])

  /** 聚焦后的项目子集：不勾 = 全部；统计、待办、雷达、项目进度都只算这几个 */
  const focusSet = useMemo(() => new Set(focusIds), [focusIds])
  const scopeProjects = useMemo(
    () => (focusIds.length ? projects.filter((project) => focusSet.has(project.id)) : projects),
    [projects, focusIds.length, focusSet],
  )
  const scopedAll = useMemo(
    () => (focusIds.length ? all.filter((item) => focusSet.has(item.projectId)) : all),
    [all, focusIds.length, focusSet],
  )

  /** 阻断发布：blocker/critical 的 BUG，挂了版本且版本还没发布 */
  const isBlocking = (kind: TaskKind, row: Requirement | Bug) => {
    if (kind !== 'bugs') return false
    const bug = row as Bug
    if (['blocker', 'critical'].includes(bug.severity ?? '') === false) return false
    if (!bug.versionId) return false
    const version = versionById.get(bug.versionId)
    return Boolean(version) && version!.status !== 'released' && version!.status !== 'deprecated'
  }

  const counts = useMemo(() => ({
    todo: scopedAll.filter(({ kind, row }) => isTodo(kind, row)).length,
    doing: scopedAll.filter(({ kind, row }) => isDoing(kind, row)).length,
    verify: scopedAll.filter(({ kind, row }) => isVerifying(kind, row)).length,
    blocked: scopedAll.filter(({ kind, row }) => isBlocking(kind, row)).length,
  }), [scopedAll, versionById])

  const todos = useMemo<TodoItem[]>(() => {
    const items = scopedAll
      .filter(({ kind, row }) => !isClosed(kind, row))
      .map(({ projectId, kind, row }) => {
        const blocked = isBlocking(kind, row)
        const waiting = daysSince(taskUpdatedAt(row))
        return {
          key: `${kind}-${row.id}`,
          projectId,
          projectName: projectNameById.get(projectId) ?? t('unnamedProject'),
          kind,
          row,
          rank: rankOf(kind, row),
          blocked,
          waiting,
          waitingLabel: waiting === 0 ? t('today') : t(waiting === 1 ? 'oneDay' : 'dayCount', { p0: waiting }),
        }
      })
    items.sort((a, b) => {
      if (a.blocked !== b.blocked) return a.blocked ? -1 : 1
      if (a.rank !== b.rank) return a.rank - b.rank
      if (a.waiting !== b.waiting) return b.waiting - a.waiting
      return taskUpdatedAt(b.row).localeCompare(taskUpdatedAt(a.row))
    })
    return items.slice(0, 8)
  }, [scopedAll, versionById, projectNameById, locale])

  const health = useMemo<ProjectHealth[]>(() => {
    return scopeProjects.map((project) => {
      const projectTasks = all.filter((item) => item.projectId === project.id)
      const requirements = projectTasks.filter((item) => item.kind === 'requirements')
      const bugs = projectTasks.filter((item) => item.kind === 'bugs')
      const doneRequirementsToday = requirements.filter(({ row }) => row.status === 'done' && isToday(taskUpdatedAt(row))).length
      const doneBugsToday = bugs.filter(({ row }) => row.status === 'verified' && isToday(taskUpdatedAt(row))).length
      /* 放弃 / 不修复 / 无法复现 不计入分母，否则完成率会被无效条目稀释 */
      const activeRequirements = requirements.filter(({ row }) => row.status !== 'dropped')
      const activeBugs = bugs.filter(({ row }) => !['wontfix', 'cannot_repro'].includes(row.status ?? ''))
      const requirementsDone = activeRequirements.filter(({ row }) => row.status === 'done').length
      const bugsDone = activeBugs.filter(({ row }) => row.status === 'verified').length
      const requirementsTotal = activeRequirements.length
      const bugsTotal = activeBugs.length
      const projectVersions = versions.find((group) => group.projectId === project.id)?.rows ?? []
      const latest = [...projectVersions].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0] ?? null
      const stamps = [
        ...projectTasks.map(({ row }) => taskUpdatedAt(row)),
        ...projectVersions.map((version) => version.updatedAt),
      ].filter(Boolean) as string[]
      const lastChangeDays = stamps.length
        ? Math.min(...stamps.map((stamp) => daysSince(stamp)))
        : null
      return { project, requirementsDone, requirementsTotal, bugsDone, bugsTotal, doneRequirementsToday, doneBugsToday, version: latest, lastChangeDays }
    }).sort((a, b) => (b.lastChangeDays ?? 999) - (a.lastChangeDays ?? 999))
  }, [scopeProjects, all, versions, versionById])

  const staleCount = useMemo(
    () => scopedAll.filter(({ kind, row }) => !isClosed(kind, row) && daysSince(taskUpdatedAt(row)) >= STALE_DAYS).length,
    [scopedAll],
  )
  const unassignedCount = useMemo(
    () => scopedAll.filter(({ kind, row }) => kind === 'requirements' && !isClosed(kind, row) && !row.versionId).length,
    [scopedAll],
  )
  const verifyOld = useMemo(
    () => scopedAll.filter(({ kind, row }) => isVerifying(kind, row) && daysSince(taskUpdatedAt(row)) >= VERIFY_WARN_DAYS).length,
    [scopedAll],
  )

  const staleProject = health.find((item) => (item.lastChangeDays ?? 0) >= STALE_DAYS)
  const staleProjects = health.filter((item) => (item.lastChangeDays ?? 0) >= STALE_DAYS).length
  const headline = projects.length === 0
    ? t('welcomeTitle')
    : todos.length ? t('todayTodoCount', { p0: todos.length }) : t('noTodoToday')
  const reason = [
    counts.blocked ? t('blockingBugCount', { p0: counts.blocked }) : '',
    counts.verify ? t('awaitingVerification', { p0: counts.verify }) : '',
    staleProject ? t('staleProject', { p0: staleProject.project.name, p1: staleProject.lastChangeDays ?? 0 }) : '',
  ].filter(Boolean).join(' · ')

  const dateLabel = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date())

  const firstProject = scopeProjects[0]
  const isLoading = Boolean(firstProject) && loading
  const hasRisks = Boolean(firstProject) && (counts.blocked + staleCount + staleProjects + unassignedCount + counts.verify > 0)
  const summary = isLoading
    ? t('loadingProjects')
    : firstProject
      ? reason || t('noPriorityItems')
      : t('newProjectHint')

  return (
    <div className="cockpit">
      <header className="calls-head cockpit-head-row">
        <div className="cockpit-head-text">
          <div className="cockpit-date">{dateLabel}</div>
          <h1>{isLoading && todos.length === 0 ? t('summarizingProjects') : headline}</h1>
          <p className="cockpit-sub">{summary}</p>
        </div>
        {firstProject && <div className="calls-actions">
          <button type="button" className="set-btn" onClick={load} disabled={isLoading || !firstProject}><IconRefresh size={14} aria-hidden="true" />{t('refresh')}</button>
        </div>}
      </header>

      {/* 这里只筛选已有项目。空库只保留顶栏真正的新建入口。 */}
      {projects.length > 0 && <div className="calls-toolbar">
        <div className="cockpit-focus-chips" role="list" aria-label={t('focusedProjects')}>
          {scopeProjects.map((project) => (
              <button
                type="button"
                className="cockpit-focus-chip"
                key={project.id}
                title={t('unfocusProject')}
                onClick={() => setFocusIds((current) => current.filter((id) => id !== project.id))}
              >
                <span className="p-icon" aria-hidden="true">
                  {isProjectIconUrl(project.icon)
                    ? <img src={project.icon} alt="" />
                    : (project.icon?.trim() || project.name.slice(0, 1) || t('items'))}
                </span>
                <span>{project.name}</span>
              </button>
            ))}
            <Dropdown
              align="left"
              width={230}
              maxHeight={320}
              triggerTitle={t('focusHint')}
              trigger={(
                <button type="button" className="cockpit-focus-add">
                  <IconPlus size={14} aria-hidden="true" />{t('addProject')}</button>
              )}
              items={[
                ...(focusIds.length > 0 ? [{
                  key: '__all__', label: t('allProjects'), checked: false,
                  icon: <IconCheck size={14} style={{ opacity: 0 }} aria-hidden="true" />,
                  onSelect: () => setFocusIds([]),
                }] : []),
                ...projects.map((project) => {
                  const picked = focusSet.has(project.id)
                  return {
                    key: project.id,
                    label: project.name,
                    checked: picked,
                    keepOpen: true,
                    icon: picked ? <IconCheck size={14} aria-hidden="true" /> : <IconCheck size={14} style={{ opacity: 0 }} aria-hidden="true" />,
                    onSelect: () => setFocusIds((current) => (
                      current.includes(project.id) ? current.filter((id) => id !== project.id) : [...current, project.id]
                    )),
                  }
                }),
              ]}
            />
        </div>
      </div>}

      {error && <div className="cockpit-error" role="alert">{typeof error === 'function' ? error() : error}</div>}

      <div className="cockpit-stats">
        {[
            { key: 'todo', label: t('myTodo'), value: counts.todo, hint: t('todoStatuses'), tone: 'blue', Icon: IconInbox },
            { key: 'doing', label: t('inProgress'), value: counts.doing, hint: t('doingStatuses'), tone: 'yellow', Icon: IconActivity },
            { key: 'verify', label: t('verifying'), value: counts.verify, hint: t('overdueVerification', { p0: verifyOld, p1: VERIFY_WARN_DAYS }), tone: 'green', Icon: IconCircleCheck },
            { key: 'blocked', label: t('blockingRelease'), value: counts.blocked, hint: counts.blocked ? t('releaseBlockedHint') : t('noBlockers'), tone: counts.blocked ? 'red' : 'neutral', Icon: IconAlertTriangle },
          ].map((item) => (
            <div className={`cockpit-stat ${item.tone}`} key={item.key}>
              <div className="k"><item.Icon size={16} aria-hidden="true" />{item.label}</div>
              <div className="v">{item.value}</div>
              <div className="h">{item.hint}</div>
            </div>
          ))}
      </div>

      <div className="cockpit-grid">
        <section className="cockpit-card">
          <div className="cockpit-card-head">
            <h2 className="t">{t('todayTodo')}</h2>
            <div className="c">{t('todoSortHint')}</div>
          </div>
          {isLoading && todos.length === 0 ? (
            <div className="cockpit-empty-row" role="status">{t('summarizing')}</div>
          ) : todos.length === 0 ? (
            <Empty title={t('noTodo')} />
          ) : todos.map((item) => (
            <button
              type="button"
              className="cockpit-todo"
              key={item.key}
              onClick={() => onOpenTask(item.projectId, item.kind, item.row)}
            >
              <span className={`cockpit-pri r${Math.min(item.rank, 3)}`}>
                {item.kind === 'requirements'
                  ? enumLabel((item.row as Requirement).priority ?? 'P2', '')
                  : enumLabel((item.row as Bug).severity ?? 'major', optionLabel(BUG_SEVERITY_OPTIONS, (item.row as Bug).severity ?? 'major'))}
              </span>
              <span className="cockpit-todo-body">
                <span className="tt">{item.row.title}</span>
                <span className="meta">
                  <span className="pdot" />{item.projectName}
                  <span className="sep">·</span>{t(item.kind === 'bugs' ? 'bug' : 'requirement')}
                  <span className="sep">·</span>{statusLabelOf(item.kind, item.row)}
                  {item.blocked && <span className="flag danger">{t('blockingRelease')}</span>}
                  {isVerifying(item.kind, item.row) && <span className="flag warn">{t('awaitingReview')}</span>}
                  {!item.blocked && item.waiting >= STALE_DAYS && <span className="flag">{t('taskStaleDays', { days: item.waiting })}</span>}
                </span>
              </span>
              <span className="cockpit-todo-right">{item.waitingLabel}<IconChevronRight size={14} aria-hidden="true" /></span>
            </button>
          ))}
        </section>

        <section className="cockpit-card">
          <div className="cockpit-card-head">
            <h2 className="t">{t('riskRadar')}</h2>
            {hasRisks && <div className="c">{t('openProjectHint')}</div>}
          </div>
          {firstProject && hasRisks ? (
            <>
              <button type="button" className="cockpit-risk" onClick={() => onOpenProject(firstProject.id)}>
                <span className="ric danger"><IconAlertTriangle size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt">{t('blockedBugs', { count: counts.blocked })}</span>
                  <span className="d">{counts.blocked ? t('openBugRisk') : t('noBlockers')}</span>
                </span>
              </button>
              <button type="button" className="cockpit-risk" onClick={() => onOpenTaskList(health[0]?.project.id ?? firstProject.id)}>
                <span className="ric warn"><IconClock size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt">{t('staleItems', { count: staleCount + staleProjects, days: STALE_DAYS })}</span>
                  <span className="d">
                    {staleCount + staleProjects === 0
                      ? t('noStaleItems')
                      : t('staleCounts', { p0: staleCount, p1: staleProjects, p2: staleProject ? t('oldestProject', { p0: staleProject.project.name }) : '' })}
                  </span>
                </span>
              </button>
              <button type="button" className="cockpit-risk" onClick={() => onOpenTaskList(health[0]?.project.id ?? firstProject.id)}>
                <span className="ric info"><IconTag size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt">{t('unassignedCount', { count: unassignedCount })}</span>
                  <span className="d">{t('unassignedHint')}</span>
                </span>
              </button>
              <button type="button" className="cockpit-risk" onClick={() => onOpenTaskList(health[0]?.project.id ?? firstProject.id)}>
                <span className="ric warn"><IconLayersIntersect size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt">{t('verifyCount', { count: counts.verify })}</span>
                  <span className="d">{verifyOld ? t('overdueVerification', { p0: verifyOld, p1: VERIFY_WARN_DAYS }) : t('normalRange')}</span>
                </span>
              </button>
            </>
          ) : isLoading ? (
            <div className="cockpit-empty-row" role="status">{t('summarizing')}</div>
          ) : (
            <Empty title={t('noRisks')} />
          )}
        </section>
      </div>

      <section className="cockpit-card cockpit-health">
        <div className="cockpit-card-head">
          <h2 className="t">{t('projectProgress')}</h2>
          <div className="c">{t('healthSortHint')}</div>
        </div>
        <div className="cockpit-hrow head">
          <span>{t('project')}</span><span>{t('requirementStats')}</span><span>{t('bugStats')}</span><span>{t('version')}</span><span>{t('lastChange')}</span>
        </div>
        {health.length === 0 ? (
          <Empty title={t('noProjects')} hint={t('createProjectHint')} />
        ) : health.map((item) => (
          <button type="button" className="cockpit-hrow" key={item.project.id} onClick={() => onOpenProject(item.project.id)}>
            <span className="hname">
              <span className="h-icon">
                {isProjectIconUrl(item.project.icon)
                  ? <img src={item.project.icon} alt="" />
                  : ((item.project.icon?.trim() || item.project.name.slice(0, 1)) || t('items'))}
              </span>
              <span className="h-name">{item.project.name}</span>
            </span>
            <ProgressStat kind="requirements" completed={item.requirementsDone} total={item.requirementsTotal} today={item.doneRequirementsToday} />
            <ProgressStat kind="bugs" completed={item.bugsDone} total={item.bugsTotal} today={item.doneBugsToday} />
            <span className="ver">
              {item.version ? `v${item.version.version}` : '—'}
              <span className="st">{item.version ? enumLabel(item.version.status, VERSION_STATUS_LABELS[item.version.status]) : t('noVersion')}</span>
            </span>
            <span className={`stale${(item.lastChangeDays ?? 0) >= STALE_DAYS ? ' over' : ''}`}>
              {item.lastChangeDays == null ? '—' : item.lastChangeDays === 0 ? t('today') : t(item.lastChangeDays === 1 ? 'oneDayAgo' : 'daysAgo', { p0: item.lastChangeDays })}
            </span>
          </button>
        ))}
      </section>
    </div>
  )
}
