import { Modal } from '../Modal'
import { FolderOption } from './TreeView'
import type { TreeDir } from './tree'
import { folderSmall } from './icons'

interface Props {
  open: boolean
  kind: 'doc' | 'folder'
  name: string
  dir: string
  /** 所在目录的可读路径（当 dir 存的是 ID 而非路径时，用它展示“创建位置”） */
  dirLabel?: string
  busy: boolean
  folderTree: TreeDir
  onClose: () => void
  onNameChange: (value: string) => void
  onDirChange: (value: string) => void
  onCreate: () => void
}

/** 新建文档 / 文件夹弹窗：名称 + 目录树选择 */
export function CreateEntryModal({
  open, kind, name, dir, dirLabel, busy, folderTree, onClose, onNameChange, onDirChange, onCreate,
}: Props) {
  const pickedDir = dirLabel ?? dir
  return (
      <Modal
        open={open}
        title={kind === 'folder' ? '新建文件夹' : '新建 Markdown'}
        onClose={onClose}
        width={460}
        footer={<>
          <button className="btn-ghost" onClick={onClose}>取消</button>
          <button className="btn-primary" onClick={onCreate} disabled={busy || !name.trim()}>创建</button>
        </>}
      >
        <label className="field">
          <span>{kind === 'folder' ? '文件夹名称' : '文档名称'}</span>
          <input
            autoFocus
            value={name}
            placeholder={kind === 'folder' ? '例如 03 记录' : '例如 需求梳理'}
            onChange={(event) => onNameChange(event.target.value)}
          />
        </label>
        <div className="field">
          <span>所在目录</span>
          <div className="kb-dir-picker">
            <button
              type="button"
              className={`kb-dir-option${dir === '' ? ' active' : ''}`}
              onClick={() => onDirChange('')}
            >
              <span className="kb-dir-option-icon">{folderSmall}</span>
              根目录
            </button>
            {folderTree.dirs.map((item) => (
              <FolderOption
                key={item.path}
                node={item}
                depth={1}
                selected={dir}
                onSelect={onDirChange}
              />
            ))}
          </div>
          <p className="kb-dir-picked">
            创建位置：<code>{pickedDir ? `${pickedDir}/${name.trim() || '…'}` : (name.trim() || '…')}</code>
          </p>
        </div>
      </Modal>
  )
}
