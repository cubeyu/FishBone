import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Dropdown } from '../common/Dropdown'
import { chevronGlyph } from '../knowledge/icons'
import type { Material, MaterialFolder } from '../../../shared/models'

/**
 * 收藏模块的第二栏（参考云盘「文件列表」树视图）：
 * 顶部工具条：列表切换 ⌃⌄ ｜ 搜索 ｜ ＋（菜单：新建文件夹 / 上传文件 / 上传文件夹）
 * 树节点：根级「所有素材」+ 文件夹树（嵌套，展开/收起），底部子板块切换器。
 */
export type CollectionsView = 'materials' | 'projects'

/** 素材/文件夹增删改后广播，让侧栏与面板各自刷新 */
export const MATERIALS_CHANGED_EVENT = 'fb:materials-changed'
export const emitMaterialsChanged = () => window.dispatchEvent(new Event(MATERIALS_CHANGED_EVENT))

const VIEW_LABEL: Record<CollectionsView, string> = { materials: '素材收藏', projects: '项目收藏' }

/** 树节点事件：面板据此切换选中文件夹 / 触发上传 */
export const MATERIAL_TREE_EVENT = 'fb:material-tree-action'

const FolderGlyph = ({ open = false }: { open?: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24"
    fill={open ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
  </svg>
)

export function CollectionsSidebar({
  projectId,
  view,
  onView,
  folders,
  materials,
  activeFolder,
  onFolder,
}: {
  projectId: string | null
  view: CollectionsView
  onView: (view: CollectionsView) => void
  /** 文件夹列表（面板加载后下发，保证两栏同源） */
  folders: MaterialFolder[]
  /** 全部素材（算每夹计数与搜索匹配） */
  materials: Material[]
  /** 当前选中文件夹 id；null = 全部素材（含未分组） */
  activeFolder: string | null
  onFolder: (id: string | null) => void
}) {
  /* 树展开状态（内存态，默认全收起只显根级） */
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  /* 内联新建文件夹：挂在哪个父节点下（null = 根级） */
  const [creatingIn, setCreatingIn] = useState<string | null | undefined>(undefined)
  const [draft, setDraft] = useState('')
  const draftRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (creatingIn !== undefined) draftRef.current?.focus()
  }, [creatingIn])

  const reloadTags = useCallback(() => {
    /* 计数与封面由面板下发（folders / materials props），这里无需自拉 */
  }, [])

  useEffect(() => {
    const onCreate = () => { setSearchOpen(false); setCreatingIn(null) }
    window.addEventListener('fb:material-folder-create', onCreate)
    return () => window.removeEventListener('fb:material-folder-create', onCreate)
  }, [])

  const submitFolder = async (parentId: string | null) => {
    const name = draft.trim()
    setCreatingIn(undefined)
    setDraft('')
    if (!name || !projectId) return
    const created = await window.desktopApi?.materials.foldersCreate(projectId, name, parentId)
    if (created?.id) {
      /* 新建后展开父级并选中 */
      if (parentId) setExpanded((prev) => new Set(prev).add(parentId))
      onFolder(created.id)
    }
    emitMaterialsChanged()
  }

  /** 每夹直接素材数（不含子夹） */
  const countOf = useCallback((id: string) => materials.filter((m) => m.folderId === id).length, [materials])

  /** 搜索匹配的文件夹集合（含命中名或命中其下素材名的夹，及它们的祖先链） */
  const matchedIds = useMemo(() => {
    const kw = query.trim().toLowerCase()
    if (!kw) return null
    const direct = new Set(
      folders
        .filter((f) => f.name.toLowerCase().includes(kw) || materials.some((m) => m.folderId === f.id && m.name.toLowerCase().includes(kw)))
        .map((f) => f.id),
    )
    /* 把命中节点的祖先也纳入显示 */
    const byId = new Map(folders.map((f) => [f.id, f]))
    for (const id of [...direct]) {
      let cur = byId.get(id)?.parentId ?? null
      while (cur) { direct.add(cur); cur = byId.get(cur)?.parentId ?? null }
    }
    return direct
  }, [query, folders, materials])

  const childrenOf = useCallback((parentId: string | null) => {
    let list = folders.filter((f) => (f.parentId ?? null) === parentId)
    if (matchedIds) list = list.filter((f) => matchedIds.has(f.id))
    return list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
  }, [folders, matchedIds])

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  /** 递归渲染文件夹树 */
  const renderNode = (folder: MaterialFolder, depth: number): React.ReactNode => {
    const children = childrenOf(folder.id)
    const isOpen = expanded.has(folder.id) || Boolean(matchedIds)
    const count = countOf(folder.id)
    return (
      <div key={folder.id}>
        <div
          className={`mat-tree-row${activeFolder === folder.id ? ' active' : ''}`}
          style={{ paddingLeft: 10 + depth * 14 }}
          role="treeitem"
          aria-expanded={children.length > 0 ? isOpen : undefined}
          aria-selected={activeFolder === folder.id}
        >
          {/* 展开箭头：有子级才显示，占位对齐 */}
          <button
            type="button"
            className={`mat-tree-caret${children.length === 0 ? ' ghost' : ''}${isOpen ? ' open' : ''}`}
            onClick={(event) => { event.stopPropagation(); if (children.length > 0) toggle(folder.id) }}
            aria-label={isOpen ? `收起 ${folder.name}` : `展开 ${folder.name}`}
            tabIndex={-1}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <path d="m9 5 7 7-7 7" />
            </svg>
          </button>
          <button type="button" className="mat-tree-main" onClick={() => onFolder(activeFolder === folder.id ? null : folder.id)} title={folder.name}>
            <span className="mat-tree-folder-glyph"><FolderGlyph open={isOpen && children.length > 0} /></span>
            <span className="mat-tree-name">{folder.name}</span>
            {count > 0 && <em className="mat-tree-count">{count}</em>}
          </button>
        </div>
        {isOpen && children.length > 0 && (
          <div className="mat-tree-children" role="group">
            {children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    )
  }

  /* 添加菜单：新建文件夹（根级）/ 上传文件 / 上传文件夹（目录内所有文件） */
  const addItems = [
    {
      key: 'new-folder',
      label: '新建文件夹',
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
          <path d="M12 10.5v5M9.5 13h5" />
        </svg>
      ),
      onSelect: () => { setSearchOpen(false); setCreatingIn(null) },
    },
    {
      key: 'upload-files',
      label: '上传文件',
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M12 16V5m0 0L7.5 9.5M12 5l4.5 4.5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" strokeLinecap="round" />
        </svg>
      ),
      onSelect: () => window.dispatchEvent(new CustomEvent(MATERIAL_TREE_EVENT, { detail: { action: 'upload-files', folderId: activeFolder } })),
    },
    {
      key: 'upload-folder',
      label: '上传文件夹',
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
          <path d="M12 16V9m0 0L8.5 12.5M12 9l3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ),
      onSelect: () => window.dispatchEvent(new CustomEvent(MATERIAL_TREE_EVENT, { detail: { action: 'upload-folder', folderId: activeFolder } })),
    },
  ]

  const rootChildren = childrenOf(null)
  const allCount = materials.length

  return (
    <aside className="collections-rail">
      {view === 'materials' ? (
        <>
          <h3>素材收藏</h3>
          {/* 顶部工具条：文件夹列表 ⌃⌄ ｜ 搜索 ｜ ＋ */}
          <div className="mat-tree-toolbar">
            <button type="button" className="mat-tree-title" title="文件夹列表视图">
              文件夹列表
              <span className="mat-tree-title-glyph">{chevronGlyph}</span>
            </button>
            <span className="mat-tree-toolbar-gap" />
            <button
              type="button"
              className={`mat-tree-tool${searchOpen ? ' active' : ''}`}
              onClick={() => { setSearchOpen((v) => !v); if (searchOpen) setQuery('') }}
              aria-label="搜索文件夹与素材"
              title="搜索"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" />
                <path d="m20 20-3.2-3.2" />
              </svg>
            </button>
            <Dropdown
              triggerClassName="mat-tree-add-wrap"
              trigger={(
                <button type="button" className="mat-tree-tool" aria-label="添加" title="添加">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M12 5.5v13M5.5 12h13" />
                  </svg>
                </button>
              )}
              width={190}
              items={addItems}
            />
          </div>

          {searchOpen && (
            <input
              autoFocus
              className="mat-tree-search"
              placeholder="搜索文件夹或素材名"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') { setSearchOpen(false); setQuery('') }
              }}
            />
          )}

          {/* 树：根级「所有素材」+ 文件夹嵌套 */}
          <nav className="mat-tree" role="tree" aria-label="素材文件夹树">
            <div
              className={`mat-tree-row${activeFolder === null ? ' active' : ''}`}
              style={{ paddingLeft: 10 }}
              role="treeitem"
              aria-selected={activeFolder === null}
            >
              <span className="mat-tree-caret ghost" aria-hidden="true" />
              <button type="button" className="mat-tree-main" onClick={() => onFolder(null)}>
                <span className="mat-tree-folder-glyph"><FolderGlyph /></span>
                <span className="mat-tree-name">所有素材</span>
                <em className="mat-tree-count">{allCount}</em>
              </button>
            </div>
            {rootChildren.map((folder) => renderNode(folder, 1))}
            {creatingIn === null && (
              <input
                ref={draftRef}
                autoFocus
                className="mat-tree-row mat-tree-new-input"
                style={{ paddingLeft: 24 }}
                placeholder="文件夹名称，回车确认"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); void submitFolder(null) }
                  if (event.key === 'Escape') { setCreatingIn(undefined); setDraft('') }
                }}
                onBlur={() => void submitFolder(null)}
              />
            )}
            {!matchedIds && rootChildren.length === 0 && creatingIn !== null && (
              <div className="mat-tree-empty">还没有文件夹</div>
            )}
          </nav>
        </>
      ) : (
        <>
          <h3>项目收藏</h3>
          <div className="collections-tags-empty">
            收藏关注的 App，接入 App Store 后这里列出收藏的应用与多国商店信息。
          </div>
        </>
      )}

      {/* 底部子板块切换器（样式同知识库 Vault 切换） */}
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
            { key: 'materials', label: '素材收藏', count: allCount, checked: view === 'materials', onSelect: () => onView('materials') },
            { key: 'projects', label: '项目收藏', count: 0, checked: view === 'projects', onSelect: () => onView('projects') },
          ]}
        />
      </div>
    </aside>
  )
}
