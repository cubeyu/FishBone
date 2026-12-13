import { useCallback, useEffect, useState } from 'react'
import { Dropdown } from '../common/Dropdown'
import { chevronGlyph } from '../knowledge/icons'
import type { MaterialFolder } from '../../../shared/models'

/**
 * 收藏模块的第二栏（参考知识库第二栏布局）：
 * 素材收藏视图：文件夹列表 + 标签筛选；项目收藏视图：收藏的应用列表（规划中）。
 * 子板块切换收在底部切换器（上下箭头 + Popover 菜单，同知识库 Vault 切换）。
 */
export type CollectionsView = 'materials' | 'projects'

/** 素材/文件夹增删改后广播，让侧栏与面板各自刷新 */
export const MATERIALS_CHANGED_EVENT = 'fb:materials-changed'
export const emitMaterialsChanged = () => window.dispatchEvent(new Event(MATERIALS_CHANGED_EVENT))

const VIEW_LABEL: Record<CollectionsView, string> = { materials: '素材收藏', projects: '项目收藏' }

export function CollectionsSidebar({
  projectId,
  view,
  onView,
  folders,
  activeFolder,
  onFolder,
  allCount,
}: {
  /** 当前项目 id；null = 没有选中项目 */
  projectId: string | null
  view: CollectionsView
  onView: (view: CollectionsView) => void
  /** 文件夹列表（面板加载后下发，保证两栏同源） */
  folders: MaterialFolder[]
  /** 当前选中文件夹 id；null = 全部素材（含未分组） */
  activeFolder: string | null
  onFolder: (id: string | null) => void
  /** 全部素材数（「所有素材」项计数） */
  allCount: number
}) {
  const [tags, setTags] = useState<Array<{ tag: string; count: number }>>([])
  /* 内联新建文件夹：点 ＋ 变输入行，Enter 确认、Esc 取消 */
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState('')

  const reloadTags = useCallback(() => {
    if (!projectId) { setTags([]); return }
    window.desktopApi?.materials.tags(projectId).then(setTags).catch(() => undefined)
  }, [projectId])

  useEffect(() => {
    reloadTags()
    window.addEventListener(MATERIALS_CHANGED_EVENT, reloadTags)
    const onCreate = () => setCreating(true)
    window.addEventListener('fb:material-folder-create', onCreate)
    return () => {
      window.removeEventListener(MATERIALS_CHANGED_EVENT, reloadTags)
      window.removeEventListener('fb:material-folder-create', onCreate)
    }
  }, [reloadTags])

  const submitFolder = async () => {
    const name = draft.trim()
    setCreating(false)
    setDraft('')
    if (!name || !projectId) return
    await window.desktopApi?.materials.foldersCreate(projectId, name)
    emitMaterialsChanged()
  }

  /* 项目收藏计数占位：接入 App Store 后换成真实收藏数 */
  const projectsCount = view === 'projects' ? 0 : undefined

  return (
    <aside className="collections-rail">
      {view === 'materials' && (
        <>
          <h3>素材收藏</h3>

          <div className="rail-label collections-folders-label">
            文件夹
            <button type="button" className="collections-folder-add" onClick={() => setCreating(true)} title="新建文件夹">＋</button>
          </div>
          <nav className="collections-folders" role="navigation" aria-label="素材文件夹">
            <button
              type="button"
              className={`collections-folder${activeFolder === null ? ' active' : ''}`}
              onClick={() => onFolder(null)}
            >
              <span className="collections-folder-glyph" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                </svg>
              </span>
              <span>所有素材</span>
              <em>{allCount}</em>
            </button>
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                className={`collections-folder${activeFolder === folder.id ? ' active' : ''}`}
                onClick={() => onFolder(activeFolder === folder.id ? null : folder.id)}
                title={folder.name}
              >
                <span className="collections-folder-glyph" aria-hidden="true">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
                  </svg>
                </span>
                <span>{folder.name}</span>
                <em>{folder.count}</em>
              </button>
            ))}
            {creating && (
              <input
                autoFocus
                className="collections-folder-input"
                placeholder="文件夹名称，回车确认"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); void submitFolder() }
                  if (event.key === 'Escape') { setCreating(false); setDraft('') }
                }}
                onBlur={() => void submitFolder()}
              />
            )}
            {!creating && folders.length === 0 && <div className="collections-tags-empty">还没有文件夹</div>}
          </nav>

          <div className="rail-label">标签筛选</div>
          <div className="collections-tags" role="list" aria-label="素材标签">
            {tags.length === 0 && <div className="collections-tags-empty">还没有标签</div>}
            {tags.map(({ tag: name, count }) => (
              <button
                key={name}
                type="button"
                role="listitem"
                className="collections-tag"
                onClick={() => { window.dispatchEvent(new CustomEvent('fb:material-tag-pick', { detail: name })) }}
                title="按标签筛选素材"
              >
                <span className="collections-tag-name">#{name}</span>
                <em>{count}</em>
              </button>
            ))}
          </div>
        </>
      )}

      {view === 'projects' && (
        <>
          <h3>项目收藏</h3>
          <div className="collections-tags-empty">
            收藏关注的 App，接入 App Store 后这里列出收藏的应用与多国商店信息。
          </div>
        </>
      )}

      {/* 底部子板块切换器（样式同知识库 Vault 切换）：素材收藏 ⇄ 项目收藏 */}
      <div className="collections-view-bar">
        <Dropdown
          triggerClassName="collections-view-bar-inner"
          trigger={(
            <button type="button" className="kb-vault-switch" aria-label={`切换子板块，当前：${VIEW_LABEL[view]}`} title={`切换子板块：${VIEW_LABEL[view]}`}>
              <span className="kb-vault-switch-glyph">{chevronGlyph}</span>
              <span className="kb-vault-switch-name">{VIEW_LABEL[view]}</span>
            </button>
          )}
          width={230}
          items={[
            {
              key: 'materials',
              label: '素材收藏',
              count: allCount,
              checked: view === 'materials',
              onSelect: () => onView('materials'),
            },
            {
              key: 'projects',
              label: '项目收藏',
              count: projectsCount ?? 0,
              checked: view === 'projects',
              onSelect: () => onView('projects'),
            },
          ]}
        />
      </div>
    </aside>
  )
}
