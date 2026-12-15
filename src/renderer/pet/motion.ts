// Common coordinates for the registered 420 × 720 artwork (degrees and source pixels).
export type Pose = ReturnType<typeof poseAt>
export const motionTime = { dizzyEnter: 180, dizzyRelease: 1180, dizzy: 1400, struggle: 600, wave: 1600, lift: 180, drop: 360, idle: 1280 } as const

export const greetingFrameCount = 40
const greetingFrameMs = motionTime.wave / greetingFrameCount
export function greetingFrameAt(elapsed: number): number | undefined {
  if (elapsed >= 0 && elapsed < motionTime.wave) return Math.floor(elapsed / greetingFrameMs)
}

/** 输入可见挥手的经过毫秒，返回摸头眼神；空值表示恢复常规视线与眨眼。 */
export function headTapFaceAt(elapsed: number): 'half' | 'closed' | 'surprise' | undefined {
  if (elapsed >= 0 && elapsed < 220) return elapsed < 48 || elapsed > 150 ? 'half' : 'closed'
  if (elapsed >= 220 && elapsed < 520) return 'surprise'
}

export type GesturePlate = 'idle' | 'dizzyEnter' | 'dizzyHold'
export function gesturePlateAt(action: string, elapsed: number): GesturePlate {
  if (elapsed < 0) return 'idle'
  if (action === 'dizzy' && elapsed < motionTime.dizzy) {
    return elapsed >= motionTime.dizzyEnter && elapsed < motionTime.dizzyRelease ? 'dizzyHold' : 'dizzyEnter'
  }
  return 'idle'
}
export function nextGestureBoundary(action: string, elapsed: number): number | undefined {
  if (action === 'wave' && greetingFrameAt(elapsed) !== undefined) return (greetingFrameAt(elapsed)! + 1) * greetingFrameMs
  const boundaries = action === 'dizzy' ? [motionTime.dizzyEnter, motionTime.dizzyRelease, motionTime.dizzy] : []
  return boundaries.find(ms => ms > elapsed)
}
const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
const smooth = (n: number) => n * n * (3 - 2 * n)
export function liftAt(held: boolean, from: number, elapsed: number) {
  if (held) return from + (1 - from) * smooth(clamp01(elapsed / motionTime.lift))
  // Brief compression on contact followed by a smaller rebound. Start at the actual
  // pickup amount, so a quick release or a mid-settle regrab stays continuous.
  const t = clamp01(elapsed / motionTime.drop)
  return from * (1 - smooth(t)) * Math.cos(t * Math.PI * 2.5)
}
export function poseAt(x: number, y: number, lift: number, idle: number, glanceDirection: number) {
  const glance = Math.sin(idle * Math.PI) ** 2 * glanceDirection
  return {
    y: -7 * lift, lean: -2.4 * lift + glance * 1.5,
    eyeX: x * 4 + glance * 1.4, eyeY: y * 2 + lift,
  }
}

/** 将归一化步态相位映射到对应方向的24格；返回 H3 单图集帧下标。 */
export function walkFrameAt(phase: number, direction: -1 | 1): number {
  // 正向归一化保证跨周期事件仍落在当前方向，按已完成相位切帧，不提前进入下一周期。
  const frame = ((Math.floor(phase * 24) % 24) + 24) % 24
  return (direction === -1 ? 0 : 24) + frame
}

/** 将连续提起量映射为13格抬升或6格压膝；0对应中性帧88。 */
export function liftFrameAt(lift: number): number {
  if (lift < 0) {
    // 极小的负回弹仍取中性帧，避免从零直接跳到完整第一格压膝。
    const compression = Math.round(Math.min(1, -lift) * 6)
    return compression === 0 ? 88 : 100 + compression
  }
  return 88 + Math.round(clamp01(lift) * 12)
}

/** 输入正面到侧面进度与方向；返回8格中间转身帧，进度倒退即倒播收步。 */
export function turnFrameAt(progress: number, direction: -1 | 1): number {
  // 图集中不含端点正面与接触姿，起收步仅在这8格之间播放。
  const frame = Math.min(7, Math.floor(clamp01(progress) * 8))
  return (direction === -1 ? 107 : 115) + frame
}

/** 输入动作图集帧号；返回是否已有侧身眼睛，供绘制和命中统一省略正面眼层。 */
export function hasEmbeddedEyes(index: number | undefined): boolean {
  return index !== undefined && (index >= 0 && index < 48 || index >= 107 && index < 123)
}
