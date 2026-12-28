import { useCallback, useEffect, useMemo, useRef, type DragEvent } from 'react'
import { assetError, assetsMessages as t } from '../../messages/assets'
import { toast } from '../common/Toast'
import { emitMaterialsChanged } from './useMaterialLibrary'

export const MATERIAL_DND_MIME = 'application/x-fishbone-material'
/** 素材已通过拖拽移动；面板借此清空多选，与具体哪个拖放实例无关 */
export const MATERIALS_MOVED_EVENT = 'fb:materials-moved'

/** 多选拖动时载荷为 JSON 数组，单选保持纯 id，旧接收端也能读。 */
export const materialDragPayload = (ids: string[]) => (ids.length > 1 ? JSON.stringify(ids) : ids[0])
export const parseMaterialIds = (raw: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) return parsed as string[]
  } catch { /* 单个 id 不是 JSON */ }
  return raw ? [raw] : []
}

export const isFileDrag = (event: DragEvent) => event.dataTransfer.types.includes('Files')
  && !event.dataTransfer.types.includes(MATERIAL_DND_MIME)

// 仅缓存最近拖过的静态缩略图，不持有原图节点。16 张 160² RGBA 约 1.6 MiB。
const THUMB_LIMIT = 16
const THUMB_SIZE = 160
type ThumbCache = Map<string, HTMLCanvasElement>

function dragThumbnail(card: HTMLElement, cache: ThumbCache): HTMLCanvasElement | null {
  const media = card.querySelector<HTMLImageElement | HTMLVideoElement>('img, video')
  if (!media) return null
  const image = media instanceof HTMLImageElement
  if (image ? !media.complete : media.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null
  // useMaterialMedia 的 URL 含路径、修改时间和大小。视频和可能包含动画的格式每次取当前帧。
  const src = image ? media.currentSrc : ''
  const key = /\.(?:png|jpe?g|bmp|tiff?)(?:[?&]|$)/i.test(src) ? src : ''
  const cached = key && cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }
  const width = image ? media.naturalWidth : media.videoWidth
  const height = image ? media.naturalHeight : media.videoHeight
  const crop = Math.min(width, height)
  if (!crop) return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = THUMB_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  try {
    ctx.drawImage(media, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, canvas.width, canvas.height)
  } catch { return null }
  if (key) {
    cache.set(key, canvas)
    if (cache.size > THUMB_LIMIT) cache.delete(cache.keys().next().value!)
  }
  return canvas
}

function fileIcon(card?: HTMLElement) {
  return card?.querySelector('svg')?.cloneNode(true) ?? t('file')
}

function backThumbnail(source: HTMLButtonElement, group: ReadonlySet<string>, cache: ThumbCache) {
  // 按显示顺序找到第一张可用的背图就停止，不收集整页的 DOM 节点。
  const cards = source.parentElement?.getElementsByClassName('selected')
  let fallback: HTMLElement | undefined
  for (let i = 0; ; i++) {
    const card = cards?.item(i)
    if (!card) return fileIcon(fallback)
    if (card === source || !(card instanceof HTMLElement) || !card.dataset.materialId || !group.has(card.dataset.materialId)) continue
    fallback ??= card
    const image = dragThumbnail(card, cache)
    if (image) return image
  }
}

// 固定画布只换像素，不重建元素和计算布局；文件图标临时叠在空白画布上。
function paintTile(tile: Element, content: Node | string) {
  const canvas = tile.firstElementChild as HTMLCanvasElement
  if (content instanceof HTMLCanvasElement) {
    canvas.getContext('2d')?.drawImage(content, 0, 0)
  } else {
    tile.append(content)
  }
}

function clearTile(tile: Element) {
  const canvas = tile.firstElementChild as HTMLCanvasElement
  if (tile.lastChild !== canvas) tile.lastChild?.remove()
  canvas.getContext('2d')?.clearRect(0, 0, THUMB_SIZE, THUMB_SIZE)
}

/** 两种拖影预先布局，快照交给 Chromium 后立即清空。 */
export function useMaterialDragPreview() {
  const cache = useMemo<ThumbCache>(() => new Map(), [])
  const single = useRef<HTMLDivElement>(null)
  const stack = useRef<HTMLDivElement>(null)
  const tile = <div className="mat-drag-tile"><canvas width={THUMB_SIZE} height={THUMB_SIZE} /></div>
  const dragStage = (
    <div className="mat-drag-stage" aria-hidden="true">
      <div className="mat-drag-ghost" ref={single}>{tile}</div>
      <div className="mat-drag-ghost" ref={stack}>
        {tile}{tile}
        <span className="mat-drag-count" />
      </div>
    </div>
  )
  const setMaterialDragPreview = (event: DragEvent<HTMLButtonElement>, group: ReadonlySet<string> | null) => {
    const ghost = group ? stack.current : single.current
    if (!ghost) return
    const source = event.currentTarget
    const [first, second, badge] = ghost.children
    if (group) {
      paintTile(first, backThumbnail(source, group, cache))
      if (badge.textContent !== String(group.size)) badge.textContent = String(group.size)
    }
    const front = group ? second : first
    paintTile(front, dragThumbnail(source, cache) ?? fileIcon(source))
    ghost.style.opacity = '1'
    try {
      event.dataTransfer.setDragImage(ghost, 27, 24)
    } finally {
      requestAnimationFrame(() => {
        ghost.style.opacity = '0'
        clearTile(front)
        if (group) clearTile(first)
      })
    }
  }
  return { dragStage, setMaterialDragPreview }
}

/** 统一处理选择器和拖入。空目录没有新增文件，也需要刷新目录树。 */
export async function importMaterials(folderId: string | null, source: 'assets' | 'files' | 'folder' | FileList) {
  const api = window.desktopApi
  if (!api) return toast(t('importFailed'))
  try {
    let result
    if (typeof source !== 'string') {
      // drop 事件结束后 DataTransfer 会清空，必须在第一次 await 前取出 File。
      if (!source.length) return toast(t('dropPathFailed'))
      result = await api.materials.importDrop(Array.from(source), folderId)
    } else if (source === 'assets') {
      result = await api.materials.pickImport(undefined, folderId)
    } else {
      result = await api.materials.pickImportInto(source === 'folder', folderId)
    }
    if (!result?.ok) return toast(t('importFailed'))
    const { added, folders = 0, skipped } = result
    const dropError = skipped.find(({ reason }) => reason === 'EDROPREAD' || reason === 'EDROPWRITE')
    const hint = dropError && t(dropError.reason === 'EDROPREAD' ? 'dropReadFailed' : 'dropWriteFailed')
    if (added.length || folders) {
      emitMaterialsChanged()
      const key = !folders ? 'importSummary' : added.length ? 'importTreeSummary' : 'importFoldersSummary'
      toast(t(key, { count: added.length || folders, folders, skipped: skipped.length ? t('skippedCount', { count: skipped.length }) : '' }))
      if (hint) toast(hint)
    } else if (hint) {
      toast(hint)
    } else if (skipped.length) {
      const names = skipped.slice(0, 3).map(({ name, reason }) => reason ? `${name} (${assetError(reason, t('importFailed'))})` : name)
      toast(t('skippedFiles', { names: names.join(', ') + (skipped.length > names.length ? '…' : '') }))
    } else if (typeof source !== 'string') {
      // 文件选择器取消也会返回空结果，不需要提示。
      toast(t('nothingToImport'))
    }
  } catch (error) {
    toast(assetError(error, t('importFailed')))
  }
}

/** 落点只是短暂的视觉反馈。只改前后两个节点，避免拖过目录时重新渲染整棵树或全部素材。 */
export function useMaterialDrop(onLeave?: () => void) {
  const active = useRef<HTMLElement | null>(null)
  const clear = useCallback(() => {
    if (!active.current) return
    active.current.classList.remove('drop-target', 'drag-over')
    active.current = null
    onLeave?.()
  }, [onLeave])

  useEffect(() => {
    // Esc、跨面板松手或离开窗口时，原目标不一定收到 dragleave。
    window.addEventListener('drop', clear, true)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('drop', clear, true)
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('blur', clear)
      clear()
    }
  }, [clear])

  const highlight = (target: HTMLElement, className: 'drop-target' | 'drag-over') => {
    if (active.current === target) return false
    clear()
    active.current = target
    target.classList.add(className)
    return true
  }

  const handleFolderDragOver = (event: DragEvent<HTMLButtonElement>) => {
    const { types } = event.dataTransfer
    const internal = types.includes(MATERIAL_DND_MIME)
    if (!internal && !types.includes('Files')) return false
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = internal ? 'move' : 'copy'
    return highlight(event.currentTarget, 'drop-target')
  }

  const handlePanelDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    highlight(event.currentTarget, 'drag-over')
  }

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (active.current !== event.currentTarget) return
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
    clear()
  }

  const handleFolderDrop = async (id: string | null, event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (isFileDrag(event)) return importMaterials(id, event.dataTransfer.files)
    const materialId = event.dataTransfer.getData(MATERIAL_DND_MIME)
    const ids = parseMaterialIds(materialId)
    if (!ids.length) return
    try {
      if (ids.length === 1) {
        const updated = await window.desktopApi?.materials.update(ids[0], { folderId: id })
        if (!updated) return toast(t('moveAssetFailed'))
      } else {
        const result = await window.desktopApi?.materials.moveMany(ids, id)
        if (!result?.moved) return toast(t('moveAssetFailed'))
        toast(t('movedCount', { count: result.moved }))
      }
      emitMaterialsChanged()
      window.dispatchEvent(new Event(MATERIALS_MOVED_EVENT))
    } catch (error) {
      toast(assetError(error, t('moveAssetFailed')))
    }
  }

  return { handlePanelDragOver, handleFolderDragOver, handleDragLeave, handleFolderDrop }
}
