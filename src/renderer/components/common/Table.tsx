import { taskT } from '../../messages/tasks'
import { useState } from 'react'
import { SortGlyph } from './SortGlyphs'

/**
 * 应用内表格的公共表头：
 * - 表头的字色 / 字号 / 字重只在这里定义，所有表格共用一套
 * - 排序状态（列 + 方向）与箭头、tooltip、无障碍文案统一
 * - 列宽由各表格通过 CSS 变量 --table-cols 声明，行与表头共用同一份栅格
 */

export type SortDir = 'desc' | 'asc'

export interface SortState<K extends string = string> {
  key: K
  dir: SortDir
}

/** 表头列：className 复用行的列类（栅格 / 响应式隐藏）；不传 sortKey 即纯文字列，label 留空即占位列 */
export interface TableColumn<K extends string = string> {
  className?: string
  label: string
  sortKey?: K
  /** tooltip 与无障碍文案里的排序含义，默认取 label（如「标题」列按「重要程度」排序） */
  sortName?: string
  /** tooltip 的补充说明，如「P0 最优先」 */
  note?: string
}

/** 时间戳（毫秒）：空值 / 非法值按 0 处理，排序时不会出现 NaN */
export function timeValue(iso?: string | null): number {
  if (!iso) return 0
  const time = new Date(iso).getTime()
  return Number.isNaN(time) ? 0 : time
}

/** 排序状态：默认列 + 默认方向；点同一列切换升降序，换列时回到降序 */
export function useTableSort<K extends string>(defaultKey: K, defaultDir: SortDir = 'desc') {
  const [sort, setSort] = useState<SortState<K>>({ key: defaultKey, dir: defaultDir })
  const toggleSort = (key: K) =>
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }))
  /* 第三个返回值给需要「程序化切回某列」的场景（如版本列表拖拽后切回手动顺序） */
  return [sort, toggleSort, setSort] as const
}

/** 表头排序图标：未选择 / 升序 / 降序 三态（矢量稿与配色见 SortGlyphs，仅表头内部使用） */
function SortArrow({ dir }: { dir: SortDir | null }) {
  return <SortGlyph state={dir} />
}

/** 表头：列配置 + 排序状态；排序状态只由箭头表达，不改变字色 / 字号 / 字重 */
export function TableHead<K extends string>({ columns, sort, onToggleSort }: {
  columns: TableColumn<K>[]
  sort: SortState<K>
  onToggleSort: (key: K) => void
}) {
  return (
    <div className="table-head">
      {columns.map((column, index) => {
        const { sortKey } = column
        if (!sortKey) {
          return <span key={column.label || index} className={column.className}>{column.label}</span>
        }
        const active = sort.key === sortKey
        const name = column.sortName ?? column.label
        const state = active ? (sort.dir === 'desc' ? taskT('descending') : taskT('ascending')) : taskT('sortInactive')
        const hint = active ? taskT('sortSwitch', { direction: sort.dir === 'desc' ? taskT('ascending') : taskT('descending') }) : taskT('sortDescending')
        return (
          <button
            key={column.label || index}
            type="button"
            className={`${column.className ? `${column.className} ` : ''}table-sort${active ? ' active' : ''}`}
            onClick={() => onToggleSort(sortKey)}
            title={`${name}：${column.note ? `${column.note}，` : ''}${hint}`}
            aria-label={taskT('sortAria', { name, state, hint })}
          >
            {column.label}
            <SortArrow dir={active ? sort.dir : null} />
          </button>
        )
      })}
    </div>
  )
}
