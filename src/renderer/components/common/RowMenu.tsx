import { taskT } from '../../messages/tasks'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover } from './Popover'
import { useArmedAction } from './useArmedAction'

/**
 * 行尾「⋯」菜单：需求/BUG 行、版本行、测试包行共用一份实现。
 *
 * - 面板走 Popover portal 挂到 body：行上有 `contain: layout paint`，行内绝对定位的菜单会被行盒裁掉，
 *   还会被后一行的绘制层盖住，所以不能渲染在行里
 * - 点菜单外部或按 Esc 关闭；关闭时一并清掉两步确认的中间态
 * - 带 confirmLabel 的项需要点两次：第一次只把文案换成确认文案，第二次才执行
 * - 菜单按钮与面板都拦下点击冒泡，避免点菜单时把她所在的行一起打开
 */

export interface RowMenuItem {
  label: ReactNode
  /** 两步确认的确认文案；不传即为一步执行 */
  confirmLabel?: ReactNode
  icon?: ReactNode
  /** 追加在 .menu-item 上的修饰类（如 menu-item-ins） */
  className?: string
  danger?: boolean
  disabled?: boolean
  /** 该项之前插一条分割线；作为第一项时不渲染，避免菜单顶部悬空一条线 */
  separatorBefore?: boolean
  onSelect: () => void
}

export function RowMenu({ items, title = taskT('moreActions') }: { items: RowMenuItem[]; title?: string }) {
  const [open, setOpen] = useState(false)
  const arm = useArmedAction(open)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const close = () => setOpen(false)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <div className="task-row-menu">
      <button
        ref={triggerRef}
        type="button"
        className="task-more"
        title={title}
        onClick={(event) => {
          event.stopPropagation()
          if (open) close()
          else setOpen(true)
        }}
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
        </svg>
      </button>
      <Popover
        open={open}
        anchor={triggerRef.current}
        align="right"
        minWidth={140}
        estimatedHeight={200}
        maxHeight={320}
        onOutsideClick={close}
      >
        <div className="dropdown-menu" onClick={(event) => event.stopPropagation()}>
          {items.map((item, index) => {
            const armed = arm.armedKey === String(index)
            const label = armed ? (item.confirmLabel ?? item.label) : item.label
            const className = ['menu-item', item.danger ? 'danger' : '', armed ? 'arming' : '', item.className ?? '']
              .filter(Boolean)
              .join(' ')
            return (
              <Fragment key={index}>
                {item.separatorBefore && index > 0 && <div className="menu-sep" />}
                <button
                  type="button"
                  className={className}
                  disabled={item.disabled}
                  onClick={() => {
                    if (item.disabled) return
                    /* 需要确认的项：第一次只进入确认态，第二次才真正执行 */
                    if (item.confirmLabel && !arm.confirm(String(index))) return
                    close()
                    item.onSelect()
                  }}
                >
                  {item.icon}
                  {label}
                </button>
              </Fragment>
            )
          })}
        </div>
      </Popover>
    </div>
  )
}
