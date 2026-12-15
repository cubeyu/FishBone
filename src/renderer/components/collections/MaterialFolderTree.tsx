import { assetsMessages as t } from '../../messages/assets'
import { buildTree, type TreeDir } from '../knowledge/tree'
import { CreateEntryModal } from '../knowledge/CreateEntryModal'
import { FolderOption } from '../knowledge/TreeView'
import { folderSmall } from '../knowledge/icons'
import type { Material, MaterialFolder } from '../../../shared/models'

/** 树节点事件：面板据此切换选中文件夹 / 触发上传 */
export const MATERIAL_TREE_EVENT = 'fb:material-tree-action'
export const MATERIALS_CHANGED_EVENT = 'fb:materials-changed'
export const emitMaterialsChanged = () => window.dispatchEvent(new Event(MATERIALS_CHANGED_EVENT))

/** 把扁平文件夹列表转成 TreeDir 树（folderId 路径用 id 编码：「/」+ id） */
function folderTree(folders: MaterialFolder[]): TreeDir {
  const root: TreeDir = { name: '', path: '', dirs: [], files: [] }
  const byId = new Map(folders.map((f) => [f.id, f]))
  const dirOf = (id: string): TreeDir => {
    const cached = root.dirs.find((d) => d.path === id)
    if (cached) return cached
    const f = byId.get(id)
    if (!f) return root
    const node: TreeDir = { name: f.name, path: id, dirs: [], files: [] }
    return node
  }
  /* 两遍：先建节点，再按 parentId 挂树 */
  const nodes = new Map<string, TreeDir>()
  for (const f of folders) nodes.set(f.id, { name: f.name, path: f.id, dirs: [], files: [] })
  for (const f of folders) {
    const node = nodes.get(f.id)!
    const parent = f.parentId ? nodes.get(f.parentId) : root
    ;(parent ?? root).dirs.push(node)
  }
  void dirOf
  return root
}

/** 素材收藏第二栏的文件夹树（复用知识库 TreeView 的 FolderOption：引导线/箭头/选中态同一套） */
export function MaterialFolderTree({
  folders,
  materials,
  activeFolder,
  onFolder,
  createOpen,
  createName,
  createDir,
  onCreateName,
  onCreateDir,
  onCreate,
  onCreateClose,
  creating,
}: {
  folders: MaterialFolder[]
  materials: Material[]
  /** 当前选中文件夹 id；null = 所有素材 */
  activeFolder: string | null
  onFolder: (id: string | null) => void
  /** 新建文件夹弹窗（复用知识库 CreateEntryModal） */
  createOpen: boolean
  createName: string
  createDir: string
  onCreateName: (value: string) => void
  onCreateDir: (value: string) => void
  onCreate: () => void
  onCreateClose: () => void
  creating: boolean
}) {
  const tree = folderTree(folders)
  /* FolderOption 用 path 做选中比对，直接用文件夹 id 作为 path */
  const selected = activeFolder ?? ''
  const countOf = (id: string) => materials.filter((m) => m.folderId === id).length
  const createDirLabel = (() => {
    if (!createDir) return ''
    const byId = new Map(folders.map((f) => [f.id, f]))
    const parts: string[] = []
    let cur = byId.get(createDir)
    const seen = new Set<string>()
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      parts.unshift(cur.name)
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    return parts.join('/')
  })()

  return (
    <nav className="mat-tree" role="tree" aria-label={t('assetFolderTree')}>
      {/* 根级「所有素材」：与 FolderOption 同款行样式 */}
      <button
        type="button"
        className={`kb-dir-option${selected === '' ? ' active' : ''}`}
        style={{ paddingLeft: 8 }}
        onClick={() => onFolder(null)}
      >
        <span className="kb-dir-option-icon">{folderSmall}</span>{t('allAssets')}<em className="mat-tree-root-count">{materials.length}</em>
      </button>
      {tree.dirs.map((node) => (
        <div key={node.path} style={{ position: 'relative' }}>
          <FolderOption
            node={node}
            depth={0}
            selected={selected}
            onSelect={(id: string) => onFolder(id === activeFolder ? null : id)}
          />
          {/* FolderOption 不带计数，叠一个右对齐徽标（按名找到 id 对应计数） */}
          {(() => {
            const folder = folders.find((f) => f.id === node.path)
            const count = folder ? countOf(folder.id) : 0
            if (count <= 0) return null
            return <em className="mat-tree-badge" style={{ top: 0 }}>{count}</em>
          })()}
        </div>
      ))}
      {folders.length === 0 && <div className="mat-tree-empty">{t('noFoldersYet')}</div>}

      {/* 新建文件夹弹窗：复用知识库 CreateEntryModal（名称 + 所在目录树） */}
      <CreateEntryModal
        open={createOpen}
        kind="folder"
        name={createName}
        dir={createDir}
        dirLabel={createDirLabel}
        busy={creating}
        folderTree={tree}
        onClose={onCreateClose}
        onNameChange={onCreateName}
        onDirChange={onCreateDir}
        onCreate={onCreate}
      />
    </nav>
  )
}

export { buildTree }
