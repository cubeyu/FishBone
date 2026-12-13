import { promises as fsp } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import type { ProjectDatabase } from './db/project-database'
import type { Material, MaterialInput, MaterialKind } from '../shared/models'

/** 素材库固定目录名：收在项目文件夹下 */
export const MATERIAL_DIR_NAME = '素材库'

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic', '.heif', '.avif', '.bmp', '.svg'])
const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mkv'])
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.aac', '.ogg', '.flac'])

/** 按扩展名归类素材类型；未知类型归 other（网格里用通用文件卡） */
export function materialKindFromName(name: string): MaterialKind {
  const ext = path.extname(name).toLowerCase()
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (ext === '.pdf') return 'pdf'
  return 'other'
}

/** 项目的素材库根目录；项目还没有存储目录时返回 null */
export function materialLibraryRoot(database: ProjectDatabase, projectId: string): string | null {
  const project = database.getProject(projectId)
  if (!project?.directory) return null
  return path.join(project.directory, MATERIAL_DIR_NAME)
}

/** 素材文件绝对路径；记录或目录已不存在时返回 null */
export function materialAbsPath(database: ProjectDatabase, material: Material): string | null {
  const root = materialLibraryRoot(database, material.projectId)
  if (!root) return null
  const target = path.join(root, material.relPath)
  /* 防拼接逃逸：relPath 必须还在素材库内 */
  if (!target.startsWith(`${root}${path.sep}`)) return null
  return target
}

/** fishbone-media 协议可用的 URL：HEIC 由协议内部转 JPEG，其余直读 */
export function materialMediaUrl(database: ProjectDatabase, material: Material): string | null {
  const abs = materialAbsPath(database, material)
  return abs ? `fishbone-media://media?path=${encodeURIComponent(abs)}` : null
}

/**
 * 导入文件到项目素材库：拷贝进 <项目文件夹>/素材库/，重名自动追加序号，
 * 再登记元数据。任一文件失败只跳过该文件（返回 skipped），不中断整批。
 */
export async function importMaterialFiles(
  database: ProjectDatabase,
  projectId: string,
  filePaths: string[],
  options: { tags?: string[]; source?: 'manual' | 'agent'; folderId?: string | null } = {},
): Promise<{ added: Material[]; skipped: Array<{ name: string; reason: string }> }> {
  const root = materialLibraryRoot(database, projectId)
  if (!root) throw new Error('项目还没有存储目录，无法建立素材库')
  await fsp.mkdir(root, { recursive: true })

  const added: Material[] = []
  const skipped: Array<{ name: string; reason: string }> = []
  for (const filePath of filePaths) {
    try {
      const stat = await fsp.stat(filePath)
      if (!stat.isFile()) { skipped.push({ name: path.basename(filePath), reason: '不是文件' }); continue }
      const name = path.basename(filePath)
      const ext = path.extname(name)
      const stem = ext ? name.slice(0, -ext.length) : name

      /* 重名自动追加序号：a.png → a-2.png → a-3.png */
      let relPath = name
      for (let n = 2; fs.existsSync(path.join(root, relPath)); n += 1) {
        relPath = `${stem}-${n}${ext}`
      }
      const target = path.join(root, relPath)
      await fsp.copyFile(filePath, target)

      const input: MaterialInput = {
        projectId,
        folderId: options.folderId ?? null,
        relPath,
        name,
        kind: materialKindFromName(name),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        tags: options.tags ?? [],
        source: options.source ?? 'manual',
      }
      added.push(database.createMaterial(input))
    } catch (error) {
      skipped.push({ name: path.basename(filePath), reason: (error as Error).message })
    }
  }
  return { added, skipped }
}

/** 删除素材记录：文件移入素材库/.trash（可手动恢复），不直接销毁 */
export async function trashMaterialFile(database: ProjectDatabase, material: Material): Promise<void> {
  const root = materialLibraryRoot(database, material.projectId)
  const abs = materialAbsPath(database, material)
  database.deleteMaterial(material.id)
  if (!root || !abs) return
  try {
    await fsp.stat(abs)
  } catch { return /* 文件本来就不在，记录删掉即可 */ }
  const trashDir = path.join(root, '.trash')
  await fsp.mkdir(trashDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  let movedTo = path.join(trashDir, `${stamp}-${material.name}`)
  let n = 2
  while (fs.existsSync(movedTo)) { movedTo = path.join(trashDir, `${stamp}-${n}-${material.name}`); n += 1 }
  await fsp.rename(abs, movedTo)
}
