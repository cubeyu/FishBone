import { taskT } from '../../messages/tasks'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { SortGlyph } from './SortGlyphs'

/** 排序方向：desc 降序 / asc 升序；null = 未启用（默认序） */
type SortDir = 'desc' | 'asc'
export interface SortState { key: string; dir: SortDir }

/** 一列的定义：普通列渲染单元格内容，分隔列只画竖线 */
export interface GroupedColumn {
  /** 稳定 key；参与排序时也是排序 key */
  key: string
  /** 表头文字（可排序时也作为排序按钮文案） */
  label: ReactNode
  /** grid 列宽（track sizing），如 'minmax(80px, 1fr)' 或 '52px' */
  width: string
  /** 单元格对齐：数字列默认 center（与参考表一致） */
  align?: 'left' | 'center' | 'right'
  /** 该列可排序：表头渲染成三态排序按钮（未启用 → 降 → 升 → 恢复默认） */
  sortable?: boolean
  /** 表头悬浮提示的前缀（如「领域 · 知识库」里的「领域」） */
  headTitle?: string
}

/** 一行：key + 每列单元格内容 + 可选的点击/标题 */
export interface GroupedRow {
  key: string
  /** colKey → 单元格；缺失的列渲染空 */
  cells: Record<string, ReactNode>
  /** 单元格类名：colKey → 附加 class（is-warn / is-zero / strong / is-add / is-del） */
  cellClass?: Record<string, string>
  /** 排序取值：colKey → 数值或字符串；缺失时该列不参与排序比较 */
  sortValues?: Record<string, number | string>
  title?: string
  onClick?: () => void
  /** 整行附加类名（如 is-error） */
  className?: string
}

interface Props {
  /** 有序列定义（不含分隔列——分隔按 separatorsBefore 自动插） */
  columns: GroupedColumn[]
  /** 分组边界：在这些 colKey 之前插分隔列 */
  separatorsBefore?: string[]
  rows: GroupedRow[]
  /** 表格 aria-label */
  ariaLabel: string
  /** 无数据时的提示 */
  emptyText?: string
  /** 默认排序（未点表头时）：colKey + 方向；省略则保持 rows 原序 */
  defaultSort?: SortState
  /** 容器附加类名 */
  className?: string
}

/** 三态排序表头：文字 + 箭头；激活不变色只出箭头，与版本列表 table-sort 同视觉。
 * 文字单独包一层：列宽不够时只把文字省略（title 里仍有完整提示），箭头永远完整显示 */
function SortableHead({ label, active, dir, onClick, title }: {
  label: ReactNode
  active: boolean
  dir: SortDir | null
  onClick: () => void
  title?: string
}) {
  const hint = dir === null ? taskT('sortDescending') : dir === 'desc' ? taskT('sortAscending') : taskT('sortReset')
  return (
    <button
      type="button"
      className={`calls-sort-head${active ? ' active' : ''}`}
      title={title ? `${title}：${hint}` : hint}
      aria-label={taskT('groupSortAria', { name: typeof label === 'string' ? label : '', state: dir === null ? taskT('sortInactive') : dir === 'desc' ? taskT('descending') : taskT('ascending') })}
      onClick={onClick}
    >
      <span className="calls-sort-label">{label}</span>
      <SortGlyph state={active ? dir : null} />
    </button>
  )
}

/**
 * 分组统计表（通用）：表头 + 行都是 grid，组间用「空列 + 居中竖线」分隔，
 * 竖线贯穿整行高度。可排序列点表头循环 降 → 升 → 恢复默认。
 * 调用记录的「按项目统计」与代码页签的「仓库分析」共用——同一套行高、
 * 字号、色调、分割线与排序表头。
 */
export function GroupedStatsTable({
  columns, separatorsBefore = [], rows, ariaLabel, emptyText, defaultSort, className = '',
}: Props) {
  const [sort, setSort] = useState<SortState | null>(null)
  const toggleSort = (key: string) =>
    setSort((prev) => (prev?.key === key ? (prev.dir === 'desc' ? { key, dir: 'asc' } : null) : { key, dir: 'desc' }))

  /* 排序：点了表头按表头（降/升），否则按 defaultSort（一般也是降序） */
  const sortedRows = (() => {
    const active = sort ?? defaultSort
    if (!active) return rows
    const factor = active.dir === 'desc' ? -1 : 1
    return [...rows].sort((a, b) => {
      const va = a.sortValues?.[active.key]
      const vb = b.sortValues?.[active.key]
      if (va === undefined || vb === undefined) return 0
      if (typeof va === 'string' || typeof vb === 'string') return factor * String(va).localeCompare(String(vb))
      return factor * (va - vb)
    })
  })()

  /* 展开 grid 轨道：普通列用各自 width，分隔列固定 36px */
  const tracks: string[] = []
  const layout: Array<{ kind: 'col'; col: GroupedColumn } | { kind: 'sep' }> = []
  for (const col of columns) {
    if (separatorsBefore.includes(col.key)) {
      tracks.push('36px')
      layout.push({ kind: 'sep' })
    }
    tracks.push(col.width)
    layout.push({ kind: 'col', col })
  }
  const gridStyle = { gridTemplateColumns: tracks.join(' ') } as CSSProperties

  const alignOf = (col: GroupedColumn) => col.align ?? 'center'

  return (
    <section className={`grouped-stats ${className}`.trim()} role="table" aria-label={ariaLabel}>
      <div className="grouped-stats-grid is-head" style={gridStyle} role="row">
        {layout.map((item, index) => (
          item.kind === 'sep'
            ? <span className="col-sep" aria-hidden="true" key={`sep-${index}`} />
            : (
              <span
                className={`grouped-cell is-${alignOf(item.col)}`}
                role="columnheader"
                key={item.col.key}
              >
                {item.col.sortable
                  ? <SortableHead
                      label={item.col.label}
                      active={sort?.key === item.col.key}
                      dir={sort?.key === item.col.key ? sort.dir : null}
                      onClick={() => toggleSort(item.col.key)}
                      title={item.col.headTitle}
                    />
                  : item.col.label}
              </span>
            )
        ))}
      </div>
      {sortedRows.length === 0 && emptyText ? (
        <div className="cockpit-empty-row" role="status">{emptyText}</div>
      ) : sortedRows.map((row) => {
        const Tag = row.onClick ? 'button' : 'div'
        return (
          <Tag
            type={row.onClick ? 'button' : undefined}
            className={`grouped-stats-grid${row.className ? ` ${row.className}` : ''}`}
            style={gridStyle}
            role="row"
            key={row.key}
            title={row.title}
            onClick={row.onClick}
          >
            {layout.map((item, index) => (
              item.kind === 'sep'
                ? <span className="col-sep" aria-hidden="true" key={`sep-${index}`} />
                : (
                  <span
                    className={`grouped-cell is-${alignOf(item.col)}${row.cellClass?.[item.col.key] ? ` ${row.cellClass[item.col.key]}` : ''}`}
                    role="cell"
                    key={item.col.key}
                  >
                    {row.cells[item.col.key]}
                  </span>
                )
            ))}
          </Tag>
        )
      })}
    </section>
  )
}
