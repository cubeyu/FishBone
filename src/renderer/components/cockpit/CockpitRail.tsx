import { t } from '../../messages/dashboard'
import { Icon } from '../common/ui'

/** 首页第二栏宽度：只有一列视图，固定窄栏，不参与拖动 */
export const COCKPIT_RAIL_WIDTH = 120

/**
 * 首页（控制舱）的视图清单：「待办」= 控制舱，「调用」= MCP 调用记录（从设置挪过来，首页直接看）。
 * 新增视图时往这里追加，图标、激活态与布局都会自动跟随。
 */
export const COCKPIT_VIEWS = [
  { id: 'todos', get label() { return t('todos') }, icon: 'check' },
  { id: 'calls', get label() { return t('calls') }, icon: 'mcp-hex' },
  { id: 'code', get label() { return t('code') }, icon: 'code' },
] as const

export type CockpitViewId = (typeof COCKPIT_VIEWS)[number]['id']

interface Props {
  /** 当前选中的首页视图 */
  view: CockpitViewId
  onSelectView: (view: CockpitViewId) => void
}

/** 首页第二栏：只有视图清单，底色与内边距沿用项目栏 */
export function CockpitRail({ view, onSelectView }: Props) {
  return (
    <aside className="project-rail">
      <nav className="rail-nav" aria-label={t('homeViews')}>
        {COCKPIT_VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`rail-nav-item${view === item.id ? ' active' : ''}`}
            aria-current={view === item.id ? 'page' : undefined}
            onClick={() => onSelectView(item.id)}
          >
            <Icon name={item.icon} size={16} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </aside>
  )
}
