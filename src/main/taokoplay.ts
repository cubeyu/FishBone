import { nativeT } from './native-messages'
import { app, ipcMain, powerMonitor, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { DesktopUsage } from './taokoplay-usage'
import { feedbackIssue, feedbackLimits } from '../shared/feedback-validation'
import type { TaokoPlayClient } from '@taokoplay/sdk-node'

export function registerTaokoPlay(userData: string, mainWindow: () => BrowserWindow | null) {
  // 使用统计没有应用内开关，默认始终开启；只有自动化冒烟测试用 FISHBONE_TELEMETRY=off 避开生产统计。
  const telemetry = process.env.FISHBONE_TELEMETRY !== 'off'
  let reported = false
  let client: TaokoPlayClient | undefined
  function sdk() {
    if (!client) {
      // Electron 39 supports require(esm). The .mjs bridge preserves the SDK's import-only export.
      const bridge = require('./taokoplay-sdk.mjs') as typeof import('./taokoplay-sdk.mjs')
      client = bridge.createFishBoneClient(userData, app.getVersion(), app.getAppPath(), app.isPackaged)
    }
    return client
  }
  function unavailable(error?: unknown) {
    // SDK diagnostics only: never log payloads, event IDs, credentials or raw server messages.
    const failure = error as { code?: unknown; serverCode?: unknown } | undefined
    const category = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : 'unknown'
    console.warn('[taokoplay] SDK 服务暂不可用', category(failure?.code), category(failure?.serverCode))
  }
  function reportStartup() {
    if (!telemetry || reported) return
    const active = sdk()
    reported = true
    void active.reportLogin().catch(unavailable)
  }
  const usage = telemetry && app.isPackaged && !process.env.VITE_DEV_SERVER_URL
    ? new DesktopUsage(sdk, unavailable)
    : undefined
  if (usage) {
    powerMonitor.on('suspend', () => usage.suspend())
    powerMonitor.on('resume', () => usage.resume())
    app.once('before-quit', () => usage.quit())
    const window = mainWindow()
    if (window) usage.attach(window)
  }
  const documentURL = process.env.VITE_DEV_SERVER_URL || 'app://bundle/index.html'
  const trusted = new URL(documentURL)
  function check(event: IpcMainInvokeEvent) {
    const contents = mainWindow()?.webContents
    if (!contents || event.sender !== contents || !event.senderFrame || event.senderFrame !== contents.mainFrame) throw new Error(nativeT('invalidRequest'))
    const url = new URL(event.senderFrame.url)
    if (url.protocol !== trusted.protocol || url.host !== trusted.host || url.pathname !== trusted.pathname) throw new Error(nativeT('invalidRequest'))
  }
  function handle(channel: string, fn: (...args: unknown[]) => unknown) {
    ipcMain.handle(`taokoplay:${channel}`, async (event, ...args) => {
      check(event)
      return fn(...args)
    })
  }
  async function request<T>(operation: () => Promise<T>) {
    try { return await operation() } catch (error) { unavailable(error); throw new Error(nativeT('requestFailed')) }
  }
  handle('articles', (page = 1) => {
    if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) throw new Error(nativeT('invalidPage'))
    return request(() => sdk().articles({ page, pageSize: 20 }))
  })
  handle('article', (slug) => {
    if (typeof slug !== 'string' || slug.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(nativeT('invalidArticle'))
    return request(() => sdk().article(slug))
  })
  handle('recommendations', () => request(async () => (await sdk().otherProducts()).list))
  handle('feedback', (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(nativeT('invalidFeedback'))
    const raw = input as Record<string, unknown>
    const content = text(raw.content, feedbackLimits.maxContent, '反馈内容')
    const authorName = text(raw.authorName, feedbackLimits.maxName, '称呼')
    const authorEmail = raw.authorEmail === undefined || raw.authorEmail === '' ? undefined : text(raw.authorEmail, 254, '邮箱')
    const issue = feedbackIssue(content, authorName, authorEmail ?? '')
    if (issue) throw new Error(issue)
    return request(async () => { await sdk().submitMessage({ content, authorName, authorEmail }) })
  })
  try {
    // Local initialization and packaged integrity checks also back feedback and article requests.
    sdk()
    reportStartup()
  } catch { unavailable() }
  app.on('activate', () => {
    if (!telemetry) return
    try { void sdk().flushLoginReports().catch(unavailable) } catch { unavailable() }
  })
  return (window: BrowserWindow) => usage?.attach(window)
}

function text(input: unknown, limit: number, label: string) {
  if (typeof input !== 'string' || !input.trim() || input.length > limit) throw new Error(`${label}无效`)
  return input.trim()
}
