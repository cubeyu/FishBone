import { knowledgeMessages as t } from '../../messages/knowledge'
import type { ReactNode } from 'react'
import { collapseUpGlyph } from './icons'

/**
 * 知识库右侧导航卡片：Markdown 的「文档导航」与 DBML 的「表导航」共用一套壳。
 *
 * 统一的部分是容器（浅灰卡片）、头部（标题 + 计数胶囊 + 可选动作 + 右上角收起），
 * 以及列表的滚动行为；列表内容由调用方渲染，
 * 文档导航是层级标题，表导航是分组的「表名 + 字段数」。
 * 卡片里**不再放搜索框**：设计视图的查找统一走文档头的 ⌘F（跨全部表 / 接口，命中后直接跳过去），
 * 卡片内再放一个只过滤标题的搜索框会和它打架。
 */
export function KnowledgeOutline({
  title, count, ariaLabel, className = '', headAction, onCollapse, children,
}: {
  /** 卡片标题，同时作为收起按钮「隐藏…」的文案来源 */
  title: string
  /** 标题右侧的计数胶囊；不传就不渲染 */
  count?: number
  /** 无障碍名称；默认取 title */
  ariaLabel?: string
  /** 附加类名（如 dbml-outline 控制宽度与顶部间距） */
  className?: string
  /** 头部右侧的小动作（如接口导航的「折叠全部分组」），排在收起按钮之前 */
  headAction?: ReactNode
  /** 点右上角收起；不传就不显示收起按钮 */
  onCollapse?: () => void
  children: ReactNode
}) {
  return (
    <aside className={`kb-outline${className ? ` ${className}` : ''}`} aria-label={ariaLabel ?? title}>
      <div className="kb-outline-head">
        <span>{title}</span>
        {count !== undefined && <span className="kb-outline-count">{count}</span>}
        {headAction}
        {onCollapse && (
          <button
            type="button"
            className="kb-outline-collapse"
            title={t('hidePanel', { title: title })}
            aria-label={t('hidePanel', { title: title })}
            onClick={onCollapse}
          >
            {collapseUpGlyph}
          </button>
        )}
      </div>
      <nav className="kb-outline-list">{children}</nav>
    </aside>
  )
}
