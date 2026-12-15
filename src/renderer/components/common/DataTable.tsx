import { taskT } from '../../messages/tasks'
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { TableHead, type SortState, type TableColumn } from './Table'

/**
 * 应用内公共表格：一次渲染「筛选栏 + 表头 + 行 + 到底了」。
 *
 * 分工：
 * - 本组件只负责结构与一致性（列栅格、行点击与键盘、a11y），**不持有排序状态、也不排序行**
 * - 排序状态由调用方传入（sort / onToggleSort）；行由调用方排好、切好页再传进来，
 *   这样将来把排序与分页下推到数据层时，表格本身不用改
 * - 列宽仍由 CSS 的 `--table-cols` 决定：这里只透传 className / style，不把栅格搬进 JS
 *
 * 列定义同时驱动表头与行单元格，避免「表头类名」和「行里手写的单元格」两处各写一份。
 */

export interface DataTableColumn<R, K extends string = string> extends TableColumn<K> {
  /** 行单元格根节点类名，必须与表头列类一致；同时用作 React key（表内唯一） */
  className: string
  /** 只返回单元格内容，外层 div 由 DataTable 加 className */
  render: (row: R) => ReactNode
  /** 单元格 title（如设备类型、渠道原值） */
  cellTitle?: (row: R) => string | undefined
  /** 单元格 aria-label（纯图标内容需要） */
  cellAriaLabel?: (row: R) => string | undefined
  /** 纯占位列：不进无障碍树 */
  ariaHidden?: boolean
}

export interface DataTableProps<R, K extends string = string> {
  columns: DataTableColumn<R, K>[]
  rows: R[]
  rowKey: (row: R) => string
  /** 表头排序状态：只用于渲染箭头，排序动作由 onToggleSort 交给调用方 */
  sort: SortState<K>
  onToggleSort: (key: K) => void
  /** 筛选栏内容；外层 .task-filters 由组件提供 */
  toolbar?: ReactNode
  /** 行点击 / Enter：传了才加 role="button" 与 tabIndex */
  onRowOpen?: (row: R) => void
  /** 行修饰类（选中 / 拖拽中 / 插入位置） */
  rowClassName?: (row: R) => string
  /** 追加到行上的属性（拖拽事件、aria-pressed、title） */
  rowProps?: (row: R) => HTMLAttributes<HTMLDivElement>
  /** 表格修饰类（如 ver-table）；基类 task-table 由组件提供 */
  className?: string
  style?: CSSProperties
  listRef?: Ref<HTMLDivElement>
  /** 列表底部「已经到底了」 */
  endMarker?: boolean
}

export function DataTable<R, K extends string = string>({
  columns, rows, rowKey, sort, onToggleSort, toolbar, onRowOpen,
  rowClassName, rowProps, className, style, listRef, endMarker,
}: DataTableProps<R, K>) {
  return (
    <div className={`task-table${className ? ` ${className}` : ''}`} style={style} ref={listRef}>
      {toolbar && <div className="task-filters">{toolbar}</div>}
      <TableHead columns={columns} sort={sort} onToggleSort={onToggleSort} />
      {rows.map((row) => {
        const extraClass = rowClassName?.(row)
        return (
          <div
            key={rowKey(row)}
            className={`task-row${extraClass ? ` ${extraClass}` : ''}`}
            role={onRowOpen ? 'button' : undefined}
            tabIndex={onRowOpen ? 0 : undefined}
            onClick={onRowOpen ? () => onRowOpen(row) : undefined}
            onKeyDown={onRowOpen ? (event) => { if (event.key === 'Enter') onRowOpen(row) } : undefined}
            {...rowProps?.(row)}
          >
            {columns.map((column) => (
              <div
                key={column.className}
                className={column.className}
                title={column.cellTitle?.(row)}
                aria-label={column.cellAriaLabel?.(row)}
                aria-hidden={column.ariaHidden || undefined}
              >
                {column.render(row)}
              </div>
            ))}
          </div>
        )
      })}
      {endMarker && rows.length > 0 && <div className="task-end"><i /><span>{taskT('listEnd')}</span><i /></div>}
    </div>
  )
}

/** 表格搜索框：筛选栏最左侧，带清空按钮 */
export function TableSearch({ value, onChange, placeholder }: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <div className="task-search">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
      </svg>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
      {value && (
        <button type="button" className="task-search-clear" title={taskT('clear')} onClick={() => onChange('')}>×</button>
      )}
    </div>
  )
}
