import { taskT } from '../../messages/tasks'
import { deviceLabel, enumLabel, getLocale } from '../../i18n'
import type { Inspiration } from '../../../shared/models'
import { useEffect, useState } from 'react'
import { ComboBox, Select } from './Select'
import { useTableSort } from './Table'
import { DataTable, TableSearch, type DataTableColumn } from './DataTable'
import { RowMenu, type RowMenuItem } from './RowMenu'
import {
  TASK_PAGE_DEFAULT_SIZE,
  taskRankLabel,
  type TaskFilterOptions,
  type TaskPageRow,
} from '../../../shared/task-page'
import { REQUIREMENT_STATUS, BUG_STATUS } from '../tasks/TaskEditor'


/** 应用内的通用展示组件与格式化工具 */

export interface WorkRow {
  id: string
  projectId?: string
  title: string
  category?: string
  tags?: string[]
  /** 所属版本容器 id（为空即在未分配池） */
  versionId?: string
  /** 关联的具体发布记录（测试包 id） */
  buildId?: string
  /** 版本文本快照 */
  version?: string
  fixVersion?: string
  projectTypes?: string[]
  attachments?: Array<{ id: string; name: string; kind: string; size: number; path: string }>
  acceptance?: string
  reproRate?: string
  environment?: string
  reproSteps?: string
  expected?: string
  actual?: string
  closeReason?: string
  status?: string
  priority?: string
  severity?: string
  source?: string
  description?: string
  createTime?: string
  updateTime?: string
  channel?: string
  releaseAt?: string | null
}

export const day = (s?: string | null) => (s ? s.slice(0, 10) : '—')

/* ── 图标（线性，跟随文字颜色） ─────────────────── */
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const common = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
  }
  switch (name) {
    case 'house': return <svg {...common}><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h5v-6h4v6h5V9.5"/></svg>
    case 'compass': return <svg {...common}><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/></svg>
    case 'book': return <svg {...common}><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V4a1 1 0 0 0-1-1H6.5A2.5 2.5 0 0 0 4 5.5v14Z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/><path d="M9 7h7"/></svg>
    case 'check': return <svg {...common}><path d="M9 6h11"/><path d="M9 12h11"/><path d="M9 18h11"/><path d="m3 6 1.5 1.5L7 5"/><path d="m3 12 1.5 1.5L7 11"/><path d="m3 18 1.5 1.5L7 17"/></svg>
    case 'tag': return <svg {...common}><path d="M12 2H2v10l9.3 9.3a1 1 0 0 0 1.4 0l8.6-8.6a1 1 0 0 0 0-1.4L12 2Z"/><circle cx="7" cy="7" r="1.4"/></svg>
    case 'user': return <svg {...common}><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg>
    case 'chev': return <svg {...common}><path d="m6 9 6 6 6-6"/></svg>
    case 'panel': return <svg {...common}><rect x="3" y="4.5" width="18" height="15" rx="3"/><path d="M9.5 4.5v15"/></svg>
    case 'sliders': return <svg {...common}><path d="M4 7.5h16"/><circle cx="9" cy="7.5" r="2.1"/><path d="M4 16.5h16"/><circle cx="15" cy="16.5" r="2.1"/></svg>
    case 'database': return <svg {...common}><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6"/><path d="M5 12v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6"/></svg>
    case 'api': return <svg {...common}><path d="M8 4c-2 0-2 2-2 3s0 3-2 4c2 1 2 3 2 4s0 3 2 4"/><path d="M16 4c2 0 2 2 2 3s0 3 2 4c-2 1-2 3-2 4s0 3-2 4"/><path d="M13 5l-2 14"/></svg>
    case 'info': return <svg {...common}><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.8v.01"/></svg>
    case 'sun': return <svg {...common}><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"/></svg>
    case 'search': return <svg {...common}><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
    case 'plus': return <svg {...common}><path d="M12 5v14M5 12h14"/></svg>
    case 'refresh': return <svg {...common}><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v4h-4"/></svg>
    case 'dots': return <svg {...common} strokeWidth={2.6}><path d="M6 12h.01M12 12h.01M18 12h.01"/></svg>
    case 'folder': return <svg {...common}><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h7A1.5 1.5 0 0 1 19 10v7a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 3 17V7.5Z"/></svg>
    case 'mcp': return <svg {...common}>
      <circle cx="12" cy="12" r="3" />
      <rect x="3" y="3" width="5.2" height="5.2" rx="1.5" />
      <rect x="15.8" y="3" width="5.2" height="5.2" rx="1.5" />
      <rect x="3" y="15.8" width="5.2" height="5.2" rx="1.5" />
      <rect x="15.8" y="15.8" width="5.2" height="5.2" rx="1.5" />
      <path d="m9.9 9.9-1.9-1.9M14.1 9.9l1.9-1.9M9.9 14.1l-1.9 1.9M14.1 14.1l1.9 1.9" />
    </svg>
    case 'code': return <svg {...common}><path d="m8 6-5 6 5 6"/><path d="m16 6 5 6-5 6"/><path d="m13.5 4-3 16"/></svg>
    /* 面性 MCP 徽标（首页「调用」入口）：1024 视窗的面性图标，缩放到与线性图标一致的视觉大小，填充跟随文字颜色 */
    case 'mcp-hex': return (
      <svg width={size} height={size} viewBox="0 0 1024 1024" fill="currentColor">
        <g transform="translate(76.8 76.8) scale(0.85)">
          <path d="M482.88364 1015.04112l-385.35983-222.500188A67.063617 67.063617 0 0 1 64.055993 734.564179V289.563805a67.127609 67.127609 0 0 1 33.467817-57.976753L483.395576 8.766904 490.88264 5.11936a66.807649 66.807649 0 0 1 25.5968-5.055368 66.743657 66.743657 0 0 1 25.5968 5.055368h0.575928l7.423073 3.647544 385.295838 222.500188a67.063617 67.063617 0 0 1 33.531808 57.976753v445.000374a67.063617 67.063617 0 0 1-33.531808 57.976753l-385.295838 222.500188a66.935633 66.935633 0 0 1-33.467817 8.95888 66.935633 66.935633 0 0 1-33.723784-8.63892zM170.730659 312.536933v399.054118l345.556805 199.591051 345.556805-199.591051V312.600925l-345.556805-199.591051z m541.43632 373.009374l-64.567929-224.291964-66.871641 186.664667a68.151481 68.151481 0 0 1-64.823897 45.562305 68.215473 68.215473 0 0 1-64.887889-45.690289L384.911886 461.766279l-64.311961 223.972004a53.177353 53.177353 0 0 1-50.809649 37.307336 54.457193 54.457193 0 0 1-14.782152-2.111736 53.113361 53.113361 0 0 1-36.987377-64.375953l97.011874-337.301837 1.727784-5.43932a68.087489 68.087489 0 0 1 64.375953-44.090489 67.703537 67.703537 0 0 1 62.520185 40.058993v0.383952l2.047744 5.311336 70.391201 196.967379 73.014873-202.982627a67.703537 67.703537 0 0 1 62.456193-39.995001 67.447569 67.447569 0 0 1 66.231721 49.785777l96.947882 336.917885a52.793401 52.793401 0 0 1-4.607424 40.506937 52.985377 52.985377 0 0 1-31.996001 25.5968 52.281465 52.281465 0 0 1-14.782152 2.111736 53.561305 53.561305 0 0 1-51.129609-38.843144z" />
        </g>
      </svg>
    )
    case 'trash': return <svg {...common}><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7v12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7"/><path d="M10 11v5M14 11v5"/></svg>
    case 'pen': return <svg {...common}><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3Z"/><path d="m14.5 5.5 3 3"/></svg>
    case 'lock': return <svg {...common}><rect x="4" y="10" width="16" height="10" rx="2.4"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path d="M12 14v2.4"/></svg>
    case 'bulb': return <svg {...common}><path d="M12 3a6 6 0 0 0-3.6 10.8c.38.29.6.75.6 1.23V16h6v-.97c0-.48.22-.94.6-1.23A6 6 0 0 0 12 3Z"/><path d="M9.5 19h5"/><path d="M10.5 21.5h3"/></svg>
    default: return null
  }
}

export function Logo() {
  return <img src="./branding/fishbone-small.svg" width="30" height="30" alt="" />
}

/* ── 徽标（灰阶） ─────────────────────────────── */
export function badgeLevel(text?: string): '' | 'b-high' | 'b-mid' | 'b-ok' {
  if (!text) return ''
  if (/P0|高|严重|blocker|critical/.test(text)) return 'b-high'
  if (/已解决|已发布|已完成|done|resolved|verified|released/.test(text)) return 'b-ok'
  if (/P1|P2|中|处理中|测试中|in_progress|testing|major/.test(text)) return 'b-mid'
  if (/P3|低|minor/.test(text)) return ''
  return ''
}

export function Badge({ text }: { text?: string }) {
  if (!text) return null
  return <span className={`badge ${badgeLevel(text)}`}>{text}</span>
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="empty">
      <img className="empty-art" src="./branding/empty-state.png" alt="" draggable={false} />
      <p>{title}</p>
      {hint && <span>{hint}</span>}
    </div>
  )
}

/** 统一成 P0–P3 徽标：归一化与排序档位共用 shared/task-page.ts 的实现 */
const badgeText = (kind: 'requirements' | 'bugs', row: WorkRow): string =>
  taskRankLabel(kind, row as unknown as TaskPageRow)

/** 按语言缓存日期格式器，表格逐行绘制时复用，最多保留两种语言。 */
const dateFormatters = new Map<string, Intl.DateTimeFormat>()

/** 输入 ISO 时间，返回当前语言的日期；空值或非法时间显示占位符。 */
const cnDate = (iso?: string | null) => {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  /** 同一语言的每个单元格共享格式器，不重复初始化 Intl。 */
  const locale = getLocale()
  if (!dateFormatters.has(locale)) dateFormatters.set(locale, new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' }))
  return dateFormatters.get(locale)!.format(date)
}

/* 任务清单的排序键：与 shared/task-page.ts 的 TaskSortKey 对齐 */
type TaskSortKey = 'priority' | 'created' | 'updated'

/** 行菜单里的「复制」：剪贴板不可用（沙箱/无权限）时静默忽略 */
const copyText = (value?: string) => {
  if (value) navigator.clipboard?.writeText(value).catch(() => undefined)
}

/** 任务清单表格：标题(含描述与标签) / 状态 / 创建时间 / 更新时间 */
export function WorkList({
  projectId, rows, kind, onEdit, onDelete, inspirationCountOf, inspirationsOf, selectedId,
}: {
  projectId: string
  /** 父级的全量行：分页后不再从这里取数据，只作为「外部数据变了 → 重新取页」的信号 */
  rows: WorkRow[]
  kind: 'requirements' | 'bugs'
  owner?: string
  ownerInitial?: string
  onEdit?: (row: WorkRow) => void
  onDelete?: (row: WorkRow) => void
  /** 某需求已关联的灵感数量（行内徽标） */
  inspirationCountOf?: (requirementId: string) => number
  /** 某需求已关联的灵感列表（行菜单展示 + 预览） */
  inspirationsOf?: (requirementId: string) => Inspiration[]
  /** 当前打开抽屉的条目 id：对应行高亮，与版本列表的 is-active 一致 */
  selectedId?: string | null
}) {
  /** 排序：默认更新时间倒序；公共表头负责切换列与方向 */
  const [sort, toggleSort] = useTableSort<TaskSortKey>('updated')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [versionFilter, setVersionFilter] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [inspFilter, setInspFilter] = useState('')
  /** 分页：排序 / 筛选 / 分页都由数据层完成（见 shared/task-page.ts） */
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(TASK_PAGE_DEFAULT_SIZE)
  const [pageRows, setPageRows] = useState<TaskPageRow[]>([])
  const [total, setTotal] = useState(0)
  const [filters, setFilters] = useState<TaskFilterOptions>({ tags: [], versions: [], categories: [] })
  const [loading, setLoading] = useState(true)
  /** 行菜单点击灵感 / 查看灵感 → 只读预览弹窗（列表） */
  const [previewList, setPreviewList] = useState<Inspiration[] | null>(null)

  const hasFilter = Boolean(search.trim() || statusFilter || versionFilter || categoryFilter || tagFilter || inspFilter)
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const currentPage = Math.min(page, totalPages)

  /* 改筛选 / 改排序 / 改每页行数后回到第一页 */
  useEffect(() => {
    setPage(1)
  }, [search, statusFilter, versionFilter, categoryFilter, tagFilter, inspFilter, sort.key, sort.dir, pageSize])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void window.desktopApi.tasks.page(projectId, {
      kind,
      sortKey: sort.key,
      sortDir: sort.dir,
      limit: pageSize,
      offset: (page - 1) * pageSize,
      search: search.trim() || undefined,
      status: statusFilter || undefined,
      version: versionFilter || undefined,
      category: categoryFilter || undefined,
      tag: tagFilter || undefined,
      inspiration: inspFilter === 'linked' ? 'linked' : inspFilter === 'unlinked' ? 'unlinked' : '',
    }).then((result) => {
      if (cancelled) return
      setPageRows(result.rows)
      setTotal(result.total)
    }).catch(() => {
      if (cancelled) return
      setPageRows([])
      setTotal(0)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [projectId, kind, sort.key, sort.dir, page, pageSize, search, statusFilter, versionFilter, categoryFilter, tagFilter, inspFilter, rows])

  /* 筛选项只在数据变化（父级重载）时取一次，翻页 / 改排序不重复算 */
  useEffect(() => {
    let cancelled = false
    void window.desktopApi.tasks.filters(projectId, kind).then((next) => {
      if (!cancelled) setFilters(next)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [projectId, kind, rows])

  // 状态枚举 ↔ 中文标签（与 TaskEditor 枚举一致，前端为准）
  const statusPairs = kind === 'requirements' ? REQUIREMENT_STATUS : BUG_STATUS
  const statusLabelOf = (value?: string | null) =>
    enumLabel(value ?? '', statusPairs.find(([v]) => v === value)?.[1] ?? value ?? '')

  /**
   * 状态 → 颜色等级（shared/task-enums 的枚举是唯一来源）。
   *
   * 设计原则不是「每个状态一个颜色」，而是按「这件事要不要你动手」分三档：
   * - warn（琥珀）：待你处理——收集箱 / 待评估 / 待排期 / 进行中（需求），
   *   待修复 / 修复中（BUG）。时间线上这些都会变成已完成或废弃。
   * - verify（蓝）：等你确认——待验证。别人说做完了，等你验收，是第二优先的提醒。
   * - done（灰描边）：闭环——已完成 / 已验证 / 无法复现 / 不修复 / 已放弃。
   *   归档信息保持安静，不与待办抢注意力。
   */
  const statusToneOf = (value?: string | null): 'warn' | 'verify' | 'done' | '' => {
    const tones: Record<string, 'warn' | 'verify' | 'done'> = {
      inbox: 'warn', evaluating: 'warn', planned: 'warn', doing: 'warn',
      open: 'warn', in_progress: 'warn',
      verifying: 'verify', pending_verify: 'verify',
      done: 'done', dropped: 'done', verified: 'done', cannot_repro: 'done', wontfix: 'done',
    }
    return tones[value ?? ''] ?? ''
  }
  const statusOptions = [
    { value: '', label: taskT('all') },
    ...statusPairs.map(([value, label]) => ({ value, label: enumLabel(value, label) })),
  ]

  const sourceRows = pageRows as unknown as WorkRow[]

  /** 列定义同时驱动表头与行：加列 / 调列只改这一处，栅格位置仍由 styles.css 的 --table-cols 决定 */
  const columns: DataTableColumn<WorkRow, TaskSortKey>[] = [
    {
      className: 'task-col-title',
      label: taskT('title'),
      sortKey: 'priority',
      sortName: taskT('importance'),
      note: taskT('priorityHint'),
      render: (row) => (
        <>
          <Badge text={badgeText(kind, row)} />
          <div className="task-title-main">
            <div className="task-title-line">
              <span className="task-title" title={row.title}>{row.title}</span>
            </div>
            {row.description && (
              <div className="task-desc" title={row.description}>
                {row.description.replace(/[#*`>\-\[\]]/g, '').trim()}
              </div>
            )}
            <div className="task-chips">
              {(row.tags ?? []).map((tag) => (
                <span className="task-chip tag" key={tag}>#{tag}</span>
              ))}
              {row.version && <span className="task-chip tag" key="ver">#{row.version}</span>}
              {row.fixVersion && <span className="task-chip tag" key="fixver">#{row.fixVersion}</span>}
              {row.category && <span className="task-chip category">{row.category}</span>}
              {(row.projectTypes ?? []).slice(0, 3).map((type) => (
                <span className="task-chip" key={type}>{deviceLabel(type)}</span>
              ))}
              {row.attachments && row.attachments.length > 0 && (
                <span className="task-chip attach">📎 {row.attachments.length}</span>
              )}
              {(inspirationCountOf?.(row.id) ?? 0) > 0 && (
                <span className="task-chip attach" title={taskT('linkedCountLabel')}>{taskT('inspirationCount', { count: inspirationCountOf?.(row.id) ?? 0 })}</span>
              )}
            </div>
          </div>
        </>
      ),
    },
    {
      className: 'task-col-status',
      label: taskT('status'),
      render: (row) => {
        const tone = statusToneOf(row.status)
        return <span className={`task-status${tone ? ` status-${tone}` : ''}`}>{statusLabelOf(row.status)}</span>
      },
    },
    { className: 'task-col-created', label: taskT('createdAt'), sortKey: 'created', render: (row) => cnDate(row.createTime) },
    { className: 'task-col-access', label: taskT('updatedAt'), sortKey: 'updated', render: (row) => cnDate(row.updateTime ?? row.createTime) },
    {
      className: 'task-col-actions',
      label: '',
      render: (row) => {
        const linked = inspirationsOf?.(row.id) ?? []
        const items: RowMenuItem[] = []
        if (linked.length > 0) {
          items.push({ label: taskT('viewInspirations'), className: 'menu-item-ins', onSelect: () => setPreviewList(linked) })
        }
        items.push(
          { label: taskT('copyTitle'), separatorBefore: true, onSelect: () => copyText(row.title) },
          { label: taskT('copySource'), onSelect: () => copyText(row.source) },
          { label: taskT('copyId'), onSelect: () => copyText(row.id) },
        )
        if (onDelete) {
          items.push({
            label: taskT('delete'),
            confirmLabel: taskT('confirmDelete'),
            icon: <Icon name="trash" size={15} />,
            danger: true,
            separatorBefore: true,
            onSelect: () => onDelete(row),
          })
        }
        return <RowMenu items={items} />
      },
    },
  ]

  if (!loading && total === 0 && !hasFilter) {
    return kind === 'requirements'
      ? <Empty title={taskT('noRequirements')} hint={taskT('requirementsHint')} />
      : <Empty title={taskT('noBugs')} hint={taskT('bugsHint')} />
  }

  const goToPage = (next: number) => setPage(Math.min(Math.max(1, next), totalPages))

  return (
    <div className="task-list">
      <DataTable
        columns={columns}
        rows={sourceRows}
        rowKey={(row) => row.id}
        sort={sort}
        onToggleSort={toggleSort}
        onRowOpen={onEdit}
        rowClassName={(row) => (selectedId != null && row.id === selectedId ? 'is-active' : '')}
        endMarker
        toolbar={<>
          <TableSearch value={search} onChange={setSearch} placeholder={taskT('searchTitles')} />
          <Select value={statusFilter} options={statusOptions} onChange={setStatusFilter} align="left" clearable />
          <ComboBox value={versionFilter} options={filters.versions} onChange={setVersionFilter} freeText={false} placeholder={taskT('version')} menuWidth={140} clearable />
          <ComboBox value={categoryFilter} options={filters.categories} onChange={setCategoryFilter} freeText={false} placeholder={taskT('category')} menuWidth={140} clearable />
          <ComboBox value={tagFilter} options={filters.tags} onChange={setTagFilter} freeText={false} placeholder={taskT('tags')} menuWidth={140} clearable />
          {inspirationCountOf && (
            <Select
              value={inspFilter}
              options={[{ value: 'linked', label: taskT('hasInspiration') }, { value: 'unlinked', label: taskT('noInspiration') }]}
              onChange={setInspFilter}
              placeholder={taskT('linkedInspirations')}
              menuWidth={140}
              clearable
            />
          )}
          <button type="button" className="task-filter-clear" onClick={() => {
            setSearch(''); setStatusFilter(''); setVersionFilter(''); setCategoryFilter(''); setTagFilter(''); setInspFilter('')
          }}>{taskT('clearFilters')}</button>
        </>}
      />

      {!loading && total === 0 && hasFilter && (
        <Empty
          title={kind === 'requirements' ? taskT('noFilteredRequirements') : taskT('noFilteredBugs')}
          hint={taskT('adjustFilters')}
        />
      )}

      {total > 0 && (
        <div className="ver-pager">
          <span className="ver-pager-total">{taskT('totalItems', { count: total })}</span>
          <Select
            value={String(pageSize)}
            options={[30, 50, 100].map((size) => ({ value: String(size), label: taskT('perPage', { count: size }) }))}
            onChange={(value) => setPageSize(Number(value) || TASK_PAGE_DEFAULT_SIZE)}
            align="left"
            menuWidth={112}
            title={taskT('pageSize')}
          />
          {totalPages > 1 && (
            <>
              <span className="ver-pager-spacer" />
              <button type="button" className="ver-page-btn" disabled={currentPage <= 1} onClick={() => goToPage(currentPage - 1)}>{taskT('previousPage')}</button>
              <span className="ver-pager-page">{taskT('pageOf', { page: currentPage, total: totalPages })}</span>
              <button type="button" className="ver-page-btn" disabled={currentPage >= totalPages} onClick={() => goToPage(currentPage + 1)}>{taskT('nextPage')}</button>
            </>
          )}
        </div>
      )}

      {previewList && previewList.length > 0 && (
        <div className="ins-preview-mask" onClick={() => setPreviewList(null)}>
          <div className="ins-preview-modal" onClick={(event) => event.stopPropagation()}>
            <div className="ins-preview-head">
              <span>{taskT('inspirationPreview', { count: previewList.length })}</span>
              <button type="button" className="ins-preview-close" onClick={() => setPreviewList(null)}>×</button>
            </div>
            <div className="ins-preview-body">
              {previewList.map((ins) => (
                <div key={ins.id} className="ins-preview-item">
                  <div className="ins-preview-text">{ins.content || taskT('emptyInspiration')}</div>
                  {(ins.tags ?? []).length > 0 && (
                    <div className="ins-preview-tags">
                      {(ins.tags ?? []).map((tag) => <span key={tag} className="ins-chip">#{tag}</span>)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ── 两步确认的删除按钮（状态隔离在组件内，避免整页重渲染） ── */
/** 通用开关：受控组件，禁用态不可点 */
export function Switch({
  checked, onChange, disabled, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy,
}: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; 'aria-labelledby'?: string; 'aria-describedby'?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      className={`switch${checked ? ' on' : ''}`}
      onClick={() => { if (!disabled) onChange(!checked) }}
    >
      <span className="switch-knob" />
    </button>
  )
}

export function ConfirmDeleteButton({ resetKey, onConfirm }: { resetKey: string; onConfirm: () => void }) {
  const [arming, setArming] = useState(false)

  useEffect(() => { setArming(false) }, [resetKey])

  useEffect(() => {
    if (!arming) return
    const timer = window.setTimeout(() => setArming(false), 4000)
    return () => window.clearTimeout(timer)
  }, [arming])

  return (
    <button
      className={`btn-danger${arming ? ' arming' : ''}`}
      onClick={() => (arming ? onConfirm() : setArming(true))}
    >{arming ? taskT('confirmDelete') : taskT('deleteProject')}</button>
  )
}

