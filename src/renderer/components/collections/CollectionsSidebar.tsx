import { useCallback, useEffect, useState } from 'react'

/**
 * 收藏模块的第二栏：子板块切换（素材收藏 / 项目收藏）+ 素材标签筛选 + 素材库入口。
 * 素材数据本体由 CollectionsPanel 加载；这里只拉标签聚合计数，两次小查询互不干扰。
 */
export type CollectionsView = 'materials' | 'projects'

/** 素材增删改后广播，让侧栏标签计数与面板列表各自刷新 */
export const MATERIALS_CHANGED_EVENT = 'fb:materials-changed'
export const emitMaterialsChanged = () => window.dispatchEvent(new Event(MATERIALS_CHANGED_EVENT))

export function CollectionsSidebar({
  projectId,
  view,
  onView,
  tag,
  onTag,
}: {
  /** 当前项目 id；null = 没有选中项目 */
  projectId: string | null
  view: CollectionsView
  onView: (view: CollectionsView) => void
  /** 当前选中的标签筛选（null = 全部） */
  tag: string | null
  onTag: (tag: string | null) => void
}) {
  const [tags, setTags] = useState<Array<{ tag: string; count: number }>>([])
  const [library, setLibrary] = useState<{ root: string | null; exists: boolean }>({ root: null, exists: false })

  const reload = useCallback(() => {
    if (!projectId) { setTags([]); setLibrary({ root: null, exists: false }); return }
    window.desktopApi?.materials.tags(projectId).then(setTags).catch(() => undefined)
    window.desktopApi?.materials.libraryRoot(projectId).then(setLibrary).catch(() => undefined)
  }, [projectId])

  useEffect(() => {
    reload()
    window.addEventListener(MATERIALS_CHANGED_EVENT, reload)
    return () => window.removeEventListener(MATERIALS_CHANGED_EVENT, reload)
  }, [reload])

  return (
    <aside className="collections-rail">
      <h3>收藏</h3>
      <nav className="collections-nav" role="navigation" aria-label="收藏板块">
        <button
          type="button"
          className={`rail-nav-item${view === 'materials' ? ' active' : ''}`}
          onClick={() => onView('materials')}
        >
          <span className="collections-nav-glyph" aria-hidden="true">
            <svg width="15" height="14" viewBox="0 0 567.876 544" fill="currentColor">
              <path transform="translate(60.788 304.431)" d="M87.877 236.577L219.411 183.596C220.612 183.101 221.883 182.889 223.225 182.889C224.497 182.889 225.769 183.101 227.04 183.596L302.979 214.183C248.939 96.425 134.854 12.009 0 0L39.842 47.612C41.537 49.59 42.385 52.204 42.173 54.817L32.354 196.17C31.93 202.245 32.919 208.391 35.179 214.113C41.537 229.866 56.725 239.473 72.76 239.473C77.846 239.473 82.933 238.555 87.877 236.577Z" />
            </svg>
          </span>
          <span>素材收藏</span>
          {tags.length > 0 && <em className="collections-nav-count">{tags.reduce((sum, item) => sum + item.count, 0)}</em>}
        </button>
        <button
          type="button"
          className={`rail-nav-item${view === 'projects' ? ' active' : ''}`}
          onClick={() => onView('projects')}
        >
          <span className="collections-nav-glyph" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 567.876 544" fill="currentColor">
              <path d="M537.261 177.984L399.723 143.511C397.18 142.875 394.99 141.251 393.578 139.061L318.345 18.971C315.095 13.814 310.716 9.435 305.559 6.185C286.627 -5.683 261.62 0.039 249.752 18.971L174.379 139.131C172.966 141.321 170.776 142.946 168.233 143.582L30.695 178.055C24.761 179.538 19.251 182.364 14.518 186.32C-2.648 200.66 -4.908 226.232 9.432 243.397L33.167 271.795L63.26 274.479C205.673 287.195 331.272 375.92 391.034 506.111L404.386 535.145L419.22 541.079C424.871 543.339 431.017 544.328 437.163 543.904C459.486 542.35 476.298 523.065 474.815 500.742L465.066 359.319C464.854 356.706 465.702 354.162 467.397 352.114L558.383 243.397C562.339 238.735 565.094 233.154 566.648 227.221C572.087 205.393 558.948 183.423 537.261 177.984Z" />
            </svg>
          </span>
          <span>项目收藏</span>
        </button>
      </nav>

      {view === 'materials' && (
        <>
          <div className="rail-label">标签筛选</div>
          <div className="collections-tags" role="list" aria-label="素材标签">
            {tags.length === 0 && <div className="collections-tags-empty">还没有标签</div>}
            {tags.map(({ tag: name, count }) => (
              <button
                key={name}
                type="button"
                role="listitem"
                className={`collections-tag${tag === name ? ' active' : ''}`}
                onClick={() => onTag(tag === name ? null : name)}
                title="按标签筛选素材"
              >
                <span className="collections-tag-name">{name}</span>
                <em>{count}</em>
              </button>
            ))}
          </div>
        </>
      )}

      <div className="collections-rail-foot">
        {view === 'materials' && projectId && (
          <button
            type="button"
            className="collections-library"
            title={library.root ?? ''}
            onClick={() => { window.desktopApi?.materials.revealRoot(projectId) }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
            </svg>
            <span>打开素材库</span>
          </button>
        )}
      </div>
    </aside>
  )
}
