import { nativeT } from './native-messages'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, net, protocol, safeStorage, screen, shell } from 'electron'
import { currentLocale, registerLanguage } from './language'
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { promises as fsp } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import os from 'node:os'
import { registerTaokoPlay } from './taokoplay'
import { registerUpdater } from './updater'
import { ActivityRecorder, emptyActivitySnapshot, type ActivityDescriptor } from './activity-feed'
import type { ActivitySnapshot, CallRecordQuery,
  CallStatsQuery } from '../shared/activity'
import { DesktopPet } from './desktop-pet'
import { CaptureInbox } from './capture/capture-inbox'
import { CaptureWindow } from './capture/capture-window'
import { createCapturedItem } from './capture/capture-actions'
import { measureProjectFolder } from './project-folder-size'
import { probeGitRepo, gitMultiStats, discoverGitRepos, readGitSnapshot } from './git-repo'
import { openGitSnapshotStore, takeGitSnapshots, queryGitHistory, queryGitHeatmap, readLatestSnapshots, localHourKey, type GitSnapshotProgress } from './git-snapshots'
import { ProjectDatabase } from './db/project-database'
import { listVersionAppStoreCopyViews, saveVersionAppStoreCopy } from './appstore-copy'
import { SavedAppsService } from './appstore/saved-apps'
import { appleContext } from './appstore/rule-context'
import { DiscoveryService } from './discovery/service'
import { DiscoveryAccountStore } from './discovery/accounts'
import { createDiscoveryAccountCipher } from './discovery/account-cipher'
import { DiscoveryIconCache } from './discovery/icon-cache'
import { DiscoveryMediaCache } from './discovery/media-cache'
import { copyDiscoveryCollection, migrateDiscoveryCollection, writeDiscoveryFavorites } from './discovery/collection'
import { openCookieLoginWindow } from './discovery/login-window'
import { BrowserSource } from './discovery/browser-source'
import { downloadDiscoveryMedia } from './discovery/media-download'
import { isXhsLoginUrl, verifyXhsLogin } from './discovery/xiaohongshu'
import type { DiscoveryAccountInput, DiscoveryAction, DiscoveryDownloadInput, DiscoveryLoginInput, DiscoveryParamValues, DiscoveryQuery, DiscoveryRule } from '../shared/discovery'
import { SavedAppImages } from './appstore/app-images'
import { TranslateService } from './appstore/translate'
import type { SavedAppChartType, SavedAppImportItem, SavedAppReviewSort } from '../shared/saved-apps'
import type { SaveVersionAppStoreCopyInput } from '../shared/appstore-copy'
import { storeAttachment } from './attachment-storage'
import { VaultService, setVaultDirectoryAccessHook } from './vault/vault-service'
import * as dbmlParse from '@dbml/parse'
import { createDbmlCompiler, parseDbmlWith, serializeDbml } from '../shared/dbml-model'
import { introspectSqliteFile } from './knowledge-design/sqlite-introspect'
import { apiDesignFromOpenApi, parseOpenApiText } from './knowledge-design/api-design-normalize'
import { importDesignFile, designFileName, designTargetPath, endpointsToOpenApi, stringifyYaml } from './knowledge-design/design-files'
import { type Project } from '../shared/models'
import { VaultPermissionService } from './vault/vault-permissions'
import { getKnowledgeSearch } from './search/knowledge-search'
import { ensureDirectoryAccess, forgetDirectoryBookmark, rememberDirectoryBookmark, restoreDirectoryBookmarks } from './sandbox-bookmarks'
import { AppSettings } from './app-settings'
import { AiConfigStore } from './ai-config-store'
import { queryAiChannelUsage } from './ai-usage'
import { ensureProjectFolder, moveProjectFolder, projectManifestContents } from './project-folder'
import { expandMaterialImportPaths, isMaterialFileInRoot, migrateMaterialsToGlobal, materialLibraryRoot, materialLibraryDestination, materialAbsPath, materialMediaUrl } from './materials'
import { MaterialTree, sinceDiskWrite } from './material-tree'
import { receiveMaterialDrop, type DroppedMaterial } from './material-drop'
import { watchMaterialLibrary } from './material-watch'
import { getMaterialDetails } from './material-metadata'
import { importProjectFolder, inspectProjectFolder, type ImportFolderInput } from './project-import'
import { McpService } from './mcp/mcp-service'
import { CORE_TOOL_NAMES, MCP_TOOLS, MCP_TOOL_GROUPS, readMcpConfig, writeMcpConfig, mcpConfigPath, createMcpAccessKey, createMcpAccessToken, type McpHttpConfig, type McpAccessKey } from './mcp/mcp-server'
import { listBundledSkills } from './mcp/mcp-skills'
import { applySkillUpdate, inspectSkillInstallations, repairSkillReceipt, skillInstallRoots } from './skills/skill-installations'
import { startMcpHttpServer } from './mcp/mcp-http'
import { isCliSender, runCliAction, type CliAction } from './cli-install'
import type { CollectionPathInfo, McpToolProfile, VersionBuildInput, VersionContainerInput, WindowMaterial } from '../shared/desktop-api'
import type { ProjectType } from '../shared/models'
import { DATA_CHANGED_CHANNEL, type DataChangeDomain, type DataChangedEvent } from '../shared/data-change'
import { ICON_SCHEME, decodeDataUrl, parseIconRequest } from './project-icon'
import type { VersionPageQuery } from '../shared/version-page'
import type { TaskKind, TaskPageQuery } from '../shared/task-page'
import type { ReleaseVersionStatus } from '../shared/models'

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // 知识库媒体：只读取已登记 Vault / 项目文件夹内的文件
  { scheme: 'fishbone-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  // HTML 网页预览：同一套 Vault 目录，保留相对路径结构，供 iframe 渲染
  {
    scheme: 'fishbone-preview',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
  // 项目图标：数据库里是 650KB 的 data URL，列表全量返回就是 2MB；
  // 换成 URL 后 <img> 用法不变，且由 Chromium 按 URL 缓存，后续渲染零 IPC
  { scheme: ICON_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

const RENDERER_DIR = path.join(__dirname, '../renderer')
// 用已经裁好圆角/留白的 Dock 图标；app-icon.png 是满幅主稿，只给打包脚本用
const APP_ICON = process.env.VITE_DEV_SERVER_URL
  ? path.join(app.getAppPath(), 'src/renderer/public/branding/app-icon-dock.png')
  : path.join(RENDERER_DIR, 'branding/app-icon-dock.png')

process.on('uncaughtException', (error) => {
  console.error('[main] uncaughtException:', error)
})
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason)
})

// Windows 任务栏分组与通知需要稳定的 AppUserModelID
if (process.platform === 'win32') app.setAppUserModelId('com.fishbone.desktop')

/* 开发模式（VITE_DEV_SERVER_URL）默认使用独立 userData：DB、附件、localStorage 与正式版完全分开，
   避免 pnpm dev 打开甚至写坏正式数据。FISHBONE_DEV_PROFILE 可指定目录；
   需要连正式数据时设 FISHBONE_SHARED_PROFILE=1，或用 FISHBONE_USER_DATA 指定一个目录 */
if (process.env.VITE_DEV_SERVER_URL && !process.env.FISHBONE_SHARED_PROFILE && !process.env.FISHBONE_USER_DATA) {
  const devUserData = process.env.FISHBONE_DEV_PROFILE || path.join(app.getPath('appData'), 'FishBone Dev')
  fs.mkdirSync(devUserData, { recursive: true })
  app.setPath('userData', devUserData)
}

/* 可用 FISHBONE_USER_DATA 隔离数据目录（自动化测试用）：同时重定向 Electron userData，
   单实例锁/缓存都随之隔离，才能与正在运行的正式版并存（否则锁同目录会直接 quit） */
const userDataDir = process.env.FISHBONE_USER_DATA
  ? (fs.mkdirSync(process.env.FISHBONE_USER_DATA, { recursive: true }), process.env.FISHBONE_USER_DATA)
  : app.getPath('userData')
if (process.env.FISHBONE_USER_DATA) app.setPath('userData', userDataDir)
const databasePath = path.join(userDataDir, 'fishbone.sqlite')

/**
 * 旧版本（开发版数据目录 fishbone-desktop-client）迁移到正式目录。
 * 只在目标库缺失时复制，不删除也不覆盖旧文件，避免任何数据丢失。
 */
function migrateLegacyDatabase(): void {
  if (fs.existsSync(databasePath)) return
  const legacy = path.join(path.dirname(userDataDir), 'fishbone-desktop-client', 'fishbone.sqlite')
  if (!fs.existsSync(legacy)) return
  try {
    fs.mkdirSync(userDataDir, { recursive: true })
    fs.copyFileSync(legacy, databasePath)
    console.log('[db] 已从旧数据目录迁移数据库:', legacy)
  } catch (error) {
    console.warn('[db] 迁移旧数据库失败:', (error as Error).message)
  }
}

/* 知识库读盘前按需恢复目录授权（MAS）：VaultService 不直接依赖 electron，由主进程注入 */
setVaultDirectoryAccessHook(ensureDirectoryAccess)

const isMcpHttpMode = process.argv.includes('--mcp-http')

migrateLegacyDatabase()

// MCP HTTP 无窗口模式：由 --mcp-http 拉起，用于服务器/CI 常驻

let mainWindow: BrowserWindow | null = null
let attachTaokoPlayWindow: ReturnType<typeof registerTaokoPlay> | undefined
let pet: DesktopPet
let captureWindow: CaptureWindow | null = null
function openMainWindow(): void {
  if (!app.isReady()) return
  if (!mainWindow) { createWindow(); return }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

const isPrimary = isMcpHttpMode || process.env.FISHBONE_ALLOW_MULTI === '1' || app.requestSingleInstanceLock()
if (!isPrimary) app.quit()
else if (!isMcpHttpMode) app.on('second-instance', openMainWindow)

const database = new ProjectDatabase(databasePath)
const appSettings = new AppSettings(userDataDir)
/** 设置 → 模型渠道：模型与媒体服务配置；凭据仅以密文写入本机。 */
const aiConfig = new AiConfigStore({ dir: userDataDir, safeStorage })
const savedAppImages = new SavedAppImages(database, () => appSettings.discoveryCollectionPath())
/** 项目收藏：App Store 排行 / 多国商店信息；抓取与收藏变化后通知主窗口刷新。 */
const savedApps = new SavedAppsService(database, {
  currentRule: (): DiscoveryRule => discovery.appleRule(),
  images: savedAppImages,
  isOnline: () => net.isOnline(),
  onChanged: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('savedApps:changed')
    scheduleFavoritesExport()
  },
})
const savedAppsTranslator = new TranslateService({ database })
const discoveryAccountCipher = createDiscoveryAccountCipher(userDataDir, safeStorage)
const discoveryAccounts = new DiscoveryAccountStore({ dir: userDataDir, seal: discoveryAccountCipher.seal, unseal: discoveryAccountCipher.unseal })
const discoveryIcons = new DiscoveryIconCache(path.join(userDataDir, 'discovery-icons'))
const discoveryMedia = new DiscoveryMediaCache(() => appSettings.discoveryCollectionPath(), database.discovery)
const discovery = new DiscoveryService(database, savedApps, {
  changed: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('discovery:changed')
    scheduleFavoritesExport()
  },
  accounts: discoveryAccounts,
  browser: new BrowserSource(() => mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined),
  icons: discoveryIcons,
  media: discoveryMedia,
  confirmHost: async domain => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question', message: nativeT('discoveryAllow'), detail: `https://${domain}`,
      buttons: [nativeT('discoveryDeny'), nativeT('discoveryOnce')], defaultId: 0, cancelId: 0,
    })
    return result.response === 1
  },
})

let favoritesExportTimer: NodeJS.Timeout | null = null
async function exportDiscoveryFavorites(): Promise<void> {
  await writeDiscoveryFavorites(appSettings.discoveryCollectionPath(), discovery.state())
}
/** Debounced mirror of the database favorites in favorites.json inside the discovery collection folder. */
function scheduleFavoritesExport(delay = 120): void {
  if (favoritesExportTimer) clearTimeout(favoritesExportTimer)
  favoritesExportTimer = setTimeout(() => {
    favoritesExportTimer = null
    void exportDiscoveryFavorites().catch(error => console.warn('[discovery] 写入发现收藏目录失败:', error))
  }, delay)
  favoritesExportTimer.unref?.()
}

const vault = new VaultService(database)
const vaultPermissions = new VaultPermissionService(database)
const knowledgeSearch = getKnowledgeSearch(database, vault, vaultPermissions, userDataDir)
/** 收录与直写复用同一套合并刷新；提议排队、忽略、失败均不重拉项目数据。 */
const captureInbox = new CaptureInbox(userDataDir, async (item) => {
  const result = await createCapturedItem(database, vault, item)
  if (result.ok) queueDataChange(result.kind === 'document' ? 'knowledge' : result.kind === 'inspiration' ? 'inspirations' : 'tasks')
  return result
})
const mcp = new McpService()
const guiActivity = new ActivityRecorder(userDataDir, 'gui')
let activityCache: ActivitySnapshot = emptyActivitySnapshot()
/* Git 快照库：每小时扎账所有项目绑定的仓库，供历史曲线与小时视图使用 */
const gitSnapshots = openGitSnapshotStore(userDataDir)
let gitSnapshotTimer: NodeJS.Timeout | null = null

/** 全部项目绑定的 git 仓库路径去重（folder 是一对多绑定的容器条目，不采集；设计文件同理不进 git 统计） */
function allGitRepoPaths(): string[] {
  const paths = new Set<string>()
  for (const project of database.listProjects()) {
    for (const repo of project.gitRepos ?? []) {
      if ((repo.kind ?? 'git') === 'git') paths.add(repo.path)
    }
  }
  return [...paths]
}

/** 扎账一轮：逐仓采快照（async 并发 3，不阻塞主进程）；采不到的仓跳过。
 * onlyPaths 给定时只采这些仓库（项目页「同步」），省略 = 全部项目仓库（整点扎账 / 驾驶舱）。
 * 同一时刻只跑一轮：在跑的一轮覆盖本次请求的仓库就直接复用；不覆盖则等它收尾后再跑自己的，
 * 不能把「只采子集」的请求误当成整轮（否则别的项目仓库会被漏掉）。每仓完成广播进度 */
let gitTick: { promise: Promise<boolean>; paths: Set<string>; full: boolean } | null = null
function runGitSnapshotTick(onlyPaths?: string[]): Promise<boolean> {
  const requested = onlyPaths && onlyPaths.length > 0 ? [...new Set(onlyPaths)] : null
  if (gitTick) {
    const covered = requested === null ? gitTick.full : requested.every((p) => gitTick!.paths.has(p))
    if (covered) return gitTick.promise
    return gitTick.promise.then(() => runGitSnapshotTick(onlyPaths))
  }
  const paths = requested ?? allGitRepoPaths()
  if (paths.length === 0) return Promise.resolve(true)
  const tick = { paths: new Set(paths), full: requested === null } as { paths: Set<string>; full: boolean; promise: Promise<boolean> }
  tick.promise = (async () => {
    try {
      const send = (p: GitSnapshotProgress) => mainWindow?.webContents.send('git:snapshot-progress', p)
      const count = await takeGitSnapshots(gitSnapshots, paths, readGitSnapshot, send)
      return count > 0 || paths.length === 0
    } catch {
      /* 快照失败不影响主流程，下小时再试 */
      return false
    } finally {
      if (gitTick === tick) gitTick = null
    }
  })()
  gitTick = tick
  return tick.promise
}

/* 页面触发的自动补扎（请求的仓库快照有缺口时）：排队去重 + 节流，
   避免仓库真的坏了时每次开页都白跑一轮 git；跨小时的整点补扎不走这里 */
let autoTickQueued = false
let lastAutoTickAt = 0
const AUTO_TICK_MIN_INTERVAL_MS = 60 * 1000
function scheduleGitSnapshotTick(): void {
  if (autoTickQueued || Date.now() - lastAutoTickAt < AUTO_TICK_MIN_INTERVAL_MS) return
  autoTickQueued = true
  lastAutoTickAt = Date.now()
  setTimeout(() => {
    autoTickQueued = false
    runGitSnapshotTick()
  }, 50)
}

function trustedActivityPage(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (!['/', '/index.html', '/pet.html'].includes(url.pathname)) return false
    if (process.env.VITE_DEV_SERVER_URL) return url.origin === new URL(process.env.VITE_DEV_SERVER_URL).origin
    return url.protocol === 'app:' && url.host === 'bundle'
  } catch { return false }
}
function authorizeActivity(event: Electron.IpcMainInvokeEvent): void {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || !trustedActivityPage(event.senderFrame.url)) {
    throw new Error(nativeT('invalidActivity'))
  }
}
function openActivityPanel(): void {
  const opening = !mainWindow
  openMainWindow()
  const wc = mainWindow?.webContents
  if (!wc) return
  const notify = () => { if (!wc.isDestroyed() && trustedActivityPage(wc.getURL())) wc.send('activity:open-panel') }
  if (opening || wc.isLoadingMainFrame()) wc.once('did-finish-load', notify)
  else notify()
}
/**
 * MCP 写成功后通知界面重拉数据。
 *
 * Agent 一次任务往往连续调多个写工具（同步 10 张表可能分几次 push），
 * 每个都广播会让界面反复重拉；这里攒窗口合并，同域去重。
 *
 * 持续写入时窗口指数退避：距上次广播不足 CHANGE_BURST_IDLE 就认为还在
 * 同一串写入里，窗口翻倍（300 → 600 → 1200 → 上限 2400）；安静下来后
 * 下一批自动回到 300ms。否则长时间批量写入会退化成每秒 3 次全量重拉
 * （项目列表一次就 2MB IPC）。
 */
const CHANGE_WINDOW_MIN = 300
const CHANGE_WINDOW_MAX = 2400
const CHANGE_BURST_IDLE = 3000
const pendingChanges = new Set<DataChangeDomain>()
let changeTimer: ReturnType<typeof setTimeout> | null = null
let changeWindow = CHANGE_WINDOW_MIN
let lastChangeBroadcastAt = 0
function queueDataChange(domain: DataChangeDomain): void {
  pendingChanges.add(domain)
  if (changeTimer) return
  /* 上一轮广播之后紧跟着又写：这是一串连续写入，放宽窗口少打扰界面 */
  const bursting = lastChangeBroadcastAt > 0 && Date.now() - lastChangeBroadcastAt < CHANGE_BURST_IDLE
  changeWindow = bursting ? Math.min(CHANGE_WINDOW_MAX, changeWindow * 2) : CHANGE_WINDOW_MIN
  changeTimer = setTimeout(() => {
    changeTimer = null
    const domains = [...pendingChanges]
    pendingChanges.clear()
    if (domains.length === 0) return
    lastChangeBroadcastAt = Date.now()
    const event: DataChangedEvent = { domains }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send(DATA_CHANGED_CHANNEL, event)
    }
  }, changeWindow)
  changeTimer.unref?.()
}

function publishActivity(): void {
  const next = guiActivity.snapshot(activityCache.cursor)
  if (!next) return
  activityCache = next
  pet?.publishVersionNotices(next.cursor)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && trustedActivityPage(win.webContents.getURL())) win.webContents.send('activity:changed', next)
  }
}
async function tracked<T>(descriptor: ActivityDescriptor, work: () => T | Promise<T>): Promise<T> {
  const finish = guiActivity.begin({ ...descriptor, client: '桌面端' })
  try {
    const result = await work()
    const row = result && typeof result === 'object' ? result as Record<string, unknown> : {}
    const resource = typeof row.id === 'string' ? row.id : typeof row.path === 'string' ? row.path : undefined
    finish(result === null || row.ok === false || row.error ? 'failed' : 'succeeded', resource, undefined, row.version)
    return result
  } catch (error) { finish('failed'); throw error }
}


/**
 * 网页预览 token → Vault 根目录。
 * 只存在主进程内存里，渲染层拿不到绝对路径；HTML 里的相对资源按同一目录树解析。
 */
const previewRoots = new Map<string, string>()

function registerIpc(): void {
  ipcMain.handle('activity:get', event => { authorizeActivity(event); publishActivity(); return activityCache })
  ipcMain.handle('activity:open', event => { authorizeActivity(event); openActivityPanel() })
  ipcMain.handle('activity:list', (event, query?: CallRecordQuery) => {
    authorizeActivity(event)
    const page = guiActivity.list({ client: query?.client, since: query?.since, projectId: query?.projectId, action: query?.action, limit: query?.limit, offset: query?.offset })
    return { ...page, clients: guiActivity.clients() }
  })
  ipcMain.handle('activity:stats', (event, query?: CallStatsQuery) => {
    authorizeActivity(event)
    return { stats: guiActivity.stats(query), clients: guiActivity.statsClients() }
  })
  ipcMain.handle('activity:clear', (event) => { authorizeActivity(event); return { removed: guiActivity.clear() } })
  ipcMain.handle('pet:get', () => pet.enabled)
  ipcMain.handle('pet:set', (event, enabled: boolean) => {
    if (event.sender !== mainWindow?.webContents) throw new Error(nativeT('invalidSettings'))
    return pet.setEnabled(enabled)
  })
  ipcMain.handle('projectCategories:list', () => database.listProjectCategories())
  ipcMain.handle('projectCategories:create', (_event, name: string) => database.createProjectCategory(name))
  ipcMain.handle('projectCategories:rename', (_event, oldName: string, newName: string) => database.renameProjectCategory(oldName, newName))
  ipcMain.handle('projectCategories:remove', (_event, name: string) => database.removeProjectCategory(name))
  ipcMain.handle('projects:list', () => database.listProjects())
  /* 编辑项目要的是原始 data URL（表单预览 + 重新保存），对外 Project.icon 已换成 URL */
  ipcMain.handle('projects:icon-data', (_event, id: string) => database.projectIconData(id))
  ipcMain.handle('projects:folder-size', (_event, id: string) => measureProjectFolder(database.getProject(id)?.directory))
  ipcMain.handle('projects:create', (_event, input) => database.createProject(input, { sampleLocale: currentLocale() }))
  ipcMain.handle('projects:update', (_event, id: string, input) => database.updateProject(id, input))
  ipcMain.handle('projects:move-folder', async (_event, id: string, targetBase: string) => {
    const project = database.getProject(id)
    if (!project) return { error: nativeT('missingProject') }
    try {
      const moved = await moveProjectFolder(project, targetBase, database, vaultPermissions)
      if (project.vaultRoot !== moved.vaultRoot) knowledgeSearch.forget(id)
      if (project.directory && moved.directory && path.resolve(project.directory) !== path.resolve(moved.directory)) {
        forgetDirectoryBookmark(project.directory)
      }
      return { project: moved }
    } catch (error) {
      return { error: (error as Error).message || nativeT('moveFailed') }
    }
  })
  ipcMain.handle('projects:delete', (_event, id: string) => {
    forgetDirectoryBookmark(database.getProject(id)?.directory)
    database.deleteProject(id)
    knowledgeSearch.forget(id)
  })
  ipcMain.handle('projects:check-directory', (_event, directory: string, excludeId?: string) => {
    const existing = database.findProjectByDirectory(directory, excludeId)
    return existing ? { ok: false as const, name: existing.name, id: existing.id } : { ok: true as const }
  })
  /* 拖入文件夹 → 识别：读 .fishbone/project.json 与目录特征，不写任何东西 */
  ipcMain.handle('projects:inspect-folder', (_event, directory: string) => inspectProjectFolder(directory, database))
  /* 确认后导入：沿用 manifest id（换机恢复）或新建；可选绑定目录内的知识库 */
  ipcMain.handle('projects:import-folder', async (event, input: ImportFolderInput) => {
    if (event.sender !== mainWindow?.webContents) return { ok: false as const, error: nativeT('invalidImport') }
    const result = await importProjectFolder(
      input,
      database,
      { bind: (projectId: string, rootPath: string) => vault.bind(projectId, rootPath) },
      (directory: string, manifest: { id: string; name: string; types?: ProjectType[] }) => fsp.writeFile(path.join(directory, '.fishbone', 'project.json'), projectManifestContents(manifest), 'utf8').then(() => undefined),
    )
    if (!result.ok) return result
    ensureDirectoryAccess(result.result.project.directory ?? '')
    if (result.result.vaultBound) knowledgeSearch.schedule(result.result.project.id)
    return result
  })
  ipcMain.handle('requirements:list', (_event, projectId: string) => database.listRequirements(projectId))
  ipcMain.handle('requirements:create', (_event, projectId: string, input) =>
    tracked({ domain: 'task', subject: 'task', action: 'create', projectId }, () => {
      const result = database.createRequirement(projectId, input)
      pet.feedback('requirement')
      return result
    }))
  ipcMain.handle('requirements:update', (_event, id: string, input) => database.updateRequirement(id, input))
  ipcMain.handle('requirements:remove', (_event, id: string) => database.deleteRequirement(id))
  ipcMain.handle('bugs:list', (_event, projectId: string) => database.listBugs(projectId))
  ipcMain.handle('bugs:create', (_event, projectId: string, input) => database.createBug(projectId, input))
  ipcMain.handle('bugs:update', (_event, id: string, input) => database.updateBug(id, input))
  ipcMain.handle('bugs:remove', (_event, id: string) => database.deleteBug(id))
  ipcMain.handle('inspirations:list', (_event, projectId?: string, paging?: { limit?: number; offset?: number }) => database.listInspirations(projectId, paging))
  ipcMain.handle('inspirations:create', (_event, input) =>
    tracked({ domain: 'inspiration', subject: 'inspiration', action: 'create', projectId: input?.projectId }, () => {
      const result = database.createInspiration(input)
      pet.feedback('inspiration')
      return result
    }))
  ipcMain.handle('inspirations:update', (_event, id: string, input) => database.updateInspiration(id, input))
  ipcMain.handle('inspirations:remove', (_event, id: string) => database.deleteInspiration(id))

  // 扫描、改目录、导入和切换素材库串行执行，避免观察到搬运一半的文件树。
  let materialQueue: Promise<void> = Promise.resolve()
  // 应用自身的写盘会触发监听回声；写盘后 0.6 秒内的通知视为回声忽略，避免每次拖动都全库重扫。
  const selfEcho = () => sinceDiskWrite() < 600
  const runMaterial = <T>(work: (tree: MaterialTree) => Promise<T>): Promise<T> => {
    const result = materialQueue.then(() => work(new MaterialTree(database, appSettings.materialLibraryPath())))
    materialQueue = result.then(() => undefined, () => undefined)
    return result
  }
  let watching: Electron.WebContents | undefined
  let stopWatch: (() => void) | undefined
  const resetWatch = () => {
    stopWatch?.()
    stopWatch = undefined
    const sender = watching
    if (!sender || sender.isDestroyed()) return
    stopWatch = watchMaterialLibrary(appSettings.materialLibraryPath(), () => {
      if (!sender.isDestroyed() && !selfEcho()) sender.send('materials:changed')
    })
  }
  const unsubscribe = () => {
    watching?.removeListener('destroyed', unsubscribe)
    watching?.removeListener('did-start-loading', unsubscribe)
    watching = undefined
    resetWatch()
  }
  ipcMain.on('materials:watch', ({ sender }, enabled: boolean) => {
    if (sender !== mainWindow?.webContents) return
    unsubscribe()
    if (!enabled) return
    watching = sender
    sender.once('destroyed', unsubscribe)
    sender.once('did-start-loading', unsubscribe)
    resetWatch()
  })
  app.once('before-quit', unsubscribe)

  /** 返回应用级收藏目录；未显式迁移的目录始终由默认项目目录派生。 */
  const collectionPaths = (): CollectionPathInfo => ({
    materials: appSettings.materialLibraryPath(),
    discovery: appSettings.discoveryCollectionPath(),
    materialsDefault: appSettings.defaultMaterialCollectionPath(),
    discoveryDefault: appSettings.defaultDiscoveryCollectionPath(),
    materialsCustom: appSettings.hasMaterialLibraryPath(),
    discoveryCustom: appSettings.hasDiscoveryCollectionPath(),
  })

  /** 确保两个收藏目录存在，避免设置页选择器打开不存在的默认路径。 */
  const ensureCollectionDirectories = async (): Promise<void> => {
    const paths = collectionPaths()
    await Promise.all([
      fsp.mkdir(paths.materials, { recursive: true }),
      fsp.mkdir(paths.discovery, { recursive: true }),
    ])
  }

  ipcMain.handle('collections:paths', async () => {
    await ensureCollectionDirectories()
    return collectionPaths()
  })

  ipcMain.handle('collections:set-path', (_event, kind: 'materials' | 'discovery', directory: string) => runMaterial(async () => {
    if (kind !== 'materials' && kind !== 'discovery') return { ok: false as const, error: '收藏目录类型无效' }
    const current = kind === 'materials' ? appSettings.materialLibraryPath() : appSettings.discoveryCollectionPath()
    const hadCustom = kind === 'materials' ? appSettings.hasMaterialLibraryPath() : appSettings.hasDiscoveryCollectionPath()
    try {
      if (kind === 'materials') {
        appSettings.setMaterialCollectionPath(directory)
        /* 路径变更必须由主进程搬运文件，避免数据库记录与文件位置分裂。 */
        await migrateMaterialsToGlobal(database, userDataDir, appSettings.materialLibraryPath(), [current])
      } else {
        const raw = String(directory ?? '').trim()
        if (!raw) throw new Error('发现收藏目录不能为空')
        const destination = path.resolve(raw.replace(/^~(?=$|[\\/])/, os.homedir()))
        /* 整个发现收藏目录一起搬运：favorites.json、媒体缓存、已收藏 App 的图标与截图。 */
        await copyDiscoveryCollection(current, destination)
        appSettings.setDiscoveryCollectionPath(destination)
        savedAppImages.backfill()
        scheduleFavoritesExport(0)
      }
      return { ok: true as const, paths: collectionPaths() }
    } catch (error) {
      try {
        if (kind === 'materials') {
          if (hadCustom) appSettings.setMaterialCollectionPath(current)
          else appSettings.clearCollectionPath('materials')
        } else if (hadCustom) {
          appSettings.setDiscoveryCollectionPath(current)
        } else {
          appSettings.clearCollectionPath('discovery')
        }
      } catch (restoreError) {
        console.error('[collections] 恢复收藏目录设置失败:', (restoreError as Error).message)
      }
      return { ok: false as const, error: (error as Error).message }
    } finally { resetWatch() }
  }))

  function authorizeDiscovery(event: Electron.IpcMainInvokeEvent) {
    if (event.sender !== mainWindow?.webContents || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || !trustedActivityPage(event.senderFrame.url)) throw new Error(nativeT('invalidSender'))
  }
  ipcMain.handle('discovery:state', event => { authorizeDiscovery(event); return discovery.state() })
  ipcMain.handle('discovery:mutate', (event, command: DiscoveryAction) => { authorizeDiscovery(event); return discovery.mutate(command) })
  ipcMain.handle('discovery:query', (event, query: DiscoveryQuery) => { authorizeDiscovery(event); return discovery.query(query) })
  ipcMain.handle('discovery:cancel', (event, id: string) => { authorizeDiscovery(event); discovery.cancel(id) })
  ipcMain.handle('discovery:accounts', event => { authorizeDiscovery(event); return discovery.accountState() })
  ipcMain.handle('discovery:save-account', (event, input: DiscoveryAccountInput) => { authorizeDiscovery(event); return discovery.saveAccount(input) })
  ipcMain.handle('discovery:login-account', async (event, input: DiscoveryLoginInput) => {
    authorizeDiscovery(event)
    if (!input || typeof input.channel !== 'string' || !input.channel || (input.name !== undefined && typeof input.name !== 'string')
      || (input.username !== undefined && typeof input.username !== 'string') || (input.accountId !== undefined && typeof input.accountId !== 'string')) {
      throw new Error('账号登录参数无效')
    }
    const rule = discovery.state().rules.find(item => item.id === input.channel)
    if (rule?.browser) return discovery.loginBrowser(rule.id, input.accountId)
    if (!rule?.auth || rule.auth.type !== 'cookie' || !rule.auth.loginUrl) throw new Error('该来源不支持内置浏览器登录')
    const existing = input.accountId ? discovery.accountState().accounts.find(account => account.id === input.accountId) : undefined
    if (input.accountId && (!existing || existing.channel !== rule.id)) throw new Error('账号与来源不匹配')
    const captured = await openCookieLoginWindow({
      parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : null,
      rule, title: `${nativeT('discoveryLoginTitle')} · ${rule.name}`, timeoutMs: 5 * 60 * 1000,
      verify: isXhsLoginUrl(rule.auth.loginUrl) ? verifyXhsLogin : undefined,
    })
    if (!captured) return null
    const name = (input.name?.trim() || existing?.name || captured.username || rule.auth.label || rule.name).slice(0, 64)
    const username = (input.username?.trim() || existing?.username || captured.username || '').slice(0, 80)
    return discovery.saveAccount({
      ...(existing ? { id: existing.id } : {}), channel: rule.id, name,
      ...(username ? { username } : {}), kind: 'cookie', value: captured.cookie,
    })
  })
  ipcMain.handle('discovery:remove-account', (event, id: string) => { authorizeDiscovery(event); return discovery.removeAccount(id) })
  ipcMain.handle('discovery:select-account', (event, channel: string, id: string | null) => { authorizeDiscovery(event); return discovery.selectAccount(channel, id) })
  ipcMain.handle('discovery:download-media', (event, input: DiscoveryDownloadInput) => {
    authorizeDiscovery(event)
    return downloadDiscoveryMedia(input, BrowserWindow.fromWebContents(event.sender) ?? mainWindow)
  })
  ipcMain.handle('discovery:media-cache-lookup', (event, input) => { authorizeDiscovery(event); return discoveryMedia.lookup(input) })
  ipcMain.handle('discovery:cache-media', (event, input) => {
    authorizeDiscovery(event)
    return discoveryMedia.cache(input, progress => {
      if (!event.sender.isDestroyed()) event.sender.send('discovery:cache-progress', progress)
    })
  })
  ipcMain.handle('discovery:open-media-cache', async (event, uid?: string) => {
    authorizeDiscovery(event)
    const folder = discoveryMedia.folderPath(uid)
    await fsp.mkdir(folder, { recursive: true })
    const error = await shell.openPath(folder)
    if (error) throw new Error(error)
  })

  /* ── 项目收藏：App Store 排行与多国商店信息（全局收藏） ── */
  ipcMain.handle('savedApps:list', () => savedApps.list())
  ipcMain.handle('savedApps:detail', (_event, id: string) => savedApps.detail(id))
  ipcMain.handle('savedApps:preview-app', (event, appleId: string, country: string, params?: DiscoveryParamValues, sourceId?: string) => {
    authorizeDiscovery(event)
    return savedApps.previewApp(appleId, country, params, sourceId ? appleContext(discovery.appleRule(sourceId), country, params) : undefined)
  })
  ipcMain.handle('savedApps:chart', (_event, country: string, chart: SavedAppChartType, options?: { force?: boolean }) => savedApps.chart(country, chart, options))
  ipcMain.handle('savedApps:reviews', (event, appleId: string, country: string, options?: { sort?: SavedAppReviewSort; offset?: number; force?: boolean; tab?: string; params?: DiscoveryParamValues; sourceId?: string }) => {
    authorizeDiscovery(event)
    const ctx = options?.sourceId ? appleContext(discovery.appleRule(options.sourceId), country, options.params, options.tab) : undefined
    return savedApps.reviews(appleId, country, options, ctx)
  })
  ipcMain.handle('savedApps:versions', (event, appleId: string, country: string, options?: { force?: boolean; tab?: string; params?: DiscoveryParamValues; sourceId?: string }) => {
    authorizeDiscovery(event)
    const ctx = options?.sourceId ? appleContext(discovery.appleRule(options.sourceId), country, options.params, options.tab) : undefined
    return savedApps.versions(appleId, country, options, ctx)
  })
  ipcMain.handle('savedApps:translate', (_event, texts: string[], target: 'zh-CN' | 'en') => savedAppsTranslator.translate(texts, target))
  ipcMain.handle('savedApps:search', (_event, term: string, country: string) => savedApps.search(term, country))
  ipcMain.handle('savedApps:preview-links', (event, text: string, defaultCountry: string, sourceId?: string, params?: DiscoveryParamValues) => {
    authorizeDiscovery(event)
    return savedApps.previewLinks(text, defaultCountry, sourceId ? discovery.appleRule(sourceId) : undefined, params)
  })
  ipcMain.handle('savedApps:add-many', (_event, items: SavedAppImportItem[]) => savedApps.addMany(items))
  ipcMain.handle('savedApps:update', (_event, id: string, input: { note?: string; tags?: string[] }) => savedApps.update(id, input))
  ipcMain.handle('savedApps:remove', (_event, id: string) => savedApps.remove(id))
  ipcMain.handle('savedApps:refresh', (event, id: string, countries?: string[], sourceId?: string, params?: DiscoveryParamValues) => {
    authorizeDiscovery(event)
    return savedApps.refresh(id, countries, sourceId ? discovery.appleRule(sourceId) : undefined, params)
  })

  /* ── 素材收藏：目录和文件以磁盘为准，数据库保存索引和用户元数据 ── */
  ipcMain.handle('materials:list', (_event, query?: { tag?: string; kind?: string; query?: string }) =>
    database.listMaterials(query as Parameters<ProjectDatabase['listMaterials']>[0]))
  ipcMain.handle('materials:sync', () => runMaterial((tree) => tree.sync()))
  ipcMain.handle('materials:tags', () => database.listMaterialTags())
  ipcMain.handle('materials:update', (_event, id: string, input: { tags?: string[]; note?: string; rating?: number; status?: string; folderId?: string | null }) =>
    tracked({ domain: 'materials', subject: 'material', action: 'update', projectId: undefined }, () =>
      runMaterial((tree) => tree.update(id, input))))
  ipcMain.handle('materials:move-many', (_event, ids: string[], folderId: string | null) => {
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500 || !ids.every((id) => typeof id === 'string')) throw new Error('EINVAL: invalid material ids')
    if (folderId !== null && typeof folderId !== 'string') throw new Error('EINVAL: invalid folder')
    return tracked({ domain: 'materials', subject: 'material', action: 'update', projectId: undefined }, () =>
      runMaterial((tree) => tree.moveMany(ids, folderId)))
  })
  ipcMain.handle('materials:remove', (_event, id: string) =>
    tracked({ domain: 'materials', subject: 'material', action: 'delete', projectId: undefined }, async () => {
      await runMaterial((tree) => tree.trash(id))
      return { ok: true as const }
    }))
  ipcMain.handle('materials:library-root', () => {
    const root = appSettings.materialLibraryPath()
    return { root, exists: fs.existsSync(root) }
  })
  ipcMain.handle('materials:library-info', () => {
    const root = appSettings.materialLibraryPath()
    return {
      root,
      exists: fs.existsSync(root),
      defaultRoot: appSettings.defaultMaterialCollectionPath(),
      custom: appSettings.hasMaterialLibraryPath(),
    }
  })
  ipcMain.handle('materials:migrate-library', (_event, selectedBase: string) => runMaterial(async () => {
    const currentRoot = appSettings.materialLibraryPath()
    const hadCustomRoot = appSettings.hasMaterialLibraryPath()
    try {
      const targetRoot = materialLibraryDestination(selectedBase)
      /* 先持久化目标，迁移期间所有读写都指向同一位置；失败时在 catch 恢复原配置。 */
      appSettings.setMaterialLibraryPath(targetRoot)
      const outcome = await migrateMaterialsToGlobal(database, userDataDir, targetRoot, [currentRoot])
      return { ok: true as const, root: outcome.root, moved: outcome.moved }
    } catch (error) {
      try {
        if (hadCustomRoot) appSettings.setMaterialLibraryPath(currentRoot)
        else appSettings.clearMaterialLibraryPath()
      } catch (restoreError) {
        console.error('[materials] 恢复素材库设置失败:', (restoreError as Error).message)
      }
      return { ok: false as const, error: (error as Error).message }
    } finally { resetWatch() }
  }))
  ipcMain.handle('materials:reveal-root', async () => {
    const root = appSettings.materialLibraryPath()
    await fsp.mkdir(root, { recursive: true })
    shell.openPath(root)
    return { ok: true as const }
  })
  const importPaths = (paths: Array<string | DroppedMaterial>, folderId?: string | null, tags?: string[]) =>
    tracked({ domain: 'materials', subject: 'material', action: 'import' }, () => runMaterial(async (tree) => {
      const expanded = await expandMaterialImportPaths(paths, tree.root)
      const result = await tree.importFiles(expanded.files, { folderId, tags, preserveTree: true, directories: expanded.directories })
      return { ok: true as const, ...result, skipped: [...expanded.skipped, ...result.skipped] }
    }))

  /* 素材导入：文件多选后拷贝进素材库，返回入库记录与跳过清单 */
  ipcMain.handle('materials:pick-import', async (_event, tags?: string[], folderId?: string | null) => {
    const result = await dialog.showOpenDialog({
      title: nativeT('importAssets'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: nativeT('media'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'svg', 'mp4', 'm4v', 'mov', 'webm', 'ogv', 'mkv', 'mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac', 'pdf'] },
        { name: nativeT('allFiles'), extensions: ['*'] },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) return { ok: true as const, added: [], skipped: [] }
    return importPaths(result.filePaths, folderId, tags)
  })
  ipcMain.on('materials:import-drop', (event, payload) => {
    const [port] = event.ports
    if (!port) return
    if (event.sender !== mainWindow?.webContents || !event.senderFrame || event.senderFrame !== event.sender.mainFrame
      || !trustedActivityPage(event.senderFrame.url) || !Array.isArray(payload?.entries)
      || (payload.folderId !== null && typeof payload.folderId !== 'string')) {
      port.postMessage({ type: 'error', reason: nativeT('invalidImport') })
      port.close()
      return
    }
    void receiveMaterialDrop(port, payload.entries, files => importPaths(files, payload.folderId))
  })
  /* 侧栏树「上传文件 / 上传文件夹」：文件夹模式选目录后递归收集所有文件（跳过隐藏文件与 .git/node_modules） */
  ipcMain.handle('materials:pick-import-into', async (_event, pickFolder: boolean, folderId?: string | null) => {
    if (pickFolder) {
      const dir = await dialog.showOpenDialog({ title: nativeT('uploadFolder'), properties: ['openDirectory'] })
      if (dir.canceled || dir.filePaths.length === 0) return { ok: true as const, added: [], skipped: [] }
      return importPaths(dir.filePaths, folderId)
    }
    const result = await dialog.showOpenDialog({
      title: nativeT('uploadFiles'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: nativeT('media'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'svg', 'mp4', 'm4v', 'mov', 'webm', 'ogv', 'mkv', 'mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac', 'pdf'] },
        { name: nativeT('allFiles'), extensions: ['*'] },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) return { ok: true as const, added: [], skipped: [] }
    return importPaths(result.filePaths, folderId)
  })
  /* 目录操作只接收索引 id 和单段名称，真实路径在主进程解析。 */
  ipcMain.handle('materials:folders', () => database.listMaterialFolders())
  ipcMain.handle('materials:folders:create', (_event, name: string, parentId?: string | null) =>
    tracked({ domain: 'materials', subject: 'material', action: 'create' }, () =>
      runMaterial((tree) => tree.createFolder(name, parentId))))
  ipcMain.handle('materials:folders:rename', (_event, id: string, name: string) => runMaterial((tree) => tree.changeFolder(id, { name })))
  ipcMain.handle('materials:folders:move', (_event, id: string, parentId: string | null) => runMaterial((tree) => tree.changeFolder(id, { parentId })))
  ipcMain.handle('materials:folders:delete', (_event, id: string) => runMaterial((tree) => tree.deleteFolder(id)))
  ipcMain.handle('materials:folders:reveal', (_event, id: string) => runMaterial(async (tree) => {
    shell.showItemInFolder(await tree.folderPath(id))
  }))
  ipcMain.handle('materials:reveal', (_event, id: string) => {
    const material = database.getMaterial(id)
    if (!material) return { ok: false as const, error: nativeT('missingAsset') }
    const abs = materialAbsPath(database, userDataDir, material, appSettings.materialLibraryPath())
    if (!abs || !fs.existsSync(abs)) return { ok: false as const, error: nativeT('missingFile') }
    shell.showItemInFolder(abs)
    return { ok: true as const }
  })
  ipcMain.handle('materials:media-url', (_event, id: string) => {
    const material = database.getMaterial(id)
    if (!material) return { url: null, missing: true as const }
    const url = materialMediaUrl(database, userDataDir, material, appSettings.materialLibraryPath())
    const abs = materialAbsPath(database, userDataDir, material, appSettings.materialLibraryPath())
    return { url, missing: !abs || !fs.existsSync(abs) }
  })
  /* 批量取媒体 URL：上万素材时逐条 IPC 会挤爆渲染层，改为一次往返返回 id → url 映射。 */
  ipcMain.handle('materials:media-urls', (_event, ids: string[]) => {
    const configuredPath = appSettings.materialLibraryPath()
    const byId = new Map(database.getMaterials(ids).map((item) => [item.id, item]))
    const urls: Record<string, string | null> = {}
    for (const id of ids) {
      const material = byId.get(id)
      urls[id] = material ? materialMediaUrl(database, userDataDir, material, configuredPath) : null
    }
    return urls
  })
  /* 抽屉「元数据」：按文件格式用 ffprobe 解析；附图片主色、创建人与文件时间 */
  ipcMain.handle('materials:details', async (_event, id: string) => {
    const material = database.getMaterial(id)
    if (!material) return null
    const abs = materialAbsPath(database, userDataDir, material, appSettings.materialLibraryPath())
    return getMaterialDetails(material, abs && fs.existsSync(abs) ? abs : null)
  })

  /* 灵感素材选择：文件多选（图片/视频/媒体），主进程读取为 base64 返回 */
  const INSPIRATION_MIME: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif', '.avif': 'image/avif', '.bmp': 'image/bmp',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.webm': 'video/webm',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac',
    '.pdf': 'application/pdf',
  }

  ipcMain.handle('inspirations:pick-files', async () => {
    const result = await dialog.showOpenDialog({
      title: nativeT('addAsset'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: nativeT('media'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif', 'bmp', 'mp4', 'mov', 'm4v', 'webm', 'mp3', 'm4a', 'wav', 'aac', 'pdf'] },
        { name: nativeT('allFiles'), extensions: ['*'] },
      ],
    })
    if (result.canceled) return { ok: true as const, files: [], skipped: [] as string[] }
    const files: Array<{ name: string; dataBase64: string; mime: string }> = []
    const skipped: string[] = []
    for (const filePath of result.filePaths) {
      const stat = await fsp.stat(filePath).catch(() => null)
      if (!stat) { skipped.push(path.basename(filePath)); continue }
      if (stat.size > 20 * 1024 * 1024) { skipped.push(path.basename(filePath)); continue }
      const ext = path.extname(filePath).toLowerCase()
      const buffer = await fsp.readFile(filePath)
      files.push({
        name: path.basename(filePath),
        dataBase64: buffer.toString('base64'),
        mime: INSPIRATION_MIME[ext] ?? 'application/octet-stream',
      })
    }
    return { ok: true as const, files, skipped }
  })

  /* 灵感附件：落盘到 userData/attachments/inspirations/<insId>/，库里只存元数据 */
  ipcMain.handle('inspirations:add-attachment', async (_event, payload: { inspirationId: string; fileName: string; dataBase64: string }) => {
    try {
      const { inspirationId, fileName, dataBase64 } = payload
      const attachment = await storeAttachment(userDataDir, { inspirationId }, fileName, Buffer.from(dataBase64, 'base64'))
      return { ok: true as const, attachment }
    } catch (error) {
      return { ok: false as const, error: (error as Error).message }
    }
  })

  /* 任务附件：落盘到 userData/attachments/<projectId>/<taskId>/，库里只存元数据 */
  ipcMain.handle('tasks:add-attachment', async (_event, payload: { projectId: string; taskId: string; fileName: string; dataBase64: string }) => {
    try {
      const { projectId, taskId, fileName, dataBase64 } = payload
      const attachment = await storeAttachment(userDataDir, { projectId, taskId }, fileName, Buffer.from(dataBase64, 'base64'))
      return { ok: true as const, attachment }
    } catch (error) {
      return { ok: false as const, error: (error as Error).message }
    }
  })
  ipcMain.handle('versions:list', (_event, projectId: string) => database.listVersions(projectId))
  ipcMain.handle('versions:page', (_event, projectId: string, query: VersionPageQuery) => database.pageVersions(projectId, query))
  ipcMain.handle('versions:options', (_event, projectId: string) => database.versionFilterOptions(projectId))
  ipcMain.handle('versions:get', (_event, id: string) => database.getVersionContainer(id))
  ipcMain.handle('tasks:page', (_event, projectId: string, query: TaskPageQuery) => database.pageTasks(projectId, query))
  ipcMain.handle('tasks:filters', (_event, projectId: string, kind: TaskKind) => database.taskFilterOptions(kind, projectId))
  ipcMain.handle('versions:create-container', (_event, projectId: string, input: VersionContainerInput) => tracked({ domain: 'version', subject: 'version', action: 'create', projectId }, () => database.createVersionContainer(projectId, input)))
  ipcMain.handle('versions:update-container', (_event, id: string, input: Partial<VersionContainerInput> & { status?: ReleaseVersionStatus; releaseAt?: string; notes?: string; downloadUrl?: string }) => database.updateVersionContainer(id, input))
  ipcMain.handle('versions:remove-container', (_event, id: string) => database.removeVersionContainer(id))
  ipcMain.handle('versions:add-build', (_event, input: VersionBuildInput) => database.addVersionBuild(input))
  ipcMain.handle('versions:update-build', (_event, id: string, input: Partial<VersionBuildInput & { buildNumber: string }>) => database.updateVersionBuild(id, input))
  ipcMain.handle('versions:remove-build', (_event, id: string) => database.removeVersionBuild(id))
  ipcMain.handle('versions:transfer-items', (_event, payload: { requirementIds: string[]; bugIds: string[]; targetVersionId: string | null }) => database.transferVersionItems(payload))
  ipcMain.handle('versions:link-build-items', (_event, payload: { buildId: string | null; requirementIds: string[]; bugIds: string[] }) => database.linkBuildItems(payload))
  ipcMain.handle('versions:generate-changelog', (_event, versionId: string) => database.generateVersionChangelog(versionId))
  ipcMain.handle('versions:appstore-copy', (_event, projectId: string) => listVersionAppStoreCopyViews(database, projectId))
  ipcMain.handle('versions:save-appstore-copy', (_event, input: SaveVersionAppStoreCopyInput) => saveVersionAppStoreCopy(database, input))

  ipcMain.handle('vault:ensure-access', async (_event, rootPath: string) => {
    ensureDirectoryAccess(rootPath)
    return fsp.access(rootPath).then(() => true).catch(() => false)
  })
  ipcMain.handle('vault:bind', (_event, projectId: string, rootPath: string) => tracked({ domain: 'knowledge', subject: 'vault', action: 'bind', projectId }, () => vault.bind(projectId, rootPath)))
  ipcMain.handle('vault:unbind', (_event, projectId: string) => vault.unbind(projectId))
  ipcMain.handle('vault:obsidian-status', () => vault.obsidianStatus())
  ipcMain.handle('app:open-url', async (_event, url: string) => {
    if (!/^https?:/i.test(url)) return { error: nativeT('urlScheme') }
    const ok = await shell.openExternal(url).then(() => true).catch(() => false)
    return ok ? { ok: true as const } : { error: nativeT('openFailed') }
  })
  ipcMain.handle('vault:list-known', (_event, projectId?: string) => vault.listKnownVaults(projectId))
  ipcMain.handle('vault:inspect', (_event, rootPath: string) => vault.inspect(rootPath))
  ipcMain.handle('vault:init-config', (_event, rootPath: string) => vault.initConfig(rootPath))
  ipcMain.handle('vault:create-in-project', (_event, projectId: string) => tracked({ domain: 'knowledge', subject: 'vault', action: 'create', projectId }, () => vault.createInProject(projectId)))
  ipcMain.handle('vault:list-docs', (_event, projectId: string) => vault.listDocuments(projectId))
  ipcMain.handle('vault:search-content', (_event, projectId: string, query: string) =>
    knowledgeSearch.search(projectId, query, { audience: 'desktop', limit: 20 }))
  ipcMain.handle('vault:read', (_event, projectId: string, relativePath: string) => vault.read(projectId, relativePath))
  ipcMain.handle('vault:preview-url', async (_event, projectId: string, relativePath: string) => {
    const root = await vault.root(projectId)
    const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!normalized || normalized.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw new Error(nativeT('previewPath'))
    }
    let token = ''
    for (const [candidate, value] of previewRoots) {
      if (value === root) { token = candidate; break }
    }
    if (!token) {
      token = randomBytes(12).toString('hex')
      previewRoots.set(token, root)
    }
    const encoded = normalized.split('/').map((segment) => encodeURIComponent(segment)).join('/')
    return `fishbone-preview://${token}/${encoded}`
  })
  ipcMain.handle('vault:list-folders', (_event, projectId: string) => vault.listFolders(projectId))
  ipcMain.handle('vault:stats', (_event, projectId: string) => vault.countEntries(projectId))
  ipcMain.handle('vault:write-doc', (_event, projectId: string, relativePath: string, content: string) =>
    tracked({ domain: 'knowledge', subject: 'document', action: 'update', projectId, resource: relativePath }, () => vault.writeDocument(projectId, relativePath, content)))
  ipcMain.handle('vault:import-asset', (_event, projectId: string, input: { fileName: string; dataBase64: string; subdir?: string }) =>
    vault.importAsset(projectId, input))
  ipcMain.handle('vault:create-doc', (_event, projectId: string, relativePath: string, content?: string) =>
    tracked({ domain: 'knowledge', subject: 'document', action: 'create', projectId, resource: relativePath }, () => vault.createDocument(projectId, relativePath, content)))
  /* 知识库设计文件：从本机 .sqlite / OpenAPI 文件导入，落成 .dbml / openapi.yaml 到知识库（不保留源文件路径，MCP 不走这条） */
  ipcMain.handle('vault:import-design-file', async (event, projectId: string): Promise<
    { ok: true; path: string; tables?: number; endpoints?: number; merged?: boolean } | { ok: false; canceled?: boolean; error?: string }
  > => {
    if (event.sender !== mainWindow?.webContents) throw new Error(nativeT('invalidImport'))
    const project = database.getProject(projectId)
    if (!project?.vaultRoot) return { ok: false, error: nativeT('missingVault') }
    const result = await dialog.showOpenDialog({
      title: nativeT('chooseDesign'),
      properties: ['openFile'],
      filters: [
        { name: nativeT('databaseOrApi'), extensions: ['sqlite', 'sqlite3', 'db', 'json', 'yaml', 'yml'] },
        { name: nativeT('database'), extensions: ['sqlite', 'sqlite3', 'db'] },
        { name: nativeT('openApi'), extensions: ['json', 'yaml', 'yml'] },
      ],
    })
    const file = result.filePaths[0]
    if (result.canceled || !file) return { ok: false, canceled: true }
    try {
      const target = await importDesignFile(vault, project, file)
      return { ok: true, ...target }
    } catch (error) {
      return { ok: false, error: (error as Error).message }
    }
  })
  ipcMain.handle('vault:import-dbml-preview', async (event, projectId: string, relativePath: string): Promise<
    { ok: true; dbml: string; tables: number } | { ok: false; error?: string }
  > => {
    if (event.sender !== mainWindow?.webContents) throw new Error(nativeT('invalidSender'))
    const project = database.getProject(projectId)
    if (!project?.vaultRoot) return { ok: false, error: nativeT('missingVault') }
    try {
      const content = await vault.read(projectId, relativePath)
      return { ok: true, dbml: content.content, tables: parseDbmlWith(createDbmlCompiler(dbmlParse), content.content).tables.length }
    } catch (error) {
      return { ok: false, error: (error as Error).message }
    }
  })
  ipcMain.handle('vault:trash', (_event, projectId: string, relativePath: string) => tracked({ domain: 'knowledge', subject: 'document', action: 'delete', projectId, resource: relativePath }, () => vault.trashPath(projectId, relativePath)))
  ipcMain.handle('vault:create-folder', (_event, projectId: string, relativePath: string) =>
    tracked({ domain: 'knowledge', subject: 'folder', action: 'create', projectId, resource: relativePath }, () => vault.createFolder(projectId, relativePath)))
  ipcMain.handle('vault:reveal', (_event, projectId: string, relativePath?: string) => vault.reveal(projectId, relativePath))
  ipcMain.handle('vault:absolute-path', (_event, projectId: string, relativePath: string) => vault.absolutePath(projectId, relativePath))
  ipcMain.handle('vault:open-obsidian', (_event, projectId: string, relativePath?: string) =>
    vault.openInObsidian(projectId, relativePath))
  ipcMain.handle('vault:permissions', (_event, projectId: string) => ({
    rootPath: database.getProject(projectId)?.vaultRoot ?? null,
    items: vaultPermissions.list(projectId),
  }))
  ipcMain.handle('vault:set-permission', (
    _event,
    projectId: string,
    relativePath: string,
    kind: 'file' | 'dir',
    patch: { denyRead?: boolean; denyWrite?: boolean },
  ) => vaultPermissions.set(projectId, relativePath, kind, patch))
  ipcMain.handle('vault:clear-permission', (_event, projectId: string, relativePath: string) =>
    vaultPermissions.clear(projectId, relativePath))
  ipcMain.handle('mcp:preview', (_event, change) => mcp.preview(change))
  ipcMain.handle('mcp:approve', (_event, changeId: string) => mcp.approve(changeId))
  ipcMain.handle('app:storage', () => database.kind)
  ipcMain.handle('app:local-user', () => {
    try {
      const name = os.userInfo().username || nativeT('localUser')
      return { name, initial: name.slice(0, 1).toUpperCase() }
    } catch {
      return { name: nativeT('localUser'), initial: nativeT('initial') }
    }
  })
  /* preload 首屏同步读取：主进程在创建窗口前已注册，避免材质样式闪一帧 */
  /* 渲染层启动时读一次：没有硬件加速就降级毛玻璃，避免 backdrop-filter 每帧重算 */
  ipcMain.on('app:renderer-perf-info', (event) => {
    let hardwareAcceleration = true
    try { hardwareAcceleration = app.isHardwareAccelerationEnabled() } catch { hardwareAcceleration = true }
    event.returnValue = { hardwareAcceleration }
  })
  ipcMain.on('app:window-material-info', (event) => {
    // build 一并给出：Windows 10 / 11 21H2 没有 Mica，界面据此说明「为什么没有玻璃」
    event.returnValue = {
      value: effectiveWindowMaterial(),
      available: windowMaterialAvailable,
      platform: process.platform,
      build: windowsBuildNumber(),
    }
  })

  ipcMain.handle('app:set-window-material', (_event, value: WindowMaterial) => {
    if (!windowMaterialAvailable) return { value: 'none' as WindowMaterial, available: false }
    const next: WindowMaterial = value === 'mica' || value === 'acrylic' || value === 'none' ? value : 'mica'
    appSettings.setWindowMaterial(next)
    applyWindowMaterial(next)
    return { value: next, available: true }
  })

  ipcMain.handle('app:info', async () => {
    const metadata: unknown = await fsp.readFile(path.join(app.getAppPath(), 'package.json'), 'utf8')
      .then((text) => JSON.parse(text))
      .catch(() => null)
    const testBuild = (metadata as { testBuildNumber?: unknown } | null)?.testBuildNumber
    return {
      storage: database.kind,
      dbPath: databasePath,
      version: app.getVersion(),
      testBuildNumber: typeof testBuild === 'string' ? testBuild.trim() || undefined : undefined,
      electron: process.versions.electron ?? '',
    }
  })
  ipcMain.handle('app:open-data-folder', () => { void shell.openPath(userDataDir) })
  ipcMain.handle('app:reveal-data-file', async () => {
    const exists = await fsp.stat(databasePath).then(() => true).catch(() => false)
    if (exists) shell.showItemInFolder(databasePath)
    else void shell.openPath(userDataDir)
  })
  ipcMain.handle('app:reset-data', () => {
    const projects = database.listProjects()
    database.resetAll()
    for (const project of projects) knowledgeSearch.forget(project.id)
  })

  /* 只信任主窗口的应用首页；命令路径、端口和凭证均由主进程确定。 */
  const cli = (action: CliAction) => (event: Electron.IpcMainInvokeEvent, keyId?: unknown) => {
    if (!isCliSender(event, mainWindow?.webContents, app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL)) {
      throw new Error(nativeT('invalidSender'))
    }
    return runCliAction({
      home: os.homedir(),
      script: app.isPackaged ? path.join(process.resourcesPath, 'bin', 'fishbone') : path.join(app.getAppPath(), 'dist', 'bin', 'fishbone'),
      platform: process.platform,
      mas: process.mas,
      appImage: process.platform === 'linux' && !!(process.env.APPIMAGE || process.env.APPDIR),
      port: mcpHttpServer?.port,
      keys: mcpHttpKeys,
    }, action, keyId)
  }
  ipcMain.handle('cli:status', cli('status'))
  ipcMain.handle('cli:install', cli('install'))
  ipcMain.handle('cli:bind', cli('bind'))
  ipcMain.handle('cli:uninstall', cli('uninstall'))

  /* ── MCP 开放能力 ── */
  ipcMain.handle('mcp:status', async () => {
    const config = await readMcpConfig()
    return {
      ...config,
      http: {
        enabled: config.http.enabled,
        port: config.http.port,
        // 不把 token 交给渲染层：只给预览，复制走 mcp:copy-key
        keys: config.http.keys.map((key) => ({
          id: key.id,
          name: key.name,
          profile: key.profile,
          allowWrite: key.allowWrite,
          createdAt: key.createdAt,
          lastUsedAt: key.lastUsedAt ?? null,
          preview: `${key.token.slice(0, 16)}…${key.token.slice(-6)}`,
        })),
        url: mcpHttpServer?.url ?? null,
        running: Boolean(mcpHttpServer),
        error: mcpHttpError,
      },
      configPath: mcpConfigPath(),
      // 随 App 打包的技能：概览展示，接入话术里带上安装步骤
      skills: (await listBundledSkills(bundledSkillsDir())).map(({ name, description, version, sha256 }) => ({ name, description, version, sha256 })),
      tools: MCP_TOOLS,
      groups: MCP_TOOL_GROUPS,
      coreToolNames: CORE_TOOL_NAMES,
    }
  })
  /** 升级时只核对同名副本，设置页再展示已下架的历史技能。 */
  ipcMain.handle('mcp:installed-skills', async (event, bundledOnly?: unknown) => {
    if (event.sender !== mainWindow?.webContents) throw new Error(nativeT('invalidSender'))
    const roots = skillInstallRoots(os.homedir())
    const bundled = await listBundledSkills(bundledSkillsDir())
    const skipped = new Set<string>() // 仅按宿主归并，避免同一目录重复告警。
    const items = inspectSkillInstallations({ roots, bundled, bundledOnly: bundledOnly === true, onSkipped: root => skipped.add(root.label) })
    return { roots, items, skipped: [...skipped] }
  })
  /** 由 IPC 通道限定写入类型；按白名单重新定位单份文件，不信任页面的路径、归属或可更新状态。 */
  const changeSkill = (action: 'update' | 'repair') => async (event: Electron.IpcMainInvokeEvent, payload?: {
    rootId?: unknown; name?: unknown; force?: unknown; expectedSha256?: unknown; expectedReceiptSha256?: unknown
  }) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error(nativeT('invalidSender'))
    const roots = skillInstallRoots(os.homedir()).filter(root => root.id === payload?.rootId)
    const bundledSkill = (await listBundledSkills(bundledSkillsDir())).find(skill => skill.name === payload?.name)
    if (!bundledSkill) return { error: nativeT('missingSkill') }
    const [target] = inspectSkillInstallations({ roots, bundled: [bundledSkill], bundledOnly: true })
    if (!target) return { error: nativeT('missingCopy') }
    // 单份和批量都必须核对界面上看到的入口，防止扫描后换成另一份有效副本。
    if (payload?.expectedSha256 !== target.sha256) return { error: nativeT('copyChanged') }
    const input = { target, bundled: bundledSkill, appVersion: app.getVersion() } // 以内置清单与实测副本为准。
    if (action === 'repair') {
      if (!target.repairReceiptSha256 || payload.expectedReceiptSha256 !== target.repairReceiptSha256) return { error: nativeT('copyChanged') }
      const result = repairSkillReceipt({ ...input, confirmedSha256: target.sha256, confirmedReceiptSha256: target.repairReceiptSha256 })
      return result.ok ? { ok: true, item: result.item } : { error: nativeT('repairFailed') }
    }
    if (payload.force !== true && !target.updatable) return { error: nativeT('confirmOverwrite') }
    const result = applySkillUpdate({ ...input, confirmedSha256: payload.force === true ? target.sha256 : undefined })
    return result.ok ? { ok: true, item: result.item } : { error: result.error ?? nativeT('updateFailed') }
  }
  ipcMain.handle('mcp:update-installed-skill', changeSkill('update'))
  ipcMain.handle('mcp:repair-skill-receipt', changeSkill('repair'))
  ipcMain.handle('mcp:add-key', async (_event, name: string, profile?: string, allowWrite = true) => {
    const current = await readMcpConfig()
    const key = createMcpAccessKey(typeof name === 'string' ? name : '', profile === 'full' ? 'full' : 'core', allowWrite === true)
    await writeMcpConfig({ http: { ...current.http, keys: [...current.http.keys, key] } })
    await syncMcpHttp()
    return { id: key.id, name: key.name, token: key.token }
  })
  ipcMain.handle('mcp:rename-key', async (_event, id: string, name: string) => {
    const current = await readMcpConfig()
    const renamed = String(name ?? '').trim().slice(0, 60)
    if (!renamed) return { error: nativeT('emptyName') }
    await writeMcpConfig({
      http: { ...current.http, keys: current.http.keys.map((key) => (key.id === id ? { ...key, name: renamed } : key)) },
    })
    await syncMcpHttp()
    return { ok: true }
  })
  ipcMain.handle('mcp:rotate-key', async (_event, id: string) => {
    const current = await readMcpConfig()
    let token = ''
    const keys = current.http.keys.map((key) => {
      if (key.id !== id) return key
      token = createMcpAccessToken()
      return { ...key, token, lastUsedAt: null }
    })
    if (!token) return { error: nativeT('missingCredential') }
    await writeMcpConfig({ http: { ...current.http, keys } })
    await syncMcpHttp()
    return { token }
  })
  ipcMain.handle('mcp:set-key-profile', async (_event, id: string, profile: string) => {
    const current = await readMcpConfig()
    const next: McpToolProfile = profile === 'full' ? 'full' : 'core'
    const keys = current.http.keys.map((key) => key.id === id ? { ...key, profile: next } : key)
    if (!keys.some((key) => key.id === id)) return { error: nativeT('missingCredential') }
    await writeMcpConfig({ http: { ...current.http, keys } })
    await syncMcpHttp()
    return { ok: true, profile: next }
  })
  /** 单条凭证只可收窄权限，不改变其它客户端或全局写开关。 */
  ipcMain.handle('mcp:set-key-write', async (_event, id: string, allowWrite: boolean) => {
    if (typeof allowWrite !== 'boolean') return { error: nativeT('invalidAccess') }
    const current = await readMcpConfig()
    const key = current.http.keys.find(row => row.id === id)
    if (!key) return { error: nativeT('missingCredential') }
    key.allowWrite = allowWrite
    await writeMcpConfig({ http: current.http })
    await syncMcpHttp()
    return { ok: true }
  })
  ipcMain.handle('mcp:delete-key', async (_event, id: string) => {
    const current = await readMcpConfig()
    const keys = current.http.keys.filter((key) => key.id !== id)
    // 至少保留一条：删空后所有客户端都会 401，且无从恢复
    if (keys.length === 0) return { error: nativeT('keepCredential') }
    await writeMcpConfig({ http: { ...current.http, keys } })
    await syncMcpHttp()
    return { ok: true }
  })
  /* 复制走主进程剪贴板：渲染层在窗口失焦时 navigator.clipboard 会被拒绝 */
  ipcMain.handle('app:copy-text', async (_event, value: string) => {
    clipboard.writeText(typeof value === 'string' ? value : '')
    return { ok: true } as const
  })

  ipcMain.handle('mcp:copy-key', async (_event, id: string) => {
    const current = await readMcpConfig()
    return { token: current.http.keys.find((key) => key.id === id)?.token ?? '' }
  })
  ipcMain.handle('mcp:set-config', async (_event, patch: { enabled?: boolean; allowWrite?: boolean; http?: { enabled?: boolean; port?: number } }) => {
    const current = await readMcpConfig()
    const httpPatch = { ...(patch.http ?? {}) }
    // 只有一个传输：MCP 总开关同时控制端点，避免两个开关互相打架
    if (patch.enabled !== undefined && httpPatch.enabled === undefined) httpPatch.enabled = patch.enabled
    const nextHttp: McpHttpConfig = { ...current.http, ...httpPatch, keys: current.http.keys }
    const saved = await writeMcpConfig({ enabled: patch.enabled, allowWrite: patch.allowWrite, http: nextHttp })
    await syncMcpHttp()
    return { enabled: saved.enabled, allowWrite: saved.allowWrite }
  })
  ipcMain.handle('fs:default-dir', () => appSettings.defaultProjectDir())

  async function pickProjectDirectory(defaultPath?: string, authorize = false): Promise<string | null> {
    const options: Electron.OpenDialogOptions = {
      title: authorize ? nativeT('grantFolder') : nativeT('selectStorage'),
      properties: ['openDirectory', 'createDirectory'],
      ...(authorize ? { message: nativeT('selectMessage'), buttonLabel: nativeT('allowCreate') } : {}),
      ...(defaultPath ? { defaultPath } : {}),
      ...(process.mas ? { securityScopedBookmarks: true } : {}),
    }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return null
    const directory = result.filePaths[0]
    rememberDirectoryBookmark(directory, result.bookmarks?.[0])
    return directory
  }

  ipcMain.handle('fs:set-default-dir', (_event, dir: string) => runMaterial(async () => {
    const raw = String(dir ?? '').trim()
    if (!raw) return { error: '存储目录不能为空' }
    const nextDefault = path.resolve(raw.replace(/^~(?=$|[\\/])/, os.homedir()))
    const previousMaterialPath = appSettings.materialLibraryPath()
    const materialWasCustom = appSettings.hasMaterialLibraryPath()
    const previousDiscoveryPath = appSettings.discoveryCollectionPath()
    const discoveryWasCustom = appSettings.hasDiscoveryCollectionPath()
    try {
      /* 默认收藏目录随项目根变化；先准备并迁移，最后才写入新根目录，失败时不留下半套设置。 */
      if (!materialWasCustom) {
        const nextMaterialPath = path.join(nextDefault, 'Asset', 'Collect')
        await migrateMaterialsToGlobal(database, userDataDir, nextMaterialPath, [previousMaterialPath])
      }
      if (!discoveryWasCustom) {
        const nextDiscoveryPath = path.join(nextDefault, 'Asset', 'Find')
        await copyDiscoveryCollection(previousDiscoveryPath, nextDiscoveryPath)
      }
      const next = appSettings.setDefaultProjectDir(nextDefault)
      if (!discoveryWasCustom) {
        savedAppImages.backfill()
        scheduleFavoritesExport(0)
      }
      return { path: next }
    } catch (error) {
      return { error: (error as Error).message }
    } finally { resetWatch() }
  }))

  ipcMain.handle('fs:ensure-folder', async (_event, baseDir: string, projectName: string, mode?: 'create-default' | 'create-explicit') => {
    try {
      const usesDefault = mode === 'create-default'
      const base = usesDefault ? appSettings.defaultProjectDir() : baseDir.trim() || appSettings.defaultProjectDir()
      ensureDirectoryAccess(base)
      const canChooseFolder = usesDefault || (process.platform === 'darwin' && mode === 'create-explicit')
      return await ensureProjectFolder(base, projectName, canChooseFolder ? {
        firstUse: Boolean(process.mas && usesDefault && !appSettings.hasDefaultProjectDir()),
        choose: (defaultPath) => pickProjectDirectory(defaultPath, process.platform === 'darwin'),
      } : undefined)
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException
      return { error: code === 'EPERM' || code === 'EACCES'
        ? nativeT('readonlyFolder')
        : message }
    }
  })

  ipcMain.handle('fs:open-path', async (_event, target: string) => {
    if (!target) return { error: nativeT('missingPath') }
    const err = await shell.openPath(target)
    return err ? { error: err } : { ok: true as const }
  })

  ipcMain.handle('fs:write-project-manifest', async (_event, directory: string, manifest: Record<string, unknown>) => {
    try {
      if (!directory) return { error: nativeT('missingDirectory') }
      const dir = path.join(directory, '.fishbone')
      await fsp.mkdir(dir, { recursive: true })
      const file = path.join(dir, 'project.json')
      await fsp.writeFile(file, projectManifestContents(manifest), 'utf8')
      return { path: file }
    } catch (error) {
      return { error: (error as Error).message }
    }
  })

  ipcMain.handle('fs:inspect-project-folder', async (_event, directory: string) => {
    if (!directory) return { status: 'none' as const }
    try {
      const stat = await fsp.stat(directory)
      if (!stat.isDirectory()) return { status: 'missing' as const }
    } catch (error) {
      // 只有「确实不存在」才算丢失：无权限、磁盘未挂载、网络断开都另有处理，
      // 否则会把用户的可用项目误报成「文件夹已不存在」。
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing' as const }
      return { status: 'unreadable' as const, message: (error as Error).message }
    }
    const manifestPath = path.join(directory, '.fishbone', 'project.json')
    try {
      const raw = await fsp.readFile(manifestPath, 'utf8')
      const manifest = JSON.parse(raw) as { app?: string }
      if (manifest.app !== 'FishBone') return { status: 'incomplete' as const }
      return { status: 'ok' as const, manifest }
    } catch {
      return { status: 'incomplete' as const }
    }
  })

  ipcMain.handle('fs:path-exists', async (_event, target: string) => {
  ipcMain.handle('fs:stat-file', (_event, target: string) => {
    try {
      const stat = fs.statSync(target)
      return { size: stat.size, mtimeMs: stat.mtimeMs }
    } catch {
      return null
    }
  })
    if (!target) return false
    try {
      const stat = await fsp.stat(target)
      return stat.isDirectory()
    } catch {
      return false
    }
  })

  ipcMain.handle('fs:save-project-icon', async (_event, directory: string, dataUrl: string) => {
    try {
      if (!directory) return { error: nativeT('missingDirectory') }
      const matched = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl)
      if (!matched) return { error: nativeT('iconFormat') }
      const extMap: Record<string, string> = {
        'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
        'image/gif': 'gif', 'image/svg+xml': 'svg',
      }
      const ext = extMap[matched[1].toLowerCase()] ?? 'png'
      const iconDir = path.join(directory, '.fishbone')
      await fsp.mkdir(iconDir, { recursive: true })
      // 清理旧后缀，避免同目录残留多份图标
      await Promise.all(
        Object.values(extMap).map((e) => fsp.rm(path.join(iconDir, `icon.${e}`), { force: true }).catch(() => undefined)),
      )
      const file = path.join(iconDir, `icon.${ext}`)
      await fsp.writeFile(file, Buffer.from(matched[2], 'base64'))
      return { path: file }
    } catch (error) {
      return { error: (error as Error).message }
    }
  })

  ipcMain.handle('fs:remove-project-icon', async (_event, directory: string) => {
    try {
      if (!directory) return { ok: true }
      const iconDir = path.join(directory, '.fishbone')
      for (const e of ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']) {
        await fsp.rm(path.join(iconDir, `icon.${e}`), { force: true }).catch(() => undefined)
      }
      return { ok: true }
    } catch (error) {
      return { error: (error as Error).message }
    }
  })

  ipcMain.handle('dialog:pick-directory', (_event, defaultPath?: string) => pickProjectDirectory(defaultPath))

  /* 选一个数据库 / 接口设计文件：.dbml / openapi.yaml / openapi.json / .json */
  ipcMain.handle('dialog:pick-design-file', async (_event, kind: 'dbml' | 'openapi') => {
    const filters = kind === 'dbml'
      ? [{ name: nativeT('databaseDesign'), extensions: ['dbml'] }]
      : [
        { name: nativeT('apiDesign'), extensions: ['yaml', 'yml', 'json'] },
        { name: nativeT('allFiles'), extensions: ['*'] },
      ]
    const result = await dialog.showOpenDialog({
      title: kind === 'dbml' ? nativeT('selectDbml') : nativeT('selectApi'),
      properties: ['openFile'],
      filters,
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  /* Git 统计绑定：探测所选目录是否为 git 仓库，并读 remote / 分支用于确认展示 */
  ipcMain.handle('git:probe-repo', (_event, directory: string) => probeGitRepo(directory))

  /* 目录自动发现：所选目录下递归找 .git（monorepo 多仓场景），限深限数 */
  ipcMain.handle('git:discover', (_event, directory: string) => discoverGitRepos(directory))

  /* Git 代码统计：多仓聚合（今日提交/增删行、7 天趋势、未提交改动、分仓列表） */
  ipcMain.handle('git:stats', (_event, repoPaths: string[]) => gitMultiStats(repoPaths))

  /* Git 历史曲线：快照优先，不足回退 git log；1 天 = 小时点，7/30 天 = 日点 */
  ipcMain.handle('git:history', (_event, repoPaths: string[], days: 1 | 7 | 30) =>
    queryGitHistory(gitSnapshots, repoPaths, { days }))

  /* 热力图：快照优先（毫秒级），不足回退 git log；GitHub 风贡献格子 */
  ipcMain.handle('git:heatmap', (_event, repoPaths: string[], days: 90 | 365) =>
    queryGitHeatmap(gitSnapshots, repoPaths, { days }))

  /* 手动触发一次扎账（同步按钮）：等这一轮跑完再返回，让按钮态与真实进度同步。
     repoPaths 给定时只采这些仓库（项目页「同步」＝ 当前项目的 git 仓库）；省略 = 全部仓库 */
  ipcMain.handle('git:snapshot-now', async (_event, repoPaths?: string[]) => {
    await runGitSnapshotTick(Array.isArray(repoPaths) ? repoPaths : undefined)
    return { hour: localHourKey(Date.now()) }
  })

  /* 快照汇总：纯读库毫秒级返回，进页面零 git 等待；只有请求的仓库在库里
     没有数据（刚绑定 / 从未扎账成功）才后台自动补扎一轮。整点刷新交给
     启动扎账 + 每小时 interval + 「同步」按钮，进页面不因跨小时而跑 git */
  ipcMain.handle('git:summary', (_event, repoPaths: string[]) => {
    const summary = readLatestSnapshots(gitSnapshots, repoPaths)
    if (repoPaths.length > 0
      && (summary === null || repoPaths.some((p) => !summary.repos.some((r) => r.path === p)))) {
      scheduleGitSnapshotTick()
    }
    return { summary, snapshotHour: summary?.hour ?? null, currentHour: localHourKey(Date.now()) }
  })

  ipcMain.handle('dialog:pick-image', async () => {
    const result = await dialog.showOpenDialog({
      title: nativeT('selectIcon'),
      properties: ['openFile'],
      filters: [{ name: nativeT('images'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] }],
    })
    const file = result.filePaths[0]
    if (result.canceled || !file) return null
    const ext = path.extname(file).slice(1).toLowerCase()
    const mime = ext === 'svg' ? 'image/svg+xml'
      : ext === 'png' ? 'image/png'
      : ext === 'webp' ? 'image/webp'
      : ext === 'gif' ? 'image/gif'
      : 'image/jpeg'
    const buffer = await fsp.readFile(file)
    if (buffer.byteLength > 512 * 1024) return { error: nativeT('imageTooLarge') }
    return { dataUrl: `data:${mime};base64,${buffer.toString('base64')}` }
  })

  ipcMain.handle('capture:settings:get', (event) => {
    if (event.sender !== mainWindow?.webContents) throw new Error(nativeT('invalidSender'))
    return { enabled: appSettings.captureAutoConfirm(), seconds: appSettings.captureAutoConfirmSeconds() }
  })
  ipcMain.handle('capture:settings:set', (event, patch: { enabled?: boolean; seconds?: number }) => {
    if (event.sender !== mainWindow?.webContents) throw new Error(nativeT('invalidSender'))
    if (typeof patch?.enabled === 'boolean') appSettings.setCaptureAutoConfirm(patch.enabled)
    if (typeof patch?.seconds === 'number') appSettings.setCaptureAutoConfirmSeconds(patch.seconds)
    captureWindow?.publish()
    return { enabled: appSettings.captureAutoConfirm(), seconds: appSettings.captureAutoConfirmSeconds() }
  })
  ipcMain.handle('app:set-appearance', (_event, mode: 'system' | 'light' | 'dark') => {
    nativeTheme.themeSource = mode
    applyWindowChrome()
    return nativeTheme.shouldUseDarkColors
  })

  /* 设置 → 模型渠道：只接受主窗口主 frame；响应只有公开快照，不含凭据。 */
  function authorizeAiConfig(event: Electron.IpcMainInvokeEvent): void {
    if (event.sender !== mainWindow?.webContents || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || !trustedActivityPage(event.senderFrame.url)) {
      throw new Error(nativeT('invalidSender'))
    }
  }
  ipcMain.handle('ai:get', (event) => { authorizeAiConfig(event); return aiConfig.snapshot() })
  ipcMain.handle('ai:save-model-channel', (event, input: unknown) => { authorizeAiConfig(event); return aiConfig.upsertModelChannel(input) })
  ipcMain.handle('ai:delete-model-channel', (event, input: unknown) => { authorizeAiConfig(event); return aiConfig.deleteModelChannel(input) })
  ipcMain.handle('ai:save-media-profile', (event, input: unknown) => { authorizeAiConfig(event); return aiConfig.upsertMediaProfile(input) })
  ipcMain.handle('ai:delete-media-profile', (event, input: unknown) => { authorizeAiConfig(event); return aiConfig.deleteMediaProfile(input) })
  ipcMain.handle('ai:set-media-defaults', (event, input: unknown) => { authorizeAiConfig(event); return aiConfig.setMediaDefaults(input) })
  ipcMain.handle('ai:query-model-usage', async (event, channelId: unknown) => {
    authorizeAiConfig(event)
    if (typeof channelId !== 'string' || !channelId) return { ok: false, code: 'not-found' }
    const current = aiConfig.snapshot()
    if (!current.ok) return { ok: false, code: 'unavailable' }
    const channel = current.snapshot.modelChannels.find((item) => item.id === channelId)
    if (!channel) return { ok: false, code: 'not-found' }
    try {
      return await queryAiChannelUsage({ baseUrl: channel.baseUrl }, aiConfig.readModelChannelCredential(channel.id))
    } catch {
      return { ok: false, code: 'unavailable' }
    }
  })
}

const isMac = process.platform === 'darwin'
/* Windows / Linux 的不透明窗口底色：与 CSS 里的一级菜单底色 / 标题栏 overlay 保持一致 */
const WINDOW_BG_DARK = '#232325'
const WINDOW_BG_LIGHT = '#fafafa'
const windowBackground = (): string => (nativeTheme.shouldUseDarkColors ? WINDOW_BG_DARK : WINDOW_BG_LIGHT)

/** Windows 11 22H2（build 22621）起 DWM 提供 Mica / Acrylic 背景材质 */
function windowsBuildNumber(): number {
  if (process.platform !== 'win32') return 0
  const match = /^\d+\.\d+\.(\d+)/.exec(os.release())
  return match ? Number(match[1]) : 0
}

const windowMaterialAvailable = process.platform === 'win32' && windowsBuildNumber() >= 22621

/** 生效的窗口材质：系统不支持时固定 none；Win11 默认 Mica，可在设置里改亚克力 / 关闭 */
function effectiveWindowMaterial(): WindowMaterial {
  if (!windowMaterialAvailable) return 'none'
  return appSettings.windowMaterial() ?? 'mica'
}

/** Windows 自绘标题栏：系统窗口按钮以 overlay 形式画在顶栏右上角，颜色跟随主题；材质开启时让材质透出 */
function titleBarOverlayOptions(material: WindowMaterial = effectiveWindowMaterial()) {
  return {
    color: material === 'none' ? windowBackground() : '#00000000',
    symbolColor: nativeTheme.shouldUseDarkColors ? '#f2f2f2' : '#1a1c1f',
    height: 40,
  }
}

/** 主题或材质变化时同步窗口底色与 Windows 窗口按钮着色 */
function applyWindowChrome(): void {
  if (isMac || !mainWindow) return
  const material = effectiveWindowMaterial()
  mainWindow.setBackgroundColor(material === 'none' ? windowBackground() : '#00000000')
  if (process.platform === 'win32' || process.platform === 'linux') {
    try {
      mainWindow.setTitleBarOverlay(titleBarOverlayOptions(material))
    } catch {
      /* 个别旧系统不支持 Window Controls Overlay，保持原生标题栏即可 */
    }
  }
}

/** 运行时切换 Windows 11 窗口材质（设置页调用） */
function applyWindowMaterial(value: WindowMaterial): void {
  if (!mainWindow || !windowMaterialAvailable) return
  try {
    mainWindow.setBackgroundMaterial(value === 'none' ? 'none' : value)
  } catch (error) {
    console.warn('[window] 设置背景材质失败:', (error as Error).message)
  }
  applyWindowChrome()
}

/**
 * 各平台窗口外观：
 * - macOS：透明 + 毛玻璃，交通灯内嵌在顶栏
 * - Windows / Linux：隐藏原生标题栏，由应用顶栏充当标题栏，系统窗口按钮用 titleBarOverlay 叠在标题栏区域
 */
function windowAppearance(): Partial<ConstructorParameters<typeof BrowserWindow>[0]> {
  if (isMac) {
    return {
      backgroundColor: '#00000000',
      transparent: true,
      vibrancy: 'sidebar',
      visualEffectState: 'active',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 13 },
    }
  }
  if (process.platform === 'win32' || process.platform === 'linux') {
    const material = effectiveWindowMaterial()
    return {
      /* 材质开启时窗口底色透明，由 DWM 画 Mica/Acrylic；关闭时回落实色 */
      backgroundColor: material === 'none' ? windowBackground() : '#00000000',
      ...(material !== 'none' ? { backgroundMaterial: material } : {}),
      titleBarStyle: 'hidden',
      titleBarOverlay: titleBarOverlayOptions(material),
      autoHideMenuBar: true,
    }
  }
  return {
    backgroundColor: windowBackground(),
    titleBarStyle: 'default',
    autoHideMenuBar: true,
  }
}

function createWindow(): void {
  // 小屏幕不能让主操作落在工作区外；大屏仍使用原始窗口尺寸。
  const area = screen.getPrimaryDisplay().workAreaSize
  const window = new BrowserWindow({
    icon: APP_ICON,
    width: Math.min(1440, area.width),
    height: Math.min(900, area.height),
    minWidth: Math.min(1120, area.width),
    minHeight: Math.min(720, area.height),
    show: true,
    title: 'FishBone',
    ...windowAppearance(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Chromium 内置 PDF 阅读器是一个 plugin；只在本地 Vault 预览里使用
      plugins: true,
    },
  })

  mainWindow = window
  window.once('closed', () => { mainWindow = null })
  attachTaokoPlayWindow?.(window)
  window.webContents.on('did-finish-load', () => {
    console.log('[window] did-finish-load', window.getBounds(), 'visible=', window.isVisible())
  })
  window.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[window] did-fail-load', code, desc, url)
  })
  window.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.warn('[renderer]', message)
  })

  window.once('ready-to-show', () => {
    window.show()
    window.focus()
    window.moveTop()
    console.log('[window] ready-to-show', window.getBounds())
  })

  if (process.env.VITE_DEV_SERVER_URL) window.loadURL(process.env.VITE_DEV_SERVER_URL)
  else window.loadURL('app://bundle/index.html')
}

/**
 * 生成 Agent 客户端（Claude Desktop / Cursor 等）可直接粘贴的配置。
 * 开发模式下需要先指向本机 electron 与项目目录。
 */
/** 本地 HTTP 端点：随应用启动，配置变化时重建，退出时关闭 */
let mcpHttpServer: Awaited<ReturnType<typeof startMcpHttpServer>> | null = null
let mcpHttpError: string | null = null
/** 端点当前使用的令牌：换令牌时据此重建端点 */
/** 随 App 打包的技能目录：开发时在仓库 skills/，打包后在 Resources/skills */
function bundledSkillsDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'skills') : path.join(app.getAppPath(), 'skills')
}

/** 端点当前使用的凭证列表：请求时实时读取，增删凭证不需要重建端点 */
let mcpHttpKeys: McpAccessKey[] = []
let keyFlushTimer: ReturnType<typeof setTimeout> | null = null

/** 记录凭证最近使用时间：内存立即生效，30 秒内的多次调用合并成一次落盘 */
function touchAccessKey(key: McpAccessKey): void {
  const target = mcpHttpKeys.find((item) => item.id === key.id)
  if (target) target.lastUsedAt = new Date().toISOString()
  if (keyFlushTimer) return
  keyFlushTimer = setTimeout(() => {
    keyFlushTimer = null
    void persistAccessKeys()
  }, 30_000)
  keyFlushTimer.unref?.()
}

async function persistAccessKeys(): Promise<void> {
  const current = await readMcpConfig()
  // 只合并活跃时间，避免旧内存快照恢复已经撤销的权限或凭证。
  for (const key of current.http.keys) {
    const used = mcpHttpKeys.find(row => row.id === key.id && row.token === key.token)?.lastUsedAt
    if (used && (!key.lastUsedAt || used > key.lastUsedAt)) key.lastUsedAt = used
  }
  await writeMcpConfig({ http: current.http })
}

/**
 * 按当前配置同步 HTTP 端点：关闭、换端口、首次启动都在这里收敛。
 * 凭证列表随配置刷新；一条凭证都没有时补一条「默认客户端」，避免端点起来后所有请求 401。
 */
async function syncMcpHttp(): Promise<void> {
  const config = await readMcpConfig()
  const wanted = config.enabled && config.http.enabled
  if (mcpHttpServer && (!wanted || mcpHttpServer.port !== config.http.port)) {
    await mcpHttpServer.close().catch(() => undefined)
    mcpHttpServer = null
  }
  mcpHttpKeys = config.http.keys
  if (!wanted) return
  if (mcpHttpKeys.length === 0) {
    mcpHttpKeys = [createMcpAccessKey('默认客户端')]
    await writeMcpConfig({ http: { ...config.http, keys: mcpHttpKeys } })
  }
  if (mcpHttpServer) return
  try {
    mcpHttpServer = await startMcpHttpServer(
      {
        database,
        vault,
        vaultPermissions,
        skillsDir: bundledSkillsDir(),
        capture: isMcpHttpMode ? undefined : captureInbox,
        defaultProjectDir: () => {
          if (process.mas && !appSettings.hasDefaultProjectDir()) {
            throw new Error('请先在 FishBone 的「设置 → 常规」中选择默认存储目录')
          }
          const directory = appSettings.defaultProjectDir()
          ensureDirectoryAccess(directory)
          return directory
        },
        onDataChanged: queueDataChange,
      },
      {
        port: config.http.port,
        keys: () => mcpHttpKeys,
        onUsed: touchAccessKey,
        log: (message) => process.stderr.write(`${message}\n`),
      },
    )
    mcpHttpError = null
  } catch (error) {
    mcpHttpError = (error as Error).message
    console.error('[mcp] HTTP 端点启动失败：', mcpHttpError)
  }
}

function registerAppProtocol(): void {
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url)
    const relative = pathname === '/' || pathname === '' ? '/index.html' : pathname
    const target = path.join(RENDERER_DIR, decodeURIComponent(relative))
    if (!target.startsWith(RENDERER_DIR)) {
      return new Response('Forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(target).toString())
  })
}

function registerMediaProtocol(): void {
  const MIME: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp',
    '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
    '.webm': 'video/webm', '.ogv': 'video/ogg', '.mkv': 'video/x-matroska',
    '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aac': 'audio/aac',
    '.ogg': 'audio/ogg', '.flac': 'audio/flac',
  }

  /** 判断绝对路径是否位于给定根目录内；仅允许素材库明确登记的目录。 */
  const isInsideRoot = (target: string, root: string): boolean => {
    const resolvedTarget = path.resolve(target)
    const resolvedRoot = path.resolve(root)
    return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)
  }

  /** 返回素材协议可读取的全局素材库根目录，保留旧目录兼容能力。 */
  const materialRoots = (): string[] => [
    materialLibraryRoot(userDataDir, appSettings.materialLibraryPath()),
    materialLibraryRoot(userDataDir),
    path.join(userDataDir, '素材库'),
  ]

  protocol.handle('fishbone-media', async (request) => {
    try {
      const url = new URL(request.url)
      if (url.hostname === 'saved-app') return await savedAppImages.response(url)
      if (url.hostname === 'discovery-icon') return await discoveryIcons.response(url)
      if (url.hostname === 'discovery-media') return await discoveryMedia.response(request)
      const target = url.searchParams.get('path')
      if (!target) return new Response('Missing path', { status: 400 })
      const attachmentsRoot = path.join(userDataDir, 'attachments')
      // 附件存的是相对 userData/attachments 的路径，这里补全为绝对路径
      const decoded = path.isAbsolute(target) ? target : path.resolve(attachmentsRoot, target)
      const inAttachments = isInsideRoot(decoded, attachmentsRoot)
      const inMaterialLibrary = materialRoots().some((root) => isMaterialFileInRoot(decoded, root))
      if (!vault.isMediaAllowed(decoded) && !inAttachments && !inMaterialLibrary) {
        return new Response('Forbidden', { status: 403 })
      }

      let servePath = decoded
      let ext = path.extname(decoded).toLowerCase()

      // HEIC/HEIF：浏览器无法解码，用 sips 转成 JPEG 后返回（按文件修改时间缓存）
      if (ext === '.heic' || ext === '.heif') {
        const jpeg = await vault.ensureJpegPreview(decoded)
        if (!jpeg) return new Response('HEIC 转码失败', { status: 415 })
        servePath = jpeg
        ext = '.jpg'
      }

      const stat = await fsp.stat(servePath).catch(() => null)
      if (!stat || !stat.isFile()) return new Response('Not found', { status: 404 })

      const mime = MIME[ext] ?? 'application/octet-stream'
      const range = request.headers.get('Range')
      const match = range?.match(/bytes=(\d*)-(\d*)/)

      if (match && (match[1] || match[2])) {
        let start = match[1] ? Number(match[1]) : 0
        let end = match[2] ? Number(match[2]) : stat.size - 1
        if (start >= stat.size) return new Response('Range not satisfiable', { status: 416 })
        end = Math.min(end, stat.size - 1)
        const stream = vault.createMediaStream(servePath, start, end)
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 206,
          headers: {
            'Content-Type': mime,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
          },
        })
      }

      const stream = vault.createMediaStream(servePath)
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(stat.size),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-cache',
        },
      })
    } catch (error) {
      console.error('[media] 读取失败:', (error as Error).message)
      return new Response('Error', { status: 500 })
    }
  })
}

/**
 * HTML 网页预览协议：`fishbone-preview://<token>/<vault 相对路径>`。
 * 保留目录层级，HTML 里的 ./style.css、../assets/a.png、/favicon.ico 都能按 Vault 根解析；
 * token 只映射到主进程内存里的 Vault 根，渲染层拿不到绝对路径。
 */
function registerPreviewProtocol(): void {
  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.xhtml': 'application/xhtml+xml; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
    '.eot': 'application/vnd.ms-fontobject', '.wasm': 'application/wasm',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
    '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.pdf': 'application/pdf',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xls': 'application/vnd.ms-excel',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  }

  /**
   * 项目图标：`fishbone-icon://p/<projectId>?v=<updatedAt>`
   * 字节取自数据库里的 data URL（唯一真相），Chromium 按完整 URL 缓存；
   * v 变化才重取，所以改项目名会顺带刷新一次图标，代价可忽略。
   */
  protocol.handle(ICON_SCHEME, async (request) => {
    const id = parseIconRequest(request.url)
    if (!id) return new Response('Not found', { status: 404 })
    const raw = database.projectIconData(id)
    if (!raw) return new Response('Not found', { status: 404 })
    const decoded = decodeDataUrl(raw)
    if (!decoded) return new Response('Not found', { status: 404 })
    return new Response(new Uint8Array(decoded.bytes), {
      status: 200,
      headers: {
        'Content-Type': decoded.mime,
        'Content-Length': String(decoded.bytes.length),
        /* URL 自带版本号，可以长缓存；immutable 让 Chromium 完全跳过重验 */
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    })
  })

  protocol.handle('fishbone-preview', async (request) => {
    try {
      const url = new URL(request.url)
      const root = previewRoots.get(url.hostname)
      if (!root) return new Response('Not found', { status: 404 })

      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      let target = path.resolve(root, relative)
      if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
        return new Response('Forbidden', { status: 403 })
      }

      let stat = await fsp.stat(target).catch(() => null)
      if (stat?.isDirectory()) {
        target = path.join(target, 'index.html')
        stat = await fsp.stat(target).catch(() => null)
      }
      if (!stat?.isFile()) return new Response('Not found', { status: 404 })

      const ext = path.extname(target).toLowerCase()
      const mime = MIME[ext] ?? 'application/octet-stream'
      const headers: Record<string, string> = {
        'Content-Type': mime,
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges': 'bytes',
      }
      if (ext === '.html' || ext === '.htm' || ext === '.xhtml') {
        // 双保险：iframe 本身 sandbox 无 allow-scripts，这里再禁脚本/表单/嵌套框架
        headers['Content-Security-Policy'] = "script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'"
      }

      // PDF / 视频等由 Chromium 自己发 Range 请求，返回 206 才能正常翻页与拖动
      const range = request.headers.get('Range')
      const match = range?.match(/bytes=(\d*)-(\d*)/)
      if (match && (match[1] || match[2])) {
        let start = match[1] ? Number(match[1]) : 0
        let end = match[2] ? Number(match[2]) : stat.size - 1
        if (start >= stat.size) return new Response('Range not satisfiable', { status: 416 })
        end = Math.min(end, stat.size - 1)
        const stream = vault.createMediaStream(target, start, end)
        return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
          status: 206,
          headers: {
            ...headers,
            'Content-Length': String(end - start + 1),
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          },
        })
      }

      const stream = vault.createMediaStream(target)
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, { status: 200, headers })
    } catch (error) {
      console.error('[preview] 读取失败:', (error as Error).message)
      return new Response('Error', { status: 500 })
    }
  })
}

app.whenReady().then(async () => {
  if (!isPrimary) return
  // 沙箱：先恢复用户选过的项目目录 / Vault 的访问权，再让任何模块去读盘
  restoreDirectoryBookmarks()
  // 一次性把旧项目收藏（App 图片）和旧 userData 发现缓存迁入用户可见的发现收藏目录。
  try {
    await migrateDiscoveryCollection(appSettings, userDataDir)
  } catch (error) {
    console.warn('[discovery] 发现收藏目录迁移未完成，应用继续启动:', (error as Error).message)
  }
  // 启动时把旧版按项目保存的收藏迁移到应用级素材库；迁移失败会回滚文件并保留旧记录重试。
  try {
    await fsp.mkdir(appSettings.discoveryCollectionPath(), { recursive: true })
    if (!database.materialTreeMigrated()) {
      await migrateMaterialsToGlobal(database, userDataDir, appSettings.materialLibraryPath())
    }
  } catch (error) {
    console.warn('[materials] 全局迁移未完成，应用继续启动:', (error as Error).message)
  }
  if (isMcpHttpMode) {
    await syncMcpHttp()
    if (!mcpHttpServer) {
      process.stderr.write(`[mcp] HTTP 端点未启动：${mcpHttpError ?? '请在设置中启用 MCP 与 HTTP 端点'}\n`)
      app.exit(1)
    }
    return
  }
  app.dock?.setIcon(APP_ICON)
  registerAppProtocol()
  registerMediaProtocol()
  registerPreviewProtocol()
  registerLanguage(appSettings, () => mainWindow, () => {
    pet?.refreshLanguage()
    captureWindow?.refreshLanguage()
  })
  pet = new DesktopPet(userDataDir, APP_ICON, openMainWindow, openActivityPanel, () => guiActivity.store())
  registerIpc()

  /* Git 快照：启动扎一轮 + 每小时整点后随机偏移扎账（避开整点拥挤；幂等同小时覆盖） */
  runGitSnapshotTick()
  gitSnapshotTimer = setInterval(() => runGitSnapshotTick(), 60 * 60 * 1000)
  captureWindow = new CaptureWindow(captureInbox, openMainWindow, () => ({
    enabled: appSettings.captureAutoConfirm(),
    seconds: appSettings.captureAutoConfirmSeconds(),
  }))
  captureWindow.start()
  registerUpdater()
  attachTaokoPlayWindow = registerTaokoPlay(userDataDir, () => mainWindow)
  createWindow()
  savedAppImages.backfill()
  void discoveryMedia.reconcile().catch(error => console.warn('[discovery] 媒体缓存整理失败:', error))
  void exportDiscoveryFavorites().catch(error => console.warn('[discovery] 写入发现收藏目录失败:', error))
  for (const project of database.listProjects()) if (project.vaultRoot) knowledgeSearch.schedule(project.id)
  void syncMcpHttp()
  app.on('activate', () => {
    if (!pet.shouldIgnoreActivation()) openMainWindow()
  })
  const activityTimer = setInterval(publishActivity, 400)
  activityTimer.unref()
  app.on('before-quit', () => {
    discovery.close()
    knowledgeSearch.close()
    clearInterval(activityTimer)
    guiActivity.close()
    captureWindow?.dispose()
    pet.dispose()
    if (mcpHttpServer) { void mcpHttpServer.close(); mcpHttpServer = null }
    if (keyFlushTimer) { clearTimeout(keyFlushTimer); keyFlushTimer = null; void persistAccessKeys() }
    if (favoritesExportTimer) {
      clearTimeout(favoritesExportTimer); favoritesExportTimer = null
      void exportDiscoveryFavorites().catch(error => console.warn('[discovery] 写入发现收藏目录失败:', error))
    }
  })
  if (pet.enabled) {
    try { await pet.setEnabled(true) } catch (error) { console.error('[pet] 启动失败', error); await pet.setEnabled(false) }
  }
})

nativeTheme.on('updated', applyWindowChrome)

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
