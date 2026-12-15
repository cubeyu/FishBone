import { feedbackFrameMs, feedbackFrameCounts, affectionFrameTimes, dizzyFrameTimes, idleFrameCounts, idleFrameMs, sleepyFrameMs, pickupFrameTimes, rubFrameMs, rubLoopMs, rubRepeatMs, rubPauseMs, settleDurationMs, type IdleArt } from '../../shared/pet-ambient'
import requirement from './art/production/ambient/requirement-atlas.webp'
import inspiration from './art/production/ambient/inspiration-atlas.webp'
import starSource from './art/production/ambient/inspiration-star.json?raw'
import gentle from './art/production/ambient/idle-h3-atlas.webp'
import hairpin from './art/production/ambient/hairpin-atlas.webp'
import notebook from './art/production/ambient/notebook-atlas.webp'
import peek from './art/production/ambient/peek-atlas.webp'
import sleepy from './art/production/ambient/sleepy-atlas.webp'
import dizzy from './art/production/ambient/dizzy-atlas.webp'
import affection from './art/production/ambient/affection.webp'
import settle from './art/production/ambient/pickup.webp'
import twig from './art/production/ambient/ground-rub.webp'
import { WIDTH, HEIGHT } from './rig'

type AmbientArt = keyof typeof feedbackFrameCounts | IdleArt | 'dizzy' | 'affection' | 'twig' | 'settle'
const resources = { requirement, inspiration, gentle, hairpin, notebook, peek, sleepy, affection, dizzy, settle, twig }
const keys = Object.keys(resources) as AmbientArt[]
const idleTimes = (key: IdleArt): number[] => Array(idleFrameCounts[key]).fill(key === 'sleepy' ? sleepyFrameMs : idleFrameMs) // 打盹独用80ms，其余闲置轨保持40ms。
const durations: Record<AmbientArt, number[]> = {
  requirement: Array(feedbackFrameCounts.requirement).fill(feedbackFrameMs),
  inspiration: Array(feedbackFrameCounts.inspiration).fill(feedbackFrameMs),
  gentle: idleTimes('gentle'), hairpin: idleTimes('hairpin'), notebook: idleTimes('notebook'), peek: idleTimes('peek'), sleepy: idleTimes('sleepy'),
  affection: affectionFrameTimes, dizzy: dizzyFrameTimes, settle: pickupFrameTimes, twig: Array(rubLoopMs / rubFrameMs).fill(rubFrameMs),
}
// 起身从握枝姿势逆播到完整站姿，均分原有压膝时长。
const riseFrameMs = settleDurationMs / pickupFrameTimes.length
const registeredLayout = (key: IdleArt, columns: number) => ({
  columns, rows: Math.ceil(idleFrameCounts[key] / columns), width: WIDTH / 2, height: HEIGHT / 2,
})
const layouts = {
  // H3 完整烘焙眼睛与眨眼，100帧组成10×10单图集。
  requirement: { columns: 6, rows: 3, width: WIDTH / 2, height: HEIGHT / 2 },
  inspiration: { columns: 6, rows: 4, width: WIDTH / 2, height: HEIGHT / 2 },
  gentle: registeredLayout('gentle', 10),
  hairpin: registeredLayout('hairpin', 8),
  notebook: registeredLayout('notebook', 11),
  peek: registeredLayout('peek', 14),
  sleepy: registeredLayout('sleepy', 10), // 10列×5行，每格与呼吸共用站姿坐标。
  affection: { columns: 8, rows: 6, width: WIDTH / 2, height: HEIGHT / 2 },
  dizzy: { columns: 6, rows: 6, width: WIDTH / 2, height: HEIGHT / 2 },
  settle: { columns: 5, rows: 4, width: WIDTH / 2, height: HEIGHT / 2 },
  twig: { columns: 6, rows: 3, width: WIDTH / 2, height: HEIGHT / 2 },
}

export async function loadAmbient(root: HTMLElement) {
  // 星心采用成品格像素；严格检查24项，损坏时仅隐藏星层，不伪造轨迹。
  let stars: [number, number, number][] | undefined
  try {
    const data: unknown = JSON.parse(starSource) // 美术输出的独立星轨元数据。
    if (!Array.isArray(data) || data.length !== feedbackFrameCounts.inspiration || data.some(point =>
      !Array.isArray(point) || point.length !== 3 || point.some(value => !Number.isFinite(value)) ||
      point[0] < 0 || point[0] > WIDTH / 2 || point[1] < 0 || point[1] > HEIGHT / 2 || point[2] < 0 || point[2] > 1)) {
      throw new Error('Invalid inspiration star timeline')
    }
    stars = data as [number, number, number][]
  } catch (error) { console.error('桌宠星星轨迹加载失败', error) }
  const sheets: Partial<Record<AmbientArt, HTMLImageElement>> = {}
  await Promise.all(keys.map(async key => {
    const sheet = new Image()
    sheet.src = resources[key]
    try {
      await sheet.decode()
      const { columns, rows, width, height } = layouts[key]
      const times = durations[key]
      const frameCount = key in idleFrameCounts ? idleFrameCounts[key as IdleArt] : columns * rows
      if (sheet.naturalWidth !== columns * width || sheet.naturalHeight !== rows * height ||
          !times || times.length !== frameCount || times.some(ms => !Number.isFinite(ms) || ms <= 0)) {
        throw new Error(`Invalid ambient atlas: ${key}`)
      }
      sheets[key] = sheet
    } catch (error) {
      console.error(`桌宠动作素材加载失败 (${key})`, error)
    }
  }))
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH / 2; canvas.height = HEIGHT / 2
  canvas.hidden = true; canvas.dataset.layer = 'ambient'; canvas.setAttribute('aria-hidden', 'true')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  root.append(canvas)
  const masks = new Map<string,Uint8Array>()
  let last = ''
  return {
    supports(key: AmbientArt) { return Boolean(sheets[key] && (key !== 'twig' || sheets.settle)) },
    draw(key: AmbientArt, elapsed: number) {
      // 搓地结束后原地短停，再倒播压膝；仍使用corner-poke消息，无新增IPC。
      let pauseRemaining: number | undefined // 第0格短停只唤醒一次，并精确衔接起身。
      let reverse = false // 标记当前是否正在起身，决定压膝格的倒序映射。
      if (key === 'twig' && elapsed >= rubRepeatMs) {
        if (elapsed < rubRepeatMs + rubPauseMs) {
          pauseRemaining = rubRepeatMs + rubPauseMs - elapsed
          elapsed = 0
        } else {
          key = 'settle'
          elapsed = Math.max(0, elapsed - rubRepeatMs - rubPauseMs)
          reverse = true
        }
      }
      const sheet = sheets[key]!
      const times = durations[key], total = times.reduce((a,b)=>a+b,0)
      const oneShot = key !== 'gentle' && key !== 'twig' // 仅呼吸与搓地循环，其余轨到末格即停。
      let remaining = oneShot ? Math.min(Math.max(0, elapsed), total - 1) : Math.max(0, elapsed) % total, index = 0
      while (index < times.length - 1 && remaining >= times[index]) remaining -= times[index++]
      // 抵达末格后等待主进程切换阶段，不要每毫秒轮询。
      let next = oneShot && elapsed >= total ? times[index] : times[index] - remaining
      if (reverse) {
        index = Math.max(0, times.length - 1 - Math.floor(elapsed / riseFrameMs))
        next = riseFrameMs - elapsed % riseFrameMs
      }
      const id = `${key}:${index}`
      if (last !== id) {
        last = id
        ctx.clearRect(0,0,canvas.width,canvas.height)
        const layout = layouts[key]
        const sourceX = (index % layout.columns) * layout.width
        const sourceY = Math.floor(index / layout.columns) * layout.height
        // 所有生产轨直接绘制210×360原格，显示与alpha命中保持同一坐标。
        ctx.drawImage(sheet, sourceX, sourceY, layout.width, layout.height, 0, 0, canvas.width, canvas.height)
        canvas.dataset.frame = String(index)
        if (!masks.has(id)) {
          const rgba = ctx.getImageData(0,0,canvas.width,canvas.height).data
          const mask = new Uint8Array(rgba.length/4)
          for (let i=0;i<mask.length;i++) mask[i]=rgba[i*4+3]
          masks.set(id,mask)
        }
      }
      canvas.hidden = false
      return { index, star: key === 'inspiration' ? stars?.[index] : undefined, mask: masks.get(id)!, next: pauseRemaining ?? next }
    },
    hide() { canvas.hidden = true },
    dispose() { canvas.remove(); masks.clear() },
  }
}
