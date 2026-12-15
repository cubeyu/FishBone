import { contextBridge, ipcRenderer } from 'electron'
import type { AmbientEvent, Walk } from '../shared/pet-ambient'
import type { PetInput } from '../shared/pet-input'
import type { PetVersionCreated } from '../shared/pet-version'
import type { LanguageBridge } from '../shared/i18n/locale'

/** 桌宠仅订阅应用语言。 */
contextBridge.exposeInMainWorld('fishboneLanguage', {
  read: () => ipcRenderer.sendSync('language:read'),
  onChange: callback => subscribe('language:changed', callback),
} satisfies LanguageBridge)

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

// Direct manipulation stays available when automatic movement is disabled.
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
function publishTrackingPreference(): void {
  ipcRenderer.send('pet:tracking-allowed', !reducedMotion.matches && document.visibilityState === 'visible')
}
reducedMotion.addEventListener('change', publishTrackingPreference)
document.addEventListener('visibilitychange', publishTrackingPreference)
window.addEventListener('DOMContentLoaded', publishTrackingPreference, { once: true })

contextBridge.exposeInMainWorld('fishbonePet', {
  onAmbient: (callback: (event: AmbientEvent) => void) => subscribe('pet:ambient', callback),
  setAmbientBusy: (busy: boolean) => ipcRenderer.send('pet:ambient-busy', busy),
  onVersionCreated: (callback: (event: PetVersionCreated) => void) => subscribe('pet:version-created', callback),
  onNearbyPointer: (callback: (point: { x: number; y: number } | null) => void) => subscribe('pet:nearby-pointer', callback),
  onWalk: (callback: (event: Walk) => void) => subscribe('pet:walk', callback),
  onGaze: (callback: (point: { x: number; y: number }) => void) => subscribe('pet:gaze', callback),
  onFeedback: (callback: (kind: 'requirement' | 'inspiration') => void) => subscribe('pet:feedback', callback),
})

contextBridge.exposeInMainWorld('petActivity', {
  get: () => ipcRenderer.invoke('activity:get'),
  onChange: (callback: (snapshot: unknown) => void) => subscribe('activity:changed', callback),
  open: () => ipcRenderer.invoke('activity:open'),
})

contextBridge.exposeInMainWorld('petInput', {
  setHit: hit => ipcRenderer.send('pet:hit', hit),
  drag: (phase, x, y) => ipcRenderer.send('pet:drag', phase, x, y),
  openMain: () => ipcRenderer.send('pet:open-main'),
  onPointer: callback => subscribe('pet:pointer', callback),
} satisfies PetInput)
