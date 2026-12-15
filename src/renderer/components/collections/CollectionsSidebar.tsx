import { assetsMessages as t } from '../../messages/assets'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Dropdown } from '../common/Dropdown'
import { chevronGlyph } from '../knowledge/icons'
import { MaterialFolderTree } from './MaterialFolderTree'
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

/** 子板块标签按读取时的语言生成，不改变路由值与当前选择。 */
const VIEW_LABEL: Record<CollectionsView, string> = { get materials() { return t('savedAssets') }, get projects() { return t('savedApps') } }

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
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  /* 新建文件夹弹窗（复用知识库 CreateEntryModal）：名称 + 所在目录 */
  const [createOpen, setCreateOpen] = useState(false)
  const [createName, setCreateName] = useState('')
  const [createDir, setCreateDir] = useState('')
  const [creating, setCreating] = useState(false)

  const reloadTags = useCallback(() => {
    /* 计数与封面由面板下发（folders / materials props），这里无需自拉 */
  }, [])

  useEffect(() => {
    const onCreate = () => { setSearchOpen(false); setCreateOpen(true) }
    window.addEventListener('fb:material-folder-create', onCreate)
    return () => window.removeEventListener('fb:material-folder-create', onCreate)
  }, [])

  const submitFolder = async () => {
    const name = createName.trim()
    if (!name || !projectId) return
    setCreating(true)
    try {
      const created = await window.desktopApi?.materials.foldersCreate(projectId, name, createDir || null)
      if (created?.id) {
        setCreateOpen(false)
        setCreateName('')
        setCreateDir('')
        onFolder(created.id)
        emitMaterialsChanged()
      }
    } finally {
      setCreating(false)
    }
  }

  /** 每夹直接素材数（不含子夹） */
  const countOf = useCallback((id: string) => materials.filter((m) => m.folderId === id).length, [materials])

  /* 添加菜单：新建文件夹（根级）/ 上传文件 / 上传文件夹（目录内所有文件） */
  const addItems = [
    {
      key: 'new-folder',
      label: t('newFolder'),
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
          <path d="M12 10.5v5M9.5 13h5" />
        </svg>
      ),
      onSelect: () => { setSearchOpen(false); setCreateOpen(true) },
    },
    {
      key: 'upload-files',
      label: t('uploadFiles'),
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
      label: t('uploadFolder'),
      icon: (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
          <path d="M12 16V9m0 0L8.5 12.5M12 9l3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ),
      onSelect: () => window.dispatchEvent(new CustomEvent(MATERIAL_TREE_EVENT, { detail: { action: 'upload-folder', folderId: activeFolder } })),
    },
  ]

  const allCount = materials.length

  return (
    <aside className="collections-rail">
      {view === 'materials' ? (
        <>
          {/* 顶部工具条：文件夹列表 ⌃⌄ ｜ 搜索 ｜ ＋ */}
          <div className="mat-tree-toolbar">
            <button type="button" className="mat-tree-title" title={t('folderListView')}>{t('folders2')}<span className="mat-tree-title-glyph">{chevronGlyph}</span>
            </button>
            <span className="mat-tree-toolbar-gap" />
            <button
              type="button"
              className={`mat-tree-tool${searchOpen ? ' active' : ''}`}
              onClick={() => { setSearchOpen((v) => !v); if (searchOpen) setQuery('') }}
              aria-label={t('searchFoldersAndAssets')}
              title={t('search')}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="6.5" />
                <path d="m20 20-3.2-3.2" />
              </svg>
            </button>
            <Dropdown
              triggerClassName="mat-tree-add-wrap"
              trigger={(
                <button type="button" className="mat-tree-tool" aria-label={t('add')} title={t('add')}>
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
              placeholder={t('searchFolderOrAssetNames')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') { setSearchOpen(false); setQuery('') }
              }}
            />
          )}

          <MaterialFolderTree
            folders={folders}
            materials={materials}
            activeFolder={activeFolder}
            onFolder={onFolder}
            createOpen={createOpen}
            createName={createName}
            createDir={createDir}
            onCreateName={setCreateName}
            onCreateDir={setCreateDir}
            onCreate={() => void submitFolder()}
            onCreateClose={() => setCreateOpen(false)}
            creating={creating}
          />
        </>
      ) : (
        <>
          <h3>{t('savedApps')}</h3>
          <div className="collections-tags-empty">{t('saveAppsToFollowAppStoreIntegrationWill')}</div>
        </>
      )}

      {/* 底部子板块切换器（样式同知识库 Vault 切换） */}
      <div className="collections-view-bar">
        <Dropdown
          triggerClassName="collections-view-bar-inner"
          trigger={(
            <button type="button" className="kb-vault-switch" aria-label={t('currentSection', { name: VIEW_LABEL[view] })} title={t('switchSection', { name: VIEW_LABEL[view] })}>
              <span className="kb-vault-switch-glyph">{chevronGlyph}</span>
              <span className="kb-vault-switch-name">{VIEW_LABEL[view]}</span>
            </button>
          )}
          width={230}
          items={[
            { key: 'materials', label: t('savedAssets'), count: allCount, checked: view === 'materials', onSelect: () => onView('materials') },
            { key: 'projects', label: t('savedApps'), count: 0, checked: view === 'projects', onSelect: () => onView('projects') },
          ]}
        />
      </div>
    </aside>
  )
}
