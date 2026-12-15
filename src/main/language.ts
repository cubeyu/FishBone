import { app, BrowserWindow, ipcMain } from 'electron'
import type { AppSettings } from './app-settings'
import { isPreference, resolveLocale, type LanguageState, type Locale } from '../shared/i18n/locale'

/** 仅 GUI 初始化时解析；独立 MCP 进程不会创建语言服务。 */
let state: LanguageState = { preference: 'system', locale: 'en', revision: 0 }

/** 主进程创建对话框、菜单或示例时只读取内存快照。 */
export function currentLocale(): Locale { return state.locale }

/** 只接受客户端的顶层页面，预览文档和嵌入页没有权限。 */
function applicationPage(url: string): boolean {
  try {
    const page = new URL(url)
    const dev = process.env.VITE_DEV_SERVER_URL
    return (dev ? page.origin === new URL(dev).origin : page.protocol === 'app:' && page.host === 'bundle')
      && ['/', '/index.html', '/pet.html', '/capture.html'].includes(page.pathname)
  } catch { return false }
}

/** 在创建窗口前注册。只允许主窗口持久化偏好，保存成功再刷新存活窗口和托盘。 */
export function registerLanguage(settings: AppSettings, main: () => BrowserWindow | null, refreshNative: () => void): void {
  function snapshot(revision: number): LanguageState {
    const preference = settings.language()
    let preferred = ''
    try { preferred = app.getPreferredSystemLanguages()[0] || '' } catch { /* 无系统语言时回退英文 */ }
    const systemLocale = resolveLocale('system', process.platform, process.env, preferred)
    return { preference, revision, systemLocale, locale: preference === 'system' ? systemLocale : preference }
  }
  state = snapshot(0)
  ipcMain.on('language:read', event => {
    const frame = event.senderFrame
    event.returnValue = frame && frame === event.sender.mainFrame && applicationPage(frame.url) ? state : null
  })
  ipcMain.handle('language:set', (event, preference: unknown) => {
    const frame = event.senderFrame
    if (!frame || frame !== event.sender.mainFrame || event.sender !== main()?.webContents || !applicationPage(frame.url)
        || !['/', '/index.html'].includes(new URL(frame.url).pathname) || !isPreference(preference)) {
      throw new Error('Invalid language request')
    }
    settings.setLanguage(preference)
    state = snapshot(state.revision + 1)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && applicationPage(win.webContents.getURL())) win.webContents.send('language:changed', state)
    }
    refreshNative()
    return state
  })
}
