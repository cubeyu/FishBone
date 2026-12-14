import sheetUrl from './art/production/illustrated/h3-actions.webp'
import socketsJson from './art/production/illustrated/h3-sockets.json?raw'
import { WIDTH, HEIGHT, type Matrix } from './rig'

// H3 动作共用12×11图集，末9格留空；眼位采用420×720逻辑坐标。
const columns = 12, rows = 11, frameCount = 123
// 半分辨率画布与现有命中栅格一致，避免每次绘制额外缩放或读回整张图集。
const cellWidth = WIDTH / 2, cellHeight = HEIGHT / 2

/** 加载 H3 动作和逐帧眼位；返回可复用的绘制器及眼睛/眼皮矩阵。 */
export async function loadGreeting(canvas: HTMLCanvasElement) {
  // JSON 保持未知类型，逐项验证后才允许其参与眼位变换。
  const sockets: unknown = JSON.parse(socketsJson)
  if (!Array.isArray(sockets) || sockets.length !== frameCount || !sockets.every(row =>
    Array.isArray(row) && row.length === 2 && row.every(value => typeof value === 'number' && Number.isFinite(value)))) {
    throw new Error('H3 动作眼位必须包含123组有限坐标')
  }
  // 所有动作只解码这一张图，不依赖旧 step 或旧挥手图集。
  const sheet = new Image()
  sheet.src = sheetUrl
  await sheet.decode()
  if (sheet.naturalWidth !== cellWidth * columns || sheet.naturalHeight !== cellHeight * rows) {
    throw new Error('H3 动作图集尺寸必须为2520×3960')
  }
  canvas.width = cellWidth
  canvas.height = cellHeight
  // 高频读取只发生于某帧首次出现，随后复用该帧的alpha遮罩。
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('无法绘制 H3 动作')
  // 最多123份半分辨率alpha，约8.9MiB；离开页面时随绘制器释放。
  const masks = new Map<number, Uint8Array>()
  // 眼位只平移眼睛与眼皮；身体变换仍由 rig 提供。
  const eyeMatrices: Matrix[] = sockets.map(([tx, ty]) => ({ a: 1, b: 0, c: 0, d: 1, tx, ty }))
  // 同一帧重复绘制无需重新拷贝像素。
  let last = -1
  return {
    eyeMatrices,
    /** 绘制合法图集帧并返回同帧命中遮罩；拒绝末尾空格和非整数。 */
    draw(index: number) {
      if (!Number.isInteger(index) || index < 0 || index >= frameCount) throw new Error('H3 动作帧越界')
      if (index !== last) {
        context.clearRect(0, 0, cellWidth, cellHeight)
        context.drawImage(sheet, (index % columns) * cellWidth, Math.floor(index / columns) * cellHeight,
          cellWidth, cellHeight, 0, 0, cellWidth, cellHeight)
        last = index
      }
      // 仅按需缓存访问到的帧，避免启动时集中读取所有动作。
      let mask = masks.get(index)
      if (!mask) {
        // 只读取当前画布，确保可见身体和命中轮廓取自同一帧。
        const pixels = context.getImageData(0, 0, cellWidth, cellHeight).data
        mask = new Uint8Array(cellWidth * cellHeight)
        for (let i = 0; i < mask.length; i++) mask[i] = pixels[4 * i + 3] // 当前半分辨率像素下标。
        masks.set(index, mask)
      }
      return mask
    },
  }
}
