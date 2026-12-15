import { settingsT as t } from '../messages/settings'
import { useLocale } from '../use-locale'
import { useMemo } from 'react'
import type { CallStats } from '../../shared/activity'
import { isProjectIconUrl, type Project } from '../../shared/models'
import { GroupedStatsTable, type GroupedColumn, type GroupedRow } from './common/GroupedStatsTable'
import { ACTION_LABELS, DOMAIN_LABELS } from './CallRecordStats.labels'

interface Props {
  stats: CallStats | null
  projects: Project[]
  /** 点项目行：打开该项目的调用明细抽屉 */
  onOpen?: (project: Project) => void
}

const formatDuration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)
const percent = (ok: number, total: number) => (total > 0 ? Math.round((ok / total) * 1000) / 10 : 0)

/**
 * 分析：按项目的调用统计，套用控制舱「项目进度」表的视觉（项目图标 + 行分隔 + 悬浮底色）。
 * 列：项目 | 领域组 | ‖ 分隔 ‖ | 动作组 | ‖ 分隔 ‖ | 汇总（调用/成功/失败/成功率/耗时）。
 * 分隔用 40px 空列：线画在列正中，两侧各 20px，内容列保持普通宽度不骑线。
 * 维度列取总量前 4 的项。
 */
export function CallRecordProjectStats({ stats, projects, onOpen }: Props) {
  // 项目名称保留用户原文，仅内置空态与列标签随语言刷新。
  const locale = useLocale()
  const view = useMemo(() => {
    if (!stats) return null
    const byId = new Map(projects.map((project) => [project.id, project]))
    const topOf = (rows: Array<{ domain?: string; action?: string; total: number }>, field: 'domain' | 'action') => {
      const totals = new Map<string, number>()
      for (const row of rows) {
        const name = row[field]
        if (!name) continue
        totals.set(name, (totals.get(name) ?? 0) + row.total)
      }
      return [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([name]) => name)
    }
    const domains = topOf(stats.byProjectDomain ?? [], 'domain')
    const actions = topOf(stats.byProjectAction ?? [], 'action')
    const countOf = (
      rows: Array<{ key: string; domain?: string; action?: string; total: number }>,
      projectKey: string,
      field: 'domain' | 'action',
      name: string,
    ) => rows.filter((row) => row.key === projectKey && row[field] === name).reduce((sum, row) => sum + row.total, 0)

    const rows = stats.byProject.map((row) => {
      const project = row.key ? byId.get(row.key) : undefined
      return {
        key: row.key || 'none',
        name: project?.name ?? (row.key ? t('deletedProject') : t('noLinkedProject')),
        project,
        rate: percent(row.ok, row.total),
        avg: row.total > 0 ? row.durationMs / row.total : 0,
        totals: row,
        domainCounts: domains.map((name) => countOf(stats.byProjectDomain ?? [], row.key, 'domain', name)),
        actionCounts: actions.map((name) => countOf(stats.byProjectAction ?? [], row.key, 'action', name)),
      }
    })
    return { domains, actions, rows }
  }, [stats, projects, locale])

  if (!view) return null
  const { domains, actions } = view

  /* 列模板：项目 | 领域列… | [分隔] | 动作列… | [分隔] | 调用 成功 失败 成功率 耗时。
     全列可排序：排序比较走行的 sortValues，表头与逻辑都在通用组件里 */
  const columns: GroupedColumn[] = [
    { key: 'name', label: t('project'), width: 'minmax(140px, 1.3fr)', align: 'left', sortable: true },
    ...domains.map((name): GroupedColumn => ({
      key: `domain:${name}`, label: DOMAIN_LABELS[name] ?? name, width: '52px',
      sortable: true, headTitle: t('domain'),
    })),
    ...actions.map((name): GroupedColumn => ({
      key: `action:${name}`, label: ACTION_LABELS[name] ?? name, width: '52px',
      sortable: true, headTitle: t('action'),
    })),
    { key: 'total', label: t('calls'), width: '56px', sortable: true },
    { key: 'ok', label: t('succeeded'), width: '52px', sortable: true },
    { key: 'failed', label: t('failed'), width: '52px', sortable: true },
    { key: 'rate', label: t('successRate'), width: '62px', sortable: true },
    { key: 'avg', label: t('averageDuration'), width: '70px', sortable: true },
  ]
  const separatorsBefore = [
    ...(actions.length > 0 ? [`action:${actions[0]}`] : []),
    'total',
  ]

  const tableRows: GroupedRow[] = view.rows.map((row) => {
    const project = row.key !== 'none' ? projects.find((item) => item.id === row.key) : undefined
    return {
      key: row.key,
      title: onOpen ? t('viewCallDetailsFor', { name: row.name }) : undefined,
      onClick: project && onOpen ? () => onOpen(project) : undefined,
      sortValues: {
        name: row.name,
        ...Object.fromEntries(domains.map((name, index) => [`domain:${name}`, row.domainCounts[index] ?? 0])),
        ...Object.fromEntries(actions.map((name, index) => [`action:${name}`, row.actionCounts[index] ?? 0])),
        total: row.totals.total,
        ok: row.totals.ok,
        failed: row.totals.failed,
        rate: row.rate,
        avg: row.avg,
      },
      cells: {
        name: (
          <span className="hname">
            <span className="h-icon">
              {row.project && isProjectIconUrl(row.project.icon)
                ? <img src={row.project.icon} alt="" />
                : ((row.project?.icon?.trim() || row.name.slice(0, 1)) || t('items'))}
            </span>
            <span className="h-name">{row.name}</span>
          </span>
        ),
        ...Object.fromEntries(domains.map((name, index) => [`domain:${name}`, row.domainCounts[index] || '—'])),
        ...Object.fromEntries(actions.map((name, index) => [`action:${name}`, row.actionCounts[index] || '—'])),
        total: row.totals.total,
        ok: row.totals.ok,
        failed: row.totals.failed || '—',
        rate: row.totals.total > 0 ? `${row.rate}%` : '—',
        avg: row.totals.total > 0 ? formatDuration(row.avg) : '—',
      },
      cellClass: {
        ...Object.fromEntries(domains.map((name, index) => [`domain:${name}`, row.domainCounts[index] === 0 ? 'is-zero' : ''])),
        ...Object.fromEntries(actions.map((name, index) => [`action:${name}`, row.actionCounts[index] === 0 ? 'is-zero' : ''])),
        total: 'strong',
        failed: row.totals.failed > 0 ? 'is-warn' : 'is-zero',
        rate: row.rate < 90 && row.totals.total > 0 ? 'is-warn' : '',
      },
    }
  })

  return (
    <GroupedStatsTable
      columns={columns}
      separatorsBefore={separatorsBefore}
      rows={tableRows}
      ariaLabel={t('callsByProject')}
      className="calls-project-card"
      emptyText={t('noCallRecordsMatchTheCurrentFilters')}
      defaultSort={{ key: 'total', dir: 'desc' }}
    />
  )
}
