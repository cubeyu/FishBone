import { promises as fsp } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import type { ProjectDatabase } from './db/project-database'
import type { Material } from '../shared/models'
import { canRetryDrop, ignoreMaterialEntry, MaterialTree, type ImportOptions, type MaterialImportFile } from './material-tree'
import type { DroppedMaterial } from './material-drop'

export { materialKindFromName } from './material-tree'

/** 素材库默认目录名：收藏模块使用应用级目录，不跟随项目移动。 */
export const MATERIAL_DIR_NAME = 'FishboneLib'
/** 上一版本的全局素材库目录名，仅用于启动时兼容迁移。 */
const LEGACY_MATERIAL_DIR_NAME = '素材库'

/** 返回素材库根目录；有配置时使用配置路径，否则使用 userData/FishboneLib。 */
export function materialLibraryRoot(userDataDir: string, configuredPath?: string): string {
  const configured = typeof configuredPath === 'string' ? configuredPath.trim() : ''
  return configured ? path.resolve(configured) : path.join(userDataDir, MATERIAL_DIR_NAME)
}

/** 将设置页选择的父目录转换为素材库实际目录，避免出现 FishboneLib/FishboneLib。 */
export function materialLibraryDestination(selectedBase: string): string {
  const raw = String(selectedBase ?? '').trim()
  if (!raw) throw new Error('请选择素材库迁移位置')
  const base = path.resolve(raw)
  return path.basename(base).toLowerCase() === MATERIAL_DIR_NAME.toLowerCase()
    ? base
    : path.join(base, MATERIAL_DIR_NAME)
}

/** 把相对路径安全拼到素材库根目录，阻止历史脏数据逃出素材库。 */
function safeMaterialPath(root: string, relPath: string): string | null {
  const resolvedRoot = path.resolve(root)
  const target = path.resolve(root, relPath)
  /* 防拼接逃逸：relPath 必须还在素材库内。 */
  return target.startsWith(`${resolvedRoot}${path.sep}`) ? target : null
}

/** 判断文件或目录是否位于指定根目录内（不含根目录本身）。 */
function isPathInside(target: string, root: string): boolean {
  const relative = path.relative(root, target)
  return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** 判断两个路径是否指向同一目录，Windows 下忽略大小写。 */
function isSamePath(left: string, right: string): boolean {
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** 返回历史项目素材库根目录候选；迁移失败时继续支持读取旧收藏。 */
function legacyMaterialRoots(database: ProjectDatabase, material: Material): string[] {
  if (!material.projectId) return []
  const project = database.getProject(material.projectId)
  if (!project?.directory) return []
  return [MATERIAL_DIR_NAME, LEGACY_MATERIAL_DIR_NAME].map((name) => path.join(project.directory!, name))
}

/** 素材文件候选路径；未迁移的旧记录和旧全局目录都继续支持读取。 */
export function materialAbsPath(database: ProjectDatabase, userDataDir: string, material: Material, configuredPath?: string): string | null {
  const roots = [
    ...legacyMaterialRoots(database, material),
    materialLibraryRoot(userDataDir, configuredPath),
    materialLibraryRoot(userDataDir),
    path.join(userDataDir, LEGACY_MATERIAL_DIR_NAME),
  ]
  const seen = new Set<string>()
  for (const root of roots) {
    const candidate = safeMaterialPath(root, material.relPath)
    if (!candidate || seen.has(candidate)) continue
    seen.add(candidate)
    if (isMaterialFileInRoot(candidate, root)) return candidate
  }
  return null
}

/** 已登记文件也可能被 Finder 换成指向库外的链接，不能只检查字符串前缀。 */
export function isMaterialFileInRoot(file: string, root: string): boolean {
  if (!isPathInside(file, root)) return false
  try {
    return fs.lstatSync(file).isFile() && isPathInside(fs.realpathSync.native(file), fs.realpathSync.native(root))
  } catch { return false }
}

/** fishbone-media 协议可用的 URL：HEIC 由协议内部转 JPEG，其余直读。 */
export function materialMediaUrl(database: ProjectDatabase, userDataDir: string, material: Material, configuredPath?: string): string | null {
  const abs = materialAbsPath(database, userDataDir, material, configuredPath)
  return abs ? `fishbone-media://media?path=${encodeURIComponent(abs)}` : null
}

/**
 * 展开素材导入路径：文件直接保留，目录递归收集其中的文件，并记录每个文件相对于拖入根的目录段
 * （拖入的目录本身算第一层），单独保留空目录。
 * @param filePaths 用户选择或拖入的文件、目录路径
 * @returns 可导入文件列表（含相对目录段），以及无法读取或不支持的路径说明
 */
export async function expandMaterialImportPaths(filePaths: Array<string | DroppedMaterial>, destinationRoot?: string): Promise<{
  files: MaterialImportFile[]
  directories: string[][]
  skipped: Array<{ name: string; reason: string }>
}> {
  const files: MaterialImportFile[] = []
  const directories: string[][] = []
  const skipped: Array<{ name: string; reason: string }> = []

  /** 递归读取一个文件或目录，并把异常保留在导入结果中。 */
  const visit = async (candidate: string, dir: string[], isRoot: boolean, drop?: DroppedMaterial): Promise<void> => {
    let stat
    try {
      stat = await fsp.lstat(candidate)
      if (stat.isFile()) {
        files.push({ path: candidate, dir, read: drop?.read })
        return
      }
      if (!stat.isDirectory()) {
        skipped.push({ name: path.basename(candidate), reason: '不是文件或目录' })
        return
      }

      if (isRoot && destinationRoot) {
        const base = await fsp.realpath(candidate)
        const library = await fsp.realpath(destinationRoot)
        if (isSamePath(library, base) || isPathInside(library, base)) throw new Error('EINVAL: cannot import a library into itself')
      }
      const entries = await fsp.readdir(candidate, { withFileTypes: true })
      /* 根目录自身作为第一层目录段；其子目录再逐层追加 */
      const nextDir = isRoot ? [...dir, path.basename(candidate)] : dir
      directories.push(nextDir)
      for (const entry of entries) {
        if (ignoreMaterialEntry(entry.name) || entry.isSymbolicLink()) continue
        /* 只有子目录才把名字追加为新的目录段；文件直接归属当前目录 */
        await visit(path.join(candidate, entry.name), entry.isDirectory() ? [...nextDir, entry.name] : nextDir, false)
      }
    } catch (error) {
      // 仅对拖放项本身的 lstat 失败回退；不将目录、软链或其子项当作拖入的文件。
      if (drop && !stat && canRetryDrop(error)) {
        files.push({ path: null, name: drop.name, dir, read: drop.read })
        return
      }
      skipped.push({ name: path.basename(candidate), reason: (error as Error).message })
    }
  }

  for (const entry of filePaths) {
    if (typeof entry === 'string') await visit(entry, [], true)
    else if (entry.path) await visit(entry.path, [], true, entry)
    else files.push({ path: null, name: entry.name, dir: [], read: entry.read })
  }
  return { files, directories, skipped }
}

/** 首次同步迁移旧分组，之后按磁盘对账，包括外部的移动、更名和删除。 */
export async function syncMaterialLibrary(
  database: ProjectDatabase,
  userDataDir: string,
  configuredPath?: string,
): Promise<{ added: Material[]; folders: number }> {
  return new MaterialTree(database, materialLibraryRoot(userDataDir, configuredPath)).sync()
}

/** 拷贝到选中的真实目录，文件夹导入时按目录段建立子目录。 */
export async function importMaterialFiles(
  database: ProjectDatabase,
  userDataDir: string,
  files: Array<{ path: string; dir: string[] }>,
  options: ImportOptions = {},
) {
  return new MaterialTree(database, materialLibraryRoot(userDataDir, options.libraryPath)).importFiles(files, options)
}

/** 删除素材记录：文件移入素材库/.trash（可手动恢复），不直接销毁。 */
export async function trashMaterialFile(database: ProjectDatabase, userDataDir: string, material: Material, configuredPath?: string): Promise<void> {
  return new MaterialTree(database, materialLibraryRoot(userDataDir, configuredPath)).trash(material.id)
}

/** 生成不与数据库记录或磁盘文件冲突的全局文件名。 */
function uniqueMaterialName(root: string, name: string, occupied: Set<string>): string {
  const ext = path.extname(name)
  const stem = ext ? name.slice(0, -ext.length) : name
  let candidate = name
  for (let n = 2; occupied.has(candidate) || fs.lstatSync(path.join(root, candidate), { throwIfNoEntry: false }); n += 1) {
    candidate = `${stem}-${n}${ext}`
  }
  return candidate
}

/** 禁止把旧库并入自身的下级或上级，也禁止沿目标库中的软链写出库外。 */
async function ensureSubdirectory(root: string, relative: string) {
  let current = root
  for (const part of relative.split('/').filter(Boolean)) {
    if (part === '.' || part === '..' || part.includes('\\') || path.isAbsolute(part)) throw new Error('EINVAL: invalid library path')
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) throw new Error(`EEXIST: ${current}`)
    if (!stat) await fsp.mkdir(current)
  }
}

/** 跨磁盘移动素材；rename 失败时回退为复制后删除，避免迁移因卷不同中断。 */
async function moveMaterialFile(source: string, target: string): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true })
  try {
    await fsp.rename(source, target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await fsp.copyFile(source, target, fs.constants.COPYFILE_EXCL)
    try {
      await fsp.unlink(source)
    } catch (unlinkError) {
      await fsp.unlink(target).catch(() => undefined)
      throw unlinkError
    }
  }
}

/**
 * 将一个目录下未被记录占用的文件递归合并到目标素材库，保留 .trash。
 * @param moves 追加本次成功搬运的源路径和目标路径，供失败时反向恢复。
 * @returns 实际搬运的文件数量。
 */
async function mergeLibraryContents(source: string, target: string, occupied: Set<string>, moves: Array<{ source: string; target: string }>, cleanup: string[]): Promise<number> {
  if (!fs.existsSync(source) || isSamePath(source, target)) return 0
  let moved = 0
  const entries = await fsp.readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name)
    const targetPath = path.join(target, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      await ensureSubdirectory(target, entry.name)
      moved += await mergeLibraryContents(sourcePath, targetPath, new Set(), moves, cleanup)
      continue
    }
    if (!entry.isFile()) continue
    const relName = uniqueMaterialName(target, entry.name, occupied)
    const destination = path.join(target, relName)
    await moveMaterialFile(sourcePath, destination)
    moves.push({ source: sourcePath, target: destination })
    occupied.add(relName)
    moved += 1
  }
  // 空目录也是用户数据。仅在索引提交后清理源目录，回滚时原有空树仍然存在。
  cleanup.push(source)
  return moved
}

/**
 * 反向恢复本次已搬运的文件；按后进先出避免目录层级互相覆盖。
 * @param moves 已成功搬运的文件路径记录。
 * @returns 所有可回滚文件恢复完成时结束；源路径冲突时抛错。
 */
async function rollbackMaterialMoves(moves: Array<{ source: string; target: string }>): Promise<void> {
  for (const move of [...moves].reverse()) {
    if (!fs.existsSync(move.target)) continue
    if (fs.existsSync(move.source)) throw new Error(`无法回滚素材文件：源文件已存在 ${move.source}`)
    await moveMaterialFile(move.target, move.source)
  }
}

/**
 * 将历史项目目录、旧全局目录和当前自定义目录幂等迁移到目标素材库。
 * 返回实际移动的文件数；文件搬运失败时自动回滚，数据库改写只在所有文件搬运完成后一次性提交。
 */
export async function migrateMaterialsToGlobal(
  database: ProjectDatabase,
  userDataDir: string,
  configuredPath?: string,
  additionalSourceRoots: string[] = [],
): Promise<{ root: string; moved: number }> {
  const root = materialLibraryRoot(userDataDir, configuredPath)
  const rows = database.listMaterials()
  await fsp.mkdir(root, { recursive: true })
  const realRoot = await fsp.realpath(root)
  if (!(await fsp.lstat(root)).isDirectory()) throw new Error('EINVAL: invalid material root')
  const occupied = new Set(rows.filter((item) => !item.projectId).map((item) => item.relPath))
  const globalOwners = new Map(rows.filter((item) => !item.projectId).map((item) => [item.relPath, item.id]))
  const sources = new Set<string>()
  const legacyRoots = [materialLibraryRoot(userDataDir), path.join(userDataDir, LEGACY_MATERIAL_DIR_NAME)]
  const relocating = additionalSourceRoots.length > 0
  // 切换库只允许搬运用户选择的原库。兼容路径可能是整个默认项目根，不能把兄弟项目一起移走。
  for (const candidate of relocating ? additionalSourceRoots : legacyRoots) {
    if (!fs.lstatSync(candidate, { throwIfNoEntry: false })?.isDirectory()) {
      if (relocating) throw new Error('ENOENT: 原素材库无法访问')
      continue
    }
    const source = await fsp.realpath(candidate)
    if (isSamePath(source, realRoot)) continue
    if (isPathInside(realRoot, source) || isPathInside(source, realRoot)) {
      if (relocating) throw new Error('素材库目标位置不能与当前素材库相互嵌套')
      // 不区分大小写的卷上 FishboneLib 可能就是 FishBoneLib/Asset/Collect 的祖先。
      continue
    }
    sources.add(source)
  }

  let migrated = 0
  const moves: Array<{ source: string; target: string }> = []
  const cleanup: string[] = []
  try {
    const updates: Array<{ id: string; relPath: string }> = []
    for (const material of rows) {
      const rel = material.relPath.split(path.sep).join('/')
      if (rel.split('/').some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) throw new Error('EINVAL: invalid material path')
      const roots = [...legacyMaterialRoots(database, material), ...sources]
      if (!relocating && !material.projectId && isMaterialFileInRoot(path.join(root, rel), root)) continue
      const oldPath = roots.map((base) => {
        const candidate = safeMaterialPath(base, rel)
        return candidate && isMaterialFileInRoot(candidate, base) ? candidate : null
      }).find(Boolean)
      if (!oldPath && !material.projectId) continue
      const dir = path.posix.dirname(rel)
      if (dir !== '.') await ensureSubdirectory(root, dir)
      if (globalOwners.get(rel) === material.id) occupied.delete(rel)
      const relPath = uniqueMaterialName(root, rel, occupied)
      const target = path.join(root, relPath)
      if (oldPath && !isSamePath(oldPath, target)) {
        await moveMaterialFile(oldPath, target)
        moves.push({ source: oldPath, target })
        migrated += 1
      }
      updates.push({ id: material.id, relPath })
      occupied.add(relPath)
      globalOwners.set(relPath, material.id)
    }

    if (relocating) {
      for (const source of sources) migrated += await mergeLibraryContents(source, root, occupied, moves, cleanup)
    }
    database.migrateMaterialsToGlobal(updates)
    for (const dir of cleanup) await fsp.rmdir(dir).catch(() => undefined)
    if (migrated > 0) console.log(`[materials] 全局迁移完成：${migrated} 个文件`)
    return { root, moved: migrated }
  } catch (error) {
    try {
      await rollbackMaterialMoves(moves)
    } catch (rollbackError) {
      throw new Error(`${(error as Error).message}；迁移回滚失败：${(rollbackError as Error).message}`)
    }
    throw error
  }
}
