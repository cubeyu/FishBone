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

const REQ_STATUS_LABEL: Record<string, string> = {
  inbox: '收集箱', evaluating: '待评估', planned: '已排期', doing: '进行中', verifying: '待验证',
  done: '已完成', dropped: '已放弃',
}
const BUG_STATUS_LABEL: Record<string, string> = {
  open: '待修复', in_progress: '修复中', pending_verify: '待验证', verified: '已验证',
  cannot_repro: '无法复现', wontfix: '不修复',
}
const statusLabelOf = (kind: TaskKind, row: Requirement | Bug) =>
  (kind === 'requirements' ? REQ_STATUS_LABEL : BUG_STATUS_LABEL)[row.status ?? ''] ?? (row.status ?? '')

const DAY = 86_400_000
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
        {today > 0 && <em>今日 +{today}</em>}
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
  const [tasks, setTasks] = useState<Array<{ projectId: string; kind: TaskKind; rows: Array<Requirement | Bug> }>>([])
  const [versions, setVersions] = useState<Array<{ projectId: string; rows: ReleaseVersionWithBuilds[] }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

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
      setError((reason as Error).message || '读取数据失败')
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
        const waiting = daysSince(row.updatedAt)
        return {
          key: `${kind}-${row.id}`,
          projectId,
          projectName: projectNameById.get(projectId) ?? '未命名项目',
          kind,
          row,
          rank: rankOf(kind, row),
          blocked,
          waiting,
          waitingLabel: waiting === 0 ? '今天' : `${waiting} 天`,
        }
      })
    items.sort((a, b) => {
      if (a.blocked !== b.blocked) return a.blocked ? -1 : 1
      if (a.rank !== b.rank) return a.rank - b.rank
      if (a.waiting !== b.waiting) return b.waiting - a.waiting
      return (b.row.updatedAt ?? '').localeCompare(a.row.updatedAt ?? '')
    })
    return items.slice(0, 8)
  }, [scopedAll, versionById, projectNameById])

  const health = useMemo<ProjectHealth[]>(() => {
    return scopeProjects.map((project) => {
      const projectTasks = all.filter((item) => item.projectId === project.id)
      const requirements = projectTasks.filter((item) => item.kind === 'requirements')
      const bugs = projectTasks.filter((item) => item.kind === 'bugs')
      const doneRequirementsToday = requirements.filter(({ row }) => row.status === 'done' && isToday(row.updatedAt)).length
      const doneBugsToday = bugs.filter(({ row }) => row.status === 'verified' && isToday(row.updatedAt)).length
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
        ...projectTasks.map(({ row }) => row.updatedAt),
        ...projectVersions.map((version) => version.updatedAt),
      ].filter(Boolean) as string[]
      const lastChangeDays = stamps.length
        ? Math.min(...stamps.map((stamp) => daysSince(stamp)))
        : null
      return { project, requirementsDone, requirementsTotal, bugsDone, bugsTotal, doneRequirementsToday, doneBugsToday, version: latest, lastChangeDays }
    }).sort((a, b) => (b.lastChangeDays ?? 999) - (a.lastChangeDays ?? 999))
  }, [scopeProjects, all, versions, versionById])

  const staleCount = useMemo(
    () => scopedAll.filter(({ kind, row }) => !isClosed(kind, row) && daysSince(row.updatedAt) >= STALE_DAYS).length,
    [scopedAll],
  )
  const unassignedCount = useMemo(
    () => scopedAll.filter(({ kind, row }) => kind === 'requirements' && !isClosed(kind, row) && !row.versionId).length,
    [scopedAll],
  )
  const verifyOld = useMemo(
    () => scopedAll.filter(({ kind, row }) => isVerifying(kind, row) && daysSince(row.updatedAt) >= VERIFY_WARN_DAYS).length,
    [scopedAll],
  )

  const staleProject = health.find((item) => (item.lastChangeDays ?? 0) >= STALE_DAYS)
  const staleProjects = health.filter((item) => (item.lastChangeDays ?? 0) >= STALE_DAYS).length
  const headline = todos.length
    ? `今天，先处理这 ${todos.length} 件`
    : '今天没有待处理的事'
  const reason = [
    counts.blocked ? `${counts.blocked} 个 Bug 卡着发布` : '',
    counts.verify ? `${counts.verify} 条等你验收` : '',
    staleProject ? `${staleProject.project.name} 已经 ${staleProject.lastChangeDays} 天没动` : '',
  ].filter(Boolean).join(' · ')

  const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date())

  const firstProject = scopeProjects[0]
  const isLoading = Boolean(firstProject) && loading
  const hasRisks = Boolean(firstProject) && (counts.blocked + staleCount + staleProjects + unassignedCount + counts.verify > 0)
  const summary = isLoading
    ? '正在汇总各项目数据…'
    : firstProject
      ? reason || '没有需要优先处理的事项'
      : '新建项目后，这里会汇总需求、BUG 和版本进度'

  return (
    <div className="cockpit">
      <header className="calls-head cockpit-head-row">
        <div className="cockpit-head-text">
          <div className="cockpit-date">{dateLabel}</div>
          <h1>{isLoading && todos.length === 0 ? '正在汇总项目' : headline}</h1>
          <p className="cockpit-sub">{summary}</p>
        </div>
        <div className="calls-actions">
          <button type="button" className="set-btn" onClick={load} disabled={isLoading || !firstProject}><IconRefresh size={14} aria-hidden="true" />刷新</button>
        </div>
      </header>

      {/* 工具条：聚焦项目 chips + 虚线添加按钮（加项目进聚焦） */}
      <div className="calls-toolbar">
        <div className="cockpit-focus-chips" role="list" aria-label="当前聚焦的项目">
          {scopeProjects.map((project) => (
              <button
                type="button"
                className="cockpit-focus-chip"
                key={project.id}
                title="点击取消聚焦该项目"
                onClick={() => setFocusIds((current) => current.filter((id) => id !== project.id))}
              >
                <span className="p-icon" aria-hidden="true">
                  {isProjectIconUrl(project.icon)
                    ? <img src={project.icon} alt="" />
                    : (project.icon?.trim() || project.name.slice(0, 1) || '项')}
                </span>
                <span>{project.name}</span>
              </button>
            ))}
            <Dropdown
              align="left"
              width={230}
              maxHeight={320}
              triggerTitle="勾选要专注的项目，统计、待办与风险雷达只看这几个；不勾看全部"
              trigger={(
                <button type="button" className="cockpit-focus-add">
                  <IconPlus size={14} aria-hidden="true" />添加项目
                </button>
              )}
              items={[
                ...(focusIds.length > 0 ? [{
                  key: '__all__', label: '全部项目', checked: false,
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
      </div>

      {error && <div className="cockpit-error" role="alert">{error}</div>}

      <div className="cockpit-stats">
        {[
            { key: 'todo', label: '待我处理', value: counts.todo, hint: '收集箱 / 待评估 / 已排期', tone: 'blue', Icon: IconInbox },
            { key: 'doing', label: '进行中', value: counts.doing, hint: '修复中 / 开发中', tone: 'yellow', Icon: IconActivity },
            { key: 'verify', label: '待验证', value: counts.verify, hint: `${verifyOld} 条超过 ${VERIFY_WARN_DAYS} 天`, tone: 'green', Icon: IconCircleCheck },
            { key: 'blocked', label: '阻断发布', value: counts.blocked, hint: counts.blocked ? '有 Bug 未关，暂不建议发版' : '没有阻塞项', tone: counts.blocked ? 'red' : 'neutral', Icon: IconAlertTriangle },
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
            <h2 className="t">今日待办</h2>
            <div className="c">按「阻断 → 优先级 → 等待时长」排序</div>
          </div>
          {isLoading && todos.length === 0 ? (
            <div className="cockpit-empty-row" role="status">汇总中…</div>
          ) : todos.length === 0 ? (
            <Empty title="暂无待办" />
          ) : todos.map((item) => (
            <button
              type="button"
              className="cockpit-todo"
              key={item.key}
              onClick={() => onOpenTask(item.projectId, item.kind, item.row)}
            >
              <span className={`cockpit-pri r${Math.min(item.rank, 3)}`}>
                {item.kind === 'requirements'
                  ? ((item.row as Requirement).priority ?? 'P2')
                  : optionLabel(BUG_SEVERITY_OPTIONS, (item.row as Bug).severity ?? 'major')}
              </span>
              <span className="cockpit-todo-body">
                <span className="tt">{item.row.title}</span>
                <span className="meta">
                  <span className="pdot" />{item.projectName}
                  <span className="sep">·</span>{item.kind === 'bugs' ? 'BUG' : '需求'}
                  <span className="sep">·</span>{statusLabelOf(item.kind, item.row)}
                  {item.blocked && <span className="flag danger">阻断发布</span>}
                  {isVerifying(item.kind, item.row) && <span className="flag warn">等你验收</span>}
                  {!item.blocked && item.waiting >= STALE_DAYS && <span className="flag">{item.waiting} 天没动</span>}
                </span>
              </span>
              <span className="cockpit-todo-right">{item.waitingLabel}<IconChevronRight size={14} aria-hidden="true" /></span>
            </button>
          ))}
        </section>

        <section className="cockpit-card">
          <div className="cockpit-card-head">
            <h2 className="t">风险雷达</h2>
            {hasRisks && <div className="c">点开进入对应项目</div>}
          </div>
          {firstProject && hasRisks ? (
            <>
              <button type="button" className="cockpit-risk" onClick={() => onOpenProject(firstProject.id)}>
                <span className="ric danger"><IconAlertTriangle size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt"><b>{counts.blocked}</b> 条 Bug 阻断当前版本</span>
                  <span className="d">{counts.blocked ? '任一未关，对应版本不建议发布' : '没有阻塞项'}</span>
                </span>
              </button>
              <button type="button" className="cockpit-risk" onClick={() => onOpenTaskList(health[0]?.project.id ?? firstProject.id)}>
                <span className="ric warn"><IconClock size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt"><b>{staleCount + staleProjects}</b> 项超过 {STALE_DAYS} 天没动</span>
                  <span className="d">
                    {staleCount + staleProjects === 0
                      ? '暂无停滞条目'
                      : `${staleCount} 条任务 · ${staleProjects} 个项目${staleProject ? `（最久 ${staleProject.project.name}）` : ''}`}
                  </span>
                </span>
              </button>
              <button type="button" className="cockpit-risk" onClick={() => onOpenTaskList(health[0]?.project.id ?? firstProject.id)}>
                <span className="ric info"><IconTag size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt"><b>{unassignedCount}</b> 条需求没挂版本</span>
                  <span className="d">不会进入任何发版范围</span>
                </span>
              </button>
              <button type="button" className="cockpit-risk" onClick={() => onOpenTaskList(health[0]?.project.id ?? firstProject.id)}>
                <span className="ric warn"><IconLayersIntersect size={17} aria-hidden="true" /></span>
                <span className="body">
                  <span className="tt"><b>{counts.verify}</b> 条待验证堆积</span>
                  <span className="d">{verifyOld ? `${verifyOld} 条超过 ${VERIFY_WARN_DAYS} 天` : '都在正常范围内'}</span>
                </span>
              </button>
            </>
          ) : isLoading ? (
            <div className="cockpit-empty-row" role="status">汇总中…</div>
          ) : (
            <Empty title="暂无风险" />
          )}
        </section>
      </div>

      <section className="cockpit-card cockpit-health">
        <div className="cockpit-card-head">
          <h2 className="t">项目进度</h2>
          <div className="c">按「最久没改动」排序</div>
        </div>
        <div className="cockpit-hrow head">
          <span>项目</span><span>需求统计</span><span>BUG 统计</span><span>版本</span><span>最近改动</span>
        </div>
        {health.length === 0 ? (
          <Empty title="还没有项目" hint="点击左侧「项目」，新建一个项目" />
        ) : health.map((item) => (
          <button type="button" className="cockpit-hrow" key={item.project.id} onClick={() => onOpenProject(item.project.id)}>
            <span className="hname">
              <span className="h-icon">
                {isProjectIconUrl(item.project.icon)
                  ? <img src={item.project.icon} alt="" />
                  : ((item.project.icon?.trim() || item.project.name.slice(0, 1)) || '项')}
              </span>
              <span className="h-name">{item.project.name}</span>
            </span>
            <ProgressStat kind="requirements" completed={item.requirementsDone} total={item.requirementsTotal} today={item.doneRequirementsToday} />
            <ProgressStat kind="bugs" completed={item.bugsDone} total={item.bugsTotal} today={item.doneBugsToday} />
            <span className="ver">
              {item.version ? `v${item.version.version}` : '—'}
              <span className="st">{item.version ? VERSION_STATUS_LABELS[item.version.status] : '没有版本'}</span>
            </span>
            <span className={`stale${(item.lastChangeDays ?? 0) >= STALE_DAYS ? ' over' : ''}`}>
              {item.lastChangeDays == null ? '—' : item.lastChangeDays === 0 ? '今天' : `${item.lastChangeDays} 天前`}
            </span>
          </button>
        ))}
      </section>
    </div>
  )
}
