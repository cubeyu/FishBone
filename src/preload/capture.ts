import { contextBridge, ipcRenderer } from 'electron'
import type { CaptureApproveResult, CaptureState } from '../shared/capture'
import type { LanguageBridge } from '../shared/i18n/locale'

/** 浮窗仅订阅应用语言。 */
contextBridge.exposeInMainWorld('fishboneLanguage', {
  read: () => ipcRenderer.sendSync('language:read'),
  onChange: callback => subscribe('language:changed', callback),
} satisfies LanguageBridge)

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

contextBridge.exposeInMainWorld('fishboneCapture', {
  get: () => ipcRenderer.invoke('capture:get') as Promise<CaptureState>,
  onState: (callback: (state: CaptureState) => void) => subscribe('capture:state', callback),
  approve: (id: string, patch?: Record<string, unknown>) =>
    ipcRenderer.invoke('capture:approve', id, patch) as Promise<CaptureApproveResult>,
  dismiss: (id: string) => ipcRenderer.invoke('capture:dismiss', id) as Promise<boolean>,
  setCollapsed: (collapsed: boolean) => ipcRenderer.send('capture:set-collapsed', collapsed),
  resize: (height: number) => ipcRenderer.send('capture:resize', height),
  openMain: () => ipcRenderer.send('capture:open-main'),
})
