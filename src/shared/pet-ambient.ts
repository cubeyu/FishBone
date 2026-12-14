export const idleFrameMs = 40
export const idleFrameCounts = { gentle: 100, hairpin: 64, notebook: 99, peek: 98 } as const
export type IdleArt = keyof typeof idleFrameCounts

const fidgets = ['hairpin', 'notebook', 'peek'] as const
const quietMs = 4 * idleFrameCounts.gentle * idleFrameMs
const sequenceMs = fidgets.reduce((sum, key) => sum + quietMs + idleFrameCounts[key] * idleFrameMs, 0)

/** Each one-shot starts after a complete idle loop and returns to idle frame zero. */
export function idleMotionAt(elapsed: number): { key: IdleArt; elapsed: number } {
  let remaining = Math.max(0, elapsed) % sequenceMs
  for (const key of fidgets) {
    if (remaining < quietMs) return { key: 'gentle', elapsed: remaining }
    remaining -= quietMs
    const duration = idleFrameCounts[key] * idleFrameMs
    if (remaining < duration) return { key, elapsed: remaining }
    remaining -= duration
  }
  return { key: 'gentle', elapsed: 0 }
}

// 侧身步态24相位，每帧2 DIP、每周期1秒；转身8格共280ms。
export const walkCycleDip = 48
export const walkCycleMs = 1000
export const walkTurnMs = 280
/** 附近散步的跨进程消息。turn 为正面到侧面的归一化进度，行走中省略。 */
export type Walk = { phase: number; direction: -1 | 1; active: boolean; turn?: number }

/** 输入本次行走的经过毫秒和总路程；返回整周期相位、位移、转身进度与结束标志。 */
export function walkMotionAt(elapsed: number, distance: number) {
  // 桌角路程向上补足周期数，并均摊位移，保证不越界且速度不超过48 DIP/s。
  const cycles = Math.max(1, Math.ceil(distance / walkCycleDip))
  const duration = cycles * walkCycleMs // 完整步态的移动时长，不含起收步。
  const moving = Math.max(0, Math.min(duration, elapsed - walkTurnMs)) // 仅移动段推进步态。
  const steps = Math.min(cycles * 24, Math.floor(moving * 24 / walkCycleMs)) // 离散帧与位移同拍。
  const travel = distance * steps / (cycles * 24) // 按目标实际距离缩放，收步精确到目标。
  const turn = elapsed < walkTurnMs ? Math.max(0, elapsed) / walkTurnMs
    : elapsed < walkTurnMs + duration ? undefined
      : Math.max(0, 1 - (elapsed - walkTurnMs - duration) / walkTurnMs) // 0为正面端、1为侧面端。
  return { travel, phase: steps % 24 / 24, turn, done: elapsed >= duration + 2 * walkTurnMs }
}

export const pickupFrameTimes = [210, 160, 160, 120, 130, 140, 150]
export const rubFrameMs = 150
// The last pickup drawing is also the first rub drawing. Let the loop time it once.
export const settleDurationMs = pickupFrameTimes.slice(0, -1).reduce((sum, ms) => sum + ms, 0)
export type AmbientPose = 'rest' | 'affection' | 'corner-walk' | 'corner-settle' | 'corner-poke'
export interface AmbientEvent { pose: AmbientPose; direction: -1 | 1; phase: number; /** 正面到侧面的归一化转身进度；缺省表示步态。 */ turn?: number }
type Point = { x: number; y: number }
type Rect = Point & { width: number; height: number }

/** Ambient time is elapsed, uninterrupted pet-idle time. Tests advance a virtual clock. */
export class AmbientClock {
  pose: AmbientPose = 'rest'
  private since = 0
  private affectionAt = 0
  private boredAt = 0
  private origin: Point = { x: 0, y: 0 }
  private target: Point = this.origin
  private direction: -1 | 1 = 1
  private distance = 0
  constructor(now = 0, private readonly random = Math.random) { this.reset(now) }
  reset(now: number) {
    this.pose = 'rest'
    this.affectionAt = now + 55_000 + this.random() * 35_000
    this.boredAt = now + 240_000 + this.random() * 60_000
  }
  sample(now: number, bounds: Rect, area: Rect, allowCorner: boolean): AmbientEvent & { position?: Point } {
    const elapsed = now - this.since
    if (this.pose === 'affection' && elapsed >= 2400) this.pose = 'rest'
    if (this.pose === 'corner-poke' && elapsed >= 12_000) this.reset(now)
    if (this.pose === 'corner-settle' && elapsed >= settleDurationMs) {
      this.pose = 'corner-poke'
      this.since = now
    }
    if (this.pose === 'rest') {
      if (now >= this.boredAt && allowCorner) {
        const inset = (space: number) => Math.min(16, Math.max(0, space / 2))
        const horizontal = Math.max(0, area.width - bounds.width)
        const vertical = Math.max(0, area.height - bounds.height)
        const left = bounds.x + bounds.width / 2 < area.x + area.width / 2
        this.target = { x: Math.round(area.x + (left ? inset(horizontal) : horizontal - inset(horizontal))), y: Math.round(area.y + vertical - inset(vertical)) }
        this.origin = { x: bounds.x, y: bounds.y }
        this.direction = left ? -1 : 1
        this.distance = Math.hypot(this.target.x - bounds.x, this.target.y - bounds.y)
        this.since = now
        this.pose = 'corner-walk'
      } else if (now >= this.affectionAt) {
        this.since = now
        this.pose = 'affection'
        this.affectionAt = now + 55_000 + this.random() * 35_000
      }
    }
    if (this.pose === 'corner-walk') {
      const motion = walkMotionAt(now - this.since, this.distance) // 与附近散步共用整周期时钟。
      const travel = motion.travel // 转身期间保持原地，移动期间按帧推进。
      const t = this.distance ? travel / this.distance : 1
      const position = { x: Math.round(this.origin.x + (this.target.x - this.origin.x) * t), y: Math.round(this.origin.y + (this.target.y - this.origin.y) * t) }
      if (motion.done) { this.pose = 'corner-settle'; this.since = now }
      return { pose: this.pose, direction: this.direction, phase: this.pose === 'corner-walk' ? motion.phase : 0, turn: this.pose === 'corner-walk' ? motion.turn : undefined, position }
    }
    return { pose: this.pose, direction: this.direction, phase: Math.max(0, now - this.since) }
  }
}
