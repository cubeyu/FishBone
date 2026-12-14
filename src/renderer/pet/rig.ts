import type { GesturePlate, Pose } from './motion'
import dizzyEnterUrl from './art/production/illustrated/dizzy-enter.png'
import dizzyHoldUrl from './art/production/illustrated/dizzy-hold.png'
import nodUrl from './art/production/illustrated/nod.png'
import reachUrl from './art/production/illustrated/reach.png'
import eyesUrl from './art/production/illustrated/eyes.png'
import openUrl from './art/production/illustrated/lid-open.png'
import halfUrl from './art/production/illustrated/lid-half.png'
import closedUrl from './art/production/illustrated/lid-closed.png'
import standing from './art/production/illustrated/h3-standing.png'
import standingEyes from './art/production/illustrated/h3-standing-eyes.png'
import standingOpen from './art/production/illustrated/h3-standing-open.png'
import standingHalf from './art/production/illustrated/h3-standing-half.png'
import standingClosed from './art/production/illustrated/h3-standing-closed.png'

export const WIDTH = 420
export const HEIGHT = 720
export type Lid = 'open' | 'half' | 'closed'
export type { Walk } from '../../shared/pet-ambient'
export const parts = {
  dizzyEnter: dizzyEnterUrl, dizzyHold: dizzyHoldUrl, nod: nodUrl,
  reach: reachUrl, eyes: eyesUrl, open: openUrl, half: halfUrl, closed: closedUrl,
  standing, standingEyes, standingOpen, standingHalf, standingClosed,
}
export type Part = keyof typeof parts
export const names = Object.keys(parts) as Part[]
export type Matrix = { a: number; b: number; c: number; d: number; tx: number; ty: number }
export type RigFrame = Partial<Record<Part, Matrix>>

type RigFrameOptions = {
  pose: Pose
  gesture: GesturePlate
  nod: number
  reach: number
  lid: Lid
  /** 动作已有眼睛时省略眼睛和眼皮，命中也仅使用动作遮罩。 */
  embeddedEyes?: boolean
  eyeMatrix?: Matrix
}

const standingLids = { open: 'standingOpen', half: 'standingHalf', closed: 'standingClosed' } as const

export function rigFrame({ pose, gesture, nod, reach, lid, eyeMatrix, embeddedEyes }: RigFrameOptions): RigFrame {
  // 仅nod/reach/dizzy继续使用旧插画；其余身体由H3站姿或共用动作画布承载。
  const bodyPart: Part = reach > .1 ? 'reach' : nod > .14 ? 'nod' : gesture !== 'idle' ? gesture : 'standing'
  // H3眼睛和眼皮与旧动作各自成组，避免跨画风复用眼位。
  const standing = bodyPart === 'standing'
  // Rotate the body and its eye layers together so the eye sockets stay aligned.
  const angle = pose.lean * Math.PI / 180
  const a = Math.cos(angle), b = Math.sin(angle)
  const body = { a, b, c: -b, d: a, tx: 210 * (1 - a) + 360 * b, ty: 360 * (1 - a) - 210 * b + pose.y }
  const result: RigFrame = { [bodyPart]: body }
  if (embeddedEyes) return result
  const socketY = bodyPart === 'nod' ? 2 : 0
  const sockets = eyeMatrix ? {
    a: a * eyeMatrix.a - b * eyeMatrix.b, b: b * eyeMatrix.a + a * eyeMatrix.b,
    c: a * eyeMatrix.c - b * eyeMatrix.d, d: b * eyeMatrix.c + a * eyeMatrix.d,
    tx: body.tx + a * eyeMatrix.tx - b * eyeMatrix.ty, ty: body.ty + b * eyeMatrix.tx + a * eyeMatrix.ty,
  } : { ...body, tx: body.tx - b * socketY, ty: body.ty + a * socketY }
  if (lid !== 'closed') {
    const dx = Math.max(-4, Math.min(4, pose.eyeX)), dy = Math.max(-2, Math.min(2, pose.eyeY))
    result[standing ? 'standingEyes' : 'eyes'] = { ...sockets,
      tx: sockets.tx + sockets.a * dx + sockets.c * dy,
      ty: sockets.ty + sockets.b * dx + sockets.d * dy,
    }
  }
  result[standing ? standingLids[lid] : lid] = sockets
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
