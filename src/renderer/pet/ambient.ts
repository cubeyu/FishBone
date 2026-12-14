import { idleFrameCounts, idleFrameMs, pickupFrameTimes, rubFrameMs, type IdleArt } from '../../shared/pet-ambient'
import timing from './art/production/ambient/timing.json?raw'
import gentle from './art/production/ambient/idle-h3-atlas.webp'
import hairpin from './art/production/ambient/hairpin-atlas.webp'
import notebook from './art/production/ambient/notebook-atlas.webp'
import peek from './art/production/ambient/peek-atlas.webp'
import affection from './art/production/ambient/affection.webp'
import settle from './art/production/ambient/pickup.webp'
import twig from './art/production/ambient/ground-rub.webp'
import { WIDTH, HEIGHT } from './rig'

type AmbientArt = IdleArt | 'affection' | 'twig' | 'settle'
const resources = { gentle, hairpin, notebook, peek, affection, settle, twig }
const keys = Object.keys(resources) as AmbientArt[]
const idleTimes = (key: IdleArt): number[] => Array(idleFrameCounts[key]).fill(idleFrameMs)
const durations: Record<AmbientArt, number[]> = {
  gentle: idleTimes('gentle'), hairpin: idleTimes('hairpin'), notebook: idleTimes('notebook'), peek: idleTimes('peek'),
  affection: JSON.parse(timing).affection, settle: pickupFrameTimes, twig: Array(6).fill(rubFrameMs),
}
const registeredLayout = (key: IdleArt, columns: number) => ({
  columns, rows: Math.ceil(idleFrameCounts[key] / columns), width: WIDTH / 2, height: HEIGHT / 2,
})
const layouts = {
  // H3 完整烘焙眼睛与眨眼，100帧组成10×10单图集。
  gentle: registeredLayout('gentle', 10),
  hairpin: registeredLayout('hairpin', 12),
  notebook: registeredLayout('notebook', 12),
  peek: registeredLayout('peek', 12),
  affection: { columns: 6, rows: 4, width: 224, height: 336 },
  settle: { columns: 7, rows: 1, width: 350, height: 420 },
  twig: { columns: 6, rows: 1, width: 350, height: 420 },
}

export async function loadAmbient(root: HTMLElement) {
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
    supports(key: AmbientArt) { return Boolean(sheets[key]) },
    draw(key: AmbientArt, elapsed: number) {
      const sheet = sheets[key]!
      const times = durations[key], total = times.reduce((a,b)=>a+b,0)
      const oneShot = key === 'settle' || key === 'hairpin' || key === 'notebook' || key === 'peek'
      let remaining = oneShot ? Math.min(Math.max(0, elapsed), total - 1) : Math.max(0, elapsed) % total, index = 0
      while (index < times.length - 1 && remaining >= times[index]) remaining -= times[index++]
      const id = `${key}:${index}`
      if (last !== id) {
        last = id
        ctx.clearRect(0,0,canvas.width,canvas.height)
        const layout = layouts[key]
        const sourceX = (index % layout.columns) * layout.width
        const sourceY = Math.floor(index / layout.columns) * layout.height
        if (layout.width === canvas.width && layout.height === canvas.height) {
          ctx.drawImage(sheet, sourceX, sourceY, layout.width, layout.height, 0, 0, canvas.width, canvas.height)
        } else {
          const unit = canvas.width / 224
          const pickup = key === 'settle' || key === 'twig'
          // Both pickup sheets align the sole at y=390 to the standing rig floor (y=329).
          const scale = unit * (pickup ? 0.83 : 1)
          const left = pickup ? -48 * unit : 0
          const top = canvas.height - (pickup ? 7 * unit + 390 * scale : 336 * unit)
          ctx.drawImage(sheet, sourceX, sourceY, layout.width, layout.height,
            left, top, layout.width * scale, layout.height * scale)
        }
        canvas.dataset.frame = String(index)
        if (!masks.has(id)) {
          const rgba = ctx.getImageData(0,0,canvas.width,canvas.height).data
          const mask = new Uint8Array(rgba.length/4)
          for (let i=0;i<mask.length;i++) mask[i]=rgba[i*4+3]
          masks.set(id,mask)
        }
      }
      canvas.hidden = false
      return { mask: masks.get(id)!, next: key === 'settle' && index === times.length - 1 ? times[index] : times[index]-remaining }
    },
    hide() { canvas.hidden = true },
    dispose() { canvas.remove(); masks.clear() },
  }
}
