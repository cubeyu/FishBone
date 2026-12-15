// H3反馈动作共用40ms帧钟；提示文字仍由scene独立维持1200ms。
export const feedbackFrameMs = 40
export const feedbackFrameCounts = { requirement: 18, inspiration: 24 } as const
// H3撒娇只播一遍，共48格、2400ms；与主进程空闲阶段共用时长。
export const affectionFrameTimes: number[] = Array(48).fill(50)
export const affectionDurationMs = affectionFrameTimes.reduce((total, ms) => total + ms, 0)
// H3晕眩：抬手180ms、闭眼扶额1000ms、收手220ms，共36格。
export const dizzyFrameTimes: number[] = [...Array(5).fill(36), ...Array(25).fill(40), 36, 37, 37, 36, 37, 37]
export const idleFrameMs = 40
// 久闲打盹50格、每格80ms，恰好替换一次4秒呼吸，不改变idle总长。
export const sleepyFrameMs = 80
export const idleFrameCounts = { gentle: 100, hairpin: 64, notebook: 99, peek: 98, sleepy: 50 } as const
export type IdleArt = keyof typeof idleFrameCounts

const fidgets = ['hairpin', 'notebook', 'peek'] as const
type Fidget = typeof fidgets[number] // 每轮各出现一次的闲置动作，短打盹不参与抽签。
const quietMs = 4 * idleFrameCounts.gentle * idleFrameMs
const sequenceMs = fidgets.reduce((sum, key) => sum + quietMs + idleFrameCounts[key] * idleFrameMs, 0)

/** 输入静置毫秒和本轮顺序，返回当前动作与轨内经过时间；取样本身不消耗随机数。 */
export function idleMotionAt(elapsed: number, order: readonly Fidget[] = fidgets): { key: IdleArt; elapsed: number } {
  let remaining = Math.max(0, elapsed) % sequenceMs
  for (const key of order) {
    if (remaining < quietMs) {
      // 最后一段等待先呼吸两轮，再打盹一轮；前后均从呼吸第0格接回。
      const sleepyAt = 2 * idleFrameCounts.gentle * idleFrameMs // 以完整呼吸帧钟推导起点。
      const sleepyDuration = idleFrameCounts.sleepy * sleepyFrameMs // 一次打盹占用的原等待时长。
      if (key === order[order.length - 1] && remaining >= sleepyAt) {
        if (remaining < sleepyAt + sleepyDuration) return { key: 'sleepy', elapsed: remaining - sleepyAt }
        return { key: 'gentle', elapsed: remaining - sleepyAt - sleepyDuration }
      }
      return { key: 'gentle', elapsed: remaining }
    }
    remaining -= quietMs
    const duration = idleFrameCounts[key] * idleFrameMs
    if (remaining < duration) return { key, elapsed: remaining }
    remaining -= duration
  }
  return { key: 'gentle', elapsed: 0 }
}

/** 每个桌宠独立抽签。中断只取消本轮，保留上次实际播到的动作，避免回来又做同一件事。 */
export class IdleSequence {
  private round = -1 // 以完整序列为单位，仅换轮时洗牌。
  private order: Fidget[] = [] // 这一轮的播出顺序。
  private last?: Fidget // 忽略呼吸和打盹，记录最近播过的手势。
  constructor(private readonly random = Math.random) {}

  /** 结束当前静置，不在连续鼠标事件中重复抽签。 */
  reset() { this.round = -1 }

  /** 按静置时间取帧；三种动作等概率洗牌，跨轮不连播、不重复整轮。 */
  at(elapsed: number) {
    const round = Math.floor(Math.max(0, elapsed) / sequenceMs) // 休眠恢复等大步跳时也只抽当前轮。
    if (this.round !== round) {
      const order = [...fidgets] // 只打乱本轮副本。
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1)) // 从尚未固定的位置中抽一个。
        ;[order[i], order[j]] = [order[j], order[i]]
      }
      if (order[0] === this.last) [order[0], order[1]] = [order[1], order[0]]
      if (order.every((key, i) => key === this.order[i])) [order[1], order[2]] = [order[2], order[1]]
      this.order = order
      this.round = round
    }
    const motion = idleMotionAt(elapsed, this.order) // 帧钟完全由固定时长和本轮顺序决定。
    if (motion.key !== 'gentle' && motion.key !== 'sleepy') this.last = motion.key
    return motion
  }
}

/** 久闲入睡沿用打盹前半程，到闭眼格后慢呼吸；传入被唤醒的格号则从原姿势抬头。 */
export function sleepMotionAt(elapsed: number, wakeFrom?: number) {
  const time = Math.max(0, elapsed) // RAF 时间戳可能略早于事件。
  if (wakeFrom !== undefined) {
    // 刚开始犯困就被叫醒时原路退回，不能为了醒来先闭一次眼。
    const step = Math.floor(time / idleFrameMs) // 唤醒比自然打盹更快，仍保留抬头回弹。
    const index = wakeFrom < 20 ? wakeFrom - step : wakeFrom + step // 从最后可见格接续。
    if (index < 0 || index >= idleFrameCounts.sleepy) return undefined
    return { index, next: idleFrameMs - time % idleFrameMs }
  }
  const peak = 27 // 打盹点头最深处，往前四格仍是完全闭眼。
  const breathing = time - peak * sleepyFrameMs // 进入慢呼吸后的时间。
  if (breathing < 0) return { index: Math.floor(time / sleepyFrameMs), next: sleepyFrameMs - time % sleepyFrameMs }
  const interval = 450 // 每轮3.6秒，静眠时不按显示器刷新率绘制。
  const phase = Math.floor(breathing / interval) % 8 // 闭眼格27→23→27往返，不重复端点。
  return { index: peak - Math.min(phase, 8 - phase), next: interval - breathing % interval }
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

// 19段压膝以整数毫秒分配920ms，避免浮点累加越过阶段边界；末格由搓地计时。
export const rubFrameMs = 50 // 枝尖往返每格时长，也是拾枝的末格时长。
export const pickupFrameTimes: number[] = [...Array(8).fill(49), ...Array(11).fill(48), rubFrameMs]
// 12轮搓地、短停和反向起身合计12秒，保持现有IPC阶段不变。
export const rubLoopMs = 18 * rubFrameMs
export const rubRepeatMs = 12 * rubLoopMs
export const rubPauseMs = 280
// 拾枝末格与搓地首格相同，时长只计一次。
export const settleDurationMs = pickupFrameTimes.slice(0, -1).reduce((sum, ms) => sum + ms, 0)
const cornerPokeMs = rubRepeatMs + rubPauseMs + settleDurationMs // 起身占用最后一段，避免主进程提前切回站姿。
export type AmbientPose = 'rest' | 'affection' | 'sleep' | 'corner-walk' | 'corner-settle' | 'corner-poke'
export interface AmbientEvent { pose: AmbientPose; direction: -1 | 1; phase: number; /** 正面到侧面的归一化转身进度；缺省表示步态。 */ turn?: number }
type Point = { x: number; y: number }
type Rect = Point & { width: number; height: number }

/** Ambient time is elapsed, uninterrupted pet-idle time. Tests advance a virtual clock. */
export class AmbientClock {
  pose: AmbientPose = 'rest'
  private since = 0
  private affectionAt = 0
  private sleepAt = 0 // 只按未被用户打断的时长累计，撒娇与自动散步不清零。
  private boredAt = 0
  private origin: Point = { x: 0, y: 0 }
  private target: Point = this.origin
  private direction: -1 | 1 = 1
  private distance = 0
  constructor(now = 0, private readonly random = Math.random) { this.reset(now) }
  reset(now: number) {
    this.pose = 'rest'
    this.affectionAt = now + 55_000 + this.random() * 35_000
    this.sleepAt = now + 120_000
    this.boredAt = now + 240_000 + this.random() * 60_000
  }
  sample(now: number, bounds: Rect, area: Rect, allowCorner: boolean): AmbientEvent & { position?: Point } {
    const elapsed = now - this.since
    if (this.pose === 'affection' && elapsed >= affectionDurationMs) this.pose = 'rest'
    // 自然睡醒后留出独立的活动时段，不能补播睡着期间错过的撒娇，也不推迟去桌角。
    if (this.pose === 'sleep' && elapsed >= 40_000) {
      this.pose = 'rest'
      this.affectionAt = now + 55_000 + this.random() * 35_000
    }
    if (this.pose === 'corner-poke' && elapsed >= cornerPokeMs) this.reset(now)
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
      } else if (now >= this.sleepAt && allowCorner) {
        // 与去桌角一样，先等正在走的步子落稳；每段长闲置只睡一次。
        this.pose = 'sleep'
        this.since = now
        this.sleepAt = Infinity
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
