import atlasUrl from './art/production/version-celebration/atlas.webp'
import timingJson from './art/production/version-celebration/timing.json?raw'
import { WIDTH, HEIGHT } from './rig'

export type VersionCreated = { id: string; version: string }
const timing = JSON.parse(timingJson) as {
  size: [number, number]; cols: number; rows: number; count: number; durationMs: number[]; sign: { x: number; y: number; width: number; height: number }
}
const [cellWidth, cellHeight] = timing.size
const last = timing.count - 1
const fadeMs = 180
const readMs = 1900
const ends = timing.durationMs.reduce<number[]>((times, duration, index) => {
  times.push((times[index - 1] ?? 0) + duration)
  return times
}, [])
const finalStartsAt = ends[last - 1]
// 阅读完成后倒播5..0收牌，共270ms，不重播跳跃。
const closeMs = 270
const readingEndsAt = Math.max(ends[last], finalStartsAt + fadeMs + readMs)
export const versionDurationMs = readingEndsAt + closeMs

// 文字框中心与宽高均来自图集格坐标，避免素材更新后继续沿用旧框。
const sign = timing.sign
export async function loadVersionCelebration(root: HTMLElement) {
  const atlas = new Image()
  atlas.src = atlasUrl
  await atlas.decode()
  if (atlas.naturalWidth !== cellWidth * timing.cols || atlas.naturalHeight !== cellHeight * timing.rows ||
      cellWidth !== WIDTH / 2 || cellHeight !== HEIGHT / 2 || timing.cols !== 6 || timing.rows !== 5 ||
      !sign || ![sign.x, sign.y, sign.width, sign.height].every(Number.isFinite) || sign.width <= 0 || sign.height <= 0 ||
      sign.x - sign.width / 2 < 0 || sign.x + sign.width / 2 > cellWidth ||
      sign.y - sign.height / 2 < 0 || sign.y + sign.height / 2 > cellHeight || timing.count !== 26 || timing.durationMs.length !== timing.count || timing.durationMs.some(ms => !Number.isFinite(ms) || ms <= 0)) {
    throw new Error('版本庆祝图集与时序不符')
  }
  const canvas = document.createElement('canvas')
  canvas.dataset.layer = 'versionCelebration'
  canvas.width = cellWidth
  canvas.height = cellHeight
  canvas.setAttribute('aria-hidden', 'true')
  // H3整格1:1绘制，显示与命中遮罩共享坐标。
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('无法绘制版本庆祝')
  const maskCache = new Map<number, Uint8Array>()
  const label = document.createElement('span')
  label.className = 'version-sign-label'
  label.setAttribute('aria-hidden', 'true')
  label.style.left = `${100 * sign.x / cellWidth}%`
  label.style.top = `${100 * sign.y / cellHeight}%`
  label.style.width = `${100 * sign.width / cellWidth}%`
  label.style.height = `${100 * sign.height / cellHeight}%`
  const ink = document.createElement('span')
  label.append(ink)
  canvas.hidden = label.hidden = true
  root.append(canvas, label)
  let lastDrawn = -1
  let display = ''
  return {
    draw(elapsed: number, version: string, reduced: boolean) {
      const closing = !reduced && elapsed >= readingEndsAt // 收牌阶段不写回倒退的版本帧标记。
      const index = closing ? Math.max(0, 5 - Math.floor((elapsed - readingEndsAt) / 45))
        : reduced || elapsed >= finalStartsAt ? last : Math.max(0, ends.findIndex(end => end > elapsed))
      if (lastDrawn !== index) {
        const sx = (index % timing.cols) * cellWidth, sy = Math.floor(index / timing.cols) * cellHeight
        ctx.clearRect(0, 0, cellWidth, cellHeight)
        ctx.drawImage(atlas, sx, sy, cellWidth, cellHeight, 0, 0, cellWidth, cellHeight)
        lastDrawn = index
      }
      let mask = maskCache.get(index)
      if (!mask) {
        const rgba = ctx.getImageData(0, 0, cellWidth, cellHeight).data
        mask = new Uint8Array(cellWidth * cellHeight)
        for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4 + 3]
        maskCache.set(index, mask)
      }
      canvas.hidden = false
      if (!closing && index === last && display !== version) {
        display = version
        ink.textContent = version
        label.hidden = false
        const bounds = label.getBoundingClientRect()
        const scale = Math.min(bounds.width / Math.max(1, ink.offsetWidth), bounds.height / Math.max(1, ink.offsetHeight))
        ink.style.transform = `translate(-50%, -50%) scale(${scale})`
        label.title = version
      }
      const opacity = index === last ? reduced ? 1 : Math.min(1, (elapsed - finalStartsAt) / fadeMs) : 0
      label.hidden = closing || index !== last
      label.style.opacity = String(opacity)
      if (closing) delete document.body.dataset.versionFrame
      else document.body.dataset.versionFrame = String(index + 1)
      canvas.dataset.frame = String(index)
      const remaining = reduced ? readMs - elapsed : versionDurationMs - elapsed
      const untilNext = closing ? Math.min(45 - (elapsed - readingEndsAt) % 45, remaining)
        : index === last ? opacity < 1 ? 16 : reduced ? remaining : readingEndsAt - elapsed : ends[index] - elapsed
      return { mask, untilNext: Math.max(1, untilNext) }
    },
    hide() {
      canvas.hidden = label.hidden = true
      label.style.opacity = '0'
      ink.textContent = display = ''
      delete document.body.dataset.versionFrame
    },
    dispose() { canvas.remove(); label.remove(); maskCache.clear() },
  }
}

export const reducedVersionDurationMs = readMs
