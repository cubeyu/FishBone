import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { VaultBinding, VaultDocEntry, VaultDocument } from '../../shared/models'
import { fileKindForExt, vaultFileTypeForPath } from '../../shared/file-types'
import type { ProjectDatabase } from '../db/project-database'
import { appDataDir, homeDir, tempDir } from '../platform-paths'
import { vaultIndexChanged } from '../search/changes'

const execFileAsync = promisify(execFile)

/** Electron 的 shell 只在桌面进程里存在；无窗口的 --mcp-http 进程不会被调用 */
function electronShell(): typeof import('electron').shell {
  const { shell } = require('electron') as typeof import('electron')
  return shell
}

/** 不做文档扫描的目录（Obsidian 元数据、Git、依赖等） */
const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', '.fishbone', 'node_modules', '.DS_Store'])
const HEIC_EXT = new Set(['.heic', '.heif'])

/** 去掉路径分隔符与非法字符，保留原文件名 */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * MAS 沙箱：由 Electron 主进程注入「按需申请目录访问权」的钩子。
 * Windows MCP Node 入口与验证脚本不注册，调用即为空操作。
 */
let directoryAccessHook: ((directory: string) => void) | null = null

export function setVaultDirectoryAccessHook(hook: ((directory: string) => void) | null): void {
  directoryAccessHook = hook
}

function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file'
  let safe = base
    .replace(/[\u0000-\u001f:*?"<>|]/g, '-')   // Windows 非法字符
    .replace(/[. ]+$/, '')                       // Windows 不允许结尾的点和空格
    .trim()
  if (!safe || safe === '.' || safe === '..') safe = 'file'
  if (WINDOWS_RESERVED.test(safe)) safe = `_${safe}`
  return safe
}

/** 文档内容指纹（sha256 前 12 位）：写前校验与回读核对都用它 */
export function contentRevision(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
}

/** 写入时携带的 expectedRevision 与磁盘当前内容不一致 */
export class VaultConflictError extends Error {
  constructor(readonly currentRevision: string | null) {
    super('文档已被其他会话修改')
    this.name = 'VaultConflictError'
  }
}

export class VaultService {
  constructor(private readonly database: ProjectDatabase) {}

  /** 绑定 Vault 根目录，并把路径持久化到数据库 */
  async bind(projectId: string, rootPath: string): Promise<VaultBinding> {
    const root = path.resolve(rootPath)
    /* 从 Obsidian 列表切库时可能还没有 bookmark：先按需恢复，再判断能否读盘 */
    directoryAccessHook?.(root)
    const stat = await fs.stat(root).catch(() => null)
    if (!stat) throw new Error('无法访问该目录：未授权或不存在，请在文件选择器中重新选择')
    if (!stat.isDirectory()) throw new Error('Vault 根路径必须是目录')
    /* 一个 Vault 只属于一个项目：权限锁、索引、MCP 读取都按项目隔离，共用会让两边串 */
    const owner = this.database.findProjectByVaultRoot(root, projectId)
    if (owner) throw new Error(`这个 Vault 已属于项目「${owner.name}」，一个知识库只能绑定一个项目。想给当前项目用，请先在那个项目里解绑。`)
    this.database.setVaultRoot(projectId, root)
    vaultIndexChanged(this.database, projectId)
    return { projectId, rootPath: root, connectedAt: new Date().toISOString() }
  }

  unbind(projectId: string): void {
    this.database.setVaultRoot(projectId, null)
    vaultIndexChanged(this.database, projectId)
  }

  /** 读取项目已绑定的 Vault 根目录 */
  async root(projectId: string): Promise<string> {
    const project = this.database.getProject(projectId)
    const root = project?.vaultRoot
    if (!root) throw new Error('项目尚未绑定 Vault')
    /* MCP 进程运行期间桌面端可能刚绑定了新库：每次读盘前按需恢复授权 */
    directoryAccessHook?.(root)
    const ok = await fs.stat(root).then((s) => s.isDirectory()).catch(() => false)
    if (!ok) throw new Error(`Vault 目录不存在：${root}`)
    return root
  }

  /**
   * 当前项目的知识库信息（一对一绑定下，菜单只显示这一条）。
   *
   * 不再列 Obsidian 登记过的全部库：里面既有别的项目已绑定的（绑不上），
   * 也有导入设计文件时在系统 temp 下建的临时库（几十条噪音）。
   * 换库走「打开本地仓库」选目录，新建走「创建新 Vault」。
   */
  async listKnownVaults(projectId?: string): Promise<Array<{ name: string; path: string }>> {
    const current = projectId ? this.database.getProject(projectId)?.vaultRoot : undefined
    if (!current) return []
    const ok = await fs.stat(current).then((s) => s.isDirectory()).catch(() => false)
    if (!ok) return []
    return [{ name: path.basename(current), path: current }]
  }

  /** 检查目录是否为 Obsidian 库（是否有 .obsidian 配置）*/
  async inspect(rootPath: string): Promise<{ hasConfig: boolean; mdCount: number; name: string }> {
    const root = path.resolve(rootPath)
    const stat = await fs.stat(root).catch(() => null)
    if (!stat || !stat.isDirectory()) throw new Error('目录不存在')
    const hasConfig = await fs.stat(path.join(root, '.obsidian')).then((s) => s.isDirectory()).catch(() => false)
    let mdCount = 0
    const count = async (dir: string): Promise<void> => {
      const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const item of items) {
        if (item.isDirectory()) {
          if (SKIP_DIRS.has(item.name) || item.name.startsWith('.')) continue
          await count(path.join(dir, item.name))
        } else if (item.name.toLowerCase().endsWith('.md')) mdCount += 1
      }
    }
    await count(root)
    return { hasConfig, mdCount, name: path.basename(root) }
  }

  /** 给任意目录补齐 .obsidian 配置（初始化成 Obsidian 库） */
  async initConfig(rootPath: string): Promise<void> {
    const root = path.resolve(rootPath)
    const stat = await fs.stat(root).catch(() => null)
    if (!stat || !stat.isDirectory()) throw new Error('目录不存在')
    await this.ensureObsidianConfig(root)
  }

  /** 在当前项目目录下创建并绑定一个全新的 Vault */
  async createInProject(projectId: string): Promise<VaultBinding> {
    const project = this.database.getProject(projectId)
    if (!project) throw new Error('项目不存在')
    if (!project.directory) throw new Error('项目还没有文件夹，请先设置项目文件夹')
    const exists = await fs.stat(project.directory).then((s) => s.isDirectory()).catch(() => false)
    if (!exists) throw new Error(`项目文件夹不存在：${project.directory}`)

    const vaultRoot = path.join(project.directory, '知识库')
    await fs.mkdir(vaultRoot, { recursive: true })
    await this.ensureObsidianConfig(vaultRoot)
    await this.scaffold(vaultRoot, project)
    await this.ensureRegisteredVault(vaultRoot).catch(() => undefined)
    return this.bind(projectId, vaultRoot)
  }

  /** 写入 .obsidian/app.json（已存在则跳过） */
  private async ensureObsidianConfig(root: string): Promise<void> {
    const dir = path.join(root, '.obsidian')
    await fs.mkdir(dir, { recursive: true })
    const appJson = path.join(dir, 'app.json')
    const exists = await fs.stat(appJson).then(() => true).catch(() => false)
    if (exists) return
    await fs.writeFile(appJson, JSON.stringify({
      newFileLocation: 'current',
      attachmentFolderPath: 'assets',
      showUnsupportedFiles: false,
    }, null, 2), 'utf8')
  }

  /** 新库的初始文档（只在文件不存在时写入） */
  private async scaffold(root: string, project: { name: string; description?: string; types?: string[] }): Promise<void> {
    const writeIfAbsent = async (relative: string, content: string): Promise<void> => {
      const full = path.join(root, relative)
      const exists = await fs.stat(full).then(() => true).catch(() => false)
      if (exists) return
      await fs.mkdir(path.dirname(full), { recursive: true })
      await fs.writeFile(full, content, 'utf8')
    }

    await writeIfAbsent('欢迎.md', [
      '# 欢迎使用知识库',
      '',
      `当前项目：**${project.name}**`,
      '',
      '这个知识库由 FishBone 自动创建，可以直接用 Obsidian 打开。',
      '',
      '- 在 FishBone 里浏览、搜索、预览文档',
      '- 需要编辑时点「在 Obsidian 打开」继续写',
      '- 支持嵌套文件夹与 `[[双链]]`',
      '',
      '## 建议的整理方式',
      '',
      '1. 需求与讨论记录放在 `01 需求`',
      '2. 方案与接口设计放在 `02 设计`',
      '3. 临时笔记与调研放在 `03 记录`',
    ].join('\n') + '\n')

    await writeIfAbsent('00 索引/项目总览.md', [
      `# ${project.name} 项目总览`,
      '',
      '## 基本信息',
      '',
      `- 项目名称：${project.name}`,
      `- 项目类型：${project.types && project.types.length > 0 ? project.types.join('、') : '未填写'}`,
      `- 项目简介：${project.description || '未填写'}`,
      '',
      '## 索引',
      '',
      '- [[欢迎]] 使用说明',
      '',
      '> 在这里维护项目背景、目标与关键决策，方便随时回看。',
    ].join('\n') + '\n')
  }

  /** 只返回文档元数据，不读取正文（大库也能快速加载） */
  async listDocuments(projectId: string): Promise<VaultDocEntry[]> {
    const root = await this.root(projectId)
    const entries: VaultDocEntry[] = []
    const walk = async (dir: string): Promise<void> => {
      const items = await fs.readdir(dir, { withFileTypes: true })
      for (const item of items) {
        if (item.isDirectory()) {
          if (SKIP_DIRS.has(item.name)) continue
          await walk(path.join(dir, item.name))
          continue
        }
        if (!item.isFile() || item.name.startsWith('.')) continue
        const ext = path.extname(item.name).toLowerCase()
        const kind = fileKindForExt(ext)
        const full = path.join(dir, item.name)
        const stat = await fs.stat(full)
        const relative = path.relative(root, full).split(path.sep).join('/')
        entries.push({
          path: relative,
          title: path.basename(item.name, path.extname(item.name)),
          dir: path.dirname(relative) === '.' ? '' : path.dirname(relative),
          size: stat.size,
          updatedAt: stat.mtime.toISOString(),
          kind,
          ext,
        })
      }
    }
    await walk(root)
    return entries.sort((a, b) => a.path.localeCompare(b.path))
  }

  /** 一次遍历复用 Dirent，无需逐文件 stat。MCP 可按相对路径过滤整个分支，首页默认不过滤。 */
  async countEntries(projectId: string, include?: (relativePath: string) => boolean): Promise<{ docs: number; folders: number }> {
    const root = await this.root(projectId)
    let docs = 0
    let folders = 0
    const walk = async (dir: string, countFolders: boolean): Promise<void> => {
      const items = await fs.readdir(dir, { withFileTypes: true })
      for (const item of items) {
        if (include && !include(path.relative(root, path.join(dir, item.name)).split(path.sep).join('/'))) continue
        if (item.isDirectory()) {
          if (SKIP_DIRS.has(item.name)) continue
          // 与列表一致：隐藏目录内的文件计入条目数，但隐藏分支不计入目录数。
          const visibleFolder = countFolders && !item.name.startsWith('.')
          if (visibleFolder) folders += 1
          await walk(path.join(dir, item.name), visibleFolder)
        } else if (item.isFile() && !item.name.startsWith('.')) {
          docs += 1
        }
      }
    }
    await walk(root, true)
    return { docs, folders }
  }

  /** 列出 Vault 内所有文件夹（含空目录），配合文档列表构建目录树 */
  async listFolders(projectId: string): Promise<string[]> {
    const root = await this.root(projectId)
    const folders: string[] = []
    const walk = async (dir: string): Promise<void> => {
      const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const item of items) {
        if (!item.isDirectory() || SKIP_DIRS.has(item.name) || item.name.startsWith('.')) continue
        const full = path.join(dir, item.name)
        folders.push(path.relative(root, full).split(path.sep).join('/'))
        await walk(full)
      }
    }
    await walk(root)
    return folders.sort()
  }

  async read(projectId: string, relativePath: string): Promise<VaultDocument> {
    const root = await this.root(projectId)
    const fullPath = this.resolveInside(root, relativePath)
    const content = await fs.readFile(fullPath, 'utf8')
    const stat = await fs.stat(fullPath)
    return {
      path: path.relative(root, fullPath).split(path.sep).join('/'),
      title: path.basename(fullPath, path.extname(fullPath)),
      content,
      updatedAt: stat.mtime.toISOString(),
      size: stat.size,
      revision: contentRevision(content),
    }
  }

  /** 新建文档（Markdown 或 .dbml 等已注册的文本类型），返回其元数据 */
  async createDocument(projectId: string, relativePath: string, content = ''): Promise<VaultDocEntry> {
    const root = await this.root(projectId)
    const withExt = relativePath.toLowerCase().endsWith('.md') || vaultFileTypeForPath(relativePath)?.kind === 'text' ? relativePath : `${relativePath}.md`
    const fullPath = this.resolveInside(root, withExt)
    await fs.access(fullPath).then(
      () => { throw new Error('同名文档已存在') },
      () => undefined,
    )
    await fs.mkdir(path.dirname(fullPath), { recursive: true })
    await fs.writeFile(fullPath, content, 'utf8')
    const stat = await fs.stat(fullPath)
    const relative = path.relative(root, fullPath).split(path.sep).join('/')
    vaultIndexChanged(this.database, projectId, relative)
    return {
      path: relative,
      title: path.basename(fullPath, path.extname(fullPath)),
      dir: path.dirname(relative) === '.' ? '' : path.dirname(relative),
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    }
  }

  /** 读取文档当前 revision；文件不存在返回 null */
  async revisionOf(projectId: string, relativePath: string): Promise<string | null> {
    const root = await this.root(projectId)
    const fullPath = this.resolveInside(root, relativePath)
    const content = await fs.readFile(fullPath, 'utf8').catch(() => null)
    return content === null ? null : contentRevision(content)
  }

  /**
   * 保存文档正文（Markdown 或 .dbml 等已注册的文本类型）。
   * @param expectedRevision 传入时先比对当前内容指纹，不一致抛 VaultConflictError，避免覆盖别人刚写入的版本
   */
  async writeDocument(projectId: string, relativePath: string, content: string, expectedRevision?: string): Promise<VaultDocEntry> {
    const root = await this.root(projectId)
    const fullPath = this.resolveInside(root, relativePath)
    if (!fullPath.toLowerCase().endsWith('.md') && vaultFileTypeForPath(fullPath)?.kind !== 'text') throw new Error('只能保存 Markdown 或已注册的文本类型文档')
    if (expectedRevision !== undefined) {
      const current = await fs.readFile(fullPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error?.code === 'ENOENT') return null
        throw error
      })
      const actual = current === null ? null : contentRevision(current)
      if (actual !== expectedRevision) throw new VaultConflictError(actual)
    }
    await fs.writeFile(fullPath, content, 'utf8')
    const stat = await fs.stat(fullPath)
    const relative = path.relative(root, fullPath).split(path.sep).join('/')
    vaultIndexChanged(this.database, projectId, relative)
    return {
      path: relative,
      title: path.basename(fullPath, path.extname(fullPath)),
      dir: path.dirname(relative) === '.' ? '' : path.dirname(relative),
      size: stat.size,
      updatedAt: stat.mtime.toISOString(),
    }
  }

  /** 把拖入的图片/视频写入 Vault 的附件目录，返回相对路径 */
  async importAsset(projectId: string, input: { fileName: string; dataBase64: string; subdir?: string }): Promise<{ path: string; kind: 'image' | 'video' | 'other' }> {
    const root = await this.root(projectId)
    const subdir = (input.subdir ?? 'assets').replace(/^\.?\/+/, '').replace(/\/+$/, '')
    const dir = this.resolveInside(root, subdir)
    await fs.mkdir(dir, { recursive: true })

    let safeName = sanitizeFileName(input.fileName || 'file')
    let ext = path.extname(safeName).toLowerCase()
    const buffer = Buffer.from(input.dataBase64, 'base64')
    const detectedKind = fileKindForExt(ext)
    const kind: 'image' | 'video' | 'other' =
      detectedKind === 'image' ? 'image' : detectedKind === 'video' ? 'video' : 'other'

    // HEIC/HEIF：浏览器无法解码，先转成 JPEG 再入库
    if (HEIC_EXT.has(ext)) {
      const converted = await this.convertHeicBuffer(buffer)
      if (converted) {
        const base = safeName.slice(0, -ext.length)
        safeName = `${base}.jpg`
        ext = '.jpg'
        const jpeg = converted
        return this.writeAssetFile(dir, safeName, ext, jpeg, 'image', root)
      }
      throw new Error('HEIC 转换失败，请确认系统可用 sips 命令')
    }

    // 同名文件自动加序号，避免覆盖
    let target = path.join(dir, safeName)
    let index = 1
    while (await fs.stat(target).then(() => true).catch(() => false)) {
      const base = path.basename(safeName, ext)
      target = path.join(dir, `${base}-${index}${ext}`)
      index += 1
    }
    await fs.writeFile(target, buffer)
    const relative = path.relative(root, target).split(path.sep).join('/')
    if (/\.md$/i.test(relative)) vaultIndexChanged(this.database, projectId, relative)
    return { path: relative, kind }
  }

  /** 写入附件文件并返回相对路径（自动处理重名） */
  private async writeAssetFile(
    dir: string, safeName: string, ext: string, buffer: Buffer,
    kind: 'image' | 'video' | 'other', root: string,
  ): Promise<{ path: string; kind: 'image' | 'video' | 'other' }> {
    let target = path.join(dir, safeName)
    let index = 1
    while (await fs.stat(target).then(() => true).catch(() => false)) {
      const base = path.basename(safeName, ext)
      target = path.join(dir, `${base}-${index}${ext}`)
      index += 1
    }
    await fs.writeFile(target, buffer)
    const relative = path.relative(root, target).split(path.sep).join('/')
    return { path: relative, kind }
  }

  /** 用系统 sips 把 HEIC/HEIF 内容转成 JPEG；不支持的平台返回 null */
  async convertHeicBuffer(buffer: Buffer): Promise<Buffer | null> {
    if (process.platform !== 'darwin') return null
    const tmpDir = path.join(tempDir(), 'fishbone-heic')
    await fs.mkdir(tmpDir, { recursive: true })
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    const input = path.join(tmpDir, `${stamp}-in.heic`)
    const output = path.join(tmpDir, `${stamp}-out.jpg`)
    try {
      await fs.writeFile(input, buffer)
      await execFileAsync('sips', ['-s', 'format', 'jpeg', input, '--out', output])
      return await fs.readFile(output)
    } catch (error) {
      console.warn('[vault] HEIC 转换失败:', (error as Error).message)
      return null
    } finally {
      await fs.rm(input, { force: true }).catch(() => undefined)
      await fs.rm(output, { force: true }).catch(() => undefined)
    }
  }

  /** 把已存在的 HEIC 文件转成 JPEG，缓存到临时目录，返回缓存路径 */
  async ensureJpegPreview(absPath: string): Promise<string | null> {
    if (process.platform !== 'darwin') return null
    const stat = await fs.stat(absPath).catch(() => null)
    if (!stat) return null
    const key = createHash('sha1').update(`${absPath}:${stat.mtimeMs}:${stat.size}`).digest('hex')
    const cacheDir = path.join(tempDir(), 'fishbone-heic-cache')
    await fs.mkdir(cacheDir, { recursive: true })
    const cached = path.join(cacheDir, `${key}.jpg`)
    const hit = await fs.stat(cached).then((s) => s.size > 0).catch(() => false)
    if (hit) return cached
    try {
      await execFileAsync('sips', ['-s', 'format', 'jpeg', absPath, '--out', cached])
      return cached
    } catch (error) {
      console.warn('[vault] HEIC 预览转码失败:', (error as Error).message)
      return null
    }
  }

  /** 允许通过自定义协议读取的目录（所有项目的 Vault 与项目文件夹） */
  allowedMediaRoots(): string[] {
    const roots: string[] = []
    for (const project of this.database.listProjects()) {
      if (project.vaultRoot) roots.push(project.vaultRoot)
      if (project.directory) roots.push(project.directory)
    }
    return roots.filter(Boolean)
  }

  /** 判断绝对路径是否位于允许的目录内 */
  isMediaAllowed(absPath: string): boolean {
    const target = path.resolve(absPath)
    return this.allowedMediaRoots().some((root) => {
      const base = path.resolve(root)
      return target === base || target.startsWith(`${base}${path.sep}`)
    })
  }

  /** 打开文件流（供媒体协议支持 Range 请求） */
  createMediaStream(absPath: string, start?: number, end?: number): ReturnType<typeof createReadStream> {
    return createReadStream(absPath, start != null ? { start, end } : undefined)
  }

  /** 删除文档或文件夹：移入 Vault 的 .trash，保留可恢复 */
  async trashPath(projectId: string, relativePath: string): Promise<{ movedTo: string }> {
    const root = await this.root(projectId)
    const target = this.resolveInside(root, relativePath)
    if (target === root) throw new Error('不能删除 Vault 根目录')

    const stat = await fs.stat(target).catch(() => null)
    if (!stat) throw new Error('目标不存在或已被删除')

    const trashDir = path.join(root, '.trash')
    await fs.mkdir(trashDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    let movedTo = path.join(trashDir, `${stamp}-${path.basename(target)}`)
    let index = 1
    while (await fs.stat(movedTo).then(() => true).catch(() => false)) {
      movedTo = path.join(trashDir, `${stamp}-${index}-${path.basename(target)}`)
      index += 1
    }
    await fs.rename(target, movedTo)
    vaultIndexChanged(this.database, projectId, path.relative(root, target).split(path.sep).join('/'))
    return { movedTo: path.relative(root, movedTo).split(path.sep).join('/') }
  }

  /** 在 Vault 内移动文档/文件夹（收拢整理用；to 可以是目标文件夹，会保留原文件名） */
  async moveDocument(projectId: string, fromRelative: string, toRelative: string): Promise<{ path: string }> {
    const root = await this.root(projectId)
    const from = this.resolveInside(root, fromRelative)
    if (from === root) throw new Error('不能移动 Vault 根目录')
    const stat = await fs.stat(from).catch(() => null)
    if (!stat) throw new Error('源不存在或已被删除')

    let to = this.resolveInside(root, toRelative)
    // 目标是已存在的文件夹（或以 / 结尾）→ 移入该文件夹并保留原文件名
    const toStat = await fs.stat(to).catch(() => null)
    if (toStat?.isDirectory() || toRelative.endsWith('/') || toRelative.endsWith('\\')) {
      await fs.mkdir(to, { recursive: true })
      to = path.join(to, path.basename(from))
    }
    if (to === from) return { path: path.relative(root, to).split(path.sep).join('/') }
    await fs.access(to).then(
      () => { throw new Error('目标位置已有同名文件') },
      () => undefined,
    )
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.rename(from, to)
    vaultIndexChanged(this.database, projectId, path.relative(root, from).split(path.sep).join('/'), path.relative(root, to).split(path.sep).join('/'))
    return { path: path.relative(root, to).split(path.sep).join('/') }
  }

  /** 在 Vault 内新建文件夹（支持用 / 分隔的多级） */
  async createFolder(projectId: string, relativePath: string): Promise<string> {
    const root = await this.root(projectId)
    const fullPath = this.resolveInside(root, relativePath)
    const existing = await fs.stat(fullPath).catch(() => null)
    if (existing && !existing.isDirectory()) throw new Error('同名文件已存在，无法创建文件夹')
    await fs.mkdir(fullPath, { recursive: true })
    return path.relative(root, fullPath).split(path.sep).join('/')
  }

  /** 在访达中显示该文档 */
  async reveal(projectId: string, relativePath?: string): Promise<void> {
    const root = await this.root(projectId)
    const target = relativePath ? this.resolveInside(root, relativePath) : root
    electronShell().showItemInFolder(target)
  }

  /**
   * 库内相对路径 → 本机完整路径，供「复制文件路径」使用。
   * 只查绑定记录并做字符串拼接，不触盘：MAS 沙箱下不会触发目录授权弹窗，目录暂不可访问时也复制得出。
   */
  async absolutePath(projectId: string, relativePath: string): Promise<string> {
    const root = this.database.getProject(projectId)?.vaultRoot
    if (!root) throw new Error('项目尚未绑定 Vault')
    return this.resolveInside(path.resolve(root), relativePath)
  }

  /** 检测本机是否安装 Obsidian（按平台选择探测方式） */
  async obsidianStatus(): Promise<{ installed: boolean; appPath?: string }> {
    const exists = async (target: string) =>
      fs.stat(target).then((s) => s.isDirectory() || s.isFile()).catch(() => false)

    if (process.platform === 'darwin') {
      const fromSpotlight = await execFileAsync('mdfind', ['kMDItemCFBundleIdentifier == "md.obsidian"'])
        .then((r) => r.stdout.split('\n').map((line) => line.trim()).filter(Boolean))
        .catch(() => [] as string[])
      const bundle = fromSpotlight.find((item) => item.endsWith('.app'))
      if (bundle) return { installed: true, appPath: bundle }

      const candidates = [
        '/Applications/Obsidian.app',
        `${homeDir()}/Applications/Obsidian.app`,
        '/Applications/工作效率/Obsidian.app',
      ]
      for (const candidate of candidates) {
        if (await exists(candidate)) return { installed: true, appPath: candidate }
      }
      return { installed: false }
    }

    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA ?? path.join(homeDir(), 'AppData', 'Local')
      const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
      const candidates = [
        path.join(localAppData, 'Programs', 'Obsidian', 'Obsidian.exe'),
        path.join(localAppData, 'Obsidian', 'Obsidian.exe'),
        path.join(programFiles, 'Obsidian', 'Obsidian.exe'),
        path.join(localAppData, 'Programs', 'obsidian', 'Obsidian.exe'),
      ]
      for (const candidate of candidates) {
        if (await exists(candidate)) return { installed: true, appPath: candidate }
      }
      // 已安装并注册过协议时，注册表会有 obsidian:// 处理器，用 config 目录兜底判断
      const configDir = path.join(appDataDir(), 'obsidian')
      if (await exists(configDir)) return { installed: true, appPath: undefined }
      return { installed: false }
    }

    // Linux：PATH 里的可执行文件或常见包管理安装位置
    const fromWhich = await execFileAsync('which', ['obsidian'])
      .then((r) => r.stdout.trim())
      .catch(() => '')
    if (fromWhich) return { installed: true, appPath: fromWhich }
    const linuxCandidates = ['/usr/bin/obsidian', '/usr/local/bin/obsidian', '/snap/bin/obsidian']
    for (const candidate of linuxCandidates) {
      if (await exists(candidate)) return { installed: true, appPath: candidate }
    }
    return { installed: false }
  }

  /**
   * 用 Obsidian 打开文档或整个库。
   * Obsidian 只认它自己登记过的库，所以先确保该目录已写入 obsidian.json，再用 vault + file 打开。
   */
  async openInObsidian(projectId: string, relativePath?: string): Promise<{ url: string; needsRestart: boolean; needsInstall: boolean }> {
    const root = await this.root(projectId)
    const status = await this.obsidianStatus()
    if (!status.installed) return { url: '', needsRestart: false, needsInstall: true }
    const vaultName = path.basename(root)
    const registeredNow = await this.ensureRegisteredVault(root)

    const params = [`vault=${encodeURIComponent(vaultName)}`]
    if (relativePath) {
      const relative = relativePath.replace(/\.md$/i, '')
      params.push(`file=${encodeURIComponent(relative)}`)
    }
    const url = `obsidian://open?${params.join('&')}`

    // Obsidian 运行中不会热加载库列表：刚写入或配置比进程更新时先不唤起，避免它弹「Vault not found」
    if (registeredNow || await this.obsidianConfigIsStale()) return { url, needsRestart: true, needsInstall: false }

    const ok = await electronShell().openExternal(url).then(() => true).catch(() => false)
    if (!ok) throw new Error('无法唤起 Obsidian，请确认已安装')
    return { url, needsRestart: false, needsInstall: false }
  }

  /** Obsidian 正在运行、且库列表配置比进程启动时间更新 → 需要重启 Obsidian 才能生效（仅 macOS 可查进程启动时间） */
  private async obsidianConfigIsStale(): Promise<boolean> {
    // 沙箱内 pgrep/ps 看不到别的进程，直接跳过
    if (process.platform !== 'darwin' || process.mas) return false
    const configPath = path.join(appDataDir(), 'obsidian', 'obsidian.json')
    const pidOutput = await execFileAsync('pgrep', ['-x', 'Obsidian']).then((r) => r.stdout).catch(() => '')
    const pid = pidOutput.split('\n')[0]?.trim()
    if (!pid) return false

    const startOutput = await execFileAsync('ps', ['-o', 'lstart=', '-p', pid]).then((r) => r.stdout).catch(() => '')
    const startedAt = Date.parse(startOutput.trim())
    if (!Number.isFinite(startedAt)) return false

    const stat = await fs.stat(configPath).catch(() => null)
    if (!stat) return false
    return stat.mtimeMs > startedAt
  }

  /** 把目录登记进 Obsidian 的库列表（已登记则跳过） */
  private async ensureRegisteredVault(root: string): Promise<boolean> {
    // MAS 沙箱下 appData 指向应用容器，写不到 Obsidian 的真实配置；
    // 用户在 Obsidian 里「打开文件夹作为库」一次即可，这里不再假装已登记
    if (process.mas) return false
    const configPath = path.join(appDataDir(), 'obsidian', 'obsidian.json')
    let parsed: { vaults?: Record<string, { path?: string; ts?: number; open?: boolean }> } = {}
    try {
      const raw = await fs.readFile(configPath, 'utf8')
      parsed = JSON.parse(raw) as typeof parsed
    } catch {
      parsed = { vaults: {} }
    }
    parsed.vaults ??= {}
    const exists = Object.values(parsed.vaults).some((value) => value?.path === root)
    if (exists) return false
    const id = randomBytes(8).toString('hex')
    parsed.vaults[id] = { path: root, ts: Date.now() }
    await fs.writeFile(configPath, JSON.stringify(parsed), 'utf8').catch(() => undefined)
    return true
  }



  /** 把相对路径限制在 Vault 根目录内，防止越界 */
  private resolveInside(root: string, relativePath: string): string {
    if (path.isAbsolute(relativePath)) throw new Error('Vault 路径必须是相对路径')
    const fullPath = path.resolve(root, relativePath)
    if (fullPath !== root && !fullPath.startsWith(`${root}${path.sep}`)) throw new Error('Vault 路径越界')
    return fullPath
  }
}
