import { randomUUID } from 'node:crypto'
import { constants, promises as fs, type BigIntStats } from 'node:fs'
import path from 'node:path'
import type { Material, MaterialInput, MaterialKind } from '../shared/models'
import type { MaterialDiskFile, MaterialDiskFolder, ProjectDatabase } from './db/project-database'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif', '.avif', '.bmp', '.svg'])
const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mkv'])
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.flac'])

export function materialKindFromName(name: string): MaterialKind {
  const ext = path.extname(name).toLowerCase()
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  return ext === '.pdf' ? 'pdf' : 'other'
}

export const ignoreMaterialEntry = (name: string) => name.startsWith('.') || name.toLowerCase() === 'node_modules'

/** 最近一次由应用自身写盘的时刻；主进程据此忽略紧随其后的监听回声，只读扫描不受影响。 */
let lastDiskWriteAt = 0
export const noteDiskWrite = () => { lastDiskWriteAt = Date.now() }
export const sinceDiskWrite = () => Date.now() - lastDiskWriteAt

function validateName(name: string): string {
  if (!name.trim() || ignoreMaterialEntry(name) || /[\\/\0]/.test(name) || /^[a-z]:/i.test(name)
    || (process.platform === 'win32' && (/[<>:"|?*]|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)))) {
    throw new Error('EINVAL: invalid material name')
  }
  return name
}

const joinRel = (dir: string, name: string) => dir ? `${dir}/${name}` : name
const parentRel = (rel: string) => rel.slice(0, Math.max(0, rel.lastIndexOf('/')))
const keyOf = (stat: BigIntStats) => stat.ino ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : null
const statOf = (file: string) => fs.lstat(file, { bigint: true })

async function statIfPresent(file: string): Promise<BigIntStats | null> {
  try { return await statOf(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function assertKind(stat: BigIntStats | null, directory: boolean, expected?: string | null): asserts stat is BigIntStats {
  if (!stat) throw new Error('ENOENT: material no longer exists')
  if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('EINVAL: unexpected file type')
  if (expected && expected !== keyOf(stat)) throw new Error('ESTALE: material changed on disk')
}

/** 不从渲染进程接收目标路径。逐级检查真实目录，不跟随替换了原文件夹的软链。 */
async function checkedDir(root: string, rel: string, expected?: string | null): Promise<string> {
  let absolute = root
  if (rel) {
    for (const part of rel.split('/')) {
      absolute = path.join(absolute, validateName(part))
      assertKind(await statIfPresent(absolute), true, absolute === path.join(root, rel) ? expected : null)
    }
  }
  return absolute
}

function pathsOf(folders: MaterialDiskFolder[]): Map<string, string> {
  const byId = new Map(folders.map((row) => [row.id, row]))
  const paths = new Map<string, string>()
  const visiting = new Set<string>()
  const resolve = (id: string): string => {
    const cached = paths.get(id)
    if (cached) return cached
    const row = byId.get(id)
    if (!row || visiting.has(id)) throw new Error('EINVAL: invalid folder ancestry')
    visiting.add(id)
    const rel = joinRel(row.parentId ? resolve(row.parentId) : '', validateName(row.name))
    paths.set(id, rel)
    visiting.delete(id)
    return rel
  }
  for (const row of folders) resolve(row.id)
  return paths
}

async function uniqueName(directory: string, name: string): Promise<string> {
  const { name: stem, ext } = path.parse(validateName(name))
  let candidate = name
  for (let n = 2; await statIfPresent(path.join(directory, candidate)); n++) candidate = `${stem}-${n}${ext}`
  return candidate
}

/** 同卷文件使用独占硬链接再移除旧入口；不支持硬链接时独占复制，避免 rename 静默覆盖同名文件。 */
async function moveFile(source: string, target: string): Promise<void> {
  try { await fs.link(source, target) } catch (error) {
    if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    await fs.copyFile(source, target, constants.COPYFILE_EXCL)
  }
  try { await fs.unlink(source) } catch (error) {
    await fs.unlink(target)
    throw error
  }
}

type Undo = () => Promise<void>

/** 磁盘操作先行，索引在末尾一次提交；异常时只撤回本次成功的操作，绝不递归清空目录。 */
async function withRollback<T>(work: (undo: Undo[]) => Promise<T>): Promise<T> {
  const undo: Undo[] = []
  try { return await work(undo) } catch (error) {
    const failures: unknown[] = []
    for (const revert of undo.reverse()) {
      try { await revert() } catch (failure) { failures.push(failure) }
    }
    if (failures.length) throw new AggregateError([error, ...failures], `Material rollback incomplete: ${error}; ${failures[0]}`)
    throw error
  }
}

async function makeDir(directory: string, undo: Undo[]) {
  await fs.mkdir(directory)
  noteDiskWrite()
  undo.push(() => fs.rmdir(directory))
}

async function relocate(source: string, target: string, undo: Undo[], directory = false) {
  if (await statIfPresent(target)) throw new Error('EEXIST: destination exists')
  const move = directory ? fs.rename : moveFile
  await move(source, target)
  noteDiskWrite()
  undo.push(async () => {
    if (await statIfPresent(source)) throw new Error(`EEXIST: ${source}`)
    await move(target, source)
    noteDiskWrite()
  })
}

function fileRow(id: string, relPath: string, folderId: string | null, stat: BigIntStats): MaterialDiskFile {
  const name = path.posix.basename(relPath)
  return { id, relPath, name, folderId, kind: materialKindFromName(name), size: Number(stat.size),
    mtimeMs: Number(stat.mtimeMs), diskKey: keyOf(stat) }
}

type DiskEntry = { rel: string; stat: BigIntStats }

/** 只在完整读取成功后提交差异；权限错误或中途目录消失时不能用半份扫描结果清空索引。 */
async function scan(root: string) {
  const directories: DiskEntry[] = []
  const files: DiskEntry[] = []
  const pending = ['']
  for (const rel of pending) {
    const current = await checkedDir(root, rel)
    const entries = (await fs.readdir(current, { withFileTypes: true }))
      .filter((entry) => !ignoreMaterialEntry(entry.name) && !entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()))
    for (let i = 0; i < entries.length; i += 32) {
      const batch = await Promise.all(entries.slice(i, i + 32).map(async ({ name }) => ({
        rel: joinRel(rel, validateName(name)), stat: await statOf(path.join(current, name)),
      })))
      for (const entry of batch) {
        if (entry.stat.isDirectory()) {
          directories.push(entry)
          pending.push(entry.rel)
        } else if (entry.stat.isFile()) files.push(entry)
      }
    }
  }
  return { directories, files }
}

/** 先锁定同一磁盘对象，再匹配原路径，避免交换文件名时交换评分；硬链接不按重名 inode 猜测。 */
function matchEntries<T extends { id: string; diskKey: string | null }>(
  rows: T[], entries: DiskEntry[], relOf: (row: T) => string,
) {
  const byPath = new Map(rows.map((row) => [relOf(row), row]))
  const byKey = new Map<string, T | null>()
  for (const row of rows) if (row.diskKey) byKey.set(row.diskKey, byKey.has(row.diskKey) ? null : row)
  const matches = new Map<string, T>()
  const used = new Set<string>()
  for (const { rel, stat } of entries) {
    const key = keyOf(stat)
    const row = key && (stat.isDirectory() || stat.nlink === 1n) ? byKey.get(key) : null
    if (row && !used.has(row.id)) { matches.set(rel, row); used.add(row.id) }
  }
  for (const { rel, stat } of entries) {
    if (matches.has(rel)) continue
    const row = byPath.get(rel)
    // 编辑器原子保存文件时沿用原标签；同路径新建的目录不能继承旧目录的删除确认。
    if (stat.isDirectory() && row?.diskKey && row.diskKey !== keyOf(stat)) continue
    if (row && !used.has(row.id)) { matches.set(rel, row); used.add(row.id) }
  }
  return { matches, unmatched: rows.filter((row) => !used.has(row.id)) }
}

export interface ImportOptions {
  tags?: string[]
  source?: Material['source']
  folderId?: string | null
  libraryPath?: string
  preserveTree?: boolean
  directories?: string[][]
}

type ReadDrop = () => AsyncIterable<Uint8Array>
export type MaterialImportFile = { dir: string[] } & (
  | { path: string; read?: ReadDrop }
  | { path: null; name: string; read: ReadDrop }
)

export const canRetryDrop = (error: unknown) => ['EPERM', 'EACCES', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')

/** 微信等应用的临时路径可能受限或消失，回退到本次拖放授权的 File，不请求整个来源目录的权限。 */
async function copyImportFile(file: MaterialImportFile, target: string) {
  let source: BigIntStats | undefined
  if (file.path !== null) {
    try {
      source = await statOf(file.path)
      assertKind(source, false)
      await fs.copyFile(file.path, target, constants.COPYFILE_EXCL)
      return source
    } catch (error) {
      if (!file.read || !canRetryDrop(error)) throw error
    }
  }
  if (!file.read) throw new Error('EDROPREAD')
  // 必须先独占创建，冲突或目标无权写入时不读 File，也不清理已有文件。
  const output = await fs.open(target, 'wx')
  try {
    try { await output.writeFile(file.read()) } finally { await output.close() }
  } catch (error) {
    await fs.unlink(target)
    throw error
  }
  return source
}

export class MaterialTree {
  constructor(private readonly db: ProjectDatabase, readonly root: string) {}

  /** 仅升级旧库时从分组生成目录。之后磁盘是唯一来源，外部删除不会在下次启动时复活。 */
  async prepare(): Promise<void> {
    if (this.db.materialTreeMigrated()) return
    await fs.mkdir(this.root, { recursive: true })
    assertKind(await statIfPresent(this.root), true)
    if (this.db.listMaterials().some((m) => m.projectId)) throw new Error('ESTALE: legacy material migration incomplete')
    const folders = this.db.materialDiskFolders()
    const files = this.db.materialDiskFiles()
    const paths = new Map<string, string>()
    const claimed = new Set<string>()
    const byId = new Map(folders.map((f) => [f.id, f]))
    const visiting = new Set<string>()
    await withRollback(async (undo) => {
      const create = async (folder: MaterialDiskFolder): Promise<string> => {
        const cached = paths.get(folder.id)
        if (cached) return cached
        if (visiting.has(folder.id)) throw new Error('EINVAL: cyclic material folders')
        visiting.add(folder.id)
        const parent = folder.parentId && byId.get(folder.parentId)
        if (!parent) folder.parentId = null
        const parentPath = parent ? await create(parent) : ''
        const base = await checkedDir(this.root, parentPath)
        // 旧逻辑目录允许路径分隔符、隐藏名和同级重名，迁移时将这些名称转成安全的单段名称。
        let name = folder.name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'Folder'
        if (ignoreMaterialEntry(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = `_${name}`
        let absolute = path.join(base, name)
        let stat = await statIfPresent(absolute)
        if (stat && (!stat.isDirectory() || claimed.has(await fs.realpath(absolute)))) {
          name = await uniqueName(base, name)
          absolute = path.join(base, name)
          stat = null
        }
        if (!stat) { await makeDir(absolute, undo); stat = await statOf(absolute) }
        claimed.add(await fs.realpath(absolute))
        folder.diskKey = keyOf(stat)
        folder.name = name
        const rel = joinRel(parentPath, name)
        paths.set(folder.id, rel)
        visiting.delete(folder.id)
        return rel
      }
      for (const folder of folders) await create(folder)
      const changed: MaterialDiskFile[] = []
      for (const file of files) {
        if (file.missingPath || !file.folderId) continue
        const dir = paths.get(file.folderId)
        if (!dir) continue
        const old = file.relPath.split(path.sep).join('/')
        if (parentRel(old) === dir) continue
        const name = validateName(path.posix.basename(old))
        const source = path.join(await checkedDir(this.root, parentRel(old)), name)
        const stat = await statIfPresent(source)
        if (!stat) continue
        assertKind(stat, false, file.diskKey)
        const base = await checkedDir(this.root, dir)
        const rel = joinRel(dir, await uniqueName(base, name))
        const target = path.join(this.root, rel)
        await relocate(source, target, undo)
        changed.push(fileRow(file.id, rel, file.folderId, await statOf(target)))
      }
      this.db.applyMaterialDiskChanges({ folders, files: changed, migrated: true })
    })
  }

  async sync() {
    await this.prepare()
    assertKind(await statIfPresent(this.root), true)
    const { directories, files } = await scan(this.root)
    const oldFolders = this.db.materialDiskFolders()
    const paths = pathsOf(oldFolders)
    const dirs = matchEntries(oldFolders, directories, (row) => paths.get(row.id)!)
    const folderIds = new Map<string, string>()
    const changedFolders: MaterialDiskFolder[] = []
    for (const { rel, stat } of directories) {
      const old = dirs.matches.get(rel)
      const id = old?.id ?? randomUUID()
      const parentId = folderIds.get(parentRel(rel)) ?? null
      const name = path.posix.basename(rel)
      const diskKey = keyOf(stat)
      folderIds.set(rel, id)
      if (!old || old.name !== name || old.parentId !== parentId || old.diskKey !== diskKey) {
        changedFolders.push({ id, parentId, name, diskKey })
      }
    }
    const indexed = this.db.materialDiskFiles()
    // 未挂接的记录只允许按文件身份恢复，不把旧备注送给同名的新文件。
    const assets = matchEntries(indexed, files, (row) => row.missingPath ? `.missing/${row.id}` : row.relPath)
    const changedFiles: MaterialDiskFile[] = []
    const addedIds: string[] = []
    for (const { rel, stat } of files) {
      const old = assets.matches.get(rel)
      const next = fileRow(old?.id ?? randomUUID(), rel, folderIds.get(parentRel(rel)) ?? null, stat)
      if (!old || old.missingPath) addedIds.push(next.id)
      if (!old || old.missingPath || old.relPath !== rel || old.folderId !== next.folderId || old.name !== next.name
        || old.size !== next.size || old.mtimeMs !== next.mtimeMs || old.diskKey !== next.diskKey || old.kind !== next.kind) {
        changedFiles.push(next)
      }
    }
    const missing = assets.unmatched.filter((row) => !row.missingPath).map((row) => row.id)
    if (changedFolders.length || changedFiles.length || missing.length || dirs.unmatched.length) {
      this.db.applyMaterialDiskChanges({ folders: changedFolders, files: changedFiles, missing, removeFolders: dirs.unmatched.map((row) => row.id) })
    }
    return { added: this.db.getMaterials(addedIds), folders: directories.length - dirs.matches.size }
  }

  private async destination(id?: string | null) {
    assertKind(await statIfPresent(this.root), true)
    if (id == null) return { rel: '', absolute: this.root }
    const folders = this.db.materialDiskFolders()
    const dir = folders.find((f) => f.id === id)
    if (!dir) throw new Error('ENOENT: missing folder')
    const rel = pathsOf(folders).get(id)!
    return { rel, absolute: await checkedDir(this.root, rel, dir.diskKey) }
  }

  /** 仅供主进程定位，不能让任意外部路径经过 shell。 */
  async folderPath(id: string): Promise<string> {
    if (!id) throw new Error('EINVAL: expected a material folder id')
    return (await this.destination(id)).absolute
  }

  async importFiles(files: MaterialImportFile[], options: ImportOptions) {
    await this.prepare()
    const base = await this.destination(options.folderId)
    const known = this.db.materialDiskFolders()
    const byParent = new Map(known.map((row) => [`${row.parentId ?? ''}\0${row.name}`, row]))
    const folders: MaterialDiskFolder[] = []
    const imported: MaterialDiskFile[] = []
    const skipped: Array<{ name: string; reason: string }> = []
    const cache = new Map<string, { id: string | null; rel: string }>()
    await withRollback(async (undo) => {
      const ensure = async (parts: string[]) => {
        let id = options.folderId ?? null
        let rel = base.rel
        for (const part of parts) {
          const name = validateName(part)
          rel = joinRel(rel, name)
          const hit = cache.get(rel)
          if (hit) { id = hit.id; continue }
          const parentId: string | null = id
          const key = `${parentId ?? ''}\0${name}`
          const old = byParent.get(key)
          const dir = path.join(this.root, rel)
          let stat = await statIfPresent(dir)
          if (!stat && !old) { await makeDir(dir, undo); stat = await statIfPresent(dir) }
          assertKind(stat, true, old?.diskKey)
          id = old?.id ?? randomUUID()
          if (!old) {
            const row: MaterialDiskFolder = { id, name, parentId, diskKey: keyOf(stat) }
            folders.push(row)
            byParent.set(key, row)
          }
          cache.set(rel, { id, rel })
        }
        return { id, rel }
      }
      for (const parts of options.directories ?? []) {
        try { await ensure(parts) } catch (error) { skipped.push({ name: parts.join('/'), reason: (error as Error).message }) }
      }
      for (const file of files) {
        const originalName = file.path === null ? file.name : path.basename(file.path)
        try {
          const parent = await ensure(options.preserveTree ? file.dir : [])
          const dir = await checkedDir(this.root, parent.rel)
          const name = await uniqueName(dir, originalName)
          const target = path.join(dir, name)
          const source = await copyImportFile(file, target)
          noteDiskWrite()
          undo.push(() => fs.unlink(target))
          if (source) await fs.utimes(target, source.atime, source.mtime).catch(() => undefined)
          const row = fileRow(randomUUID(), joinRel(parent.rel, name), parent.id, await statOf(target))
          imported.push({ ...row, tags: options.tags, source: options.source })
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          const writeDenied = file.read && (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
          skipped.push({ name: originalName, reason: writeDenied ? 'EDROPWRITE' : (error as Error).message })
        }
      }
      this.db.applyMaterialDiskChanges({ folders, files: imported })
    })
    return { added: this.db.getMaterials(imported.map((item) => item.id)), folders: folders.length, skipped }
  }

  async createFolder(rawName: string, parentId: string | null = null) {
    await this.prepare()
    const name = validateName(rawName.trim())
    const base = await this.destination(parentId)
    const target = path.join(base.absolute, name)
    return withRollback(async (undo) => {
      await makeDir(target, undo)
      const row = { id: randomUUID(), name, parentId, diskKey: keyOf(await statOf(target)) }
      this.db.applyMaterialDiskChanges({ folders: [row] })
      return { id: row.id, name }
    })
  }

  async changeFolder(id: string, change: { name: string } | { parentId: string | null }) {
    await this.prepare()
    const folder = this.db.materialDiskFolders().find((f) => f.id === id)
    if (!folder) return false
    const old = await this.destination(id)
    const name = 'name' in change ? validateName(change.name.trim()) : folder.name
    const parentId = 'parentId' in change ? change.parentId : folder.parentId
    const parent = await this.destination(parentId)
    if (parent.rel === old.rel || parent.rel.startsWith(`${old.rel}/`)) return false
    const rel = joinRel(parent.rel, name)
    if (rel === old.rel) return true
    const target = path.join(parent.absolute, name)
    const files = this.db.materialDiskFiles().filter((file) => !file.missingPath && file.relPath.startsWith(`${old.rel}/`))
    return withRollback(async (undo) => {
      await relocate(old.absolute, target, undo, true)
      this.db.applyMaterialDiskChanges({
        folders: [{ ...folder, name, parentId }],
        files: files.map((file) => ({ ...file, relPath: rel + file.relPath.slice(old.rel.length) })),
      })
      return true
    })
  }

  async update(id: string, input: Partial<Pick<MaterialInput, 'tags' | 'note' | 'rating' | 'status' | 'folderId'>>) {
    await this.prepare()
    const material = this.db.getMaterial(id)
    if (!material) return null
    const { folderId, ...edit } = input
    if (folderId === undefined || folderId === material.folderId) return this.db.updateMaterial(id, edit)
    const base = await this.destination(folderId)
    const old = await this.destination(material.folderId)
    const name = validateName(path.posix.basename(material.relPath))
    if (joinRel(old.rel, name) !== material.relPath) throw new Error('ESTALE: inconsistent material path')
    const source = path.join(old.absolute, name)
    const row = this.db.materialDiskFiles().find((entry) => entry.id === id)
    assertKind(await statIfPresent(source), false, row?.diskKey)
    const nextName = await uniqueName(base.absolute, name)
    const target = path.join(base.absolute, nextName)
    return withRollback(async (undo) => {
      await relocate(source, target, undo)
      this.db.applyMaterialDiskChanges({ files: [fileRow(id, joinRel(base.rel, nextName), folderId, await statOf(target))], edit: { id, input: edit } })
      return this.db.getMaterial(id)
    })
  }

  /** 批量移动到同一目录：已在目标目录的跳过，全部搬运共用一个回滚，索引一次提交。 */
  async moveMany(ids: string[], folderId: string | null): Promise<{ moved: number }> {
    await this.prepare()
    const base = await this.destination(folderId)
    const rows: MaterialDiskFile[] = []
    await withRollback(async (undo) => {
      for (const id of ids) {
        const material = this.db.getMaterial(id)
        if (!material || material.folderId === folderId) continue
        const old = await this.destination(material.folderId)
        const name = validateName(path.posix.basename(material.relPath))
        if (joinRel(old.rel, name) !== material.relPath) throw new Error('ESTALE: inconsistent material path')
        const source = path.join(old.absolute, name)
        const row = this.db.materialDiskFiles().find((entry) => entry.id === id)
        assertKind(await statIfPresent(source), false, row?.diskKey)
        // 逐个 relocate 后目标文件已落盘，同名的下一个会自动拿到 -2 序号。
        const nextName = await uniqueName(base.absolute, name)
        const target = path.join(base.absolute, nextName)
        await relocate(source, target, undo)
        rows.push(fileRow(id, joinRel(base.rel, nextName), folderId, await statOf(target)))
      }
      if (rows.length) this.db.applyMaterialDiskChanges({ files: rows })
    })
    return { moved: rows.length }
  }

  private async trashTarget(name: string, undo: Undo[]) {
    const trash = path.join(this.root, '.trash')
    const stat = await statIfPresent(trash)
    if (stat) assertKind(stat, true)
    else await makeDir(trash, undo)
    return path.join(trash, await uniqueName(trash, `${Date.now()}-${name}`))
  }

  async trash(id: string) {
    await this.prepare()
    const row = this.db.materialDiskFiles().find((file) => file.id === id && !file.missingPath)
    if (!row) return
    const base = await this.destination(row.folderId)
    const name = validateName(path.posix.basename(row.relPath))
    if (joinRel(base.rel, name) !== row.relPath) throw new Error('ESTALE: inconsistent material path')
    const source = path.join(base.absolute, name)
    assertKind(await statIfPresent(source), false, row.diskKey)
    await withRollback(async (undo) => {
      await relocate(source, await this.trashTarget(name, undo), undo)
      this.db.deleteMaterial(id)
    })
  }

  /** 沿用删除分组时素材退回根级的约定。空目录结构和隐藏项留在回收站，不做递归删除。 */
  async deleteFolder(id: string) {
    // 先核实被确认删除的是原目录，避免同步把已被替换的同名目录当作旧目录处理。
    const selected = await this.folderPath(id)
    await this.sync()
    const current = await this.destination(id)
    if (current.absolute !== selected) throw new Error('ESTALE: folder changed on disk')
    const inside = (rel: string) => rel.startsWith(`${current.rel}/`)
    const removeFolders = [...pathsOf(this.db.materialDiskFolders())].filter(([, rel]) => rel === current.rel || inside(rel)).map(([key]) => key)
    const files: MaterialDiskFile[] = []
    await withRollback(async (undo) => {
      for (const old of this.db.materialDiskFiles()) {
        if (old.missingPath || !inside(old.relPath)) continue
        const name = await uniqueName(this.root, path.posix.basename(old.relPath))
        const source = path.join(await checkedDir(this.root, parentRel(old.relPath)), path.posix.basename(old.relPath))
        const target = path.join(this.root, name)
        assertKind(await statIfPresent(source), false, old.diskKey)
        await relocate(source, target, undo)
        files.push(fileRow(old.id, name, null, await statOf(target)))
      }
      await relocate(current.absolute, await this.trashTarget(path.basename(current.absolute), undo), undo, true)
      this.db.applyMaterialDiskChanges({ files, removeFolders })
    })
  }
}
