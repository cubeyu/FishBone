import { nativeT } from './native-messages'
import { app, BrowserWindow, ipcMain, net, session, shell } from 'electron'
import type { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import type { UpdateChannel, UpdateChangelog, UpdateState } from '../shared/desktop-api'
import { parseReleaseAtom } from '../shared/release-notes'
import { addMacParallelDownload } from './mac-update-download'

const REPO = 'taokoplay/FishBone'
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`
const LATEST_MAC_FEED = `https://github.com/${REPO}/releases/latest/download/latest-mac.yml`
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`
const RELEASES_ATOM = `https://github.com/${REPO}/releases.atom`

const stripV = (value: string): string => value.replace(/^v/i, '')
const releaseTagUrl = (version: string): string => `https://github.com/${REPO}/releases/tag/v${stripV(version)}`

/** latest-mac.yml 的版本行；electron-builder 生成的格式为 `version: 0.1.4` */
function versionFromMacFeed(text: string): string | null {
  const match = /^version:\s*['"]?([^\s'"]+)/m.exec(text)
  return match?.[1] ? stripV(match[1]) : null
}

/**
 * 应用更新。
 *
 * 渠道决定能力，不是开关：
 * - auto：直发版（Windows NSIS / Linux AppImage），走 electron-updater 下载并安装
 * - manual：直发但当前构建未签名（macOS），Squirrel.Mac 会拒绝替换，只能引导去发布页
 * - app-store / microsoft-store：更新由商店负责，这里只提供说明（Apple 2.4.5(vii) 不允许自更新）
 * - development：未打包运行，不检查更新
 *
 * 注意：electron-updater 只在 auto 渠道里按需 require —— MAS 构建禁用了 autoUpdater 模块，
 * 顶层 import 会直接把应用带崩。
 */
const state: UpdateState = {
  channel: 'development',
  currentVersion: app.getVersion(),
  status: 'idle',
}

/** 上次检查完成的时刻；定时器与首页都靠它判断要不要再查 */
let lastCheckedAt = 0
const CHECK_INTERVAL_MS = 60 * 60 * 1000
let intervalTimer: NodeJS.Timeout | null = null

/**
 * 定时检查：每小时一次。
 * - 已有新版本在下载 / 已下载时不重复检查，避免把进度或「立即更新」状态冲掉；
 * - 正在检查时跳过；
 * - 失败不打扰用户，下一轮再试。
 */
function schedulePeriodicCheck(): void {
  if (intervalTimer) clearInterval(intervalTimer)
  intervalTimer = setInterval(() => {
    if (state.status === 'downloading' || state.status === 'downloaded' || state.status === 'checking') return
    void check()
  }, CHECK_INTERVAL_MS)
}

type AutoUpdater = typeof import('electron-updater').autoUpdater
let engine: AutoUpdater | null = null

let changelogCache: { at: number; data: UpdateChangelog } | null = null
const CHANGELOG_TTL = 5 * 60 * 1000

/** 只有 Developer ID 签名 + 公证的 macOS 包才允许 Squirrel.Mac 自动替换 */
function isDeveloperIdSigned(): boolean {
  if (process.platform !== 'darwin') return false
  try {
    const bundle = path.resolve(process.execPath, '../../..')
    const result = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', bundle], { encoding: 'utf8' })
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    return /Authority=Developer ID Application/.test(output)
  } catch {
    return false
  }
}

function detectChannel(): UpdateChannel {
  const flags = process as NodeJS.Process & { mas?: boolean; windowsStore?: boolean }
  if (flags.mas === true) return 'app-store'
  if (flags.windowsStore === true) return 'microsoft-store'
  if (!app.isPackaged) return 'development'
  // 未签名构建无法通过 Squirrel.Mac 的签名校验，自动安装会失败
  if (process.platform === 'darwin') return isDeveloperIdSigned() ? 'auto' : 'manual'
  return 'auto'
}

function publish(patch: Partial<UpdateState>): UpdateState {
  Object.assign(state, patch)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('updater:state', state)
  }
  return state
}

/** 逐段比较 x.y.z，返回 1 / 0 / -1 */
function compareVersions(a: string, b: string): number {
  const parse = (value: string) => value.replace(/^v/i, '').split(/[.+-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0)
  const left = parse(a)
  const right = parse(b)
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  }
  return 0
}

function autoUpdater(): AutoUpdater {
  if (engine) return engine
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { autoUpdater } = require('electron-updater') as typeof import('electron-updater')
  autoUpdater.autoDownload = false
  /* 安装必须由用户点击「立即更新」触发，退出应用时不静默替换 */
  autoUpdater.autoInstallOnAppQuit = false
  const macZipSizes = new Map<string, number>()
  if (process.platform === 'darwin') {
    // electron-updater 6.8 的内部入口只负责整包传输，缺失时保留库的默认行为。
    const executor = (autoUpdater as AutoUpdater & { httpExecutor?: ElectronHttpExecutor }).httpExecutor
    if (typeof executor?.download === 'function') {
      addMacParallelDownload(executor,
        (url, init) => session.fromPartition('electron-updater', { cache: false }).fetch(url.toString(), init),
        (sha512) => macZipSizes.get(sha512),
      )
    }
  }
  autoUpdater.on('checking-for-update', () => publish({ status: 'checking', message: undefined }))
  autoUpdater.on('update-available', (info) => {
    macZipSizes.clear()
    for (const file of info.files ?? []) {
      if (file.sha512 && typeof file.size === 'number') macZipSizes.set(file.sha512, file.size)
    }
    publish({ status: 'available', version: info.version, releaseUrl: releaseTagUrl(info.version), message: undefined })
    /* 检测到就自动下载；安装仍等用户点「立即更新」 */
    if (state.channel === 'auto') void download()
  })
  autoUpdater.on('update-not-available', () => publish({ status: 'none', version: undefined, message: undefined }))
  autoUpdater.on('download-progress', (progress) => publish({ status: 'downloading', progress: Math.round(progress.percent) }))
  autoUpdater.on('update-downloaded', (info) => publish({ status: 'downloaded', version: info.version, progress: 100 }))
  autoUpdater.on('error', (error) => publish({ status: 'error', message: error?.message ?? nativeT('updateError') }))
  engine = autoUpdater
  return autoUpdater
}

/** macOS 直发渠道：查 GitHub 最新 Release 并引导下载 */
/**
 * 读取最新版本。优先用 Release 资产里的 latest-mac.yml：
 * GitHub REST API 对未认证请求按出口 IP 限流 60 次/小时，国内共享出口很容易直接 403；
 * yml 走 Releases 下载链路，不受该限制。接口只作为最后的兜底。
 */
async function fetchLatestRelease(): Promise<{ version: string; releaseUrl: string }> {
  const errors: string[] = []

  try {
    const response = await net.fetch(LATEST_MAC_FEED, {
      cache: 'no-store',
      headers: { Accept: 'text/yaml, text/plain, */*' },
    })
    if (!response.ok) throw new Error(`发布信息返回 ${response.status}`)
    const version = versionFromMacFeed(await response.text())
    if (!version) throw new Error('发布信息缺少版本号')
    return { version, releaseUrl: releaseTagUrl(version) }
  } catch (error) {
    errors.push((error as Error).message)
  }

  try {
    // Releases 页面会渲染最新 tag；不依赖 API，也不需要解析 JSON
    const response = await net.fetch(RELEASES_PAGE, {
      cache: 'no-store',
      headers: { Accept: 'text/html' },
    })
    if (!response.ok) throw new Error(`发布页返回 ${response.status}`)
    const html = await response.text()
    const match = /\/releases\/tag\/(v?\d+(?:\.\d+){1,3}[^"'?#\s<]*)/.exec(html)
    if (!match) throw new Error('发布页缺少版本号')
    const version = stripV(match[1])
    return { version, releaseUrl: releaseTagUrl(version) }
  } catch (error) {
    errors.push((error as Error).message)
  }

  try {
    const response = await net.fetch(RELEASE_API, {
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (!response.ok) throw new Error(`更新服务返回 ${response.status}`)
    const data = (await response.json()) as { tag_name?: string; html_url?: string }
    const version = stripV(data.tag_name ?? '')
    if (!version) throw new Error('没有可用的版本信息')
    return { version, releaseUrl: data.html_url ?? releaseTagUrl(version) }
  } catch (error) {
    errors.push((error as Error).message)
  }

  throw new Error(errors.at(-1) || nativeT('checkFailed'))
}

async function checkGitHubRelease(): Promise<UpdateState> {
  publish({ status: 'checking', message: undefined })
  try {
    const { version, releaseUrl } = await fetchLatestRelease()
    if (compareVersions(version, state.currentVersion) > 0) return publish({ status: 'available', version, releaseUrl, message: undefined })
    return publish({ status: 'none', version: undefined, releaseUrl, message: undefined })
  } catch {
    return publish({
      status: 'error',
      releaseUrl: RELEASES_PAGE,
      message: nativeT('checkOffline'),
    })
  }
}

async function check(): Promise<UpdateState> {
  const result = await runCheck()
  lastCheckedAt = Date.now()
  return result
}

async function runCheck(): Promise<UpdateState> {
  switch (state.channel) {
    case 'auto':
      publish({ status: 'checking', message: undefined })
      try {
        await autoUpdater().checkForUpdates()
      } catch (error) {
        publish({ status: 'error', message: (error as Error).message || nativeT('checkFailed') })
      }
      return state
    case 'manual':
      return checkGitHubRelease()
    case 'app-store':
      return publish({ status: 'none', message: nativeT('macStore') })
    case 'microsoft-store':
      return publish({ status: 'none', message: nativeT('windowsStore') })
    default:
      return publish({ status: 'none', message: nativeT('development') })
  }
}

/** 更新日志：Atom 不含 API 限流，失败时优先返回上一次成功结果 */
async function changelog(): Promise<UpdateChangelog> {
  if (changelogCache && Date.now() - changelogCache.at < CHANGELOG_TTL) return changelogCache.data
  try {
    const response = await net.fetch(RELEASES_ATOM, {
      cache: 'no-store',
      headers: { Accept: 'application/atom+xml, application/xml, text/xml' },
    })
    if (!response.ok) throw new Error(`更新日志返回 ${response.status}`)
    const entries = parseReleaseAtom(await response.text())
    if (entries.length === 0) throw new Error(nativeT('noNotes'))
    const data: UpdateChangelog = { entries, sourceUrl: `https://github.com/${REPO}/releases` }
    changelogCache = { at: Date.now(), data }
    return data
  } catch (error) {
    if (changelogCache) return changelogCache.data
    throw error
  }
}

async function download(): Promise<UpdateState> {
  if (state.channel !== 'auto' || state.status !== 'available') return state
  publish({ status: 'downloading', progress: 0 })
  try {
    await autoUpdater().downloadUpdate()
  } catch (error) {
    publish({ status: 'error', message: (error as Error).message || nativeT('downloadFailed') })
  }
  return state
}

function install(): void {
  if (state.channel !== 'auto' || state.status !== 'downloaded') return
  autoUpdater().quitAndInstall()
}

export function registerUpdater(): void {
  state.channel = detectChannel()
  ipcMain.handle('updater:get', () => state)
  ipcMain.handle('updater:check', () => check())
  ipcMain.handle('updater:download', () => download())
  ipcMain.handle('updater:install', () => install())
  // 只做引导下载，不代替系统打开商店
  ipcMain.handle('updater:open-release', () => shell.openExternal(state.releaseUrl ?? RELEASES_PAGE))
  ipcMain.handle('updater:changelog', () => changelog())
  if (state.channel === 'auto' || state.channel === 'manual') {
    // 首屏之后再静默探测一次（auto 会自动下载），失败不打扰用户
    setTimeout(() => {
      if (state.status === 'idle') void check()
    }, 8000)
    schedulePeriodicCheck()
  }
  // 首页进入时按需检查：距上次检查不到 10 分钟就复用现有状态，不重复发请求
  ipcMain.handle('updater:check-if-stale', () => {
    const stale = Date.now() - lastCheckedAt > 10 * 60 * 1000
    if (!stale) return state
    return check()
  })
  app.on('before-quit', () => {
    if (intervalTimer) clearInterval(intervalTimer)
    intervalTimer = null
  })
}
