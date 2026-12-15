/// <reference types="vite/client" />
import { messages, subscribeLocale } from '../i18n'
import { companionMessages } from '../messages/companions'
import { loadAmbient } from './ambient'
import { idleMotionAt, type AmbientEvent } from '../../shared/pet-ambient'
import { loadWritingPose } from './knowledge-writing'
import { loadGreeting } from './greeting'
import { loadVersionCelebration, versionDurationMs, reducedVersionDurationMs, type VersionCreated } from './version-celebration'
import { greetingFrameAt, walkFrameAt, turnFrameAt, hasEmbeddedEyes, liftFrameAt, gesturePlateAt, nextGestureBoundary, liftAt, motionTime, poseAt } from './motion'
import { WIDTH, HEIGHT, names, parts, registerAlpha, setHitFrame, rigFrame, type RigFrame, type Walk, type Lid } from './rig'

type Feedback = 'requirement' | 'inspiration'
/** 保存反馈的译文读取器，不参与动画起点和动作调度。 */
const t = messages(companionMessages)
type Gaze = { x: number; y: number }
declare global {
  interface Window {
    fishbonePet?: {
      onAmbient?(handler: (event: AmbientEvent) => void): () => void
      setAmbientBusy?(busy: boolean): void
      onVersionCreated?(handler: (event: VersionCreated) => void): () => void
      onNearbyPointer?(handler: (point: Gaze | null) => void): () => void
      onGaze(handler: (point: Gaze) => void): () => void
      onWalk?(handler: (event: Walk) => void): () => void
      onFeedback(handler: (event: Feedback) => void): () => void
    }
  }
}

const frame = document.querySelector<HTMLElement>('main')!
const layers = frame.querySelector<HTMLElement>('.layers')!
const caption = document.querySelector<HTMLElement>('.response')!
const flourish = document.createElement('span')
flourish.setAttribute('aria-hidden','true')
flourish.textContent = '✧ · ✦'
flourish.hidden = true
flourish.style.cssText = 'position:absolute;left:24%;top:3%;color:#e5b55c;text-shadow:0 1px 2px #735b37;pointer-events:none;font:16px/1 system-ui;white-space:nowrap;'
frame.append(flourish)
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const images = names.map(name => {
  const image = new Image()
  image.alt = ''
  image.src = parts[name]
  image.hidden = true
  image.dataset.layer = name
  layers.append(image)
  return image
})

const waveCanvas = document.createElement('canvas')
waveCanvas.dataset.layer = 'greetingWave'
waveCanvas.setAttribute('aria-hidden', 'true')
waveCanvas.hidden = true
waveCanvas.style.transformOrigin = '0 0'
layers.prepend(waveCanvas)
const canvasHitFrame: RigFrame = { standing: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } }

function hideRigLayers() {
  for (const image of images) image.hidden = true
  waveCanvas.hidden = flourish.hidden = true
  delete document.body.dataset.waveFrame; delete document.body.dataset.actionFrame
}

let greeting: Awaited<ReturnType<typeof loadGreeting>> | undefined
let writing: Awaited<ReturnType<typeof loadWritingPose>> | undefined
let celebration: Awaited<ReturnType<typeof loadVersionCelebration>> | undefined
let versionStart = -Infinity
let pendingVersion: VersionCreated | undefined
let playingVersion: VersionCreated | undefined
const seenVersions = new Set<string>()
function endVersion() {
  playingVersion = undefined
  celebration?.hide()
}
function versionCreated(event: VersionCreated) {
  if (disposed || document.hidden || !event || typeof event.id !== 'string' || seenVersions.has(event.id) ||
      typeof event.version !== 'string' || !/^v\d+\.\d+\.\d+$/.test(event.version)) return
  seenVersions.add(event.id)
  if (seenVersions.size > 256) seenVersions.delete(seenVersions.values().next().value!)
  // While busy keep only the newest confirmed version. The activity panel retains the history.
  pendingVersion = event
  wake()
}
const target = { x: 0, y: 0 }
const current = { x: 0, y: 0 }
let kind: Feedback | null = null
let started = 0
let frameId = 0
let poseTimer = 0
let previous = 0
let hideTimer = 0
let paint: ((frame: RigFrame, actionFrame?: number, waveFrame?: number) => void) | undefined
let held = false
let liftFrom = 0
let liftStart = -Infinity
let waveStart = -Infinity
let ambientArt: Awaited<ReturnType<typeof loadAmbient>> | undefined
let ambient: AmbientEvent = { pose: 'rest', direction: 1, phase: 0 }
let idleStart = Infinity
let ambientSince = 0
let lastBusy: boolean | undefined
function publishBusy(busy: boolean) {
  if (busy === lastBusy) return
  lastBusy = busy
  window.fishbonePet?.setAmbientBusy?.(busy)
  if (busy) ambient = { pose: 'rest', direction: 1, phase: 0 }
  scheduleIdle()
}
let idleTimer = 0
let dizzyStart = -Infinity, struggleStart = -Infinity, headStart = -Infinity
let nextDizzy = 0, nextStruggle = 0
function cancelPlay() { dizzyStart = struggleStart = headStart = waveStart = -Infinity }
function isWorking() { return ['read', 'write', 'attention'].includes(document.body.dataset.workState ?? '') }
let disposed = false
const stopped: Walk = { phase: 0, direction: 1, active: false }
let walking = stopped
let blinkStart = -Infinity
let blinkTimer = 0
function resetBlink() {
  clearTimeout(blinkTimer)
  blinkStart = -Infinity
  if (disposed || document.hidden || reduced.matches) return
  blinkTimer = window.setTimeout(() => { blinkStart = performance.now(); wake() }, 2700 + Math.random() * 4400)
}
function blinking(time: number): Lid {
  const dt = time - blinkStart
  if (dt < 45) return 'half'
  if (dt < 110) return 'closed'
  if (dt < 165) return 'half'
  if (Number.isFinite(blinkStart)) resetBlink()
  return 'open'
}
function walk(event: Walk) {
  if (!event || !Number.isFinite(event.phase) || typeof event.active !== 'boolean' ||
    (event.direction !== -1 && event.direction !== 1) ||
    (event.turn !== undefined && (!Number.isFinite(event.turn) || event.turn < 0 || event.turn > 1))) return
  // 非负相位直接取余，避免加1的浮点误差把完整相位推到相邻格。
  const phase = event.phase % 1
  walking = event.active && !reduced.matches ? { ...event, phase: phase < 0 ? phase + 1 : phase } : stopped
  if (!walking.active || idleStart !== Infinity) scheduleIdle()
  wake()
}

function scheduleIdle() {
  clearTimeout(idleTimer)
  idleStart = Infinity
  if (disposed || document.hidden || lastBusy || held || walking.active || ambient.pose !== 'rest' || reduced.matches) return
  idleStart = performance.now() + 6000
  idleTimer = window.setTimeout(wake, 6001)
}

function draw(time: number) {
  frameId = 0
  if (disposed || document.hidden) return
  const dt = Math.min(80, time - previous)
  previous = time
  const mix = reduced.matches ? 1 : 1 - Math.exp(-dt / 65)
  const work = isWorking()
  const total = reduced.matches ? reducedVersionDurationMs : versionDurationMs
  if (playingVersion && time - versionStart >= total) endVersion()
  if (celebration && pendingVersion && !playingVersion && !held && !kind && !work && time - liftStart >= motionTime.drop) {
    playingVersion = pendingVersion
    pendingVersion = undefined
    versionStart = time
    cancelPlay()
  }
  const busy = Boolean(work || held || kind || playingVersion || pendingVersion || time - liftStart < motionTime.drop || time - dizzyStart < motionTime.dizzy || time - waveStart < motionTime.wave || reduced.matches)
  publishBusy(busy)
  const idle = !busy && !walking.active && ambient.pose === 'rest' && time >= idleStart && ambientArt?.supports('gentle')
    ? idleMotionAt(time - idleStart)
    : undefined
  const idleKey = idle && (ambientArt?.supports(idle.key) ? idle.key : 'gentle')
  const artKey = busy || walking.active ? undefined : ambient.pose === 'affection' ? 'affection' : ambient.pose === 'corner-settle' ? 'settle' : ambient.pose === 'corner-poke' ? 'twig' : idleKey
  if (artKey && ambientArt?.supports(artKey)) {
    const result = ambientArt.draw(artKey, idle?.elapsed ?? time - ambientSince)
    hideRigLayers()
    document.body.dataset.pose = `ambient-${artKey}`
    document.body.dataset.rig = 'stand'
    setHitFrame(canvasHitFrame, result.mask)
    clearTimeout(poseTimer)
    poseTimer = window.setTimeout(wake, Math.ceil(result.next) + 1)
    return
  }
  ambientArt?.hide()
  const showBook = work && document.body.dataset.workState === 'write' && document.body.dataset.workDomain === 'knowledge' && !held && !kind && !playingVersion && time - liftStart >= motionTime.drop
  if (writing && showBook) {
    writing.show(reduced.matches)
    hideRigLayers()
    document.body.dataset.pose = 'knowledge-writing'
    setHitFrame(canvasHitFrame, writing.mask)
    clearTimeout(poseTimer)
    return
  }
  writing?.hide()
  if (celebration && playingVersion) {
    const result = celebration.draw(time - versionStart, playingVersion.version, reduced.matches)
    hideRigLayers()
    document.body.dataset.pose = 'version-celebration'
    document.body.dataset.rig = 'stand'
    setHitFrame(canvasHitFrame, result.mask)
    clearTimeout(poseTimer)
    poseTimer = window.setTimeout(wake, Math.ceil(result.untilNext) + 1)
    return
  }
  const dizzyTime = time - dizzyStart, struggleTime = time - struggleStart, headTime = time - headStart
  const dizzy = !reduced.matches && !held && !work && !kind && dizzyTime < motionTime.dizzy
  const struggle = !reduced.matches && held && struggleTime < motionTime.struggle
  const workReading = !held && !kind && !reduced.matches && document.body.dataset.workState === 'read'
  const lookX = dizzy ? 0 : walking.active && !held && !kind && !work ? walking.direction : target.x
  const lookY = dizzy ? 0 : workReading ? .8 : target.y
  current.x += (lookX - current.x) * mix
  current.y += (lookY - current.y) * mix
  const progress = (start: number, duration: number) => Math.max(0, Math.min(1, (time - start) / duration))
  const p = progress(started, kind === 'requirement' ? 400 : 500)
  const pulse = reduced.matches || !kind || p >= 1 ? 0 : Math.sin(p * Math.PI) ** 2
  const waveTime = Math.max(0, time - waveStart)
  const waveFrame = greetingFrameAt(waveTime)
  const lift = reduced.matches ? 0 : liftAt(held, liftFrom, time - liftStart)
  let state = 'rest'
  if (held && !reduced.matches) state = struggle ? 'struggle' : 'held'
  else if (!reduced.matches && time - liftStart < motionTime.drop) state = 'settle'
  else if (kind) state = kind
  else if (work) state = `work-${document.body.dataset.workState}`
  else if (!reduced.matches) {
    if (dizzy) state = 'dizzy'
    else if (greeting && waveFrame !== undefined) state = 'wave'
    else if (walking.active) state = walking.turn === undefined ? 'walk' : 'glance'
    else if (ambient.pose === 'corner-walk') state = 'ambient-corner-walk'
  }
  if (document.body.dataset.pose !== state) document.body.dataset.pose = state
  let lid = blinking(time)
  // A discrete, soft acknowledgement leads into the existing approved hand wave.
  if (!work && !held && !kind && !reduced.matches && headTime < 220) lid = headTime < 48 || headTime > 150 ? 'half' : 'closed'
  const plate = gesturePlateAt(state, state === 'dizzy' ? dizzyTime : time - waveStart)
  if (dizzy) lid = plate === 'dizzyHold' ? 'closed' : 'half'
  // Contact and posture carry the reaction; the small marker stays still at the peak.
  flourish.hidden = plate !== 'dizzyHold'
  const waveRig = state === 'wave' || (state === 'inspiration' && !reduced.matches)
  const stepping = state === 'ambient-corner-walk' ? { phase: ambient.phase, direction: ambient.direction, active: true, turn: ambient.turn } : (state === 'walk' || state === 'glance') ? walking : stopped
  document.body.dataset.blink = lid
  document.body.dataset.rig = waveRig ? 'wave' : 'stand'
  document.body.dataset.walkPhase = String(stepping.phase)
  const pose = poseAt(current.x, current.y, lift, 0, 1)
  // Transform the whole registered character while it is held, keeping the native
  // window at its original grab point. A single reach plate briefly braces the hand.
  const brace = struggle ? Math.sin(Math.PI * struggleTime / motionTime.struggle) ** 2 : 0
  if (struggle) pose.lean += 2.4 * brace * Math.sin(struggleTime * Math.PI * 4 / motionTime.struggle)
  if (state === 'walk' || state === 'glance') pose.eyeX += current.x * 2
  // H3 帧范围互不重叠：步态0..47，挥手48..87，提起及压膝88..106，左右转身107..122。
  const index = greeting && !reduced.matches
    ? state === 'wave' ? 48 + waveFrame!
      : stepping.active ? stepping.turn === undefined ? walkFrameAt(stepping.phase, stepping.direction) : turnFrameAt(stepping.turn, stepping.direction)
        : ['held', 'struggle', 'settle'].includes(state) ? liftFrameAt(lift) : undefined
    : undefined
  // 动作图已包含身体升降，保留提起的旋转即可，避免叠加两次Y位移。
  if (held || state === 'settle') pose.y = 0
  paint?.(rigFrame({
    pose,
    gesture: plate,
    nod: state === 'requirement' ? pulse : 0,
    reach: state === 'inspiration' ? pulse : 0,
    lid,
    embeddedEyes: hasEmbeddedEyes(index),
    eyeMatrix: index === undefined ? undefined : greeting?.eyeMatrices[index],
  }), index, state === 'wave' ? waveFrame : undefined)
  const settling = time - liftStart < (held ? motionTime.lift : motionTime.drop)
  const elapsed = state === 'dizzy' ? dizzyTime : waveTime
  const nextBoundary = nextGestureBoundary(state, elapsed)
  clearTimeout(poseTimer)
  if ((!reduced.matches && ((kind && p < 1) || settling || struggle || headTime < 220 || Number.isFinite(blinkStart))) ||
    Math.abs(lookX - current.x) + Math.abs(lookY - current.y) > 0.005) wake()
  else if (nextBoundary !== undefined) poseTimer = window.setTimeout(wake, Math.ceil(nextBoundary - elapsed) + 1)
}
function wake() {
  if (!frameId && !disposed && !document.hidden) frameId = requestAnimationFrame(draw)
}
function gaze(point: Gaze) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return
  target.x = reduced.matches ? 0 : Math.min(1, Math.max(-1, point.x))
  target.y = reduced.matches ? 0 : Math.min(1, Math.max(-1, point.y))
  wake()
}
function feedback(next: Feedback) {
  if (next !== 'requirement' && next !== 'inspiration') return
  endVersion()
  cancelPlay()
  // Bursts extend the confirmation without repeatedly restarting the gesture.
  if (next !== kind || performance.now() - started > 650) started = performance.now()
  kind = next
  refreshFeedbackLanguage()
  document.body.dataset.feedback = next
  clearTimeout(hideTimer)
  hideTimer = window.setTimeout(() => { kind = null; delete document.body.dataset.feedback; caption.textContent = ''; scheduleIdle(); wake() }, 1200)
  scheduleIdle()
  wake()
}
function gesture(event: Event) {
  if (!(event instanceof CustomEvent)) return
  const now = performance.now()
  switch (event.detail) {
    case 'dizzy':
      if (playingVersion || held || kind || isWorking() || reduced.matches || now < nextDizzy) return
      cancelPlay(); dizzyStart = now; nextDizzy = now + 15000
      break
    case 'struggle':
      if (!held || reduced.matches || now < nextStruggle) return
      struggleStart = now; nextStruggle = now + 1800
      break
    case 'tap':
      if (!greeting || playingVersion || document.hidden || held || kind || isWorking() || reduced.matches || now - waveStart < motionTime.wave) return
      cancelPlay(); waveStart = now
      break
    case 'lift':
    case 'drop': {
      const nextHeld = event.detail === 'lift'
      if (held === nextHeld) return
      liftFrom = liftAt(held, liftFrom, now - liftStart)
      if (nextHeld) endVersion()
      held = nextHeld
      liftStart = now
      cancelPlay()
      break
    }
    default: return
  }
  scheduleIdle()
  wake()
}
function visibilityChanged() {
  resetBlink()
  if (document.hidden) { publishBusy(true); endVersion(); pendingVersion = undefined; clearTimeout(poseTimer); held = false; liftFrom = 0; liftStart = -Infinity; cancelPlay(); flourish.hidden = true; waveCanvas.hidden = true; delete document.body.dataset.waveFrame; delete document.body.dataset.actionFrame }
  scheduleIdle()
  wake()
}
function motionChanged() {
  if (playingVersion) versionStart = performance.now()
  walking = stopped
  resetBlink()
  cancelPlay()
  scheduleIdle()
  gaze({ x: 0, y: 0 })
}
function headTap() {
  if (!disposed && !document.hidden && !held && !kind && !isWorking() && !reduced.matches && performance.now() - waveStart < 60) {
    headStart = performance.now(); wake()
  }
}
function workChanged() { if (isWorking()) { endVersion(); cancelPlay() } scheduleIdle(); wake() }
window.addEventListener('pet-head-tap', headTap)
window.addEventListener('pet-work-state', workChanged)
const stopAmbient = window.fishbonePet?.onAmbient?.(event => {
  if (event.pose !== 'rest' && (lastBusy || disposed || document.hidden || reduced.matches || isWorking())) return
  const changed = event.pose !== ambient.pose
  ambient = event
  if (changed) {
    ambientSince = performance.now()
    scheduleIdle()
  }
  wake()
})
const stopVersion = window.fishbonePet?.onVersionCreated?.(versionCreated)
const stopNearbyIdle = window.fishbonePet?.onNearbyPointer?.(point => { if (point) { scheduleIdle(); wake() } })
const stopGaze = window.fishbonePet?.onGaze(gaze)
const stopWalk = window.fishbonePet?.onWalk?.(walk)
const stopFeedback = window.fishbonePet?.onFeedback(feedback)
reduced.addEventListener('change', motionChanged)
window.addEventListener('pet-gesture', gesture)
document.addEventListener('visibilitychange', visibilityChanged)
scheduleIdle()
resetBlink()

async function init() {
  const [ready, versionArt, writingArt, ambientSprites] = await Promise.all([
    loadGreeting(waveCanvas).catch(error => { console.error('H3 动作素材加载失败', error); return undefined }),
    loadVersionCelebration(frame).catch(error => { console.error('版本庆祝素材加载失败', error); return undefined }),
    loadWritingPose(frame).catch(error => { console.error('翻页素材加载失败', error); return undefined }),
    loadAmbient(frame).catch(error => { console.error('闲置动作加载失败', error); return undefined }),
    Promise.all(images.map(image => image.decode())),
  ])
  if (disposed) { versionArt?.dispose(); writingArt?.dispose(); ambientSprites?.dispose(); return }
  ambientArt = ambientSprites
  writing = writingArt
  celebration = versionArt
  greeting = ready
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH / 2
  canvas.height = HEIGHT / 2
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('Cannot load character hit masks')
  names.forEach((name, index) => registerAlpha(name, images[index], ctx))
  // The window composites a body, two irises (one registered image) and optional lids.
  // Create no continuous render loop: update visible images only when a pose changes.
  images.forEach(image => { image.style.transformOrigin = '0 0' })
  const previousTransforms: string[] = []
  paint = (state, actionFrame, waveFrame) => {
    const sx = frame.clientWidth / WIDTH, sy = frame.clientHeight / HEIGHT
    names.forEach((name, index) => {
      const matrix = state[name], image = images[index]
      if (!matrix || (actionFrame !== undefined && name === 'standing')) {
        if (!image.hidden) image.hidden = true
        return
      }
      if (image.hidden) image.hidden = false
      const transform = `matrix(${matrix.a},${matrix.b},${matrix.c},${matrix.d},${matrix.tx * sx},${matrix.ty * sy})`
      if (transform !== previousTransforms[index]) {
        previousTransforms[index] = transform
        image.style.transform = transform
      }
    })
    let mask: Uint8Array | undefined
    if (actionFrame !== undefined && greeting && state.standing) {
      // 画布身体、站姿眼层与命中遮罩共享相同全身旋转。
      const m = state.standing
      mask = greeting.draw(actionFrame)
      waveCanvas.style.transform = `matrix(${m.a},${m.b},${m.c},${m.d},${m.tx * sx},${m.ty * sy})`
      waveCanvas.hidden = false
      document.body.dataset.actionFrame = String(actionFrame)
      if (waveFrame !== undefined) document.body.dataset.waveFrame = String(waveFrame)
      else delete document.body.dataset.waveFrame
    } else {
      waveCanvas.hidden = true
      delete document.body.dataset.waveFrame; delete document.body.dataset.actionFrame
    }
    setHitFrame(state, mask)
  }
  document.body.dataset.engine = 'layers'
  document.body.dataset.art = 'pet-master'

  wake()
}
/** 就地刷新正在展示的保存反馈；无入参，不改变反馈结束时间或动作帧。 */
function refreshFeedbackLanguage(): void {
  caption.textContent = kind ? t(kind === 'requirement' ? 'requirementSaved' : 'inspirationSaved') : ''
}
/** 页面销毁时清理语言订阅，避免复开窗口残留回调。 */
const stopLanguage = subscribeLocale(refreshFeedbackLanguage)
void init().catch(error => console.error('桌宠素材加载失败', error))
window.addEventListener('pagehide', () => {
  stopLanguage()
  disposed = true
  stopNearbyIdle?.(); stopAmbient?.(); ambientArt?.dispose()
  stopVersion?.(); pendingVersion = undefined; endVersion(); celebration?.dispose(); celebration = undefined
  writing?.dispose(); writing = undefined
  greeting = undefined; waveCanvas.remove(); delete document.body.dataset.waveFrame; delete document.body.dataset.actionFrame
  window.removeEventListener('pet-gesture', gesture)
  window.removeEventListener('pet-head-tap', headTap)
  window.removeEventListener('pet-work-state', workChanged)
  document.removeEventListener('visibilitychange', visibilityChanged)
  reduced.removeEventListener('change', motionChanged)
  clearTimeout(poseTimer); clearTimeout(blinkTimer); stopWalk?.(); stopGaze?.(); stopFeedback?.(); cancelAnimationFrame(frameId); clearTimeout(hideTimer); clearTimeout(idleTimer)
}, { once: true })
