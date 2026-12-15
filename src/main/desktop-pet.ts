import { app, BrowserWindow, Menu, nativeImage, screen, Tray } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { AmbientClock, walkCycleDip, walkMotionAt, type AmbientPose } from '../shared/pet-ambient'
import { petDragThresholdDip, type PetDragPhase } from '../shared/pet-input'
import type { ActivityFeed } from './activity-feed'
import { currentLocale } from './language'

const WIDTH = 180
const HEIGHT = 220
const DRAG_ACTIVATION_GRACE_MS = 500
const DRAG_RELEASE_RADIUS = 12
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

export class DesktopPet {
  private window: BrowserWindow | null = null
  private tray: Tray | null = null
  private timer?: ReturnType<typeof setTimeout>
  private loading?: Promise<void>
  private versionCursor?: number
  private trackingAllowed = false
  private readonly ambient = new AmbientClock(performance.now())
  private ambientBusy = false
  private lastAmbient: AmbientPose = 'rest'
  private stroll = false
  private nextWalkAt = 0
  private walk?: { from: number; to: number; starts: number; direction: -1 | 1 }
  private follow = false
  private dock?: Electron.Point
  private press?: { cursor: Electron.Point; origin: Electron.Point; moved: boolean }
  private lastDrop?: { point: Electron.Point; at: number }
  private interactive = false
  private readonly forwardedMouse = process.platform === 'darwin' || process.platform === 'win32'
  private readonly supportsCursor = !(process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland')
  private readonly prefs: string
  enabled = false

  constructor(userData: string, private icon: string, private openMain: () => void, private openActivity: () => void = openMain, private versionFeed?: () => Pick<ActivityFeed, 'versionWatermark' | 'versionNoticesAfter'> | undefined) {
    this.prefs = path.join(userData, 'desktop-pet.json')
    if (fs.existsSync(this.prefs)) {
      try {
        const settings = JSON.parse(fs.readFileSync(this.prefs, 'utf8'))
        this.enabled = settings.enabled === true
        this.follow = settings.follow === true
        this.stroll = settings.stroll === true && !this.follow
        if (Number.isSafeInteger(settings.position?.x) && Number.isSafeInteger(settings.position?.y)) {
          this.dock = settings.position
        }
      } catch (error) { console.warn('[pet] 读取设置失败', error) }
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.prefs), { recursive: true })
    fs.writeFileSync(this.prefs, JSON.stringify({ enabled: this.enabled, follow: this.follow, stroll: this.stroll, position: this.dock }))
  }

  shouldIgnoreActivation(): boolean {
    if (!this.window?.isVisible()) return false
    if (this.press) return true
    const drop = this.lastDrop
    if (!drop || performance.now() - drop.at >= DRAG_ACTIVATION_GRACE_MS) return false
    // macOS can reactivate the app at mouse-up, after the renderer has finished the drag.
    const cursor = screen.getCursorScreenPoint()
    return Math.hypot(cursor.x - drop.point.x, cursor.y - drop.point.y) <= DRAG_RELEASE_RADIUS
  }

  async setEnabled(value: boolean): Promise<boolean> {
    if (typeof value !== 'boolean') throw new TypeError('Invalid pet setting')
    if (!value) {
      this.dispose()
      this.enabled = false
      this.persist()
      return false
    }
    const loaded = this.show()
    await loaded
    // A disable/re-enable may have superseded this navigation.
    if (this.loading !== loaded) return this.enabled
    this.enabled = true
    this.persist()
    return true
  }

  private show(): Promise<void> {
    if (this.loading) return this.loading
    try {
      this.tray = new Tray(nativeImage.createFromPath(this.icon).resize({ width: 18, height: 18 }))
      this.tray.setToolTip(currentLocale() === 'en' ? 'FishBone Desktop Companion' : 'FishBone 桌宠')
      this.refreshMenu()
      const area = screen.getPrimaryDisplay().workArea
      const position = this.clampDock(this.dock ?? { x: area.x + area.width - WIDTH - 24, y: area.y + area.height - HEIGHT - 16 })
      const win = new BrowserWindow({
        title: currentLocale() === 'en' ? 'FishBone Desktop Companion' : 'FishBone 桌宠', width: WIDTH, height: HEIGHT,
        ...position,
        transparent: true, backgroundColor: '#00000000', frame: false, hasShadow: false,
        show: false, alwaysOnTop: true, focusable: false, resizable: false, skipTaskbar: true,
        // A normal macOS window activates the app on click even when it cannot take focus.
        ...(process.platform === 'darwin' ? { type: 'panel', acceptFirstMouse: true } : {}),
        webPreferences: { preload: path.join(__dirname, '../preload/pet.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      this.ambientBusy = false
      this.window = win
      this.resetAmbient()
      this.dock = position
      this.restBetweenWalks()
      this.setInteractive(win, false)
      win.webContents.ipc.on('pet:hit', (_event, hit: boolean) => {
        if (this.window === win && !this.press && this.supportsCursor && typeof hit === 'boolean' && hit !== this.interactive) {
          this.setInteractive(win, hit)
        }
      })
      win.webContents.ipc.on('pet:drag', (_event, phase: PetDragPhase, x: number, y: number) => {
        if (this.window === win) this.drag(win, phase, x, y)
      })
      win.webContents.ipc.on('pet:open-main', event => {
        if (this.window !== win || this.press || !win.isVisible() || event.senderFrame !== win.webContents.mainFrame) return
        this.openMain()
        if (process.platform === 'darwin') app.focus({ steal: true })
      })
      win.webContents.ipc.on('pet:ambient-busy', (_event, busy: boolean) => {
        if (this.window !== win || typeof busy !== 'boolean') return
        this.ambientBusy = busy
        this.resetAmbient()
        if (busy) this.pauseWalk()
      })
      const relocate = () => {
        this.resetAmbient()
        if (!this.supportsCursor) return
        this.pauseWalk()
        if (this.dock) this.dock = this.clampDock(this.dock)
        const current = win.getBounds(), next = this.clampDock(current)
        if (next.x !== current.x || next.y !== current.y) win.setPosition(next.x, next.y)
      }
      screen.on('display-removed', relocate)
      screen.on('display-metrics-changed', relocate)
      win.once('closed', () => {
        screen.removeListener('display-removed', relocate)
        screen.removeListener('display-metrics-changed', relocate)
      })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', event => event.preventDefault())
      win.webContents.ipc.on('pet:tracking-allowed', (_event, allowed: boolean) => {
        this.resetAmbient()
        this.trackingAllowed = allowed === true
        if (!this.trackingAllowed) this.pauseWalk()
        this.syncTracking(win)
      })
      const baseline = () => {
        try { this.versionCursor = this.versionFeed?.()?.versionWatermark() } catch { this.versionCursor = undefined }
      }
      win.webContents.on('did-finish-load', baseline)
      win.on('show', () => { baseline(); this.syncTracking(win) })
      win.on('hide', () => {
        this.resetAmbient()
        this.press = undefined
        this.lastDrop = undefined
        this.pauseWalk()
        this.setInteractive(win, false)
        this.stopTracking()
      })
      win.once('closed', () => {
        if (this.window !== win) return
        this.window = null
        this.dispose()
        this.enabled = false
        this.persist()
      })
      const dev = process.env.VITE_DEV_SERVER_URL
      this.loading = win.loadURL(dev ? new URL('/pet.html', dev).href : 'app://bundle/pet.html').then(() => {
        if (this.window === win) { win.showInactive(); this.syncTracking(win) }
      }).catch(error => {
        if (this.window !== win) return
        this.dispose()
        this.enabled = false
        this.persist()
        throw error
      })
      return this.loading
    } catch (error) { this.dispose(); throw error }
  }

  /** 刷新存活窗口标题和托盘语言；无入参，不改变跟随、散步、拖拽或动画状态。 */
  refreshLanguage(): void {
    const title = currentLocale() === 'en' ? 'FishBone Desktop Companion' : 'FishBone 桌宠' // 每次读取主进程最新快照。
    if (this.window && !this.window.isDestroyed()) this.window.setTitle(title)
    this.tray?.setToolTip(title)
    this.refreshMenu()
  }

  private refreshMenu(): void {
    const english = currentLocale() === 'en' // 菜单重建只更新展示，勾选仍从现有状态读取。
    this.tray?.setContextMenu(Menu.buildFromTemplate([
        { label: english ? 'Project activity' : '项目活动', click: this.openActivity },
        { label: english ? 'Open FishBone' : '打开 FishBone', click: this.openMain },
        { label: english ? 'Follow cursor' : '跟随鼠标', type: 'checkbox', checked: this.follow && this.supportsCursor, enabled: this.supportsCursor,
          click: item => {
            this.resetAmbient()
            this.follow = item.checked
            if (this.follow) this.stroll = false
            this.pauseWalk()
            this.refreshMenu()
            this.persist()
          } },
        { label: english ? 'Stroll nearby' : '附近散步', type: 'checkbox', checked: this.stroll && this.supportsCursor, enabled: this.supportsCursor,
          click: item => {
            this.resetAmbient()
            this.stroll = item.checked
            if (this.stroll && this.window) {
              this.follow = false
              const { x, y } = this.window.getBounds()
              this.dock = { x, y }
            }
            this.pauseWalk(); this.refreshMenu(); this.persist()
          } },
        { type: 'separator' },
        { label: english ? 'Quit FishBone' : '退出 FishBone', click: () => app.quit() },
      ]))
  }

  private clampDock(point: Electron.Point, cursor?: Electron.Point): Electron.Point {
    const { workArea } = screen.getDisplayNearestPoint(cursor ?? { x: point.x + WIDTH / 2, y: point.y + HEIGHT / 2 })
    return {
      x: Math.round(clamp(point.x, workArea.x, workArea.x + workArea.width - WIDTH)),
      y: Math.round(clamp(point.y, workArea.y, workArea.y + workArea.height - HEIGHT)),
    }
  }

  private setInteractive(win: BrowserWindow, interactive: boolean): void {
    if (this.interactive !== interactive) this.resetAmbient()
    this.interactive = interactive
    if (interactive) this.pauseWalk()
    if (!interactive && this.forwardedMouse) win.setIgnoreMouseEvents(true, { forward: true })
    else win.setIgnoreMouseEvents(!interactive)
  }

  private drag(win: BrowserWindow, phase: PetDragPhase, x: number, y: number): void {
    if (!this.supportsCursor || !Number.isFinite(x) || !Number.isFinite(y)) return
    if (phase === 'press' && this.interactive) {
      this.lastDrop = undefined
      this.pauseWalk()
      this.press = { cursor: { x, y }, origin: win.getBounds(), moved: false }
      return
    }
    const press = this.press
    if (!press) return
    if (phase === 'move') {
      const dx = x - press.cursor.x
      const dy = y - press.cursor.y
      if (!press.moved && Math.hypot(dx, dy) < petDragThresholdDip) return
      if (!press.moved && this.follow) {
        this.follow = false
        this.refreshMenu()
      }
      press.moved = true
      const point = this.clampDock({ x: press.origin.x + dx, y: press.origin.y + dy }, { x, y })
      win.setPosition(point.x, point.y)
    } else if (phase === 'end') {
      if (press.moved) {
        const bounds = win.getBounds()
        this.dock = { x: bounds.x, y: bounds.y }
        this.persist()
        this.lastDrop = { point: { x, y }, at: performance.now() }
      }
      this.press = undefined
      this.restBetweenWalks()
    }
  }

  private restBetweenWalks(): void {
    this.nextWalkAt = performance.now() + 8000 + Math.random() * 10000
  }

  private pauseWalk(): void {
    if (this.walk && this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('pet:walk', { direction: this.walk.direction, active: false, phase: 0 })
    }
    this.walk = undefined
    this.restBetweenWalks()
  }

  private strollNearby(win: BrowserWindow, bounds: Electron.Rectangle): void {
    if (!this.dock || this.interactive || this.press || !this.stroll) return
    const now = performance.now()
    if (!this.walk) {
      if (now < this.nextWalkAt) return
      const anchorCenter = { x: this.dock.x + WIDTH / 2, y: this.dock.y + HEIGHT / 2 }
      const min = this.clampDock({ x: this.dock.x - 64, y: this.dock.y }, anchorCenter).x
      const max = this.clampDock({ x: this.dock.x + 64, y: this.dock.y }, anchorCenter).x
      const directions = ([-1, 1] as const).filter(d => d < 0 ? bounds.x - min >= walkCycleDip : max - bounds.x >= walkCycleDip)
      if (!directions.length) { this.restBetweenWalks(); return }
      const direction = directions[Math.floor(Math.random() * directions.length)]
      // 每周期48 DIP，侧身接触姿收步后再倒播转身回正面。
      const available = direction < 0 ? bounds.x - min : max - bounds.x
      const cycles = Math.min(Math.floor(available / walkCycleDip), 1 + Math.floor(Math.random() * 2))
      this.walk = { from: bounds.x, to: bounds.x + cycles * walkCycleDip * direction, starts: now, direction }
      win.webContents.send('pet:walk', { direction, active: true, phase: 0, turn: 0 })
      return
    }
    const { from, to, starts, direction } = this.walk
    // 共享时钟使原生位移、24相位和起收步转身保持同拍。
    const motion = walkMotionAt(now - starts, Math.abs(to - from))
    const x = Math.round(from + direction * motion.travel) // 原生窗口只接收整数DIP。
    if (x !== bounds.x) win.setPosition(x, bounds.y)
    win.webContents.send('pet:walk', { direction, active: true, phase: motion.phase, turn: motion.turn })
    if (motion.done) this.pauseWalk()
  }

  private resetAmbient(): void {
    // 睡着时散步闹钟可能已经过期，醒来应先回应鼠标，而非立刻迈步。
    if (this.lastAmbient === 'sleep') this.restBetweenWalks()
    this.ambient.reset(performance.now())
    if (this.lastAmbient !== 'rest' && this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('pet:ambient', { pose: 'rest', phase: 0, direction: 1 })
    }
    this.lastAmbient = 'rest'
  }

  private advanceAmbient(win: BrowserWindow, bounds: Electron.Rectangle): boolean {
    const area = screen.getDisplayMatching(bounds).workArea
    const sample = this.ambient.sample(performance.now(), bounds, area, !this.follow && !this.walk)
    if (this.lastAmbient === 'sleep' && sample.pose === 'rest') this.restBetweenWalks()
    if (sample.position && (bounds.x !== sample.position.x || bounds.y !== sample.position.y)) {
      win.setPosition(sample.position.x, sample.position.y)
    }
    if (sample.pose === 'corner-walk' || sample.pose !== this.lastAmbient) {
      if (sample.pose !== 'rest' && this.walk) this.pauseWalk()
      win.webContents.send('pet:ambient', { pose: sample.pose, direction: sample.direction, phase: sample.phase, turn: sample.turn })
    }
    this.lastAmbient = sample.pose
    return sample.pose !== 'rest'
  }

  private stopTracking(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private syncTracking(win: BrowserWindow): void {
    if (win.isDestroyed() || this.window !== win) return
    if ((!this.trackingAllowed && this.forwardedMouse) || !this.supportsCursor || !win.isVisible()) { this.stopTracking(); return }
    if (this.timer) return
    let lastGaze = ''
    let lastPhysical = ''
    let nearbyKey = ''
    let lastPointer = ''
    // 单次采样鼠标与窗口位置，触发散步或桌角移动后由下一轮调整频率。
    const track = () => {
      if (!win.isVisible()) return
      const point = screen.getCursorScreenPoint()
      const bounds = win.getBounds()
      if (!this.forwardedMouse && !this.press) {
        // X11 does not forward moves through an ignored window. Poll only the local hit position.
        const local = { x: point.x - bounds.x, y: point.y - bounds.y }
        const key = `${local.x},${local.y}`
        if (key !== lastPointer) { win.webContents.send('pet:pointer', local); lastPointer = key }
      }
      if (!this.trackingAllowed || this.press) return
      const relative = { x: point.x - bounds.x, y: point.y - bounds.y }
      const near = Math.hypot(relative.x - WIDTH / 2, relative.y - HEIGHT * .4) <= 240
      const positionKey = near ? `${relative.x},${relative.y}` : 'outside'
      const physical = `${point.x},${point.y}`
      if (nearbyKey !== positionKey && (physical !== lastPhysical || !near)) {
        win.webContents.send('pet:nearby-pointer', near ? relative : null)
        nearbyKey = positionKey
      }
      const nearbyInteraction = near && physical !== lastPhysical
      lastPhysical = physical
      // 轻靠近先留在原地看向指针。已经起步的散步仍正常收步。
      if (nearbyInteraction && !this.walk && this.stroll) this.restBetweenWalks()
      if (this.ambientBusy || this.interactive || nearbyInteraction || this.follow) {
        if (nearbyInteraction || this.lastAmbient !== 'rest') this.resetAmbient()
      } else if (this.advanceAmbient(win, bounds)) return
      if (this.ambientBusy) return
      this.strollNearby(win, bounds)
      if (this.follow && !this.interactive) {
        const area = screen.getDisplayNearestPoint(point).workArea
        const right = area.x + area.width
        const targetX = clamp(point.x + WIDTH + 24 <= right ? point.x + 24 : point.x - WIDTH - 24, area.x, right - WIDTH)
        const targetY = clamp(point.y - HEIGHT / 2, area.y, area.y + area.height - HEIGHT)
        // Advance monotonically, including the final pixel, without taking focus.
        const approach = (from: number, to: number) => from + Math.sign(to - from) * Math.ceil(Math.abs(to - from) * 0.24)
        const x = approach(bounds.x, targetX), y = approach(bounds.y, targetY)
        if (x !== bounds.x || y !== bounds.y) win.setPosition(x, y)
      }
      const normalize = (value: number) => Math.round(clamp(value / 200, -1, 1) * 30) / 30
      const gaze = { x: normalize(point.x - bounds.x - WIDTH / 2), y: normalize(point.y - bounds.y - HEIGHT * 0.35) }
      const key = `${gaze.x},${gaze.y}`
      if (key !== lastGaze) { win.webContents.send('pet:gaze', gaze); lastGaze = key }
    }
    // 只有走动时才按25ms唤醒，覆盖35ms转身格和约42ms步态格；静止不空转。
    const tick = () => {
      track()
      if (this.timer) this.timer = setTimeout(tick, this.walk || this.lastAmbient === 'corner-walk' ? 25 : 75)
    }
    this.timer = setTimeout(tick, 75)
  }

  publishVersionNotices(through: number): void {
    const win = this.window
    if (!win || !win.isVisible() || win.webContents.isLoadingMainFrame()) return
    const after = this.versionCursor
    if (after !== undefined && after >= through) return
    this.versionCursor = through
    if (after === undefined) return
    try {
      for (const event of this.versionFeed?.()?.versionNoticesAfter(after, through) ?? []) {
        win.webContents.send('pet:version-created', event)
      }
    } catch { /* A presentation failure cannot change a committed version. */ }
  }

  feedback(kind: 'requirement' | 'inspiration'): void {
    if (this.window?.isVisible()) {
      this.pauseWalk()
      this.window.webContents.send('pet:feedback', kind)
    }
  }

  dispose(): void {
    this.resetAmbient()
    this.walk = undefined
    this.stopTracking()
    this.trackingAllowed = false
    this.press = undefined
    this.lastDrop = undefined
    this.interactive = false
    this.loading = undefined
    this.tray?.destroy()
    this.tray = null
    const win = this.window
    this.window = null
    win?.destroy()
  }
}
