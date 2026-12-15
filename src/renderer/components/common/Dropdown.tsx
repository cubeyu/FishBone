import { taskT } from '../../messages/tasks'
import { Fragment, cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode, type MutableRefObject } from 'react'
import { Popover } from './Popover'
import { useArmedAction } from './useArmedAction'

export interface DropdownItem {
  key: string
  label: ReactNode
  count?: number
  icon?: ReactNode
  /** 危险操作（红色） */
  danger?: boolean
  /** 隐藏不渲染 */
  hidden?: boolean
  /** 点击后保持菜单打开（用于两段确认） */
  keepOpen?: boolean
  /** 该项前渲染分割线（删除类危险操作） */
  dividerBefore?: boolean
  /** 该项前渲染分组小标题（如「MCP 访问限制」） */
  sectionLabel?: string
  /** 该项下方的一行说明文字（权限继承等） */
  note?: string
  /** 两步确认：第一次点击只把文案换成它，第二次才执行 */
  confirmLabel?: ReactNode
  /** 追加在 .menu-item 上的修饰类 */
  className?: string
  /** 悬停提示（完整路径等） */
  title?: string
  disabled?: boolean
  /** 已选中（多选菜单高亮当前勾选项） */
  checked?: boolean
  onSelect(): void
}

/** 字符串 / 数字标签可直接单行省略；ReactNode（带勾选、名称 + 徽标）由调用方自己控制排版 */
function isPlainLabel(label: ReactNode): boolean {
  return typeof label === 'string' || typeof label === 'number'
}

interface DropdownProps {
  /** 触发按钮内容 */
  trigger: ReactNode
  /** 触发按钮 title */
  triggerTitle?: string
  triggerClassName?: string
  items: Array<DropdownItem | null>
  open?: boolean
  onOpenChange?(open: boolean): void
  /** 外部命令柄（可选） */
  anchorRef?: MutableRefObject<HTMLSpanElement | null>
  /** 菜单宽度；'anchor' = 与触发按钮同宽 */
  width?: number | 'anchor'
  maxHeight?: number
  /** 弹层对齐：left = 左缘贴触发按钮（默认）；right = 右缘贴按钮（靠右侧时防溢出） */
  align?: 'left' | 'right'
  /** 追加在弹层 .dropdown-menu 上的类（保留旧菜单的专属外观时用） */
  menuClassName?: string
}

/** 统一封装的下拉菜单：任意 trigger + 条件菜单项（内部基于 Popover 浮层，不受 overflow 裁剪） */
export function Dropdown({
  trigger, triggerTitle, triggerClassName, items,
  open: controlledOpen, onOpenChange,
  anchorRef, width = 150, maxHeight = 220, align = 'left', menuClassName,
}: DropdownProps) {
  const innerRef = useRef<HTMLSpanElement>(null)
  const ref = anchorRef ?? innerRef
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const arm = useArmedAction(open)
  const setOpen = (v: boolean) => {
    setInternalOpen(v)
    onOpenChange?.(v)
  }
  const visible = items.filter((item): item is DropdownItem => Boolean(item) && !item!.hidden)

  /* Esc 关闭：与 RowMenu / ContextMenu 行为一致；全局处理放在这里，各调用方不用再各写一份 */
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation()
    setOpen(!open)
  }

  const triggerElement = isValidElement(trigger)
    ? cloneElement(trigger as React.ReactElement<{ onClick?: (e: React.MouseEvent) => void }>, {
        onClick: (e: React.MouseEvent) => {
          e.stopPropagation()
          toggle(e)
        },
      })
    : trigger

  return (
    <span ref={ref} className={triggerClassName} title={triggerTitle}>
      {triggerElement}
      <Popover
        open={open}
        align={align}
        anchor={ref.current}
        width={typeof width === 'number' ? width : undefined}
        maxHeight={maxHeight}
        onOutsideClick={() => setOpen(false)}
      >
        <div className={`dropdown-menu${menuClassName ? ` ${menuClassName}` : ''}`} onClick={(e) => e.stopPropagation()}>
          {visible.map((item) => {
            const armed = item.confirmLabel !== undefined && arm.armedKey === item.key
            return (
              <Fragment key={item.key}>
                {item.dividerBefore && <div className="menu-divider" />}
                {item.sectionLabel && <div className="menu-section-label">{item.sectionLabel}</div>}
                <button
                  type="button"
                  className={[
                    'menu-item',
                    item.danger ? 'danger' : '',
                    armed ? 'arming' : '',
                    item.checked ? 'checked' : '',
                    item.className ?? '',
                  ].filter(Boolean).join(' ')}
                  disabled={item.disabled}
                  title={item.title}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (item.disabled) return
                    /* 两步确认：第一次只进入确认态，第二次才执行 */
                    if (item.confirmLabel !== undefined && !arm.confirm(item.key)) return
                    if (!item.keepOpen) setOpen(false)
                    item.onSelect()
                  }}
                >
                  {item.icon}
                  {isPlainLabel(item.label) ? (
                    /* 纯文本标签统一单行 + 省略号：菜单项固定 30px 高，换行会溢出到下一行并被裁掉 */
                    <span className="dropdown-item-label">{armed ? item.confirmLabel : item.label}</span>
                  ) : (armed ? item.confirmLabel : item.label)}
                  {item.count !== undefined && <span className="dropdown-item-count">{item.count}</span>}
                </button>
                {item.note && <div className="menu-note">{item.note}</div>}
              </Fragment>
            )
          })}
          {visible.length === 0 && <div className="menu-empty">{taskT('noOptions')}</div>}
        </div>
      </Popover>
    </span>
  )
}
