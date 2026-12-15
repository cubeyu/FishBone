import type { Pose } from './motion'
import standing from './art/production/illustrated/h3-standing.png'
import standingEyes from './art/production/illustrated/h3-standing-eyes.png'
import standingOpen from './art/production/illustrated/h3-standing-open.png'
import standingHalf from './art/production/illustrated/h3-standing-half.png'
import standingClosed from './art/production/illustrated/h3-standing-closed.png'
import standingSurprise from './art/production/illustrated/h3-standing-surprise.png'

export const WIDTH = 420
export const HEIGHT = 720
export type Lid = 'open' | 'half' | 'closed'
export type { Walk } from '../../shared/pet-ambient'
export const parts = {
  standing, standingEyes, standingOpen, standingHalf, standingClosed, standingSurprise,
}
export type Part = keyof typeof parts
export const names = Object.keys(parts) as Part[]
export type Matrix = { a: number; b: number; c: number; d: number; tx: number; ty: number }
export type RigFrame = Partial<Record<Part, Matrix>>

type RigFrameOptions = {
  pose: Pose
  lid: Lid
  /** 动作已有眼睛时省略眼睛和眼皮，命中也仅使用动作遮罩。 */
  embeddedEyes?: boolean
  /** 摸头时短暂正视，眼颊和嘴随本格眼眶移动。 */
  surprised?: boolean
  eyeMatrix?: Matrix
}

const standingLids = { open: 'standingOpen', half: 'standingHalf', closed: 'standingClosed' } as const

export function rigFrame({ pose, lid, eyeMatrix, embeddedEyes, surprised }: RigFrameOptions): RigFrame {
  // Rotate the body and its eye layers together so the eye sockets stay aligned.
  const angle = pose.lean * Math.PI / 180
  const a = Math.cos(angle), b = Math.sin(angle)
  const body = { a, b, c: -b, d: a, tx: 210 * (1 - a) + 360 * b, ty: 360 * (1 - a) - 210 * b + pose.y }
  const result: RigFrame = { standing: body }
  if (embeddedEyes) return result
  const sockets = eyeMatrix ? {
    a: a * eyeMatrix.a - b * eyeMatrix.b, b: b * eyeMatrix.a + a * eyeMatrix.b,
    c: a * eyeMatrix.c - b * eyeMatrix.d, d: b * eyeMatrix.c + a * eyeMatrix.d,
    tx: body.tx + a * eyeMatrix.tx - b * eyeMatrix.ty, ty: body.ty + b * eyeMatrix.tx + a * eyeMatrix.ty,
  } : body
  if (surprised && lid === 'open') {
    result.standingEyes = result.standingSurprise = sockets
  } else if (lid !== 'closed') {
    const dx = Math.max(-4, Math.min(4, pose.eyeX)), dy = Math.max(-2, Math.min(2, pose.eyeY))
    result.standingEyes = { ...sockets,
      tx: sockets.tx + sockets.a * dx + sockets.c * dy,
      ty: sockets.ty + sockets.b * dx + sockets.d * dy,
    }
  }
  result[standingLids[lid]] = sockets
  return result
}

// Hit testing uses the same visible parts and transforms as the composited image.
// A half-size alpha map still provides ~2 samples per DIP at the default pet size.
const MASK_WIDTH = WIDTH / 2, MASK_HEIGHT = HEIGHT / 2
const alpha = new Map<Part, Uint8Array>()
let hitFrame: RigFrame = {}
export function registerAlpha(name: Part, image: HTMLImageElement, ctx: CanvasRenderingContext2D) {
  ctx.clearRect(0, 0, MASK_WIDTH, MASK_HEIGHT)
  ctx.drawImage(image, 0, 0, MASK_WIDTH, MASK_HEIGHT)
  const rgba = ctx.getImageData(0, 0, MASK_WIDTH, MASK_HEIGHT).data
  const mask = new Uint8Array(MASK_WIDTH * MASK_HEIGHT)
  for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4 + 3]
  alpha.set(name, mask)
}
let activeBodyMask: Uint8Array | undefined
export function setHitFrame(frame: RigFrame, bodyMask?: Uint8Array) {
  activeBodyMask = bodyMask
  hitFrame = frame
  window.dispatchEvent(new Event('pet-painted'))
}
export function hitCharacter(x: number, y: number) {
  let transmission = 1
  for (const name of names) {
    const matrix = hitFrame[name]
    const mask = (name === 'standing' && activeBodyMask) || alpha.get(name)
    if (!matrix || !mask) continue
    const dx = x - matrix.tx, dy = y - matrix.ty
    const det = matrix.a * matrix.d - matrix.b * matrix.c
    if (Math.abs(det) < 1e-8) continue
    const px = Math.floor((matrix.d * dx - matrix.c * dy) / (2 * det))
    const py = Math.floor((matrix.a * dy - matrix.b * dx) / (2 * det))
    if (px < 0 || py < 0 || px >= MASK_WIDTH || py >= MASK_HEIGHT) continue
    transmission *= 1 - mask[py * MASK_WIDTH + px] / 255
    if (transmission <= 1 - 48 / 255) return true
  }
  return false
}
