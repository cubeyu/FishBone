import pagesUrl from './art/production/knowledge-writing/pages.webp'
import durationsJson from './art/production/knowledge-writing/pages.json?raw'
import { WIDTH, HEIGHT } from './rig'

/** 在桌宠根节点装载翻页图；正常收书结束后唤醒场景，返回绘制与命中接口。 */
export async function loadWritingPose(root: HTMLElement, onFinished: () => void) {
  const sheet = new Image()
  sheet.src = pagesUrl
  await sheet.decode()
  const sprite = document.createElement('canvas')
  sprite.className = 'knowledge-writing'
  sprite.hidden = true
  sprite.width = WIDTH / 2
  sprite.height = HEIGHT / 2
  sprite.setAttribute('aria-hidden', 'true')
  const ctx = sprite.getContext('2d', { willReadFrequently: true })!
  // H3格直接按1:1绘制，命中遮罩使用同一画布。
  const { width: cellWidth, height: cellHeight } = sprite
  const durations: number[] = JSON.parse(durationsJson)
  if (sheet.naturalWidth !== cellWidth * 6 || sheet.naturalHeight !== cellHeight * 4 || durations.length !== 24 ||
      durations.some(ms => !Number.isFinite(ms) || ms <= 0)) throw new Error('翻页图集与时序不符')
  const masks = new Map<number, Uint8Array>()
  const currentMask = new Uint8Array(sprite.width * sprite.height)
  let currentFrame = 0 // 中途结束或重新写入时从当前手位衔接。
  /** 按格号同步显示、调试标记与当前命中像素。 */
  function draw(frame: number) {
    currentFrame = frame
    ctx.clearRect(0, 0, sprite.width, sprite.height)
    ctx.drawImage(sheet, frame % 6 * cellWidth, Math.floor(frame / 6) * cellHeight,
      cellWidth, cellHeight, 0, 0, cellWidth, cellHeight)
    let mask = masks.get(frame)
    if (!mask) {
      const rgba = ctx.getImageData(0, 0, sprite.width, sprite.height).data
      mask = new Uint8Array(currentMask.length)
      for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4 + 3]
      masks.set(frame, mask)
    }
    currentMask.set(mask)
    sprite.dataset.frame = String(frame)
    window.dispatchEvent(new Event('pet-activity-layout'))
  }
  root.append(sprite)
  let timer: number | undefined, staticMode = false
  let closing = false // 正常工作结束只收书一次；高优先级hide立即取消。
  /** 由指定格向前播放一遍，纸张落下后保持读书姿势。 */
  function step(frame: number) {
    draw(frame)
    if (!staticMode && frame + 1 < durations.length) timer = window.setTimeout(() => step(frame + 1), durations[frame])
  }
  /** 立即取消全部翻页/收书计时，并清空旧格的命中遮罩。 */
  function hide() {
    if (sprite.hidden) return
    clearTimeout(timer)
    closing = false
    sprite.hidden = true
    currentMask.fill(0)
  }
  /** 正常完成时倒播5..0，每格45ms；返回是否仍有可见收尾。 */
  function finish(reduced: boolean) {
    if (sprite.hidden) return false
    if (reduced) { hide(); return false }
    if (!closing) {
      clearTimeout(timer); closing = true
      const close = (frame: number) => { // 入参为收书格；第0格停满后通知场景恢复站姿。
        draw(frame)
        timer = window.setTimeout(() => {
          if (frame > 0) close(frame - 1)
          // 计时结束只通知场景。保留末格和命中，等下一次绘制同步换回站姿。
          else { timer = undefined; onFinished() }
        }, 45)
      }
      close(Math.min(5, currentFrame))
    }
    return timer !== undefined
  }
  return {
    mask: currentMask,
    show(reduced: boolean) {
      if (!sprite.hidden && !closing && reduced === staticMode) return
      // 收书期间又有写入，从手中位置重新抬书，不闪回站姿。
      const first = reduced ? durations.length - 1 : closing ? currentFrame : 0
      clearTimeout(timer)
      closing = false
      staticMode = reduced
      sprite.hidden = false
      step(first)
    },
    hide,
    finish,
    dispose() { hide(); sprite.remove() },
  }
}
