import { taskT } from '../../messages/tasks'
import { useDrawerTab } from './DrawerTabContext'

/** 顶栏抽屉标签（任务/版本/灵感共用）：靠抽屉左缘定位，右侧 ✕ 关闭 */
export function TopbarDrawerTab({ variant = 'plain' }: { variant?: 'plain' | 'chip' }) {
  const context = useDrawerTab()
  const tab = context?.tab
  if (!tab) return null

  return (
    <div className="topbar-task-wrap" style={{ left: `calc(100% - ${context?.width ?? 0}px - var(--task-drawer-gap, 5px))`, maxWidth: `calc(${context?.width ?? 0}px - 16px)` }}>
      <span className="topbar-divider topbar-task-divider" aria-hidden="true" />
      <div className="topbar-task" title={tab.kind ? `${tab.kind} · ${tab.label}` : tab.label}>
        {variant === 'chip' && tab.kind && <span className="topbar-task-kind">{tab.kind}</span>}
        <span className="topbar-task-title">{tab.label}</span>
        <button type="button" className="topbar-task-close" title={taskT('closeDetails')} onClick={tab.close}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </div>
  )
}
