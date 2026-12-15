import { BrowserWindow, ipcMain, nativeTheme, screen } from 'electron'
import path from 'node:path'
import type { CaptureApproveResult, CaptureAutoConfirm, CaptureState } from '../../shared/capture'
import type { CaptureInbox } from './capture-inbox'
import { currentLocale } from '../language'

const EXPANDED = { width: 380, height: 220 }
const COLLAPSED = { width: 260, height: 46 }
const MIN_HEIGHT = 160

/**
 * Top-left confirmation window for capture/close proposals. It is a normal
 * BrowserWindow (not a system notification) so the user can edit the draft
 * before writing anything.
 */
export class CaptureWindow {
  private win: BrowserWindow | null = null
  private collapsed = false
  private hideTimer: NodeJS.Timeout | null = null
  private readonly unsubscribe: () => void
  private readonly onThemeUpdated = () => this.publish()
  private lastCount = 0

  constructor(
    private readonly inbox: CaptureInbox,
    private readonly openMain: () => void,
    private readonly settings: () => CaptureAutoConfirm,
  ) {
    this.lastCount = inbox.count()
    this.unsubscribe = inbox.subscribe(() => this.changed())
    nativeTheme.on('updated', this.onThemeUpdated)
    this.registerIpc()
  }

  /** A new proposal creates the window; resolving the last one keeps it for the receipt. */
  private changed(): void {
    const count = this.inbox.count()
    if (count > this.lastCount) this.collapsed = false
    this.lastCount = count
    if (count > 0) this.show()
    else {
      this.hide()
      this.publish()
    }
  }

  /** Show pending proposals left from a previous run, without stealing focus. */
  start(): void {
    this.lastCount = this.inbox.count()
    if (this.lastCount === 0) return
    this.collapsed = false
    this.show()
  }

  private bounds(collapsed: boolean): { x: number; y: number; width: number; height: number } {
    const area = screen.getPrimaryDisplay().workArea
    const size = collapsed ? COLLAPSED : EXPANDED
    return { x: area.x + area.width - size.width - 18, y: area.y + 18, ...size }
  }

  private create(): BrowserWindow {
    const win = new BrowserWindow({
      ...this.bounds(this.collapsed),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      show: false,
      alwaysOnTop: true,
      focusable: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      acceptFirstMouse: true,
      title: currentLocale() === 'en' ? 'FishBone Capture Confirmation' : 'FishBone 收录确认',
      webPreferences: {
        preload: path.join(__dirname, '../../preload/capture.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    this.win = win
    win.webContents.on('did-fail-load', (_e, code, desc, url) => console.error('[capture] did-fail-load', code, desc, url))
    win.webContents.on('render-process-gone', (_e, details) => console.error('[capture] renderer gone', details))
    try {
      win.setAlwaysOnTop(true, 'floating')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    } catch {
      // Platform-specific niceties only.
    }
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('did-finish-load', () => {
      this.publish()
      if (this.inbox.count() > 0) win.showInactive()
    })
    win.on('closed', () => {
      if (this.win === win) this.win = null
    })
    const dev = process.env.VITE_DEV_SERVER_URL
    if (dev) void win.loadURL(`${dev.replace(/\/$/, '')}/capture.html`)
    else void win.loadURL('app://bundle/capture.html')
    return win
  }

  /** 仅刷新已创建窗口标题；无入参，不创建窗口、不推送队列或改变焦点。 */
  refreshLanguage(): void {
    if (this.win && !this.win.isDestroyed()) this.win.setTitle(currentLocale() === 'en' ? 'FishBone Capture Confirmation' : 'FishBone 收录确认')
  }

  private ensure(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win
    return this.create()
  }

  show(): void {
    const win = this.ensure()
    const target = this.bounds(this.collapsed)
    const current = win.getBounds()
    win.setBounds({ x: target.x, y: target.y, width: target.width, height: current.height || target.height })
    if (!win.isVisible()) win.showInactive()
    win.moveTop()
    this.publish()
  }

  private hide(): void {
    if (!this.win || this.win.isDestroyed()) return
    this.win.hide()
  }

  private hideSoon(delay: number): void {
    if (this.hideTimer) clearTimeout(this.hideTimer)
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null
      if (this.inbox.count() === 0) this.hide()
    }, delay)
  }

  setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed
    const win = this.ensure()
    win.setBounds(this.bounds(collapsed))
    this.publish()
  }

  private state(): CaptureState {
    return {
      pending: this.inbox.snapshot(),
      collapsed: this.collapsed,
      theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
      autoConfirm: this.settings(),
      lastResult: this.inbox.result(),
    }
  }

  publish(): void {
    if (!this.win || this.win.isDestroyed()) return
    try {
      this.win.webContents.send('capture:state', this.state())
    } catch {
      // The window may be mid-navigation; did-finish-load publishes again.
    }
    if (this.inbox.count() > 0 && !this.win.isVisible()) this.win.showInactive()
  }

  private trusted(sender: Electron.WebContents): boolean {
    return !!this.win && !this.win.isDestroyed() && sender === this.win.webContents
  }

  private registerIpc(): void {
    ipcMain.handle('capture:get', (event): CaptureState => {
      if (!this.trusted(event.sender)) throw new Error('来源无效')
      return this.state()
    })
    ipcMain.handle('capture:approve', async (event, id: string, patch?: Record<string, unknown>): Promise<CaptureApproveResult> => {
      if (!this.trusted(event.sender)) throw new Error('来源无效')
      if (patch) this.inbox.update(id, patch)
      const result = await this.inbox.approve(id)
      // 审批会同步推送下一张卡，只有队列耗尽才隐藏，避免覆盖 changed() 的展示。
      if (result.ok && this.inbox.count() === 0) this.hide()
      return result
    })
    ipcMain.handle('capture:dismiss', (event, id: string): boolean => {
      if (!this.trusted(event.sender)) throw new Error('来源无效')
      const removed = this.inbox.dismiss(id)
      if (this.inbox.count() === 0) this.hide()
      return removed
    })
    ipcMain.on('capture:set-collapsed', (event, collapsed: boolean) => {
      if (!this.trusted(event.sender)) return
      this.setCollapsed(collapsed === true)
    })
    ipcMain.on('capture:resize', (event, height: number) => {
      if (!this.trusted(event.sender)) return
      const win = this.win
      if (!win || win.isDestroyed() || typeof height !== 'number' || !Number.isFinite(height)) return
      const area = screen.getPrimaryDisplay().workArea
      const next = Math.max(MIN_HEIGHT, Math.min(Math.round(height), area.height - 36))
      const current = win.getBounds()
      if (Math.abs(current.height - next) < 2) return
      win.setBounds({ x: current.x, y: current.y, width: current.width, height: next })
    })
    ipcMain.on('capture:open-main', (event) => {
      if (!this.trusted(event.sender)) return
      this.openMain()
    })
  }

  dispose(): void {
    this.unsubscribe()
    nativeTheme.removeListener('updated', this.onThemeUpdated)
    if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null }
    ipcMain.removeHandler('capture:get')
    ipcMain.removeHandler('capture:approve')
    ipcMain.removeHandler('capture:dismiss')
    ipcMain.removeAllListeners('capture:set-collapsed')
    ipcMain.removeAllListeners('capture:resize')
    ipcMain.removeAllListeners('capture:open-main')
    if (this.win && !this.win.isDestroyed()) this.win.destroy()
    this.win = null
  }
}
