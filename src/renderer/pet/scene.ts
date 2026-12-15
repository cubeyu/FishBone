/// <reference types="vite/client" />
import { messages, subscribeLocale } from '../i18n'
import { companionMessages } from '../messages/companions'
import { loadAmbient } from './ambient'
import { feedbackFrameCounts, feedbackFrameMs, IdleSequence, idleFrameCounts, idleFrameMs, sleepyFrameMs, sleepMotionAt, type AmbientEvent } from '../../shared/pet-ambient'
import { loadWritingPose } from './knowledge-writing'
import { loadGreeting } from './greeting'
import { loadVersionCelebration, versionDurationMs, reducedVersionDurationMs, type VersionCreated } from './version-celebration'
import { greetingFrameAt, headTapFaceAt, walkFrameAt, turnFrameAt, hasEmbeddedEyes, liftFrameAt, gesturePlateAt, nextGestureBoundary, liftAt, motionTime, poseAt } from './motion'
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
// 星层与layers同属main，百分比直接对应210×360成品格，无需加23px窗口顶边距。
const spark = frame.querySelector<HTMLElement>('.spark')!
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
let feedbackInterrupted = false // 抢占后只保留提示文字，当前反馈动作不恢复。
let frameId = 0
let poseTimer = 0
let previous = 0
let hideTimer = 0
let paint: ((frame: RigFrame, actionFrame?: number, waveFrame?: number) => void) | undefined
let held = false
let liftFrom = 0
let liftStart = -Infinity
let waveStart = -Infinity
let wavePending = false // 已收到点击，但收书或落地可能尚未交还身体图层。
let ambientArt: Awaited<ReturnType<typeof loadAmbient>> | undefined
let ambient: AmbientEvent = { pose: 'rest', direction: 1, phase: 0 }
let idleStart = Infinity
const idleSequence = new IdleSequence() // 本窗口持有一副闲置动作顺序，各帧只按时钟取样。
let sleepFrame: number | undefined // 记录入睡时真正显示的格号，不能从尚未绘制的未来帧醒来。
let waking: { from: number; since: number } | undefined // 唤醒独立于附近鼠标的连续更新。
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
let dizzyStart = -Infinity, struggleStart = -Infinity
let headWave = false // 仅标记本轮是否点中头部，表情与挥手共用首个可见帧。
let surpriseReady = false // 可选表情损坏时保留原来的眨眼和挥手。
let nextDizzy = 0, nextStruggle = 0
function cancelPlay() {
  wavePending = false
  headWave = false
  dizzyStart = struggleStart = waveStart = -Infinity
}
function isWorking() { return ['read', 'write', 'attention'].includes(document.body.dataset.workState ?? '') }
let disposed = false
const stopped: Walk = { phase: 0, direction: 1, active: false }
let walking = stopped
let blinkStart = -Infinity
let blinkTimer = 0
let nearby = false // 只认靠近边沿，持续移动不反复触发回应。
let notice: 'waiting' | 'looking' | undefined // 若正在醒来，等到第一帧可互动站姿才开始看向鼠标。
/** 切换眨眼计时；靠近时给眼神留出四个阻尼时间常数，再复用同一组眼皮。 */
function resetBlink(respond = false) {
  clearTimeout(blinkTimer)
  blinkStart = -Infinity
  notice = respond ? 'looking' : undefined
  if (disposed || document.hidden || reduced.matches) return
  blinkTimer = window.setTimeout(() => { notice = undefined; blinkStart = performance.now(); wake() }, respond ? 260 : 2700 + Math.random() * 4400)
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
  idleSequence.reset()
  if (disposed || document.hidden || lastBusy || held || walking.active || ambient.pose !== 'rest' || reduced.matches) return
  idleStart = performance.now() + 6000
  idleTimer = window.setTimeout(wake, 6001)
}

function draw(time: number) {
  frameId = 0
  if (disposed || document.hidden) return
  spark.style.opacity = '0'
  const feedbackKind = feedbackInterrupted ? null : kind // 当前允许绘制的反馈轨。
  const dt = Math.min(80, time - previous)
  previous = time
  const mix = reduced.matches ? 1 : 1 - Math.exp(-dt / 65)
  const work = isWorking()
  const total = reduced.matches ? reducedVersionDurationMs : versionDurationMs
  // 只在绘制替代姿势的这一帧撤下牌子，不能在事件与下一帧之间清空身体。
  if (playingVersion && (time - versionStart >= total || held || kind || work || time - liftStart < motionTime.drop)) endVersion()
  if (celebration && pendingVersion && !playingVersion && !held && !kind && !work && time - liftStart >= motionTime.drop) {
    playingVersion = pendingVersion
    pendingVersion = undefined
    versionStart = time
    cancelPlay()
  }
  const busy = Boolean(work || held || kind || playingVersion || pendingVersion || time - liftStart < motionTime.drop || time - dizzyStart < motionTime.dizzy || time - waveStart < motionTime.wave || reduced.matches)
  publishBusy(busy)
  if (busy || walking.active || (ambient.pose !== 'rest' && ambient.pose !== 'sleep')) {
    sleepingInterrupted()
    if (notice) resetBlink()
  }
  // 只有确实还在播闲置轨才需要等收尾。来自站姿的首个 RAF 可能略早于 IPC，必须画第 0 格并安排下一格。
  const sleeping = ambient.pose === 'sleep' && (idleStart === Infinity || time >= ambientSince)
  const sleep = sleeping ? sleepMotionAt(time - ambientSince) : waking ? sleepMotionAt(time - waking.since, waking.from) : undefined
  if (!sleep) waking = undefined
  // 待机定时器可能在本帧采样后才到期；用实际时间确认截止点，提前的 RAF 仍从第 0 格起播。
  const idleReady = time >= idleStart || (Number.isFinite(idleStart) && performance.now() >= idleStart)
  const idle = !busy && !walking.active && (ambient.pose === 'rest' || ambient.pose === 'sleep') && !sleep && idleReady && ambientArt?.supports('gentle')
    ? idleSequence.at(time - idleStart)
    : undefined
  const idleKey = sleep ? (ambientArt?.supports('sleepy') ? 'sleepy' : 'gentle') : idle && (ambientArt?.supports(idle.key) ? idle.key : 'gentle')
  // 晕眩保留原有触发和抢占优先级，复用ambient画布且不叠加眼层。
  const dizzyTime = Math.max(0, time - dizzyStart) // 同帧收到手势时，RAF 时间戳可能早于事件；仍从首格起播。
  const dizzy = !reduced.matches && !held && !work && !kind && !playingVersion && !pendingVersion &&
    time - liftStart >= motionTime.drop && dizzyTime < motionTime.dizzy
  // RAF 时间戳可能略早于同轮收到的保存消息；从第 0 格开始，不能漏掉后续唤醒。
  const feedbackElapsed = Math.max(0, time - started)
  const feedbackArt = feedbackKind && !held && !work && !reduced.matches && time - liftStart >= motionTime.drop &&
    feedbackElapsed < feedbackFrameCounts[feedbackKind] * feedbackFrameMs ? feedbackKind : undefined
  const artKey = feedbackArt ?? (dizzy ? 'dizzy' : busy || walking.active ? undefined : ambient.pose === 'affection' ? 'affection' : ambient.pose === 'corner-settle' ? 'settle' : ambient.pose === 'corner-poke' ? 'twig' : idleKey)
  if (artKey && ambientArt?.supports(artKey)) {
    // 抢占收书等残留图层，确保当前只显示一条全身轨。
    writing?.hide()
    const sleepArt = sleep && artKey === 'sleepy' ? sleep : undefined // 缺失打盹图集时仍按普通呼吸帧钟播放。
    const elapsed = sleepArt ? sleepArt.index * sleepyFrameMs : feedbackArt ? feedbackElapsed : dizzy ? dizzyTime : idle?.elapsed ?? time - ambientSince
    const result = ambientArt.draw(artKey, elapsed)
    sleepFrame = sleepArt && sleeping ? result.index : undefined
    hideRigLayers()
    document.body.dataset.pose = sleepArt ? (sleeping ? 'ambient-sleep' : 'ambient-wake') : feedbackArt ?? (artKey === 'dizzy' ? 'dizzy' : `ambient-${artKey}`)
    if (result.star) {
      const [x, y, opacity] = result.star // 当前帧星心与透明度，大小由CSS固定为11 DIP。
      spark.style.left = `${100 * x / (WIDTH / 2)}%`
      spark.style.top = `${100 * y / (HEIGHT / 2)}%`
      spark.style.opacity = String(opacity)
    }
    if (artKey === 'dizzy') {
      // 闭眼前后只有一格半睁，其余恢复睁眼。星星与闭眼窗口同步。
      const contact = gesturePlateAt('dizzy', dizzyTime) === 'dizzyHold'
      document.body.dataset.blink = contact ? 'closed' : result.index === 4 || result.index === 30 ? 'half' : 'open'
      flourish.hidden = !contact
    }
    document.body.dataset.rig = 'stand'
    setHitFrame(canvasHitFrame, result.mask)
    clearTimeout(poseTimer)
    poseTimer = window.setTimeout(wake, Math.ceil(sleepArt?.next ?? result.next) + 1)
    return
  }
  ambientArt?.hide()
  const showBook = work && document.body.dataset.workState === 'write' && document.body.dataset.workDomain === 'knowledge' && !held && !feedbackKind && !playingVersion && time - liftStart >= motionTime.drop
  if (writing && showBook) {
    writing.show(reduced.matches)
    hideRigLayers()
    document.body.dataset.pose = 'knowledge-writing'
    setHitFrame(canvasHitFrame, writing.mask)
    clearTimeout(poseTimer)
    return
  }
  // 正常结束与失败提示均可收书；拖拽、反馈、散步、读取及庆祝立即抢占。
  const endWriting = !work || document.body.dataset.workState === 'attention'
  if (writing && endWriting && !held && !feedbackKind && !walking.active && !playingVersion && writing.finish(reduced.matches)) {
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
  // 以首个可见帧为起点，保留完整的抬肘及摸头眨眼；连续点击仍按首次请求去重。
  if (wavePending && time - liftStart >= motionTime.drop) {
    wavePending = false
    waveStart = time
  }
  const struggleTime = time - struggleStart
  const struggle = !reduced.matches && held && struggleTime < motionTime.struggle
  const workReading = !held && !kind && !reduced.matches && document.body.dataset.workState === 'read'
  const lookX = dizzy ? 0 : walking.active && !held && !kind && !work ? walking.direction : target.x
  const lookY = dizzy ? 0 : workReading ? .8 : target.y
  current.x += (lookX - current.x) * mix
  current.y += (lookY - current.y) * mix
  const waveTime = Math.max(0, time - waveStart)
  const waveFrame = greetingFrameAt(waveTime)
  const lift = reduced.matches ? 0 : liftAt(held, liftFrom, time - liftStart)
  let state = 'rest'
  if (held && !reduced.matches) state = struggle ? 'struggle' : 'held'
  else if (!reduced.matches && time - liftStart < motionTime.drop) state = 'settle'
  else if (feedbackKind && !work) state = feedbackKind
  else if (work) state = `work-${document.body.dataset.workState}`
  else if (!reduced.matches) {
    if (dizzy) state = 'dizzy'
    else if (greeting && waveFrame !== undefined) state = 'wave'
    else if (walking.active) state = walking.turn === undefined ? 'walk' : 'glance'
    else if (ambient.pose === 'corner-walk') state = 'ambient-corner-walk'
  }
  if (document.body.dataset.pose !== state) document.body.dataset.pose = state
  if (state === 'rest' && notice === 'waiting') resetBlink(true)
  let lid = blinking(time)
  // 眨眼后正视片刻；普通点击和抢占后的其他姿态不带摸头表情。
  const reaction = state === 'wave' && headWave ? headTapFaceAt(waveTime) : undefined
  if (reaction) lid = reaction === 'surprise' ? 'open' : reaction
  const plate = gesturePlateAt(state, state === 'dizzy' ? dizzyTime : time - waveStart)
  if (dizzy) lid = plate === 'dizzyHold' ? 'closed' : 'half'
  // Contact and posture carry the reaction; the small marker stays still at the peak.
  flourish.hidden = plate !== 'dizzyHold'
  const waveRig = state === 'wave'
  const stepping = state === 'ambient-corner-walk' ? { phase: ambient.phase, direction: ambient.direction, active: true, turn: ambient.turn } : (state === 'walk' || state === 'glance') ? walking : stopped
  document.body.dataset.blink = lid
  document.body.dataset.rig = waveRig ? 'wave' : 'stand'
  document.body.dataset.walkPhase = String(stepping.phase)
  const pose = poseAt(current.x, current.y, lift, 0, 1)
  // 提起时维持原抓点，只在挣扎期间附加整体摇摆，不叠加旧伸手图。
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
    lid,
    surprised: reaction === 'surprise' && surpriseReady,
    embeddedEyes: hasEmbeddedEyes(index),
    eyeMatrix: index === undefined ? undefined : greeting?.eyeMatrices[index],
  }), index, state === 'wave' ? waveFrame : undefined)
  const settling = time - liftStart < (held ? motionTime.lift : motionTime.drop)
  const elapsed = state === 'dizzy' ? dizzyTime : waveTime
  const nextBoundary = nextGestureBoundary(state, elapsed)
  clearTimeout(poseTimer)
  if ((!reduced.matches && (settling || struggle || reaction === 'half' || reaction === 'closed' || Number.isFinite(blinkStart))) ||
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
  // 工作期间只显示提示文字；由 draw 决定是否替换身体，避免重新开书。
  cancelPlay()
  // 连发只延长提示，不重播已被拖拽或工作打断的动作。
  const now = performance.now() // 以首次保存时刻作为这批反馈的起点。
  if (next !== kind || now - started > 650) {
    started = now
    feedbackInterrupted = held || isWorking() || reduced.matches || document.hidden || now - liftStart < motionTime.drop
  }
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
      cancelPlay(); waveStart = now; wavePending = true
      break
    case 'lift':
    case 'drop': {
      const nextHeld = event.detail === 'lift'
      if (held === nextHeld) return
      liftFrom = liftAt(held, liftFrom, now - liftStart)
      if (nextHeld) feedbackInterrupted = true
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
  nearby = false
  sleepingInterrupted()
  resetBlink()
  if (document.hidden) { feedbackInterrupted = true; spark.style.opacity = '0'; writing?.hide(); ambientArt?.hide(); setHitFrame({}); publishBusy(true); endVersion(); pendingVersion = undefined; clearTimeout(poseTimer); held = false; liftFrom = 0; liftStart = -Infinity; cancelPlay(); flourish.hidden = true; waveCanvas.hidden = true; delete document.body.dataset.waveFrame; delete document.body.dataset.actionFrame }
  scheduleIdle()
  wake()
}
function motionChanged() {
  nearby = false
  sleepingInterrupted()
  if (reduced.matches) feedbackInterrupted = true
  if (playingVersion) versionStart = performance.now()
  walking = stopped
  resetBlink()
  cancelPlay()
  scheduleIdle()
  gaze({ x: 0, y: 0 })
}
function headTap() {
  // interaction 在同一点击回调中先派发 tap 再派发 head-tap；已在播放的问候不能被再点重置。
  if (wavePending && performance.now() - waveStart < 60) headWave = true
}
function workChanged() { if (isWorking()) { feedbackInterrupted = true; cancelPlay() } scheduleIdle(); wake() }
window.addEventListener('pet-head-tap', headTap)
window.addEventListener('pet-work-state', workChanged)
/** 取消睡醒过渡；隐藏、静态模式和业务抢占均不能在恢复后续播旧帧。 */
function sleepingInterrupted() {
  waking = undefined
  sleepFrame = undefined
}

/** 接受宿主姿势变更；长睡眠等书或手势收好，回到静置时从最后可见格醒来。 */
function changeAmbient(event: AmbientEvent) {
  if (event.pose !== 'rest' && (lastBusy || disposed || document.hidden || reduced.matches || isWorking())) return
  const changed = event.pose !== ambient.pose
  const now = performance.now() // 同一时刻计算旧动作余量和新动作起点。
  if (ambient.pose === 'sleep' && event.pose === 'rest' && sleepFrame !== undefined) {
    waking = { from: sleepFrame, since: now }
    sleepFrame = undefined
  }
  ambient = event
  if (changed) {
    ambientSince = now
    if (event.pose === 'sleep' && now >= idleStart) {
      const current = idleSequence.at(now - idleStart) // 普通呼吸可直接交接，单次动作不从中间截断。
      if (current.key !== 'gentle') {
        const duration = idleFrameCounts[current.key] * (current.key === 'sleepy' ? sleepyFrameMs : idleFrameMs)
        ambientSince += duration - current.elapsed
      }
    } else scheduleIdle()
  }
  wake()
}
const stopAmbient = window.fishbonePet?.onAmbient?.(changeAmbient)
const stopVersion = window.fishbonePet?.onVersionCreated?.(versionCreated)
const stopNearbyIdle = window.fishbonePet?.onNearbyPointer?.(point => {
  if (!point) {
    nearby = false
    if (notice) resetBlink()
    return
  }
  // 附近坐标先于宿主 rest 消息到达；本地先交接，稍后的重复 rest 不重启抬头。
  if (ambient.pose === 'sleep') changeAmbient({ pose: 'rest', direction: 1, phase: 0 })
  if (!nearby && !lastBusy && !walking.active && !isWorking() && !held && !document.hidden && !reduced.matches) {
    // 先取消可能在抬头途中到期的随机眨眼；移出、抢占或看向鼠标后再重新安排。
    clearTimeout(blinkTimer)
    blinkStart = -Infinity
    notice = 'waiting'
  }
  nearby = true
  scheduleIdle()
  wake()
})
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
    loadWritingPose(frame, wake).catch(error => { console.error('翻页素材加载失败', error); return undefined }),
    loadAmbient(frame).catch(error => { console.error('闲置动作加载失败', error); return undefined }),
    Promise.all(images.map(async image => {
      if (image.dataset.layer !== 'standingSurprise') return image.decode()
      try {
        await image.decode()
        surpriseReady = image.naturalWidth === WIDTH && image.naturalHeight === HEIGHT
      } catch (error) { console.error('桌宠摸头表情加载失败', error) }
    })),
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
  names.forEach((name, index) => {
    if (name !== 'standingSurprise' || surpriseReady) registerAlpha(name, images[index], ctx)
  })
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
