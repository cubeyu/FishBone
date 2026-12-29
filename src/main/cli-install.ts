import fs, { constants as flags, type Stats } from 'node:fs'
import path from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { CliStatus } from '../shared/desktop-api'
import { localMcpUrl } from '../shared/mcp-transport'
import {
  bindingPath, check, directory, readCliBinding, readManagedFile, sameFile, stat, validToken, writeCliBinding,
} from '../shared/node/cli-files'

export type CliAction = 'status' | 'install' | 'bind' | 'uninstall'

/** 预览 iframe、桌宠、弹窗和导航到外部站点的主窗口均无权安装。 */
export function isCliSender(event: IpcMainInvokeEvent, main?: WebContents, devServer?: string): boolean {
  const frame = event.senderFrame
  if (!main || event.sender !== main || !frame || frame !== main.mainFrame) return false
  try {
    const url = new URL(frame.url)
    if (url.username || url.password || !['/', '/index.html'].includes(url.pathname)) return false
    if (!devServer) return url.protocol === 'app:' && url.host === 'bundle'
    return ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      && url.origin === new URL(devServer).origin
  } catch { return false }
}

interface CliRuntime {
  home: string
  script: string
  platform: NodeJS.Platform
  mas?: boolean
  appImage?: boolean
  port?: number
  keys: ReadonlyArray<{ id: string; token: string }>
}

function launcher(script: string): string {
  check(!/["\r\n]/.test(script))
  return `@echo off\r\n@rem FishBone CLI\r\nsetlocal DisableDelayedExpansion\r\nnode.exe "${script.replaceAll('%', '%%')}" %*\r\n`
}

function hasBundle({ script, platform }: CliRuntime): boolean {
  try {
    if (/(?:^|[\\/])(?:[^\\/]+\.asar|AppTranslocation)[\\/]/i.test(script)) return false
    if (!directory(path.dirname(script)) || !stat(script)?.isFile()) return false
    if (platform === 'win32') launcher(script)
    fs.accessSync(script, flags.R_OK | (platform === 'win32' ? 0 : flags.X_OK))
    return true
  } catch { return false }
}

/** 只识别当前应用生成的链接或启动器，包括旧版 fb 指向的兼容入口。 */
function ownedEntry(file: string, targets: string[], windows: boolean): Stats | undefined {
  const info = stat(file)
  if (!info) return
  if (windows) {
    const body = readManagedFile(file, info)
    check(targets.some(target => body === launcher(target)))
  } else {
    check(info.isSymbolicLink() && info.nlink === 1 && (!process.getuid || info.uid === process.getuid()))
    const link = fs.readlinkSync(file)
    check(targets.some(target => link === target || link === path.relative(path.dirname(file), target)))
  }
  return info
}

/** 单次 IPC 只处理固定入口和小文件，检查和提交之间不让其它 IPC 插入。 */
export function runCliAction(runtime: CliRuntime, action: CliAction, keyId?: unknown): CliStatus {
  const { home, script, platform, keys, port } = runtime
  const windows = platform === 'win32'
  const binDir = path.join(home, '.local', 'bin')
  const file = path.join(binDir, windows ? 'fishbone.cmd' : 'fishbone')
  const aliasPath = path.join(binDir, windows ? 'fb.cmd' : 'fb')
  const legacy = path.join(path.dirname(script), 'fb')
  const config = bindingPath(home)
  const base = { path: file, aliasPath, aliasInstalled: false, aliasConflict: false, binDir, supported: false, installed: false, conflict: false }
  if (runtime.mas) return { ...base, reason: 'mas' }
  if (runtime.appImage || (platform === 'linux' && /\/\.mount_[^/]+\//.test(script))) return { ...base, reason: 'appimage' }
  if (!path.isAbsolute(home) || home !== path.resolve(home)) return { ...base, reason: 'io-error' }

  function selectedKey(id: unknown) {
    if (typeof id !== 'string' || !id) return
    const matches = keys.filter(key => key.id === id)
    if (matches.length === 1 && validToken(matches[0].token)) return matches[0]
  }

  function inspect() {
    const status: CliStatus = { ...base, supported: hasBundle(runtime) }
    let entry: Stats | undefined
    let alias: Stats | undefined
    let binding: Stats | undefined
    let binExists = false
    try {
      binExists = directory(binDir, home)
      if (binExists) entry = ownedEntry(file, [script], windows)
      status.installed = !!entry
    } catch {
      status.conflict = true
      status.reason = 'entry-conflict'
    }
    if (binExists) {
      try {
        alias = ownedEntry(aliasPath, [script, legacy], windows)
        status.aliasInstalled = !!alias
      } catch { status.aliasConflict = true }
    }
    try {
      const current = readCliBinding(home)
      if (current) {
        const saved = current.value
        binding = current.info
        status.hasBinding = true
        const key = selectedKey(saved.keyId)
        if (key && key.token === saved.token && (!port || saved.url === localMcpUrl(port))) status.boundKeyId = key.id
        else status.reason ??= 'stale-binding'
      }
    } catch {
      status.conflict = true
      status.reason ??= 'config-conflict'
    }
    if (!status.supported) status.reason ??= 'missing-bundle'
    return { status, entry, alias, binding }
  }

  const { status, entry, alias, binding } = inspect()
  if (action === 'status') return status
  try {
    // 逐项清理：同名命令被换走后仍可撤下托管凭证，反之亦然。
    if (action === 'uninstall') {
      if (binding) {
        check(directory(path.dirname(config), home, { privateDir: true }) && sameFile(binding, stat(config)))
        fs.unlinkSync(config)
      }
      for (const [target, info] of [[file, entry], [aliasPath, alias]] as const) {
        if (!info) continue
        check(directory(binDir, home) && sameFile(info, stat(target)))
        fs.unlinkSync(target)
      }
    } else if (!status.supported || status.conflict) return status
    else if (action === 'install') {
      for (const [target, skip] of [[file, !!entry], [aliasPath, !!alias || status.aliasConflict]] as const) {
        if (skip) continue
        check(directory(binDir, home, { create: true }))
        if (windows) fs.writeFileSync(target, launcher(script), { flag: 'wx', mode: 0o600 })
        else fs.symlinkSync(script, target)
      }
    } else if (action === 'bind') {
      if (!entry) return { ...status, reason: 'not-installed' }
      if (!port) return { ...status, reason: 'mcp-offline' }
      const key = selectedKey(keyId)
      if (!key) return { ...status, reason: 'missing-key' }
      check(directory(binDir, home) && sameFile(entry, stat(file)))
      writeCliBinding(home, port, key, binding)
    }
    return inspect().status
  } catch {
    // fs / JSON 的异常可能含路径或原始配置，IPC 只给稳定的错误标识。
    const after = inspect().status
    return after.conflict ? after : { ...after, reason: 'io-error' }
  }
}
